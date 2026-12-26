'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createTransaction, checkDuplicateTransaction, updateTransactionEnvelopeLink, type DuplicateHit } from '@/app/actions/transactions'
import { createLoanForMovement, attachMovementToLoan, reverseLoanDraw } from '@/app/actions/selfLoans'
import { aguinaldoYearFor } from '@/lib/aguinaldoYear'
import { revalidatePath } from 'next/cache'

// `year` is each allocation's own aguinaldo cycle (see aguinaldoYearFor) —
// returned for every cycle that isn't done yet, not just "this year", so a
// statement with charges spanning the Dec 1 cutoff (one cycle's charges,
// next cycle's charges) can tag each row correctly. The caller filters the
// picker per-row by matching aguinaldoYearFor(charge.date) === option.year.
export type AguinaldoAllocationOption = { id: string; label: string; group_name: string; year: number }

export async function getAguinaldoAllocationOptions(): Promise<AguinaldoAllocationOption[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const admin = createAdminClient()
  const { data } = await admin
    .from('aguinaldo_allocations')
    .select('id, label, group_name, year, is_done')
    .eq('user_id', user.id)
    .eq('is_done', false)
    .order('year', { ascending: false })
    .order('sort_order')

  return (data ?? []).map(a => ({ id: a.id, label: a.label, group_name: a.group_name ?? '', year: a.year }))
}

export type AddCreditCardChargeInput = {
  account_id: string
  date: string
  vendor: string
  concept?: string
  amount: number            // in currency_code's own units (USD amount if currency_code='USD')
  currency_code: 'CRC' | 'USD'
  exchange_rate?: number    // required when currency_code='USD' — manual rate, same convention as the main entry FAB
  category_code?: string
  notes?: string
  aguinaldo_allocation_id?: string  // optional: also logs this charge in the aguinaldo bitácora, linked back to the tx (no double-booking on re-import)
  // One charge covering several aguinaldo categories (e.g. one PULL&BEAR
  // charge = a shirt for yourself + a shirt gifted to someone else). Each
  // split gets its own bitácora line, all pointing at the same tx — nothing
  // stops two bitácora rows sharing a linked_transaction_id. Takes priority
  // over aguinaldo_allocation_id when non-empty (a charge is split OR
  // single-tagged, never both). Amounts must add up to `amount` (±1 unit).
  aguinaldo_splits?: { allocation_id: string; amount: number; description?: string }[]
  suggested_envelope_id?: string    // optional: which sobre/subsobre this will likely be paid from — a hint only, doesn't move money
  statement_label?: string  // optional: which credit-card statement/corte this charge belongs to (free text from the import draft)
  force?: boolean           // skip the duplicate check (user already confirmed it's not a dupe)
}

export type AddCreditCardChargeResult = {
  error: string | null
  id?: string
  duplicates?: DuplicateHit[]  // non-empty + no id/error means: "looks like a dupe, confirm with force:true to save anyway"
}

// Shared by the initial import and by later individual edits: if an
// unlinked bitácora item already matches this allocation/currency/amount
// (e.g. tagged by hand while planning, before the statement existed), link
// this transaction to it instead of inserting a second row for the same
// spend. `amount` is in the item's OWN currency (USD stays USD) — never the
// CRC-converted figure, which would bake the day's exchange rate into what
// should be a stable USD amount and break the match on the next import.
async function linkOrCreateAguinaldoItem(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  allocationId: string,
  date: string,
  description: string,
  amount: number,
  currencyCode: 'CRC' | 'USD',
  txId: string,
): Promise<{ error: string | null }> {
  const { data: existingItem } = await admin
    .from('aguinaldo_allocation_items')
    .select('id')
    .eq('user_id', userId)
    .eq('allocation_id', allocationId)
    .eq('currency_code', currencyCode)
    .is('linked_transaction_id', null)
    .gte('amount', amount - 0.01)
    .lte('amount', amount + 0.01)
    .limit(1)
    .maybeSingle()

  if (existingItem) {
    const { error } = await admin.from('aguinaldo_allocation_items').update({ linked_transaction_id: txId }).eq('id', existingItem.id)
    return { error: error?.message ?? null }
  }
  const { error } = await admin.from('aguinaldo_allocation_items').insert({
    user_id: userId,
    allocation_id: allocationId,
    item_date: date,
    description,
    amount,
    currency_code: currencyCode,
    executed: false,
    linked_transaction_id: txId,
  })
  return { error: error?.message ?? null }
}

