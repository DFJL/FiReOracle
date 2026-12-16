'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'
import { GENERIC_PASSIVE_CATEGORIES } from '@/lib/passiveIncomeCategory'
import { toggleAguinaldoAllocationItemExecuted } from '@/app/actions/aguinaldo'
import { reverseLoanDraw } from '@/app/actions/selfLoans'
import { syncCryptoDebitMirror, removeCryptoDebitMirror } from '@/app/actions/cryptoDebitMirror'

export type DuplicateHit = {
  id: string
  date: string | null
  amount: number | string | null
  vendor: string | null
  concept: string | null
  movement_type: string | null
}

export async function checkDuplicateTransaction(input: {
  date: string
  amount: number
  vendor: string
  concept: string
  movement_type: 'expense' | 'income'
}): Promise<DuplicateHit[]> {
  if (!input.amount || input.amount <= 0) return []
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const admin = createAdminClient()
  const d = new Date(input.date + 'T12:00:00')
  const from = new Date(d); from.setDate(d.getDate() - 3)
  const to   = new Date(d); to.setDate(d.getDate() + 3)

  const vendorClean   = input.vendor.trim().toLowerCase()
  const conceptClean  = input.concept.trim().toLowerCase()

  const { data } = await admin
    .from('transactions')
    .select('id, date, amount, vendor, concept, movement_type')
    .eq('user_id', user.id)
    .eq('movement_type', input.movement_type)
    .eq('amount', input.amount)
    .gte('date', from.toISOString().slice(0, 10))
    .lte('date', to.toISOString().slice(0, 10))
    .limit(5)

  if (!data?.length) return []

  // Secondary filter: vendor OR concept must loosely match
  return data.filter(tx => {
    const txVendor  = (tx.vendor  ?? '').toLowerCase()
    const txConcept = (tx.concept ?? '').toLowerCase()
    const vendorMatch  = vendorClean  && txVendor  && txVendor.includes(vendorClean.slice(0, 4))
    const conceptMatch = conceptClean && txConcept && txConcept.includes(conceptClean.slice(0, 4))
    return vendorMatch || conceptMatch
  })
}

export type TxEntryType = 'gasto' | 'ingreso' | 'ahorro' | 'traslado'

type CurrencyFields = {
  currency_code: 'CRC' | 'USD'
  exchange_rate_used?: number   // required when currency_code = 'USD'
  amount_usd?: number           // filled when currency_code = 'USD'
}

// Optional side-effects on gasto/ingreso
type SideEffects = {
  debit_envelope_id?: string    // retiro from this envelope (gasto only)
  credit_envelope_id?: string   // depósito to this envelope (ingreso only)
  loan_id?: string              // add amount to this existing self_loan
  new_loan_description?: string // create a new self_loan with this description
  mortgage_loan_id?: string     // tag transaction with a mortgage/bank loan (loans table)
}

export type CreateTransactionInput =
  | ({
      type: 'gasto'
      date: string
      amount: number             // always CRC
      vendor: string
      concept: string
      expense_group: string
      category_code?: string
      is_settlement?: boolean
      is_survival_expense?: boolean
      investment_bucket_id?: string  // optional: paid straight from this bucket (e.g. a crypto debit card) — debits it like a liquidación
      account_id?: string  // optional: tag to a financial_accounts row (e.g. which credit card this was charged to)
      suggested_envelope_id?: string  // optional: hint for which sobre will likely cover this once paid — does NOT debit anything (debit_envelope_id does that); just pre-fills the picker at pay time
      statement_label?: string  // optional: which credit-card statement/corte this charge belongs to (free text, set at import time)
      notes?: string
    } & CurrencyFields & SideEffects)
  | ({
      type: 'ingreso'
      date: string
      amount: number
      vendor: string
      concept: string
      category_code?: string
      is_passive_income: boolean
      is_valorizacion?: boolean  // true = reinvested/paper gain, movement_type → null (no cash flow)
      is_settlement?: boolean    // true = liquidación de inversión (no cuenta como ingreso real)
      investment_bucket_id?: string  // optional: which bucket this liquidation reduces
      notes?: string
    } & CurrencyFields & SideEffects)
  | {
      type: 'ahorro'
      date: string
      amount: number
      envelope_id: string
      vendor?: string            // optional: for vendor-based portfolio bucket tracking
      concept?: string
      notes?: string
    }
  | {
      type: 'traslado'
      date: string
      amount: number
      from_envelope_id: string
      to_envelope_id: string
      notes?: string
    }

