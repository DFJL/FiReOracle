'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'

export type AutoprestamoInput = {
  description: string
  amount: number
  date: string
  envelope_id: string
  notes?: string
}

export async function createAutoprestamo(data: AutoprestamoInput) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()

  const { data: acct } = await admin
    .from('financial_accounts')
    .select('id')
    .eq('user_id', user.id)
    .limit(1)
    .maybeSingle()

  if (!acct) return { error: 'No hay cuentas financieras configuradas' }

  const { data: loanRow, error: loanErr } = await admin.from('self_loans').insert({
    user_id: user.id,
    description: data.description,
    original_amount: Math.abs(data.amount),
    loan_date: data.date,
    source_account_id: acct.id,
    source_envelope_id: data.envelope_id,
    currency_code: 'CRC',
    status: 'pending',
    notes: data.notes || null,
  }).select('id').single()
  if (loanErr || !loanRow) return { error: loanErr?.message ?? 'Error al crear autopréstamo' }

  const { error: movErr } = await admin.from('envelope_movements').insert({
    user_id: user.id,
    envelope_id: data.envelope_id,
    date: data.date,
    amount: -Math.abs(data.amount),
    movement_type: 'retiro',
    notes: `Autopréstamo: ${data.description}${data.notes ? ` · ${data.notes}` : ''}`,
    self_loan_id: loanRow.id,
  })
  if (movErr) return { error: movErr.message }

  revalidatePath('/liquidez')
  return { ok: true }
}

export type SelfLoanFormData = {
  description: string
  original_amount: number
  loan_date: string
  sources: { envelope_id: string; amount: number }[]
  notes?: string
}

export async function createSelfLoan(data: SelfLoanFormData) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()

  const { data: acct } = await admin
    .from('financial_accounts')
    .select('id')
    .eq('user_id', user.id)
    .limit(1)
    .maybeSingle()

  if (!acct) return { error: 'No hay cuentas financieras configuradas' }

  const validSources = data.sources.filter(s => s.envelope_id && s.amount > 0)
  const sumFromSources = validSources.reduce((s, e) => s + e.amount, 0)
  const originalAmount = validSources.length > 0 && sumFromSources > 0
    ? sumFromSources
    : data.original_amount

  if (originalAmount <= 0) return { error: 'Monto inválido' }

  const primaryEnvelopeId = validSources.length > 0 ? validSources[0].envelope_id : null
  const envelopeSplit = validSources.length > 1 ? validSources : null

  const { data: loanRow, error } = await admin.from('self_loans').insert({
    user_id: user.id,
    description: data.description,
    original_amount: originalAmount,
    loan_date: data.loan_date,
    source_account_id: acct.id,
    source_envelope_id: primaryEnvelopeId,
    envelope_split: envelopeSplit,
    currency_code: 'CRC',
    status: 'pending',
    notes: data.notes || null,
  }).select('id').single()

  if (error || !loanRow) return { error: error?.message ?? 'Error al crear autopréstamo' }

  for (const src of validSources) {
    const { error: movErr } = await admin.from('envelope_movements').insert({
      user_id: user.id,
      envelope_id: src.envelope_id,
      date: data.loan_date,
      amount: -Math.abs(src.amount),
      movement_type: 'retiro',
      notes: `Autopréstamo: ${data.description}${data.notes ? ` · ${data.notes}` : ''}`,
      self_loan_id: loanRow.id,
    })
    if (movErr) return { error: movErr.message }
  }

  revalidatePath('/liquidez')
  return { ok: true }
}

// ── Linking a loan draw to a payment made elsewhere (e.g. a credit-card
// charge marked paid in /tarjetas) ──────────────────────────────────────────
//
// A normal autopréstamo draw is its own envelope_movements retiro (see
// createAutoprestamo/increaseSelfLoan above) — but when the draw IS the
// payment of some other transaction (a card charge), inserting a second
// withdrawal would double-debit the envelope for one real expense. These
// instead tag the ONE retiro that transactions.ts's updateTransactionEnvelopeLink
// already created (source_tx_id = that charge) with self_loan_id, so it
// serves both roles: it pays the charge AND it's the money now owed back.