// A credit card charge is booked as a real expense the moment it happens
// (same as any other gasto) but deliberately WITHOUT a debit_envelope_id —
// the cash hasn't left any sobre yet, it's a liability until the statement
// gets paid. markChargePaid (via updateTransactionEnvelopeLink, reused as-is)
// is what later attaches the envelope withdrawal.
export async function addCreditCardCharge(input: AddCreditCardChargeInput): Promise<AddCreditCardChargeResult> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  const userId = user.id // captured so a nested closure doesn't lose TS's null-check narrowing of `user`
  if (!input.amount || input.amount <= 0) return { error: 'Monto inválido' }
  if (input.currency_code === 'USD' && !input.exchange_rate) return { error: 'Falta el tipo de cambio' }

  const admin = createAdminClient()

  const isUSD = input.currency_code === 'USD'
  const crcAmount = isUSD ? input.amount * (input.exchange_rate as number) : input.amount

  if (!input.force) {
    const dupes = await checkDuplicateTransaction({
      date: input.date,
      amount: crcAmount,
      vendor: input.vendor,
      concept: input.concept || input.vendor,
      movement_type: 'expense',
    })
    if (dupes.length > 0) return { error: null, duplicates: dupes }
  }

  let groupGasto = 'personal'
  if (input.category_code) {
    const { data: cat } = await admin
      .from('transaction_categories')
      .select('group_gasto')
      .eq('code', input.category_code)
      .maybeSingle()
    groupGasto = cat?.group_gasto ?? 'personal'
  }

  const result = await createTransaction({
    type: 'gasto',
    date: input.date,
    amount: crcAmount,
    currency_code: input.currency_code,
    amount_usd: isUSD ? input.amount : undefined,
    exchange_rate_used: isUSD ? input.exchange_rate : undefined,
    vendor: input.vendor,
    concept: input.concept || input.vendor,
    expense_group: groupGasto,
    category_code: input.category_code || undefined,
    account_id: input.account_id,
    suggested_envelope_id: input.suggested_envelope_id || undefined,
    statement_label: input.statement_label || undefined,
    notes: input.notes,
  })
  if (result.error) return { error: result.error }

  // Guards against a stale picker (page left open across the Dec 1 cutoff,
  // or a row whose date got edited after the aguinaldo tag was picked) and
  // links/creates one bitácora line — shared by the single-tag path and by
  // each line of a split charge.
  async function tagAguinaldo(allocationId: string, amount: number, description: string): Promise<{ error: string | null }> {
    const { data: allocation } = await admin
      .from('aguinaldo_allocations')
      .select('year')
      .eq('id', allocationId)
      .maybeSingle()
    if (allocation && allocation.year !== aguinaldoYearFor(input.date)) {
      return { error: `la fecha ${input.date} pertenece al ciclo ${aguinaldoYearFor(input.date)}, no al ${allocation.year} de esa asignación` }
    }
    return linkOrCreateAguinaldoItem(admin, userId, allocationId, input.date, description, amount, input.currency_code, result.id as string)
  }

  const nativeAmount = isUSD ? input.amount : crcAmount

  if (input.aguinaldo_splits && input.aguinaldo_splits.length > 0 && result.id) {
    const splitTotal = input.aguinaldo_splits.reduce((s, sp) => s + sp.amount, 0)
    if (Math.abs(splitTotal - nativeAmount) > 1) {
      return {
        error: `Transacción creada (₡${crcAmount.toLocaleString('es-CR')}), pero NO se partió en aguinaldo: las líneas suman ${splitTotal.toLocaleString('es-CR')} y el cargo es ${nativeAmount.toLocaleString('es-CR')}.`,
        id: result.id,
      }
    }
    for (const split of input.aguinaldo_splits) {
      const { error: aguErr } = await tagAguinaldo(split.allocation_id, split.amount, split.description || input.concept || input.vendor)
      if (aguErr) return { error: `Transacción creada, pero falló una línea de la bitácora de aguinaldo: ${aguErr}`, id: result.id }
    }
  } else if (input.aguinaldo_allocation_id && result.id) {
    const { error: aguErr } = await tagAguinaldo(input.aguinaldo_allocation_id, nativeAmount, input.concept || input.vendor)
    if (aguErr) return { error: `Transacción creada, pero falló el registro en bitácora de aguinaldo: ${aguErr}`, id: result.id }
  }

  revalidatePath('/tarjetas')
  return { error: null, id: result.id }
}