async function getEnvelopeBalance(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  envelopeId: string,
): Promise<number> {
  const { data } = await admin
    .from('envelope_movements')
    .select('amount, movement_type')
    .eq('user_id', userId)
    .eq('envelope_id', envelopeId)
  const total = (data ?? [])
    .reduce((sum: number, m: { amount: string | number }) => sum + Number(m.amount), 0)
  // Summing hundreds of floating-point colón/cent amounts can drift by a
  // fraction of a cent (e.g. land on 316929.99999999994 instead of an exact
  // 316930), which then fails a strict balance < debit check even though the
  // envelope's real decimal balance covers the charge exactly. Round to cents
  // so that drift can't manufacture a false "saldo insuficiente".
  return Math.round(total * 100) / 100
}

async function applySideEffects(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  input: { date: string; amount: number; debit_envelope_id?: string; credit_envelope_id?: string; loan_id?: string; new_loan_description?: string; concept?: string; vendor?: string; notes?: string; source_tx_id?: string },
): Promise<{ error: string | null; newLoanId?: string }> {
  if (input.debit_envelope_id) {
    const balance = await getEnvelopeBalance(admin, userId, input.debit_envelope_id)
    const debit = Math.abs(input.amount)
    if (balance < debit) {
      const fmt = (n: number) => n.toLocaleString('es-CR', { minimumFractionDigits: 2 })
      return { error: `Saldo insuficiente en sobre (disponible ₡${fmt(balance)}, requerido ₡${fmt(debit)})` }
    }
    const { error } = await admin.from('envelope_movements').insert({
      user_id: userId,
      envelope_id: input.debit_envelope_id,
      movement_type: 'retiro',
      amount: -Math.abs(input.amount),
      date: input.date,
      notes: `Tx: ${input.concept || input.vendor || ''}`.trim(),
      ...(input.source_tx_id ? { source_tx_id: input.source_tx_id } : {}),
      // Tags this draw as belonging to the self-loan so it shows up in its
      // history (getSelfLoanMovements) instead of being an invisible plain
      // withdrawal — same self_loan_id convention increaseSelfLoan uses.
      ...(input.loan_id ? { self_loan_id: input.loan_id } : {}),
    } as never)
    if (error) return { error: error.message }
    revalidatePath('/liquidez')
  }

  if (input.credit_envelope_id) {
    const { error } = await admin.from('envelope_movements').insert({
      user_id: userId,
      envelope_id: input.credit_envelope_id,
      movement_type: 'deposito',
      amount: Math.abs(input.amount),
      date: input.date,
      notes: `Tx: ${input.concept || input.vendor || ''}`.trim(),
      ...(input.source_tx_id ? { source_tx_id: input.source_tx_id } : {}),
    } as never)
    if (error) return { error: error.message }
    revalidatePath('/liquidez')
  }

  let newLoanId: string | undefined

  if (input.new_loan_description) {
    const { data: acct } = await admin
      .from('financial_accounts')
      .select('id')
      .eq('user_id', userId)
      .limit(1)
      .maybeSingle()
    if (!acct) return { error: 'No hay cuentas financieras configuradas' }

    const { data: loanRow, error } = await admin.from('self_loans').insert({
      user_id: userId,
      description: input.new_loan_description,
      original_amount: input.amount,
      loan_date: input.date,
      source_account_id: acct.id,
      source_envelope_id: input.debit_envelope_id ?? null,
      currency_code: 'CRC',
      status: 'pending',
      notes: input.notes?.trim() || null,
    }).select('id').single()
    if (error || !loanRow) return { error: error?.message ?? 'Error al crear autopréstamo' }
    newLoanId = loanRow.id
    revalidatePath('/liquidez')
  } else if (input.loan_id) {
    const { data: loan } = await admin
      .from('self_loans')
      .select('original_amount, source_envelope_id, envelope_split')
      .eq('id', input.loan_id)
      .eq('user_id', userId)
      .maybeSingle()
    if (!loan) return { error: 'Autopréstamo no encontrado' }

    const updates: { original_amount: number; source_envelope_id?: null; envelope_split?: { envelope_id: string; amount: number }[] } = {
      original_amount: Number(loan.original_amount) + input.amount,
    }

    // A debit-side draw (gasto) names the envelope it came from — fold it
    // into envelope_split so this envelope's contribution is tracked for
    // repayment credit, same as a draw made via "+ Aumentar" on the loan
    // itself. Without this, linking a transaction to a self-loan from an
    // envelope that wasn't already a registered source grew original_amount
    // but left that envelope invisible to the loan — it would never get its
    // share back when the loan is repaid.
    if (input.debit_envelope_id) {
      const rawSplit = loan.envelope_split
      const split: { envelope_id: string; amount: number }[] = Array.isArray(rawSplit)
        ? (rawSplit as { envelope_id: string; amount: number }[])
        : loan.source_envelope_id
          ? [{ envelope_id: loan.source_envelope_id, amount: Number(loan.original_amount) }]
          : []
      const idx = split.findIndex(e => e.envelope_id === input.debit_envelope_id)
      if (idx >= 0) split[idx] = { ...split[idx], amount: split[idx].amount + input.amount }
      else split.push({ envelope_id: input.debit_envelope_id, amount: input.amount })
      updates.source_envelope_id = null
      updates.envelope_split = split
    }

    const { error } = await admin
      .from('self_loans')
      .update(updates)
      .eq('id', input.loan_id)
    if (error) return { error: error.message }
    revalidatePath('/liquidez')
  }

  return { error: null, newLoanId }
}