// Creates a brand-new autopréstamo whose genesis draw is an EXISTING
// envelope_movements row rather than one this function inserts — used when
// paying a charge "via nuevo autopréstamo" instead of straight from a sobre.
export async function createLoanForMovement(
  movementId: string,
  data: { description: string; amount: number; date: string; envelope_id: string; linked_transaction_id?: string; notes?: string },
): Promise<{ error: string | null; loanId?: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { data: acct } = await admin
    .from('financial_accounts')
    .select('id')
    .eq('user_id', user.id)
    .limit(1)
    .maybeSingle()
  if (!acct) return { error: 'No hay cuentas financieras configuradas' }

  const { data: loanRow, error: loanErr } = await admin.from('self_loans').insert({
    user_id: user.id,
    description: data.description,
    original_amount: Math.abs(data.amount),
    loan_date: data.date,
    source_account_id: acct.id,
    source_envelope_id: data.envelope_id,
    currency_code: 'CRC',
    status: 'pending',
    notes: data.notes || null,
    linked_transaction_id: data.linked_transaction_id ?? null,
  } as never).select('id').single()
  if (loanErr || !loanRow) return { error: loanErr?.message ?? 'Error al crear autopréstamo' }

  const { error: tagErr } = await admin.from('envelope_movements')
    .update({ self_loan_id: loanRow.id } as never)
    .eq('id', movementId)
    .eq('user_id', user.id)
  if (tagErr) return { error: tagErr.message }

  revalidatePath('/liquidez')
  return { error: null, loanId: loanRow.id }
}

// Folds an EXISTING movement into an already-open autopréstamo — same merge
// logic as increaseSelfLoan's envelope_id branch, but skips inserting a
// second withdrawal since the caller's movement already debited the sobre.
export async function attachMovementToLoan(
  movementId: string,
  loanId: string,
  envelopeId: string,
  amount: number,
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { data: loan } = await admin
    .from('self_loans')
    .select('id, source_envelope_id, envelope_split, original_amount, amount_repaid, status, linked_transaction_id')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .single()
  if (!loan) return { error: 'Préstamo no encontrado' }
  if (loan.status === 'paid') return { error: 'Este préstamo ya está saldado' }

  const rawSplit = loan.envelope_split
  const split: { envelope_id: string; amount: number }[] | null = Array.isArray(rawSplit)
    ? (rawSplit as { envelope_id: string; amount: number }[])
    : null
  const mergedSplit: { envelope_id: string; amount: number }[] = split && split.length > 0
    ? [...split]
    : loan.source_envelope_id
      ? [{ envelope_id: loan.source_envelope_id, amount: Number(loan.original_amount) }]
      : []
  const idx = mergedSplit.findIndex(e => e.envelope_id === envelopeId)
  if (idx >= 0) mergedSplit[idx] = { ...mergedSplit[idx], amount: mergedSplit[idx].amount + amount }
  else mergedSplit.push({ envelope_id: envelopeId, amount })

  const newOriginal = Number(loan.original_amount) + amount
  const newStatus = Number(loan.amount_repaid) === 0 ? 'pending' : Number(loan.amount_repaid) >= newOriginal ? 'paid' : 'partial'

  const { error } = await admin.from('self_loans').update({
    original_amount: newOriginal,
    source_envelope_id: null,
    envelope_split: mergedSplit,
    status: newStatus,
  } as never).eq('id', loanId)
  if (error) return { error: error.message }

  const { error: tagErr } = await admin.from('envelope_movements')
    .update({ self_loan_id: loanId } as never)
    .eq('id', movementId)
    .eq('user_id', user.id)
  if (tagErr) return { error: tagErr.message }

  revalidatePath('/liquidez')
  return { error: null }
}