// Same single-charge logic, looped for a statement import — each row is
// independent (one bad row doesn't block the rest), and each gets its own
// duplicate check unless force is set per-row.
export async function addCreditCardChargesBulk(
  charges: AddCreditCardChargeInput[],
): Promise<{ index: number; result: AddCreditCardChargeResult }[]> {
  const results: { index: number; result: AddCreditCardChargeResult }[] = []
  for (let i = 0; i < charges.length; i++) {
    results.push({ index: i, result: await addCreditCardCharge(charges[i]) })
  }
  revalidatePath('/tarjetas')
  return results
}

export type UpdateChargeClassificationInput = {
  id: string
  category_code?: string | null              // '' / null clears it
  suggested_envelope_id?: string | null       // '' / null clears it
  aguinaldo_allocation_id?: string | null     // '' / null removes the bitácora link entirely
  statement_label?: string | null            // '' / null clears it — which corte this charge belongs to
}

// Fixes a charge's category/sobre-sugerido/aguinaldo tag after the fact —
// an import (manual or AI-assisted) can mislabel a row, and the user needs
// a way to correct just that one charge without re-importing the whole
// statement. Each field is only touched when present in the input.
export async function updateChargeClassification(input: UpdateChargeClassificationInput): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { data: tx } = await admin
    .from('transactions')
    .select('date, amount, currency_code, amount_usd, concept, vendor')
    .eq('id', input.id)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!tx) return { error: 'Transacción no encontrada' }

  if (input.category_code !== undefined || input.suggested_envelope_id !== undefined || input.statement_label !== undefined) {
    const patch: { category_code?: string | null; suggested_envelope_id?: string | null; statement_label?: string | null } = {}
    if (input.category_code !== undefined) patch.category_code = input.category_code || null
    if (input.suggested_envelope_id !== undefined) patch.suggested_envelope_id = input.suggested_envelope_id || null
    if (input.statement_label !== undefined) patch.statement_label = input.statement_label || null
    const { error } = await admin.from('transactions').update(patch as never).eq('id', input.id).eq('user_id', user.id)
    if (error) return { error: error.message }
  }

  if (input.aguinaldo_allocation_id !== undefined) {
    // Always clear the old link first — whether we're removing the tag or
    // moving it to a different allocation, the stale row shouldn't linger.
    await admin.from('aguinaldo_allocation_items').delete().eq('user_id', user.id).eq('linked_transaction_id', input.id)

    if (input.aguinaldo_allocation_id) {
      const { data: allocation } = await admin
        .from('aguinaldo_allocations')
        .select('year')
        .eq('id', input.aguinaldo_allocation_id)
        .maybeSingle()
      const date = tx.date as string
      if (allocation && allocation.year !== aguinaldoYearFor(date)) {
        return { error: `La fecha ${date} pertenece al ciclo ${aguinaldoYearFor(date)}, no al ${allocation.year} de esa asignación.` }
      }
      const isUSD = tx.currency_code === 'USD'
      const nativeAmount = isUSD ? Number(tx.amount_usd) : Number(tx.amount)
      const { error: aguErr } = await linkOrCreateAguinaldoItem(
        admin, user.id, input.aguinaldo_allocation_id, date,
        (tx.concept as string) || (tx.vendor as string), nativeAmount, tx.currency_code as 'CRC' | 'USD', input.id,
      )
      if (aguErr) return { error: aguErr }
    }
  }

  revalidatePath('/tarjetas')
  return { error: null }
}