// Prevents the drift that motivated this: an AI-parsed or ambiguous entry
// landing on a generic catch-all category_code (PASSIVE_INCOME,
// MISC_INCOME) even though this same vendor already has an established,
// more specific category (e.g. TRANSCOMER → INVESTMENT_RETURN). Runs on
// every 'ingreso' insert — the one place ALL entry paths (manual form, AI
// quick-entry) funnel through — so no future entry path needs its own copy
// of this check to stay safe.
async function resolveIngresoCategoryCode(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  vendor: string | null,
  categoryCode: string | null,
): Promise<string | null> {
  if (!categoryCode || !GENERIC_PASSIVE_CATEGORIES.has(categoryCode)) return categoryCode
  if (!vendor || /^na$/i.test(vendor.trim())) return categoryCode

  const { data } = await admin
    .from('transactions')
    .select('category_code, amount')
    .eq('user_id', userId)
    .eq('is_passive_income', true)
    .ilike('vendor', vendor.trim())
    .not('category_code', 'in', `(${[...GENERIC_PASSIVE_CATEGORIES].join(',')})`)

  const votes: Record<string, number> = {}
  for (const row of data ?? []) {
    if (!row.category_code) continue
    votes[row.category_code] = (votes[row.category_code] ?? 0) + Number(row.amount ?? 0)
  }
  const dominant = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]
  return dominant ? dominant[0] : categoryCode
}