// Mirror image of attachMovementToLoan/createLoanForMovement's bookkeeping —
// called by transactions.ts's updateTransactionEnvelopeLink right before it
// deletes/replaces a charge's envelope_movements row, when that row turns out
// to carry a self_loan_id. Without this, unpaying or re-paying a charge that
// was financed via autopréstamo would silently delete the retiro and leave
// the loan's original_amount/envelope_split pointing at money that was never
// actually reversed — an inflated balance nobody asked to forgive.
export async function reverseLoanDraw(
  admin: ReturnType<typeof createAdminClient>,
  loanId: string,
  envelopeId: string,
  amount: number,
): Promise<{ error: string | null }> {
  const { data: loan } = await admin
    .from('self_loans')
    .select('source_envelope_id, envelope_split, original_amount, amount_repaid')
    .eq('id', loanId)
    .maybeSingle()
  if (!loan) return { error: null } // loan already gone — nothing left to reverse

  const rawSplit = loan.envelope_split
  const split: { envelope_id: string; amount: number }[] | null = Array.isArray(rawSplit)
    ? (rawSplit as { envelope_id: string; amount: number }[])
    : null

  let newSplit: { envelope_id: string; amount: number }[] | null = null
  let newSourceEnvelopeId: string | null = loan.source_envelope_id
  if (split && split.length > 0) {
    newSplit = split
      .map(e => e.envelope_id === envelopeId ? { ...e, amount: e.amount - amount } : e)
      .filter(e => e.amount > 0.5)
    if (newSplit.length === 1) { newSourceEnvelopeId = newSplit[0].envelope_id; newSplit = null }
    else if (newSplit.length === 0) { newSourceEnvelopeId = null }
  } else if (loan.source_envelope_id === envelopeId) {
    newSourceEnvelopeId = null
  }

  const newOriginal = Math.max(0, Number(loan.original_amount) - amount)
  const newStatus = Number(loan.amount_repaid) === 0 ? 'pending' : Number(loan.amount_repaid) >= newOriginal ? 'paid' : 'partial'

  const { error } = await admin.from('self_loans').update({
    original_amount: newOriginal,
    source_envelope_id: newSplit ? null : newSourceEnvelopeId,
    envelope_split: newSplit,
    status: newStatus,
  } as never).eq('id', loanId)
  return { error: error?.message ?? null }
}

export type SelfLoanOption = { id: string; description: string; balance: number }

// For pickers elsewhere (e.g. /tarjetas' "sumar a autopréstamo existente") —
// just the open loans with their outstanding balance, nothing status='paid'.
export async function getActiveSelfLoanOptions(): Promise<SelfLoanOption[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const admin = createAdminClient()
  const { data } = await admin
    .from('self_loans')
    .select('id, description, original_amount, amount_repaid')
    .eq('user_id', user.id)
    .neq('status', 'paid')
    .order('loan_date', { ascending: false })

  return (data ?? []).map(l => ({
    id: l.id,
    description: l.description,
    balance: Number(l.original_amount) - Number(l.amount_repaid),
  }))
}

export type SelfLoanPayment = {
  id: string
  amount: number
  payment_date: string
  notes: string | null
  from_envelope_id: string | null
}

export async function getSelfLoanHistory(loanId: string): Promise<SelfLoanPayment[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const admin = createAdminClient()
  const { data: loan } = await admin
    .from('self_loans')
    .select('id')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!loan) return []

  const { data } = await admin
    .from('self_loan_payments')
    .select('id, amount, payment_date, notes, from_envelope_id')
    .eq('self_loan_id', loanId)
    .order('payment_date', { ascending: false })

  return (data ?? []).map(p => ({
    id: p.id,
    amount: Number(p.amount),
    payment_date: p.payment_date,
    notes: (p as { notes?: string | null }).notes ?? null,
    from_envelope_id: (p as { from_envelope_id?: string | null }).from_envelope_id ?? null,
  }))
}

export type SelfLoanMovement = {
  id: string
  kind: 'abono' | 'aumento'
  amount: number
  date: string
  notes: string | null
  from_envelope_id: string | null
  envelope_id: string | null   // aumento only: which envelope was debited for the draw
  editable: boolean            // aumento only: false for the original loan draw (handled by deleteSelfLoan/updateLoanSources instead)
}