export type UpdateChargeClassificationBatchInput = {
  ids: string[]
  category_code?: string | null
  suggested_envelope_id?: string | null
  statement_label?: string | null
}

// Bulk version of updateChargeClassification for the checkbox-selection
// toolbar in /tarjetas — assigns the same categoría, sobre sugerido y/o corte
// to every selected charge in one go. Deliberately excludes aguinaldo_allocation_id:
// that link is charge-specific (year/amount matching), so it stays a
// per-charge edit via ChargeClassificationEditor instead.
export async function updateChargeClassificationBatch(
  input: UpdateChargeClassificationBatchInput,
): Promise<{ error: string | null; updated: number }> {
  let updated = 0
  for (const id of input.ids) {
    const res = await updateChargeClassification({
      id,
      category_code: input.category_code,
      suggested_envelope_id: input.suggested_envelope_id,
      statement_label: input.statement_label,
    })
    if (res.error) return { error: res.error, updated }
    updated++
  }
  revalidatePath('/tarjetas')
  return { error: null, updated }
}

// Lets the user set/clear the day of the month a card's corte closes on, so
// the app can suggest which corte a charge belongs to from its date alone
// (computeStatementLabel) instead of relying only on the AI-detected label
// from a statement import.
export async function updateCardStatementCutoffDay(accountId: string, day: number | null): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  if (day !== null && (day < 1 || day > 28)) return { error: 'Día inválido (1-28)' }

  const admin = createAdminClient()
  const { error } = await admin.from('financial_accounts')
    .update({ statement_cutoff_day: day })
    .eq('id', accountId)
    .eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/tarjetas')
  return { error: null }
}

// Lets the user correct the tipo de cambio used for one or more USD charges
// after the fact (e.g. the rate typed at import time was off, or the charge
// got paid before the rate was fixed) — amount_usd is the source of truth,
// so the CRC amount is always recomputed from it rather than nudged
// directly. A charge that's already paid has an envelope_movements
// withdrawal booked at the OLD crc amount, so that row's amount gets synced
// to the new one too (same sign — it's always a retiro), otherwise the
// sobre's balance would silently drift from what the transaction now says
// was spent.
export async function updateChargeExchangeRate(ids: string[], rate: number): Promise<{ error: string | null; updated: number }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado', updated: 0 }
  if (!rate || rate <= 0) return { error: 'Tipo de cambio inválido', updated: 0 }
  if (ids.length === 0) return { error: null, updated: 0 }

  const admin = createAdminClient()
  const { data: rows } = await admin
    .from('transactions')
    .select('id, currency_code, amount_usd')
    .eq('user_id', user.id)
    .in('id', ids)
  if (!rows || rows.length === 0) return { error: 'No encontrado', updated: 0 }

  const { data: movRows } = await admin
    .from('envelope_movements')
    .select('id, source_tx_id, amount')
    .in('source_tx_id', ids)
  const movementByTx: Record<string, { id: string; amount: number }> = {}
  for (const m of movRows ?? []) {
    if (m.source_tx_id) movementByTx[m.source_tx_id as string] = { id: m.id as string, amount: Number(m.amount) }
  }

  let updated = 0
  for (const row of rows) {
    if (row.currency_code !== 'USD') continue
    // amount_usd * rate can land a fraction of a cent off an exact value in
    // floating point (e.g. 69.99 * 450 -> 31495.499999999996) — round to
    // cents so that drift can't later trip a strict balance check.
    const newAmount = Math.round(Number(row.amount_usd) * rate * 100) / 100
    const { error } = await admin
      .from('transactions')
      .update({ amount: newAmount, exchange_rate_used: rate })
      .eq('id', row.id)
      .eq('user_id', user.id)
    if (error) return { error: error.message, updated }

    const movement = movementByTx[row.id]
    if (movement) {
      const signedAmount = Math.sign(movement.amount) * newAmount
      const { error: movErr } = await admin
        .from('envelope_movements')
        .update({ amount: signedAmount })
        .eq('id', movement.id)
      if (movErr) return { error: movErr.message, updated }
    }
    updated++
  }

  revalidatePath('/tarjetas')
  revalidatePath('/liquidez')
  return { error: null, updated }
}