export async function createTransaction(input: CreateTransactionInput) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()

  if (input.type === 'gasto') {
    const isUSD = input.currency_code === 'USD'
    const txId = crypto.randomUUID()
    const { error } = await admin.from('transactions').insert({
      id: txId,
      user_id: user.id,
      date: input.date,
      amount: input.amount,
      amount_usd: isUSD ? input.amount_usd ?? null : null,
      exchange_rate_used: isUSD ? input.exchange_rate_used ?? null : null,
      currency_code: input.currency_code ?? 'CRC',
      vendor: input.vendor.trim() || null,
      concept: input.concept.trim() || null,
      expense_group: input.expense_group,
      category_code: input.category_code ?? null,
      investment_bucket_id: input.investment_bucket_id ?? null,
      account_id: input.account_id ?? null,
      suggested_envelope_id: input.suggested_envelope_id ?? null,
      statement_label: input.statement_label?.trim() || null,
      movement_type: 'expense',
      is_passive_income: false,
      is_settlement: input.is_settlement ?? false,
      is_survival_expense: input.is_survival_expense ?? false,
      loan_id: input.mortgage_loan_id ?? null,
      source: 'manual',
      notes: input.notes?.trim() || null,
    })
    if (error) return { error: error.message }
    let createdLoanId: string | undefined
    if (input.debit_envelope_id || input.loan_id || input.new_loan_description) {
      const sideRes = await applySideEffects(admin, user.id, { ...input, source_tx_id: txId })
      if (sideRes.error) return { error: sideRes.error }
      createdLoanId = sideRes.newLoanId
    }
    if (input.investment_bucket_id) {
      await syncCryptoDebitMirror({
        txId,
        bucketId: input.investment_bucket_id,
        date: input.date,
        vendor: input.vendor.trim() || null,
        amountCrc: input.amount,
        amountUsd: isUSD ? input.amount_usd ?? null : null,
        exchangeRateUsed: isUSD ? input.exchange_rate_used ?? null : null,
      })
    }
    revalidatePath('/resumen')
    revalidatePath('/flujo')
    revalidatePath('/progreso')
    revalidatePath('/inversiones')
    revalidatePath('/patrimonio')
    return { error: null, id: txId, loan_id: createdLoanId }
  }

  else if (input.type === 'ingreso') {
    const isUSD = input.currency_code === 'USD'
    const txId = crypto.randomUUID()
    const resolvedCategoryCode = input.is_passive_income
      ? await resolveIngresoCategoryCode(admin, user.id, input.vendor, input.category_code ?? null)
      : input.category_code ?? null
    const { error } = await admin.from('transactions').insert({
      id: txId,
      user_id: user.id,
      date: input.date,
      amount: input.amount,
      amount_usd: isUSD ? input.amount_usd ?? null : null,
      exchange_rate_used: isUSD ? input.exchange_rate_used ?? null : null,
      currency_code: input.currency_code ?? 'CRC',
      vendor: input.vendor.trim() || null,
      concept: input.concept.trim() || null,
      expense_group: 'na',
      category_code: resolvedCategoryCode,
      investment_bucket_id: input.investment_bucket_id ?? null,
      movement_type: input.is_valorizacion ? null : 'income',
      is_passive_income: input.is_passive_income,
      is_settlement: input.is_settlement ?? false,
      is_survival_expense: false,
      loan_id: input.mortgage_loan_id ?? null,
      source: 'manual',
      notes: input.notes?.trim() || null,
    })
    if (error) return { error: error.message }
    if (input.credit_envelope_id || input.loan_id || input.new_loan_description) {
      const sideRes = await applySideEffects(admin, user.id, { ...input, source_tx_id: txId })
      if (sideRes.error) return { error: sideRes.error }
    }
  }

  else if (input.type === 'ahorro') {
    // Transaction record: savings outflow in cash flow
    const { error: txErr } = await admin.from('transactions').insert({
      user_id: user.id,
      date: input.date,
      amount: input.amount,
      currency_code: 'CRC',
      vendor: input.vendor?.trim() || null,
      concept: input.concept?.trim() || 'Ahorro',
      expense_group: 'objetivos_financieros',
      category_code: 'SAVINGS',
      movement_type: 'expense',
      is_passive_income: false,
      is_settlement: false,
      is_survival_expense: false,
      source: 'manual',
      notes: input.notes?.trim() || null,
    })
    if (txErr) return { error: txErr.message }

    // Envelope movement: deposito to the chosen envelope
    const { error: emErr } = await admin.from('envelope_movements').insert({
      user_id: user.id,
      envelope_id: input.envelope_id,
      movement_type: 'deposito',
      amount: input.amount,
      date: input.date,
      notes: input.notes?.trim() || 'Ahorro manual',
    })
    if (emErr) return { error: emErr.message }
    revalidatePath('/liquidez')
  }

  else if (input.type === 'traslado') {
    if (input.from_envelope_id === input.to_envelope_id) {
      return { error: 'El sobre origen y destino deben ser diferentes' }
    }
    const fromBalance = await getEnvelopeBalance(admin, user.id, input.from_envelope_id)
    if (fromBalance < input.amount) {
      const fmt = (n: number) => n.toLocaleString('es-CR', { minimumFractionDigits: 2 })
      return { error: `Saldo insuficiente en sobre origen (disponible ₡${fmt(fromBalance)}, requerido ₡${fmt(input.amount)})` }
    }
    const { error: outErr } = await admin.from('envelope_movements').insert({
      user_id: user.id,
      envelope_id: input.from_envelope_id,
      movement_type: 'traslado_out',
      amount: -input.amount,
      date: input.date,
      notes: input.notes?.trim() || 'Traslado',
    })
    if (outErr) return { error: outErr.message }

    const { error: inErr } = await admin.from('envelope_movements').insert({
      user_id: user.id,
      envelope_id: input.to_envelope_id,
      movement_type: 'traslado_in',
      amount: input.amount,
      date: input.date,
      notes: input.notes?.trim() || 'Traslado',
    })
    if (inErr) return { error: inErr.message }
    revalidatePath('/liquidez')
  }

  revalidatePath('/resumen')
  revalidatePath('/flujo')
  revalidatePath('/progreso')
  revalidatePath('/inversiones')
  revalidatePath('/patrimonio')
  return { error: null }
}