// The only draw whose envelope_movements notes start with exactly this —
// createAutoprestamo/createSelfLoan's genesis withdrawal. Every later draw
// — via increaseSelfLoan ("Autopréstamo (aumento)...") or a transaction
// linked to the loan ("Tx: concepto...") — starts differently, so this is
// a reliable way to tell "the original loan" apart from "a later draw"
// without caring which of those two paths created it.
const GENESIS_DRAW_PREFIX = 'Autopréstamo: '
function isLaterDraw(notes: string | null): boolean {
  return !!notes && !notes.startsWith(GENESIS_DRAW_PREFIX)
}

// Unified timeline for display — getSelfLoanHistory only ever covered abonos
// (self_loan_payments), so increaseSelfLoan's draws (recorded straight to
// envelope_movements, tagged self_loan_id, never written to
// self_loan_payments) were invisible in the loan's history entirely.
export async function getSelfLoanMovements(loanId: string): Promise<SelfLoanMovement[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const admin = createAdminClient()
  const { data: loan } = await admin
    .from('self_loans')
    .select('id')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!loan) return []

  const [{ data: payments }, { data: increases }] = await Promise.all([
    admin.from('self_loan_payments')
      .select('id, amount, payment_date, notes, from_envelope_id')
      .eq('self_loan_id', loanId),
    // Increases carry self_loan_id directly on the envelope_movements row;
    // abonos instead reference self_loan_payment_id, so this never doubles
    // up with the query above.
    admin.from('envelope_movements')
      .select('id, amount, date, notes, envelope_id')
      .eq('self_loan_id', loanId)
      .eq('user_id', user.id),
  ])

  const abonos: SelfLoanMovement[] = (payments ?? []).map(p => ({
    id: p.id,
    kind: 'abono' as const,
    amount: Number(p.amount),
    date: p.payment_date,
    notes: (p as { notes?: string | null }).notes ?? null,
    from_envelope_id: (p as { from_envelope_id?: string | null }).from_envelope_id ?? null,
    envelope_id: null,
    editable: true,
  }))

  const aumentos: SelfLoanMovement[] = (increases ?? []).map(m => ({
    id: m.id,
    kind: 'aumento' as const,
    amount: Math.abs(Number(m.amount)),
    date: m.date ?? '',
    notes: m.notes,
    from_envelope_id: null,
    envelope_id: (m as { envelope_id?: string | null }).envelope_id ?? null,
    editable: isLaterDraw(m.notes),
  }))

  return [...abonos, ...aumentos].sort((a, b) => b.date.localeCompare(a.date))
}

async function applyPaymentMovements(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  loanId: string,
  paymentId: string,
  payment: { amount: number; date: string; notes?: string; from_envelope_id?: string },
) {
  const { data: loan } = await admin
    .from('self_loans')
    .select('source_envelope_id, envelope_split')
    .eq('id', loanId)
    .single()
  if (!loan) return { error: 'Préstamo no encontrado' }

  const notes = `Abono autopréstamo${payment.notes ? ` · ${payment.notes}` : ''}`
  const split = loan.envelope_split as { envelope_id: string; amount: number }[] | null

  if (split && split.length > 0) {
    const totalOriginalSplit = split.reduce((s, e) => s + e.amount, 0)
    if (totalOriginalSplit > 0) {
      let credited = 0
      for (let i = 0; i < split.length; i++) {
        const entry = split[i]
        const isLast = i === split.length - 1
        const portion = isLast
          ? payment.amount - credited
          : Math.round((entry.amount / totalOriginalSplit) * payment.amount)
        credited += portion
        if (portion === 0) continue
        const { error } = await admin.from('envelope_movements').insert({
          user_id: userId, envelope_id: entry.envelope_id,
          date: payment.date, amount: Math.abs(portion),
          movement_type: 'traslado_in', notes,
          self_loan_payment_id: paymentId,
        })
        if (error) return { error: error.message }
      }
    }
  } else if (loan.source_envelope_id) {
    const { error } = await admin.from('envelope_movements').insert({
      user_id: userId, envelope_id: loan.source_envelope_id,
      date: payment.date, amount: Math.abs(payment.amount),
      movement_type: 'traslado_in', notes,
      self_loan_payment_id: paymentId,
    })
    if (error) return { error: error.message }
  }

  if (payment.from_envelope_id) {
    const { error } = await admin.from('envelope_movements').insert({
      user_id: userId, envelope_id: payment.from_envelope_id,
      date: payment.date, amount: -Math.abs(payment.amount),
      movement_type: 'traslado_out', notes,
      self_loan_payment_id: paymentId,
    })
    if (error) return { error: error.message }
  }

  return { error: null }
}