// Server-persisted draft of an in-progress statement import — one per card.
// Survives a refresh, a re-run of the AI parse, or coming back days later
// to finish classifying the rest. Also the landing spot a future "Bandeja
// detected a statement email" flow would write into, so this same draft +
// review UI handles both entry points instead of two separate mechanisms.
export type ImportDraftRow = {
  date: string
  vendor: string
  concept: string
  amount: number
  currency: 'CRC' | 'USD'
  category_code: string
  aguinaldo_id: string
  // Non-empty overrides aguinaldo_id — one charge split across several
  // aguinaldo categories, each getting its own bitácora line on confirm.
  aguinaldo_splits: { allocation_id: string; amount: number; description?: string }[]
  suggested_envelope_id: string
  excluded: boolean
  is_credit: boolean
  // Free-text grouping label (e.g. "Corte 10-ene") so rows staged from
  // different statements can sit in the same draft without mixing —
  // review-panel organization only, never sent to addCreditCardCharge.
  statement_label: string
}

export async function getImportDraft(accountId: string): Promise<{ rows: ImportDraftRow[]; updated_at: string; source: string } | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null

  const admin = createAdminClient()
  const { data } = await admin
    .from('credit_card_import_drafts')
    .select('rows, updated_at, source')
    .eq('user_id', user.id)
    .eq('account_id', accountId)
    .maybeSingle()

  if (!data) return null
  return { rows: data.rows as ImportDraftRow[], updated_at: data.updated_at, source: data.source }
}