export type ReceiptItemInput = {
  concept: string
  amount: number
  category_code?: string
}

// A multi-item receipt (supermarket run, pharmacy, hardware store…) becomes
// one lightweight "parent" record (movement_type: null — same convention
// already used for valorización rows: no cash-flow impact, invisible to
// every existing sum/report across the app without touching a single one
// of them) plus one real 'expense' transaction per line item, each tagged
// parent_transaction_id so the receipt can still be reconstructed later.
export async function createReceiptTransactions(input: {
  date: string
  vendor: string
  items: ReceiptItemInput[]
  notes?: string
  debit_envelope_id?: string  // retiro from this envelope for the receipt's total, same as a plain gasto
}) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const items = input.items.filter(it => it.concept.trim() && it.amount > 0)
  if (items.length === 0) return { error: 'Agregá al menos un ítem con monto' }

  const admin = createAdminClient()

  const categoryCodes = [...new Set(items.map(it => it.category_code).filter((c): c is string => !!c))]
  const groupByCode: Record<string, string> = {}
  if (categoryCodes.length > 0) {
    const { data: cats } = await admin
      .from('transaction_categories')
      .select('code, group_gasto')
      .in('code', categoryCodes)
    for (const c of cats ?? []) groupByCode[c.code] = c.group_gasto ?? 'personal'
  }

  const total = items.reduce((s, it) => s + it.amount, 0)
  const parentId = crypto.randomUUID()

  const { error: parentErr } = await admin.from('transactions').insert({
    id: parentId,
    user_id: user.id,
    date: input.date,
    amount: total,
    currency_code: 'CRC',
    vendor: input.vendor.trim() || null,
    concept: `Recibo · ${items.length} ítems`,
    expense_group: 'na',
    movement_type: null,
    is_receipt_group: true,
    is_passive_income: false,
    is_settlement: false,
    is_survival_expense: false,
    source: 'manual',
    notes: input.notes?.trim() || null,
  })
  if (parentErr) return { error: parentErr.message }

  const { error: itemsErr } = await admin.from('transactions').insert(
    items.map(it => ({
      user_id: user.id,
      date: input.date,
      amount: it.amount,
      currency_code: 'CRC',
      vendor: input.vendor.trim() || null,
      concept: it.concept.trim(),
      category_code: it.category_code || null,
      expense_group: it.category_code ? (groupByCode[it.category_code] ?? 'personal') : 'personal',
      movement_type: 'expense',
      parent_transaction_id: parentId,
      is_passive_income: false,
      is_settlement: false,
      is_survival_expense: false,
      source: 'manual',
    }))
  )
  if (itemsErr) return { error: itemsErr.message }

  if (input.debit_envelope_id) {
    const sideRes = await applySideEffects(admin, user.id, {
      date: input.date,
      amount: total,
      debit_envelope_id: input.debit_envelope_id,
      concept: `Recibo · ${items.length} ítems`,
      vendor: input.vendor,
      source_tx_id: parentId,
    })
    if (sideRes.error) return { error: sideRes.error }
  }

  revalidatePath('/resumen')
  revalidatePath('/flujo')
  revalidatePath('/progreso')
  revalidatePath('/inversiones')
  revalidatePath('/patrimonio')
  revalidatePath('/liquidez')
  return { error: null, parentId }
}