async function recalcLoan(
  admin: ReturnType<typeof createAdminClient>,
  loanId: string,
) {
  const { data: payments } = await admin
    .from('self_loan_payments')
    .select('amount')
    .eq('self_loan_id', loanId)

  const totalRepaid = (payments ?? []).reduce((s, p) => s + Number(p.amount), 0)

  const { data: loan } = await admin
    .from('self_loans')
    .select('original_amount')
    .eq('id', loanId)
    .single()

  const newStatus = totalRepaid === 0 ? 'pending'
    : totalRepaid >= Number(loan?.original_amount ?? 0) ? 'paid'
    : 'partial'

  await admin.from('self_loans')
    .update({ amount_repaid: totalRepaid, status: newStatus })
    .eq('id', loanId)
}

export async function recordSelfLoanPayment(
  loanId: string,
  payment: { amount: number; date: string; notes?: string; from_envelope_id?: string },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()

  const { data: loan, error: loanErr } = await admin
    .from('self_loans')
    .select('id, original_amount, amount_repaid, status')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .single()

  if (loanErr || !loan) return { error: 'Préstamo no encontrado' }
  if (loan.status === 'paid') return { error: 'Este préstamo ya está saldado' }

  const newRepaid = Number(loan.amount_repaid) + payment.amount
  const newBalance = Math.max(0, Number(loan.original_amount) - newRepaid)
  const newStatus = newBalance === 0 ? 'paid' : newRepaid > 0 ? 'partial' : 'pending'

  const { data: payRow, error: payErr } = await admin.from('self_loan_payments').insert({
    self_loan_id: loanId,
    amount: payment.amount,
    payment_date: payment.date,
    notes: payment.notes || null,
    from_envelope_id: payment.from_envelope_id || null,
  }).select('id').single()
  if (payErr || !payRow) return { error: payErr?.message ?? 'Error al insertar pago' }

  const { error: updErr } = await admin
    .from('self_loans')
    .update({ amount_repaid: newRepaid, status: newStatus })
    .eq('id', loanId)
  if (updErr) return { error: updErr.message }

  const movErr = await applyPaymentMovements(admin, user.id, loanId, payRow.id, payment)
  if (movErr.error) return { error: movErr.error }

  revalidatePath('/liquidez')
  return { ok: true }
}

export async function updateSelfLoanPayment(
  paymentId: string,
  loanId: string,
  data: { amount: number; date: string; notes?: string; from_envelope_id?: string },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()

  // Verify ownership
  const { data: loan } = await admin
    .from('self_loans')
    .select('id')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!loan) return { error: 'No autorizado' }

  // Delete old envelope movements linked to this payment (self_loan_payment_id is stored on movements)
  // Fall back to date+notes match for old payments that pre-date the migration
  const { data: linkedMovs } = await admin
    .from('envelope_movements')
    .select('id')
    .eq('user_id', user.id)
    .eq('self_loan_payment_id' as never, paymentId)

  if (linkedMovs && linkedMovs.length > 0) {
    await admin.from('envelope_movements')
      .delete()
      .in('id', linkedMovs.map(m => m.id))
  }

  // Update the payment record
  const { error: updErr } = await admin.from('self_loan_payments')
    .update({
      amount: data.amount,
      payment_date: data.date,
      notes: data.notes || null,
      from_envelope_id: data.from_envelope_id || null,
    })
    .eq('id', paymentId)
  if (updErr) return { error: updErr.message }

  // Re-create movements with new values
  const movErr = await applyPaymentMovements(admin, user.id, loanId, paymentId, data)
  if (movErr.error) return { error: movErr.error }

  // Recalc loan totals from all payments
  await recalcLoan(admin, loanId)

  revalidatePath('/liquidez')
  return { ok: true }
}