export async function saveImportDraft(accountId: string, rows: ImportDraftRow[]): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  if (rows.length === 0) {
    await admin.from('credit_card_import_drafts').delete().eq('user_id', user.id).eq('account_id', accountId)
    return { error: null }
  }

  const { error } = await admin.from('credit_card_import_drafts').upsert({
    user_id: user.id,
    account_id: accountId,
    rows,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,account_id' })

  return { error: error?.message ?? null }
}

export async function deleteImportDraft(accountId: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('credit_card_import_drafts').delete().eq('user_id', user.id).eq('account_id', accountId)
  return { error: error?.message ?? null }
}

// Pays several pending charges in one go — grouped client-side by sobre
// (and currency) and selected via checkboxes, same "individual or batch"
// idea as /presupuesto's plan de transferencias (checking just one row is
// the individual case). Each line keeps its own balance check, so one
// insufficient-funds line doesn't block the rest of the batch.
export async function payCreditCardChargesBatch(
  items: { id: string; envelope_id: string; date: string; amount: number; concept: string | null; vendor: string | null }[],
): Promise<{ id: string; error: string | null }[]> {
  const results: { id: string; error: string | null }[] = []
  for (const item of items) {
    const res = await updateTransactionEnvelopeLink(item.id, item.envelope_id, item.date, item.amount, item.concept, item.vendor)
    results.push({ id: item.id, error: res.error })
  }
  revalidatePath('/tarjetas')
  return results
}

// "Pago inteligente" — pays every charge the budget covers in full, plus one
// more charge partially with whatever's left over. The caller (TarjetasView)
// already worked out the split with computeSmartAllocation; this just
// executes it. fullItems pay exactly like payCreditCardChargesBatch.
// partialItem is the one charge that doesn't fit whole: its row is split
// into the paid portion (keeps the original id, so anything already
// pointing at it — the self-loan 🏦 flow, an aguinaldo link — still works)
// and a new row carrying the unpaid remainder forward as its own pending
// charge, so it resurfaces in this same group until it's settled too.
export async function payCreditCardChargesSmart(
  envelopeId: string,
  fullItems: { id: string; date: string; amount: number; concept: string | null; vendor: string | null }[],
  partialItem: {
    id: string
    date: string
    concept: string | null
    vendor: string | null
    totalAmount: number
    totalAmountUsd: number | null
    currencyCode: string
    suggestedEnvelopeId: string | null
    payAmount: number
  } | null,
): Promise<{ error: string | null; paidCount: number }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado', paidCount: 0 }

  let paidCount = 0
  for (const item of fullItems) {
    const res = await updateTransactionEnvelopeLink(item.id, envelopeId, item.date, item.amount, item.concept, item.vendor, 'pago inteligente')
    if (res.error) return { error: `${item.vendor ?? item.concept ?? 'cargo'}: ${res.error}`, paidCount }
    paidCount++
  }

  if (partialItem) {
    const admin = createAdminClient()
    const remainingAmount = Math.round((partialItem.totalAmount - partialItem.payAmount) * 100) / 100

    if (remainingAmount <= 0.005) {
      // Rounding landed the split at effectively the full amount — just pay it whole.
      const res = await updateTransactionEnvelopeLink(partialItem.id, envelopeId, partialItem.date, partialItem.totalAmount, partialItem.concept, partialItem.vendor, 'pago inteligente')
      if (res.error) return { error: res.error, paidCount }
      paidCount++
    } else {
      const { data: original } = await admin.from('transactions')
        .select('account_id, category_code, currency_code, exchange_rate_used, notes')
        .eq('id', partialItem.id).eq('user_id', user.id).maybeSingle()
      if (!original) return { error: 'No se encontró el cargo a abonar parcialmente', paidCount }

      let payAmountUsd: number | null = null
      let remainingAmountUsd: number | null = null
      if (partialItem.currencyCode === 'USD' && partialItem.totalAmountUsd) {
        const ratio = partialItem.payAmount / partialItem.totalAmount
        payAmountUsd = Math.round(partialItem.totalAmountUsd * ratio * 100) / 100
        remainingAmountUsd = Math.round((partialItem.totalAmountUsd - payAmountUsd) * 100) / 100
      }

      // Split before withdrawing — if the withdrawal below fails (e.g. the
      // sobre's balance moved since the preview), the worst case is two
      // pending rows that still add up to the original amount instead of
      // one, never money silently debited with the remainder lost.
      const { error: insErr } = await admin.from('transactions').insert({
        user_id: user.id, account_id: original.account_id, date: partialItem.date,
        vendor: partialItem.vendor, concept: partialItem.concept, category_code: original.category_code,
        amount: remainingAmount, currency_code: original.currency_code,
        amount_usd: remainingAmountUsd, exchange_rate_used: original.exchange_rate_used,
        notes: original.notes, movement_type: 'expense', suggested_envelope_id: partialItem.suggestedEnvelopeId,
      } as never)
      if (insErr) return { error: insErr.message, paidCount }

      const { error: updErr } = await admin.from('transactions')
        .update({ amount: partialItem.payAmount, amount_usd: payAmountUsd } as never)
        .eq('id', partialItem.id).eq('user_id', user.id)
      if (updErr) return { error: updErr.message, paidCount }

      const res = await updateTransactionEnvelopeLink(partialItem.id, envelopeId, partialItem.date, partialItem.payAmount, partialItem.concept, partialItem.vendor, 'pago inteligente')
      if (res.error) return { error: res.error, paidCount }
      paidCount++
    }
  }

  revalidatePath('/tarjetas')
  revalidatePath('/liquidez')
  return { error: null, paidCount }
}