export type UpdateTransactionInput = {
  date?: string
  amount?: number
  vendor?: string | null
  concept?: string | null
  category_code?: string | null
  expense_group?: string
  notes?: string | null
  is_passive_income?: boolean
  is_settlement?: boolean
  is_survival_expense?: boolean
  investment_bucket_id?: string | null
  movement_type?: string | null
}

export type LoanLinkInput = {
  loanId: string
  payment_date: string
  payment_type: 'normal' | 'extra' | 'partial'
  amount: number
  balance_before: number
  balance_after: number
  rate_applied: number
  notes?: string
}

export type EnvelopeLinkInput = {
  envelopeId: string | null
  txDate: string
  txAmount: number
  txConcept: string | null
  txVendor: string | null
  isIncome?: boolean
}

/**
 * Updates a transaction and optionally links it to a loan + envelope in a
 * single server round-trip. Secondary operations run in parallel after the
 * transaction update succeeds.
 */
export async function updateTransactionWithLinks(
  id: string,
  input: UpdateTransactionInput,
  loanLink?: LoanLinkInput,
  envelopeLink?: EnvelopeLinkInput,
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()

  // 1. Update the transaction first
  const { error: txErr } = await admin
    .from('transactions')
    .update({ ...input, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', user.id)
  if (txErr) return { error: txErr.message }
  await resyncCryptoDebitMirror(admin, id)

  // 2. Run secondary operations in parallel
  const secondaryOps: Promise<string | null>[] = []

  if (loanLink) {
    const { loanId, ...paymentData } = loanLink
    const principal = paymentData.balance_before - paymentData.balance_after
    const interest  = Math.max(0, paymentData.amount - principal)
    secondaryOps.push(
      Promise.all([
        admin.from('loan_payments').insert({
          loan_id:        loanId,
          user_id:        user.id,
          payment_date:   paymentData.payment_date,
          payment_type:   paymentData.payment_type,
          amount:         paymentData.amount,
          principal,
          interest,
          insurance:      0,
          balance_before: paymentData.balance_before,
          balance_after:  paymentData.balance_after,
          rate_applied:   paymentData.rate_applied,
          notes:          paymentData.notes ?? null,
          transaction_id: id,
        }),
        admin.from('loans')
          .update({ current_balance: paymentData.balance_after })
          .eq('id', loanId)
          .eq('user_id', user.id),
      ]).then(([insertRes, updateRes]) =>
        insertRes.error?.message ?? updateRes.error?.message ?? null
      )
    )
  }

  if (envelopeLink) {
    const { envelopeId, txDate, txAmount, txConcept, txVendor } = envelopeLink
    secondaryOps.push(
      (async () => {
        const { error: delErr } = await admin
          .from('envelope_movements')
          .delete()
          .eq('user_id', user.id)
          .eq('source_tx_id' as never, id)
        if (delErr) return delErr.message

        if (envelopeId) {
          if (!envelopeLink.isIncome) {
            const balance = await getEnvelopeBalance(admin, user.id, envelopeId)
            const debit   = Math.abs(txAmount)
            if (balance < debit) {
              const fmt = (n: number) => n.toLocaleString('es-CR', { minimumFractionDigits: 2 })
              return `Saldo insuficiente en sobre (disponible ₡${fmt(balance)}, requerido ₡${fmt(debit)})`
            }
          }
          const { error: insErr } = await admin.from('envelope_movements').insert({
            user_id:       user.id,
            envelope_id:   envelopeId,
            movement_type: envelopeLink.isIncome ? 'deposito' : 'retiro',
            amount:        envelopeLink.isIncome ? Math.abs(txAmount) : -Math.abs(txAmount),
            date:          txDate,
            notes:         `Tx: ${txConcept || txVendor || ''}`.trim(),
            source_tx_id:  id,
          } as never)
          if (insErr) return insErr.message
        }
        return null
      })()
    )
  }

  if (secondaryOps.length > 0) {
    const results = await Promise.all(secondaryOps)
    const firstErr = results.find(r => r !== null)
    if (firstErr) return { error: firstErr }
  }

  // Skip /resumen revalidation — the client updates its local state via onSaved callback
  revalidatePath('/flujo')
  revalidatePath('/progreso')
  revalidatePath('/inversiones')
  revalidatePath('/patrimonio')
  if (envelopeLink) revalidatePath('/liquidez')
  if (loanLink) revalidatePath('/prestamos')
  return { error: null }
}

// A gasto funded by a crypto bucket (FAB's "Pagado con bucket de
// inversión") mirrors into crypto.transactions as a transfer_out. An edit
// can change the amount/date/vendor, attach a bucket that wasn't there
// before, or remove one — re-reads the row fresh (rather than trusting the
// partial `input` patch) so the mirror always matches what's actually
// stored, and clears it outright once the row stops being an expense.
async function resyncCryptoDebitMirror(admin: ReturnType<typeof createAdminClient>, txId: string) {
  const { data: tx } = await admin
    .from('transactions')
    .select('date, amount, vendor, movement_type, investment_bucket_id, amount_usd, exchange_rate_used')
    .eq('id', txId)
    .maybeSingle()
  if (!tx) return
  if (tx.movement_type !== 'expense') {
    await removeCryptoDebitMirror(txId)
    return
  }
  await syncCryptoDebitMirror({
    txId,
    bucketId: tx.investment_bucket_id ?? null,
    date: tx.date!,
    vendor: tx.vendor,
    amountCrc: Number(tx.amount),
    amountUsd: tx.amount_usd != null ? Number(tx.amount_usd) : null,
    exchangeRateUsed: tx.exchange_rate_used != null ? Number(tx.exchange_rate_used) : null,
  })
}

export async function updateTransaction(id: string, input: UpdateTransactionInput) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin
    .from('transactions')
    .update({ ...input, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  await resyncCryptoDebitMirror(admin, id)

  revalidatePath('/resumen')
  revalidatePath('/flujo')
  revalidatePath('/progreso')
  revalidatePath('/inversiones')
  revalidatePath('/patrimonio')
  return { error: null }
}

export async function deleteTransaction(id: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()

  // A gasto/ingreso entered with a debit_envelope_id/credit_envelope_id side
  // effect spawns a linked envelope_movements row (source_tx_id = this tx) —
  // deleting only the transaction left that retiro/depósito behind forever,
  // so the sobre's balance stayed off by the amount even though the
  // transaction itself was gone from every list.
  const { error: envErr } = await admin
    .from('envelope_movements')
    .delete()
    .eq('user_id', user.id)
    .eq('source_tx_id', id)
  if (envErr) return { error: envErr.message }

  // Same reasoning: a gasto funded by a crypto bucket spawns a mirror
  // transfer_out in crypto.transactions (syncCryptoDebitMirror) — deleting
  // only the FireOracle side would leave that outflow behind forever.
  await removeCryptoDebitMirror(id)

  const { error } = await admin
    .from('transactions')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }

  // Skip /resumen revalidation — the client removes the tx via onTxDeleted callback
  revalidatePath('/flujo')
  revalidatePath('/progreso')
  revalidatePath('/inversiones')
  revalidatePath('/patrimonio')
  revalidatePath('/liquidez')
  return { error: null }
}

// ── Envelope linkage for transactions ────────────────────────────────────────

export async function getLeafEnvelopes(): Promise<{ id: string; name: string; custodio: string | null }[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const admin = createAdminClient()
  const { data } = await admin
    .from('savings_envelopes')
    .select('id, name, custodio, parent_envelope_id')
    .eq('user_id', user.id)
    .eq('is_active', true)
    .order('sort_order')

  if (!data) return []
  const parentIds = new Set(data.filter(e => e.parent_envelope_id !== null).map(e => e.parent_envelope_id as string))
  return data
    .filter(e => !parentIds.has(e.id))
    .map(e => ({ id: e.id, name: e.name, custodio: (e as { custodio?: string | null }).custodio ?? null }))
}

// Combines what used to be two separate server actions (getAllEnvelopes +
// getTransactionEnvelopeLink) into one round trip.
// Opening the edit panel used to fire both as separate server actions — each
// one re-authenticates independently (supabase.auth.getUser() is a real
// network call, not a local cookie read), so the "Sobre" field paid for two
// full request/response cycles back-to-back instead of one. On a slow
// connection that's the difference between a blink and "tarda muchísimo".
export async function getEnvelopeEditData(txId: string): Promise<{
  envelopes: { id: string; name: string; custodio: string | null; displayName: string }[]
  currentEnvelopeId: string | null
}> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { envelopes: [], currentEnvelopeId: null }

  const admin = createAdminClient()
  const [{ data: envRows }, { data: link }] = await Promise.all([
    admin
      .from('savings_envelopes')
      .select('id, name, custodio, parent_envelope_id')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('sort_order'),
    admin
      .from('envelope_movements')
      .select('envelope_id')
      .eq('user_id', user.id)
      .eq('source_tx_id' as never, txId)
      .maybeSingle(),
  ])

  const data = envRows ?? []
  const nameById = new Map(data.map(e => [e.id, e.name as string]))
  const envelopes = data.map(e => {
    const parentName = e.parent_envelope_id ? (nameById.get(e.parent_envelope_id) ?? null) : null
    return {
      id: e.id,
      name: e.name,
      custodio: (e as { custodio?: string | null }).custodio ?? null,
      displayName: parentName ? `${parentName} › ${e.name}` : e.name,
    }
  })

  return { envelopes, currentEnvelopeId: (link as { envelope_id?: string } | null)?.envelope_id ?? null }
}

export async function updateTransactionEnvelopeLink(
  txId: string,
  envelopeId: string | null,
  txDate: string,
  txAmount: number,
  txConcept: string | null,
  txVendor: string | null,
  // Optional suffix tagging how this movement was created (e.g. "pago
  // inteligente") — otherwise indistinguishable from any other "Tx: X"
  // retiro once it lands in a sobre's history, which made a misdirected
  // smart-pay batch impossible to find back by anything but the amount.
  tag?: string,
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()

  // If the movement about to be replaced/removed was tagged as a self-loan
  // draw (paid "via autopréstamo" in /tarjetas), reverse that loan's
  // bookkeeping first — otherwise deleting it here would silently shrink
  // the money owed without anyone touching the loan.
  const { data: oldMovement } = await admin
    .from('envelope_movements')
    .select('self_loan_id, envelope_id, amount')
    .eq('user_id', user.id)
    .eq('source_tx_id' as never, txId)
    .maybeSingle()
  if (oldMovement?.self_loan_id) {
    const revRes = await reverseLoanDraw(admin, oldMovement.self_loan_id, oldMovement.envelope_id, Math.abs(Number(oldMovement.amount)))
    if (revRes.error) return { error: revRes.error }
  }

  const { error: delErr } = await admin
    .from('envelope_movements')
    .delete()
    .eq('user_id', user.id)
    .eq('source_tx_id' as never, txId)

  if (delErr) return { error: delErr.message }

  if (envelopeId) {
    const balance = await getEnvelopeBalance(admin, user.id, envelopeId)
    const debit   = Math.abs(txAmount)
    if (balance < debit) {
      const fmt = (n: number) => n.toLocaleString('es-CR', { minimumFractionDigits: 2 })
      return { error: `Saldo insuficiente en sobre (disponible ₡${fmt(balance)}, requerido ₡${fmt(debit)})` }
    }
    const { error: insErr } = await admin.from('envelope_movements').insert({
      user_id:       user.id,
      envelope_id:   envelopeId,
      movement_type: 'retiro',
      amount:        -Math.abs(txAmount),
      date:          txDate,
      notes:         `Tx: ${txConcept || txVendor || ''}`.trim() + (tag ? ` · ${tag}` : ''),
      source_tx_id:  txId,
    } as never)
    if (insErr) return { error: insErr.message }
  }

  // A charge paid from a sobre is "pagado"; the same charge's aguinaldo
  // bitácora entry (if any) should flip to executed/pagado right along
  // with it, and back to planned if the pay is undone — so the two
  // statuses never drift apart for the user to reconcile by hand.
  const { data: aguItem } = await admin
    .from('aguinaldo_allocation_items')
    .select('id, allocation_id')
    .eq('user_id', user.id)
    .eq('linked_transaction_id', txId)
    .maybeSingle()
  if (aguItem) {
    await toggleAguinaldoAllocationItemExecuted(aguItem.id, aguItem.allocation_id, !!envelopeId)
  }

  revalidatePath('/liquidez')
  revalidatePath('/resumen')
  revalidatePath('/tarjetas')
  return { error: null }
}