export async function deleteSelfLoanPayment(paymentId: string, loanId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()

  const { data: loan } = await admin
    .from('self_loans')
    .select('id')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!loan) return { error: 'No autorizado' }

  // Delete linked envelope movements
  const { data: linkedMovs } = await admin
    .from('envelope_movements')
    .select('id')
    .eq('user_id', user.id)
    .eq('self_loan_payment_id' as never, paymentId)

  if (linkedMovs && linkedMovs.length > 0) {
    await admin.from('envelope_movements')
      .delete()
      .in('id', linkedMovs.map(m => m.id))
  }

  const { error } = await admin.from('self_loan_payments')
    .delete()
    .eq('id', paymentId)
  if (error) return { error: error.message }

  await recalcLoan(admin, loanId)

  revalidatePath('/liquidez')
  return { ok: true }
}

export async function deleteSelfLoan(loanId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()

  const { data: loan } = await admin
    .from('self_loans')
    .select('id, description, loan_date, source_envelope_id, envelope_split')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!loan) return { error: 'No autorizado' }

  // Delete payments and their linked envelope movements
  const { data: payments } = await admin
    .from('self_loan_payments')
    .select('id')
    .eq('self_loan_id', loanId)

  if (payments && payments.length > 0) {
    const paymentIds = payments.map(p => p.id)
    await admin.from('envelope_movements').delete().in('self_loan_payment_id' as never, paymentIds)
    await admin.from('self_loan_payments').delete().in('id', paymentIds)
  }

  // Delete the original withdrawal movement(s) — linked by self_loan_id when present
  await admin.from('envelope_movements').delete().eq('self_loan_id', loanId)

  // Fallback for loans created before self_loan_id existed: match by envelope + date + note prefix
  const split = loan.envelope_split as { envelope_id: string; amount: number }[] | null
  const envelopeIds = split && split.length > 0
    ? split.map(s => s.envelope_id)
    : loan.source_envelope_id ? [loan.source_envelope_id] : []

  if (envelopeIds.length > 0) {
    await admin.from('envelope_movements')
      .delete()
      .in('envelope_id', envelopeIds)
      .eq('date', loan.loan_date)
      .eq('movement_type', 'retiro')
      .is('self_loan_id', null)
      .like('notes', `Autopréstamo: ${loan.description}%`)
  }

  const { error } = await admin.from('self_loans').delete().eq('id', loanId)
  if (error) return { error: error.message }

  revalidatePath('/liquidez')
  return { ok: true }
}

