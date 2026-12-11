'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'
import { classifyInvestmentStatement, type InvestmentStatementRow } from '@/lib/investmentStatementExtract'
import { normalizeVendor } from '@/lib/bucketBalance'

export type ReviewRow = InvestmentStatementRow & { matched: boolean; matchedTxId: string | null }

export type ProcessStatementResult =
  | { kind: 'not_statement' }
  | { kind: 'error'; error: string }
  | {
      kind: 'statement'
      draftId: string
      vendor: string
      periodStart: string | null
      periodEnd: string | null
      rows: ReviewRow[]
      missingCount: number
    }

function addDays(iso: string, days: number): string {
  const d = new Date(iso + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function daysBetween(a: string, b: string): number {
  const da = new Date(a + 'T00:00:00Z').getTime()
  const db = new Date(b + 'T00:00:00Z').getTime()
  return Math.round((da - db) / 86_400_000)
}

// Pegás texto o soltás un PDF/imagen en la bandeja (/movimientos) — si el
// detector reconoce un estado de cuenta de instrumento de inversión (no una
// notificación de una sola transacción), extrae todos los movimientos,
// registra/actualiza el instrumento (investment_instruments) para que quede
// reconocido la próxima vez sea cual sea el emisor, y compara cada línea
// contra lo ya registrado (mismo vendor, monto, fecha cercana) para proponer
// insertar solo lo que falta.
export async function processStatementPaste(input: {
  text?: string
  pdfBase64?: string
  imageBase64?: string
  imageMediaType?: string
}): Promise<ProcessStatementResult> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { kind: 'error', error: 'No autenticado' }

  let classified
  try {
    classified = await classifyInvestmentStatement(input)
  } catch (e) {
    return { kind: 'error', error: e instanceof Error ? e.message : String(e) }
  }
  if (classified.kind === 'not_statement') return { kind: 'not_statement' }

  const admin = createAdminClient()
  const { vendor, instrument, periodStart, periodEnd, rows } = classified.data
  const vendorNorm = normalizeVendor(vendor)

  // Resolve/register the instrument so the SAME extraction logic recognizes
  // any future instrument automatically, not just the ones we already know.
  if (instrument?.external_ref) {
    const { data: existingInstrument } = await admin
      .from('investment_instruments')
      .select('id')
      .eq('user_id', user.id)
      .ilike('external_ref', instrument.external_ref)
      .maybeSingle()

    if (!existingInstrument) {
      const { data: buckets } = await admin
        .from('user_investment_buckets')
        .select('id, vendors')
        .eq('user_id', user.id)
        .eq('is_active', true)
      const matchingBucket = (buckets ?? []).find(b =>
        (b.vendors ?? []).some(v => normalizeVendor(v) === vendorNorm)
      )

      await admin.from('investment_instruments').insert({
        user_id:              user.id,
        bucket_id:            matchingBucket?.id ?? null,
        name:                 instrument.name ?? instrument.external_ref,
        instrument_type:      instrument.instrument_type ?? 'fixed_income',
        currency_code:        instrument.currency_code,
        purchase_date:        instrument.purchase_date,
        maturity_date:        instrument.maturity_date,
        term_months:          instrument.term_months,
        annual_rate:          instrument.annual_rate,
        monthly_contribution: instrument.monthly_contribution,
        external_ref:         instrument.external_ref,
        metadata:             instrument.metadata as never,
        is_active:            true,
      })
    }
  }

  // Dedup window: the statement's own period, padded, falling back to the
  // extracted rows' date span when the period wasn't readable.
  const sortedDates = rows.map(r => r.date).filter(Boolean).sort()
  const start = periodStart ?? sortedDates[0]
  const end   = periodEnd   ?? sortedDates[sortedDates.length - 1]

  let txQuery = admin.from('transactions')
    .select('id, date, amount, vendor')
    .eq('user_id', user.id)
  if (start) txQuery = txQuery.gte('date', addDays(start, -20))
  if (end)   txQuery = txQuery.lte('date', addDays(end, 20))
  const { data: candidateTxs } = await txQuery

  const vendorTxs = (candidateTxs ?? [])
    .filter((t): t is typeof t & { date: string } => !!t.date && normalizeVendor(t.vendor ?? '') === vendorNorm)
  const claimed = new Set<string>()

  const reviewRows: ReviewRow[] = rows.map(row => {
    const candidates = vendorTxs
      .filter(t => !claimed.has(t.id) && Math.abs(Number(t.amount) - row.amount) < 1)
      .sort((a, b) => Math.abs(daysBetween(a.date, row.date)) - Math.abs(daysBetween(b.date, row.date)))
    const best = candidates.find(t => Math.abs(daysBetween(t.date, row.date)) <= 15)
    if (best) claimed.add(best.id)
    return { ...row, matched: !!best, matchedTxId: best?.id ?? null }
  })

  const missingCount = reviewRows.filter(r => !r.matched).length

  const { data: draft, error } = await admin
    .from('investment_statement_import_drafts')
    .upsert({
      user_id:     user.id,
      vendor,
      period_start: periodStart,
      period_end:   periodEnd,
      rows:         reviewRows as never,
      updated_at:   new Date().toISOString(),
    }, { onConflict: 'user_id,vendor' })
    .select('id')
    .single()

  if (error || !draft) return { kind: 'error', error: error?.message ?? 'No se pudo guardar el borrador' }

  revalidatePath('/movimientos')

  return {
    kind: 'statement',
    draftId: draft.id,
    vendor,
    periodStart,
    periodEnd,
    rows: reviewRows,
    missingCount,
  }
}

function monthYear(iso: string): string {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('es-CR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

function buildTransactionInsert(userId: string, vendor: string, row: ReviewRow) {
  const ref = row.operation_ref ? ` ${row.operation_ref}` : ''
  const my  = monthYear(row.date)

  if (row.type === 'rendimiento') {
    return {
      user_id: userId, vendor, date: row.date, amount: row.amount, currency_code: 'CRC',
      concept: `Rendimientos Fondo Inversión ${vendor}`,
      movement_type: 'income', category_code: 'INVESTMENT_RETURN', is_passive_income: true,
      notes: `Rendimientos ${vendor}${ref} ${my}`, source: 'import',
    }
  }
  if (row.type === 'aporte') {
    return {
      user_id: userId, vendor, date: row.date, amount: row.amount, currency_code: 'CRC',
      concept: `Inversión${ref} ${my}`,
      movement_type: 'expense', category_code: 'SAVINGS_INVESTMENT', is_passive_income: false,
      notes: `Inversión ${vendor}${ref} ${my}`, source: 'import',
    }
  }
  // retiro / otro — left uncategorized on purpose (same convention already
  // used elsewhere in this account for ambiguous investment movements), so
  // the user recategorizes it like any other transaction instead of getting
  // a guessed label that's wrong.
  return {
    user_id: userId, vendor, date: row.date, amount: row.amount, currency_code: 'CRC',
    concept: row.description || `Movimiento ${vendor}`,
    movement_type: row.type === 'retiro' ? 'income' : null,
    category_code: null, is_passive_income: false,
    notes: `${vendor}${ref} · ${row.description}`, source: 'import',
  }
}

export async function confirmStatementRows(
  draftId: string,
  selectedIndices: number[],
): Promise<{ error: string | null; inserted: number }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado', inserted: 0 }

  const admin = createAdminClient()
  const { data: draftRow } = await admin
    .from('investment_statement_import_drafts')
    .select('id, vendor, rows')
    .eq('id', draftId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!draftRow) return { error: 'Borrador no encontrado', inserted: 0 }

  const rows = draftRow.rows as unknown as ReviewRow[]
  const toInsert = selectedIndices
    .map(i => rows[i])
    .filter((r): r is ReviewRow => !!r && !r.matched)

  if (toInsert.length === 0) return { error: null, inserted: 0 }

  const { error: insertError } = await admin
    .from('transactions')
    .insert(toInsert.map(r => buildTransactionInsert(user.id, draftRow.vendor, r)) as never)
  if (insertError) return { error: insertError.message, inserted: 0 }

  const insertedSet = new Set(selectedIndices)
  const updatedRows = rows.map((r, i) => insertedSet.has(i) ? { ...r, matched: true } : r)
  const stillMissing = updatedRows.some(r => !r.matched)

  if (stillMissing) {
    await admin.from('investment_statement_import_drafts')
      .update({ rows: updatedRows as never, updated_at: new Date().toISOString() })
      .eq('id', draftId)
  } else {
    await admin.from('investment_statement_import_drafts').delete().eq('id', draftId)
  }

  revalidatePath('/movimientos')
  revalidatePath('/inversiones')
  return { error: null, inserted: toInsert.length }
}

export async function discardStatementDraft(draftId: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const { error } = await createAdminClient()
    .from('investment_statement_import_drafts')
    .delete()
    .eq('id', draftId)
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/movimientos')
  return { error: null }
}
