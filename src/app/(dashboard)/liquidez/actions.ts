'use server'

import { createClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'

export type MovType = 'deposito' | 'retiro' | 'interes' | 'traslado_in' | 'traslado_out'

export type EnvelopeMovement = {
  id: string
  date: string
  amount: number
  movement_type: MovType
  notes: string | null
  created_at: string | null
}

export async function addMovement(
  envelopeId: string,
  data: { date: string; amount: number; type: MovType; notes?: string },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const isDebit = ['retiro', 'traslado_out'].includes(data.type)
  const signed  = isDebit ? -Math.abs(data.amount) : Math.abs(data.amount)

  if (isDebit) {
    const { data: rows, error: sumErr } = await supabase
      .from('envelope_movements')
      .select('amount')
      .eq('user_id', user.id)
      .eq('envelope_id', envelopeId)

    if (sumErr) return { error: sumErr.message }
    // Rounded to the whole colón — same as what the client displays
    // (fmtCRC) and what the user actually types. Rounding to cents instead
    // left a gap: a sobre showing "disponible ₡19,009" (real ₡19,008.6)
    // rejected typing that exact displayed figure as "insuficiente".
    const current = Math.round((rows ?? []).reduce((s, r) => s + Number(r.amount), 0))
    if (current < data.amount) {
      return { error: `Saldo insuficiente — el sobre tiene ₡${current.toLocaleString('es-CR')} y el retiro es ₡${Math.round(data.amount).toLocaleString('es-CR')}` }
    }
  }

  const { error } = await supabase.from('envelope_movements').insert({
    user_id: user.id,
    envelope_id: envelopeId,
    date: data.date,
    amount: signed,
    movement_type: data.type,
    notes: data.notes || null,
  })

  if (error) return { error: error.message }
  revalidatePath('/liquidez')
  return { ok: true }
}

export async function transferBetweenEnvelopes(
  fromId: string,
  toId: string,
  data: { date: string; amount: number; notes?: string },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const { data: rows, error: sumErr } = await supabase
    .from('envelope_movements')
    .select('amount')
    .eq('user_id', user.id)
    .eq('envelope_id', fromId)

  if (sumErr) return { error: sumErr.message }
  // Rounded to the whole colón — see addMovement's isDebit check above for why.
  const current = Math.round((rows ?? []).reduce((s, r) => s + Number(r.amount), 0))
  if (current < data.amount) {
    return { error: `Saldo insuficiente — el sobre origen tiene ₡${current.toLocaleString('es-CR')}` }
  }

  // Each side's own name goes on the OTHER side's row, so a sobre's own
  // movement history says where a traslado actually went/came from instead
  // of just the free-text label the user typed (if any).
  const { data: envs } = await supabase
    .from('savings_envelopes')
    .select('id, name')
    .eq('user_id', user.id)
    .in('id', [fromId, toId])
  const fromName = envs?.find(e => e.id === fromId)?.name ?? 'otro sobre'
  const toName   = envs?.find(e => e.id === toId)?.name ?? 'otro sobre'

  const { error: outErr } = await supabase.from('envelope_movements').insert({
    user_id: user.id,
    envelope_id: fromId,
    date: data.date,
    amount: -Math.abs(data.amount),
    movement_type: 'traslado_out',
    notes: data.notes ? `${data.notes} (→ ${toName})` : `→ ${toName}`,
  })
  if (outErr) return { error: outErr.message }

  const { error: inErr } = await supabase.from('envelope_movements').insert({
    user_id: user.id,
    envelope_id: toId,
    date: data.date,
    amount: Math.abs(data.amount),
    movement_type: 'traslado_in',
    notes: data.notes ? `${data.notes} (← ${fromName})` : `← ${fromName}`,
  })
  if (inErr) return { error: inErr.message }

  revalidatePath('/liquidez')
  return { ok: true }
}

export async function consolidateEnvelopes(
  toId: string,
  sources: { envelopeId: string; amount: number }[],
  data: { date: string; notes?: string },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const valid = sources.filter(s => s.amount > 0 && s.envelopeId !== toId)
  if (valid.length === 0) return { error: 'Seleccioná al menos un sobre origen con un monto' }

  const ids = [...new Set([toId, ...valid.map(s => s.envelopeId)])]
  const { data: rows, error: sumErr } = await supabase
    .from('envelope_movements')
    .select('envelope_id, amount')
    .eq('user_id', user.id)
    .in('envelope_id', ids)
  if (sumErr) return { error: sumErr.message }

  const balances = new Map<string, number>()
  for (const r of rows ?? []) {
    balances.set(r.envelope_id, (balances.get(r.envelope_id) ?? 0) + Number(r.amount))
  }

  const { data: envs } = await supabase
    .from('savings_envelopes')
    .select('id, name')
    .eq('user_id', user.id)
    .in('id', ids)
  const nameOf = (id: string) => envs?.find(e => e.id === id)?.name ?? 'otro sobre'
  const toName = nameOf(toId)

  for (const s of valid) {
    // Rounded to the whole colón, same as the client's availOf (which mirrors
    // what fmtCRC displays and what the "Máx" button prefills) — comparing
    // against the raw decimal sum instead could reject an amount that matches
    // exactly what the user saw and typed (e.g. shows/types ₡6,901 but the
    // true balance is ₡6,900.6, failing a strict "current - amount < 0").
    const current = Math.round(balances.get(s.envelopeId) ?? 0)
    if (current < s.amount) {
      return { error: `"${nameOf(s.envelopeId)}" tiene ₡${current.toLocaleString('es-CR')} y el monto pedido es ₡${Math.round(s.amount).toLocaleString('es-CR')}` }
    }
  }

  // Same conservation-respecting pair of legs transferBetweenEnvelopes uses,
  // just repeated once per selected source envelope and inserted together —
  // lets several "sobre origen → un mismo destino" transfers happen in one
  // operation instead of repeating a single transfer per origin.
  const insertRows = valid.flatMap(s => {
    const amt = Math.round(s.amount * 100) / 100
    const fromName = nameOf(s.envelopeId)
    return [
      {
        user_id: user.id,
        envelope_id: s.envelopeId,
        date: data.date,
        amount: -amt,
        movement_type: 'traslado_out' as MovType,
        notes: data.notes ? `${data.notes} (→ ${toName})` : `→ ${toName} (consolidación)`,
      },
      {
        user_id: user.id,
        envelope_id: toId,
        date: data.date,
        amount: amt,
        movement_type: 'traslado_in' as MovType,
        notes: data.notes ? `${data.notes} (← ${fromName})` : `← ${fromName} (consolidación)`,
      },
    ]
  })

  const { error } = await supabase.from('envelope_movements').insert(insertRows)
  if (error) return { error: error.message }
  revalidatePath('/liquidez')
  return { ok: true }
}

export async function distributeInterest(
  allocations: { envelopeId: string; amount: number }[],
  date: string,
  custodio: string,
  sourceEnvelopeId?: string,
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const credits = allocations
    .filter(a => a.amount > 0.01)
    .map(a => ({ envelopeId: a.envelopeId, amount: Math.round(a.amount * 100) / 100 }))

  if (!credits.length) return { ok: true }

  const debitTotal = credits.reduce((s, c) => s + c.amount, 0)

  // Real source sobre (e.g. "Intereses...") holding money the bank already
  // paid in: this is now a conservation-respecting transfer, same movement
  // types transferBetweenEnvelopes uses, so the app's liquid total doesn't
  // phantom-drop or phantom-rise — it's just moving, not creating, money.
  // Without a source (no such sobre for this custodio), fall back to the
  // original behavior: credit as 'interes', nothing debited anywhere.
  if (sourceEnvelopeId) {
    const { data: rows, error: sumErr } = await supabase
      .from('envelope_movements')
      .select('amount')
      .eq('user_id', user.id)
      .eq('envelope_id', sourceEnvelopeId)
    if (sumErr) return { error: sumErr.message }
    const current = (rows ?? []).reduce((s, r) => s + Number(r.amount), 0)
    // Tolerance matches the client's rounded display/prefill (sourceAvailable):
    // the modal shows and lets the user accept a whole-colón figure, which can
    // be up to ₡1 above the true decimal balance.
    if (current - debitTotal < -1) {
      return { error: `Saldo insuficiente en el sobre de intereses — tiene ₡${Math.round(current).toLocaleString('es-CR')}` }
    }

    const { error: outErr } = await supabase.from('envelope_movements').insert({
      user_id: user.id,
      envelope_id: sourceEnvelopeId,
      date,
      amount: -debitTotal,
      movement_type: 'traslado_out',
      notes: `Distribución de interés ${custodio} hacia otros sobres`,
    })
    if (outErr) return { error: outErr.message }
  }

  const rows = credits.map(c => ({
    user_id: user.id,
    envelope_id: c.envelopeId,
    date,
    amount: c.amount,
    movement_type: (sourceEnvelopeId ? 'traslado_in' : 'interes') as MovType,
    notes: sourceEnvelopeId
      ? `Interés ${custodio} acreditado proporcionalmente (desde sobre de intereses)`
      : `Interés ${custodio} acreditado proporcionalmente`,
  }))

  const { error } = await supabase.from('envelope_movements').insert(rows)
  if (error) return { error: error.message }
  revalidatePath('/liquidez')
  return { ok: true }
}

export async function getEnvelopeMovements(envelopeId: string): Promise<{ data: EnvelopeMovement[]; error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { data: [], error: 'No autorizado' }

  const { data, error } = await supabase
    .from('envelope_movements')
    .select('id, date, amount, movement_type, notes, created_at')
    .eq('user_id', user.id)
    .eq('envelope_id', envelopeId)
    .order('date', { ascending: false })
    .order('created_at', { ascending: false })

  if (error) return { data: [], error: error.message }
  return {
    data: (data ?? []).map(m => ({
      ...m,
      amount: Number(m.amount),
      movement_type: m.movement_type as MovType,
    })),
    error: null,
  }
}

const OPPOSITE_TRASLADO: Record<string, MovType> = {
  traslado_out: 'traslado_in',
  traslado_in: 'traslado_out',
}

export async function deleteEnvelopeMovement(movementId: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const { data: movement, error: fetchErr } = await supabase
    .from('envelope_movements')
    .select('id, envelope_id, date, amount, movement_type, notes')
    .eq('id', movementId)
    .eq('user_id', user.id)
    .single()
  if (fetchErr || !movement) return { error: fetchErr?.message ?? 'Movimiento no encontrado' }

  // A traslado leg has no explicit DB link to its counterpart in the other
  // envelope, so pair it heuristically: same date, exact opposite amount,
  // same notes, opposite leg type, different envelope. Only cascade when
  // that's unambiguous — a 1-out-to-many-in split (self-loan abonos,
  // interest distribution) won't match on amount for more than one leg at
  // once, so it correctly falls back to deleting just this row.
  const opposite = OPPOSITE_TRASLADO[movement.movement_type as string]
  let pairedId: string | null = null
  if (opposite) {
    const { data: candidates } = await supabase
      .from('envelope_movements')
      .select('id, envelope_id, amount, notes')
      .eq('user_id', user.id)
      .eq('date', movement.date)
      .eq('movement_type', opposite)
      .neq('envelope_id', movement.envelope_id)
      .neq('id', movement.id)

    const matches = (candidates ?? []).filter(c =>
      Math.abs(Number(c.amount) + Number(movement.amount)) < 0.01 &&
      (c.notes ?? null) === (movement.notes ?? null)
    )
    if (matches.length === 1) pairedId = matches[0].id
  }

  const idsToDelete = pairedId ? [movement.id, pairedId] : [movement.id]
  const { error } = await supabase
    .from('envelope_movements')
    .delete()
    .in('id', idsToDelete)
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/liquidez')
  return { error: null }
}

export async function updateEnvelopeMovement(
  movementId: string,
  data: { date: string; amount: number; movement_type: MovType; notes: string | null; envelope_id?: string },
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const isDebit = ['retiro', 'traslado_out'].includes(data.movement_type)
  const signed  = isDebit ? -Math.abs(data.amount) : Math.abs(data.amount)

  const { error } = await supabase
    .from('envelope_movements')
    .update({
      date: data.date, amount: signed, movement_type: data.movement_type, notes: data.notes,
      ...(data.envelope_id ? { envelope_id: data.envelope_id } : {}),
    })
    .eq('id', movementId)
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/liquidez')
  return { error: null }
}