// Draws more against an existing autopréstamo — like a credit line — instead
// of only ever being able to pay it down. By default withdraws the extra
// amount from the same envelope(s) that funded the original loan, split in
// the same proportion. Pass `envelope_id` to draw this specific increase from
// one envelope instead — including one that wasn't a source before — merging
// it into envelope_split so its contribution is tracked for repayment credit
// (the bug this fixed: a second draw made as a plain transaction from a new
// envelope never touched envelope_split, so that envelope was never repaid).
// Deliberately mirrors only envelope_movements (no `transactions` row) — same
// as the original creation — so a temporary/reimbursable loan stays invisible
// to spending analytics no matter how many draws it gets.
export async function increaseSelfLoan(
  loanId: string,
  data: { amount: number; date: string; notes?: string; envelope_id?: string },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  if (!data.amount || data.amount <= 0) return { error: 'Monto inválido' }

  const admin = createAdminClient()

  const { data: loan, error: loanErr } = await admin
    .from('self_loans')
    .select('id, source_envelope_id, envelope_split, original_amount, amount_repaid')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .single()
  if (loanErr || !loan) return { error: 'Préstamo no encontrado' }

  const notes = `Autopréstamo (aumento)${data.notes ? `: ${data.notes}` : ''}`
  const rawSplit = loan.envelope_split
  const split: { envelope_id: string; amount: number }[] | null = Array.isArray(rawSplit)
    ? (rawSplit as { envelope_id: string; amount: number }[])
    : rawSplit && typeof rawSplit === 'object'
      ? Object.entries(rawSplit as Record<string, number>).map(([envelope_id, amount]) => ({ envelope_id, amount: Number(amount) }))
      : null

  if (data.envelope_id) {
    const { error: movErr } = await admin.from('envelope_movements').insert({
      user_id: user.id, envelope_id: data.envelope_id, date: data.date,
      amount: -Math.abs(data.amount), movement_type: 'retiro', notes, self_loan_id: loanId,
    })
    if (movErr) return { error: movErr.message }

    // Normalize whatever sources the loan already had into a split array,
    // then fold this draw in — incrementing if envelope_id is already a
    // source, appending a new entry if it's not.
    const mergedSplit: { envelope_id: string; amount: number }[] = split && split.length > 0
      ? [...split]
      : loan.source_envelope_id
        ? [{ envelope_id: loan.source_envelope_id, amount: Number(loan.original_amount) }]
        : []
    const idx = mergedSplit.findIndex(e => e.envelope_id === data.envelope_id)
    if (idx >= 0) mergedSplit[idx] = { ...mergedSplit[idx], amount: mergedSplit[idx].amount + data.amount }
    else mergedSplit.push({ envelope_id: data.envelope_id, amount: data.amount })

    const { error } = await admin.from('self_loans').update({
      original_amount: Number(loan.original_amount) + data.amount,
      source_envelope_id: null,
      envelope_split: mergedSplit,
    }).eq('id', loanId)
    if (error) return { error: error.message }
  } else if (split && split.length > 0) {
    const totalSplit = split.reduce((s, e) => s + Number(e.amount), 0)
    if (totalSplit <= 0) return { error: 'Fuentes del préstamo inválidas' }
    let drawn = 0
    const newSplit = []
    for (let i = 0; i < split.length; i++) {
      const entry = split[i]
      const isLast = i === split.length - 1
      const portion = isLast ? data.amount - drawn : Math.round((Number(entry.amount) / totalSplit) * data.amount)
      drawn += portion
      if (portion !== 0) {
        const { error } = await admin.from('envelope_movements').insert({
          user_id: user.id, envelope_id: entry.envelope_id, date: data.date,
          amount: -Math.abs(portion), movement_type: 'retiro', notes, self_loan_id: loanId,
        })
        if (error) return { error: error.message }
      }
      newSplit.push({ envelope_id: entry.envelope_id, amount: Number(entry.amount) + portion })
    }
    const { error } = await admin.from('self_loans').update({
      original_amount: Number(loan.original_amount) + data.amount,
      envelope_split: newSplit,
    }).eq('id', loanId)
    if (error) return { error: error.message }
  } else if (loan.source_envelope_id) {
    const { error: movErr } = await admin.from('envelope_movements').insert({
      user_id: user.id, envelope_id: loan.source_envelope_id, date: data.date,
      amount: -Math.abs(data.amount), movement_type: 'retiro', notes, self_loan_id: loanId,
    })
    if (movErr) return { error: movErr.message }
    const { error } = await admin.from('self_loans').update({
      original_amount: Number(loan.original_amount) + data.amount,
    }).eq('id', loanId)
    if (error) return { error: error.message }
  } else {
    return { error: 'Este préstamo no tiene sobre de origen — editá las fuentes primero' }
  }

  // Repaid amount didn't change, but the balance owed just grew — a loan
  // that was 'paid' or 'partial' needs to fall back to reflect the new gap.
  const newOriginal = Number(loan.original_amount) + data.amount
  const newStatus = Number(loan.amount_repaid) === 0 ? 'pending' : Number(loan.amount_repaid) >= newOriginal ? 'paid' : 'partial'
  await admin.from('self_loans').update({ status: newStatus }).eq('id', loanId)

  revalidatePath('/liquidez')
  return { ok: true }
}