// Pays a pending charge exactly like payCreditCardChargesBatch/
// updateTransactionEnvelopeLink (same retiro, same balance check, same
// aguinaldo sync) but then tags that one movement as a self-loan draw
// instead of leaving it a plain sobre payment — so the charge shows as paid
// while the money comes back out as a debt to repay later (createLoanForMovement),
// rather than a sunk expense against that sobre.
export async function payCreditCardChargeWithNewLoan(
  chargeId: string, envelopeId: string, date: string, amount: number, concept: string | null, vendor: string | null,
  description: string,
): Promise<{ error: string | null }> {
  const payRes = await updateTransactionEnvelopeLink(chargeId, envelopeId, date, amount, concept, vendor)
  if (payRes.error) return payRes

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  const admin = createAdminClient()
  const { data: mov } = await admin.from('envelope_movements').select('id').eq('source_tx_id', chargeId).eq('user_id', user.id).maybeSingle()
  if (!mov) return { error: 'Cargo pagado, pero no se encontró el movimiento para vincularlo al autopréstamo' }

  const res = await createLoanForMovement(mov.id, { description, amount, date, envelope_id: envelopeId, linked_transaction_id: chargeId })
  if (res.error) return { error: `Cargo pagado, pero falló el autopréstamo: ${res.error}` }

  revalidatePath('/tarjetas')
  return { error: null }
}

// Same idea, folding the payment into an already-open autopréstamo instead
// of starting a new one (attachMovementToLoan).
export async function payCreditCardChargeWithExistingLoan(
  chargeId: string, envelopeId: string, date: string, amount: number, concept: string | null, vendor: string | null,
  loanId: string,
): Promise<{ error: string | null }> {
  const payRes = await updateTransactionEnvelopeLink(chargeId, envelopeId, date, amount, concept, vendor)
  if (payRes.error) return payRes

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  const admin = createAdminClient()
  const { data: mov } = await admin.from('envelope_movements').select('id').eq('source_tx_id', chargeId).eq('user_id', user.id).maybeSingle()
  if (!mov) return { error: 'Cargo pagado, pero no se encontró el movimiento para vincularlo al autopréstamo' }

  const res = await attachMovementToLoan(mov.id, loanId, envelopeId, amount)
  if (res.error) return { error: `Cargo pagado, pero falló el autopréstamo: ${res.error}` }

  revalidatePath('/tarjetas')
  return { error: null }
}

export async function deleteCreditCardCharge(id: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  // If this charge was paid "via autopréstamo", its retiro also carries a
  // self_loan_id — reverse that loan's bookkeeping before the row disappears,
  // same guard as updateTransactionEnvelopeLink's own delete path.
  const { data: oldMovement } = await admin
    .from('envelope_movements')
    .select('self_loan_id, envelope_id, amount')
    .eq('user_id', user.id)
    .eq('source_tx_id', id)
    .maybeSingle()
  if (oldMovement?.self_loan_id) {
    const revRes = await reverseLoanDraw(admin, oldMovement.self_loan_id, oldMovement.envelope_id, Math.abs(Number(oldMovement.amount)))
    if (revRes.error) return { error: revRes.error }
  }
  // Clear any envelope link first (paid charges shouldn't leave an orphan retiro)
  await admin.from('envelope_movements').delete().eq('user_id', user.id).eq('source_tx_id', id)
  // Clear any aguinaldo bitácora link too, so it doesn't point at a deleted tx
  await admin.from('aguinaldo_allocation_items').delete().eq('user_id', user.id).eq('linked_transaction_id', id)
  const { error } = await admin.from('transactions').delete().eq('user_id', user.id).eq('id', id)
  if (error) return { error: error.message }

  revalidatePath('/tarjetas')
  return { error: null }
}
