'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createTransaction, checkDuplicateTransaction, updateTransactionEnvelopeLink, type DuplicateHit } from '@/app/actions/transactions'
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
  suggested_envelope_id?: string    // optional: which sobre/subsobre this will likely be paid from — a hint only, doesn't move money
  force?: boolean           // skip the duplicate check (user already confirmed it's not a dupe)
}

export type AddCreditCardChargeResult = {
  error: string | null
  id?: string
  duplicates?: DuplicateHit[]  // non-empty + no id/error means: "looks like a dupe, confirm with force:true to save anyway"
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
    notes: input.notes,
  })
  if (result.error) return { error: result.error }

  if (input.aguinaldo_allocation_id && result.id) {
    // Guard against a stale picker (page left open across the Dec 1 cutoff,
    // or a row whose date got edited after the aguinaldo tag was picked):
    // refuse the tag rather than silently filing it under the wrong cycle.
    const { data: allocation } = await admin
      .from('aguinaldo_allocations')
      .select('year')
      .eq('id', input.aguinaldo_allocation_id)
      .maybeSingle()
    if (allocation && allocation.year !== aguinaldoYearFor(input.date)) {
      return {
        error: `Transacción creada (₡${crcAmount.toLocaleString('es-CR')}), pero NO se etiquetó en aguinaldo: la fecha ${input.date} pertenece al ciclo ${aguinaldoYearFor(input.date)}, no al ${allocation.year} de esa asignación.`,
        id: result.id,
      }
    }

    const { error: aguErr } = await admin.from('aguinaldo_allocation_items').insert({
      user_id: user.id,
      allocation_id: input.aguinaldo_allocation_id,
      item_date: input.date,
      description: input.concept || input.vendor,
      amount: crcAmount,
      currency_code: input.currency_code,
      executed: false,
      linked_transaction_id: result.id,
    })
    if (aguErr) return { error: `Transacción creada, pero falló el registro en bitácora de aguinaldo: ${aguErr.message}`, id: result.id }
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
  suggested_envelope_id: string
  excluded: boolean
  is_credit: boolean
}

export async function getImportDraft(accountId: string): Promise<{ rows: ImportDraftRow[]; updated_at: string } | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null

  const admin = createAdminClient()
  const { data } = await admin
    .from('credit_card_import_drafts')
    .select('rows, updated_at')
    .eq('user_id', user.id)
    .eq('account_id', accountId)
    .maybeSingle()

  if (!data) return null
  return { rows: data.rows as ImportDraftRow[], updated_at: data.updated_at }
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

export async function deleteCreditCardCharge(id: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  // Clear any envelope link first (paid charges shouldn't leave an orphan retiro)
  await admin.from('envelope_movements').delete().eq('user_id', user.id).eq('source_tx_id', id)
  // Clear any aguinaldo bitácora link too, so it doesn't point at a deleted tx
  await admin.from('aguinaldo_allocation_items').delete().eq('user_id', user.id).eq('linked_transaction_id', id)
  const { error } = await admin.from('transactions').delete().eq('user_id', user.id).eq('id', id)
  if (error) return { error: error.message }

  revalidatePath('/tarjetas')
  return { error: null }
}