// Edits a single aumento (draw) already recorded via increaseSelfLoan. Only
// handles loans drawn from one envelope (source_envelope_id, no
// envelope_split) — a split increase posts one envelope_movements row per
// source envelope with no batch id tying them together, so editing one row
// in isolation would desync envelope_split's running totals. Refuses rather
// than risk corrupting that split instead of silently doing it wrong.
export async function updateSelfLoanIncrease(
  movementId: string,
  loanId: string,
  data: { amount: number; date: string; notes?: string; envelope_id: string },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }
  if (!data.amount || data.amount <= 0) return { error: 'Monto inválido' }
  if (!data.envelope_id) return { error: 'Falta el sobre de origen' }

  const admin = createAdminClient()

  const { data: loan } = await admin
    .from('self_loans')
    .select('id, original_amount, amount_repaid, envelope_split')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .single()
  if (!loan) return { error: 'No autorizado' }
  if (loan.envelope_split) return { error: 'Este préstamo tiene varias fuentes — no se puede editar un aumento individual todavía' }

  const { data: mov } = await admin
    .from('envelope_movements')
    .select('id, amount, notes')
    .eq('id', movementId)
    .eq('self_loan_id', loanId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!mov) return { error: 'Movimiento no encontrado' }
  if (!isLaterDraw(mov.notes)) return { error: 'Solo se pueden editar aumentos, no el préstamo inicial' }

  const oldAmount = Math.abs(Number(mov.amount))
  const notes = `Autopréstamo (aumento)${data.notes ? `: ${data.notes}` : ''}`

  const { error: movErr } = await admin.from('envelope_movements')
    .update({ envelope_id: data.envelope_id, date: data.date, amount: -Math.abs(data.amount), notes })
    .eq('id', movementId)
  if (movErr) return { error: movErr.message }

  const newOriginal = Number(loan.original_amount) - oldAmount + data.amount
  const newStatus = Number(loan.amount_repaid) === 0 ? 'pending' : Number(loan.amount_repaid) >= newOriginal ? 'paid' : 'partial'

  const { error: loanErr } = await admin.from('self_loans')
    .update({ original_amount: newOriginal, status: newStatus })
    .eq('id', loanId)
  if (loanErr) return { error: loanErr.message }

  revalidatePath('/liquidez')
  return { ok: true }
}

export async function deleteSelfLoanIncrease(movementId: string, loanId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()

  const { data: loan } = await admin
    .from('self_loans')
    .select('id, original_amount, amount_repaid, envelope_split')
    .eq('id', loanId)
    .eq('user_id', user.id)
    .single()
  if (!loan) return { error: 'No autorizado' }
  if (loan.envelope_split) return { error: 'Este préstamo tiene varias fuentes — no se puede eliminar un aumento individual todavía' }

  const { data: mov } = await admin
    .from('envelope_movements')
    .select('id, amount, notes')
    .eq('id', movementId)
    .eq('self_loan_id', loanId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!mov) return { error: 'Movimiento no encontrado' }
  if (!isLaterDraw(mov.notes)) return { error: 'Solo se pueden eliminar aumentos, no el préstamo inicial' }

  const oldAmount = Math.abs(Number(mov.amount))

  const { error: delErr } = await admin.from('envelope_movements').delete().eq('id', movementId)
  if (delErr) return { error: delErr.message }

  const newOriginal = Math.max(0, Number(loan.original_amount) - oldAmount)
  const newStatus = Number(loan.amount_repaid) === 0 ? 'pending' : Number(loan.amount_repaid) >= newOriginal ? 'paid' : 'partial'

  const { error: loanErr } = await admin.from('self_loans')
    .update({ original_amount: newOriginal, status: newStatus })
    .eq('id', loanId)
  if (loanErr) return { error: loanErr.message }

  revalidatePath('/liquidez')
  return { ok: true }
}

export async function updateLoanSources(
  loanId: string,
  sources: { envelope_id: string; amount: number }[],
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()

  const validSources = sources.filter(s => s.envelope_id && s.amount > 0)

  const { error } = await admin
    .from('self_loans')
    .update({
      source_envelope_id: validSources[0]?.envelope_id ?? null,
      envelope_split: validSources.length > 1 ? validSources : null,
    })
    .eq('id', loanId)
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/liquidez')
  return { ok: true }
}
