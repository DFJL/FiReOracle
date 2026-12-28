'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'
import Anthropic from '@anthropic-ai/sdk'
import { fetchExchangeRate } from '@/lib/exchange-rate'

const ESTIMATE_SYSTEM_PROMPT = `Eres un estimador de costos de remodelación/mejoras de casa y compra de equipo para un usuario en Costa Rica (moneda: colones CRC, precios de mercado costarricense actuales).
Dado el título y (si hay) la descripción de un ítem, das un estimado aproximado de cuánto costaría hacerlo o comprarlo HOY en Costa Rica, incluyendo materiales y mano de obra cuando aplique.
Responde SOLO con JSON: {"amount": <número entero en colones, sin símbolos ni comas>, "reasoning": "<una frase breve de por qué, en español>"}
Si el ítem ya menciona qué piezas/equipo se tienen y pregunta qué falta, estima solo el costo de completar lo que falta, no de todo el set.
No expliques nada más, solo el JSON.`

// Rough initial estimate so a new item isn't born with an empty cost — the
// user edits it from there, so "close enough" beats "blank". Best-effort:
// any failure (no API key, bad response, etc.) just leaves the field empty
// instead of blocking the save.
export async function estimateHomeImprovementCost(title: string, notes: string | null): Promise<{ amount: number | null; reasoning: string | null }> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey || !title.trim()) return { amount: null, reasoning: null }

  try {
    const client = new Anthropic({ apiKey })
    const msg = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 256,
      system: ESTIMATE_SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: `Título: ${title}${notes ? `\nDescripción: ${notes}` : ''}`,
      }],
    })
    const text = msg.content[0].type === 'text' ? msg.content[0].text : ''
    const jsonMatch = text.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return { amount: null, reasoning: null }
    const parsed = JSON.parse(jsonMatch[0]) as { amount?: number; reasoning?: string }
    const amount = typeof parsed.amount === 'number' && parsed.amount > 0 ? Math.round(parsed.amount) : null
    return { amount, reasoning: parsed.reasoning ?? null }
  } catch {
    return { amount: null, reasoning: null }
  }
}

export type HomeImprovementStatus = 'idea' | 'priorizado' | 'en_curso' | 'hecho'

export type HomeImprovementItem = {
  id: string
  title: string
  notes: string | null
  estimated_amount: number | null
  currency_code: 'CRC' | 'USD'
  urgency: number
  impact: number
  status: HomeImprovementStatus
  envelope_id: string | null
  created_at: string
  completed_at: string | null
  ledger_tx_id: string | null
}

export type AddHomeImprovementItemInput = {
  title: string
  notes?: string | null
  estimated_amount?: number | null
  currency_code?: 'CRC' | 'USD'
  urgency?: number
  impact?: number
  envelope_id?: string | null
}

export async function addHomeImprovementItem(input: AddHomeImprovementItemInput): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  if (!input.title.trim()) return { error: 'El título es requerido' }

  // No costo dado todavía → la app lo estima sola para que el ítem no nazca
  // vacío; sigue siendo 100% editable después, esto es solo el punto de partida.
  let estimated_amount = input.estimated_amount ?? null
  if (estimated_amount == null) {
    const guess = await estimateHomeImprovementCost(input.title, input.notes ?? null)
    estimated_amount = guess.amount
  }

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_items').insert({
    user_id: user.id,
    title: input.title.trim(),
    notes: input.notes?.trim() || null,
    estimated_amount,
    currency_code: input.currency_code ?? 'CRC',
    urgency: input.urgency ?? 3,
    impact: input.impact ?? 3,
    envelope_id: input.envelope_id || null,
  } as never)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

export type UpdateHomeImprovementItemInput = {
  id: string
  title?: string
  notes?: string | null
  estimated_amount?: number | null
  currency_code?: 'CRC' | 'USD'
  urgency?: number
  impact?: number
  envelope_id?: string | null
}

export async function updateHomeImprovementItem(input: UpdateHomeImprovementItemInput): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const patch: Record<string, unknown> = {}
  if (input.title !== undefined) {
    if (!input.title.trim()) return { error: 'El título es requerido' }
    patch.title = input.title.trim()
  }
  if (input.notes !== undefined) patch.notes = input.notes?.trim() || null
  if (input.estimated_amount !== undefined) patch.estimated_amount = input.estimated_amount
  if (input.currency_code !== undefined) patch.currency_code = input.currency_code
  if (input.urgency !== undefined) patch.urgency = input.urgency
  if (input.impact !== undefined) patch.impact = input.impact
  if (input.envelope_id !== undefined) patch.envelope_id = input.envelope_id || null

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_items').update(patch as never).eq('id', input.id).eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

// Reassigns several items to the same sobre in one shot — e.g. after
// consolidating two "mejoras casa" envelopes into one, the items still
// point at whichever sobre they were created under and need to be moved
// over by hand.
export async function updateHomeImprovementItemsEnvelope(ids: string[], envelopeId: string | null): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  if (ids.length === 0) return { error: null }

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_items')
    .update({ envelope_id: envelopeId } as never)
    .in('id', ids)
    .eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

// Dedicated from updateHomeImprovementItem: saving a longer description is
// exactly the case where the AI estimate is worth refreshing, so this does
// both in one call instead of making the caller remember to chain them. A
// failed/empty re-estimate just keeps whatever cost was already there.
export async function updateNotesAndReestimate(id: string, notes: string | null): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { data: row } = await admin.from('home_improvement_items')
    .select('title').eq('id', id).eq('user_id', user.id).maybeSingle()
  if (!row) return { error: 'Ítem no encontrado' }

  const guess = await estimateHomeImprovementCost(row.title, notes)
  const patch: Record<string, unknown> = { notes: notes?.trim() || null }
  if (guess.amount != null) patch.estimated_amount = guess.amount

  const { error } = await admin.from('home_improvement_items').update(patch as never).eq('id', id).eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

// Dedicated from updateHomeImprovementItem since moving through the kanban
// also needs to stamp/clear completed_at — a plain field edit never touches
// it. Marking an item "hecho" also drops a transaction into the ledger (plus
// a matching withdrawal from its sobre, if it has one) so the actual spend
// shows up for review instead of the envelope balance just staying inflated
// forever — left uncategorized on purpose, so it surfaces in Auditoría for
// the real amount/categoría to be confirmed. Moving it back out of "hecho"
// undoes exactly that: deletes the tx and its envelope movement again.
export async function setHomeImprovementItemStatus(id: string, status: HomeImprovementStatus): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { data: item, error: fetchErr } = await admin.from('home_improvement_items')
    .select('title, status, estimated_amount, currency_code, envelope_id, ledger_tx_id')
    .eq('id', id)
    .eq('user_id', user.id)
    .single()
  if (fetchErr || !item) return { error: fetchErr?.message ?? 'Ítem no encontrado' }

  const patch: Record<string, unknown> = { status, completed_at: status === 'hecho' ? new Date().toISOString() : null }

  if (status === 'hecho' && item.status !== 'hecho' && !item.ledger_tx_id && item.estimated_amount != null) {
    const amountCRC = item.currency_code === 'USD' ? item.estimated_amount * (await fetchExchangeRate()).sell : item.estimated_amount

    const { data: tx, error: txErr } = await admin.from('transactions').insert({
      user_id: user.id,
      date: new Date().toISOString().slice(0, 10),
      amount: Math.round(amountCRC),
      currency_code: 'CRC',
      movement_type: 'expense',
      concept: `Mejoras de casa: "${item.title}"`,
      expense_group: 'na',
      notes: 'Generado al marcar el ítem como hecho — revisar categoría y monto real.',
      is_settlement: false,
      is_survival_expense: false,
    }).select('id').single()
    if (txErr) return { error: txErr.message }

    if (item.envelope_id) {
      await admin.from('envelope_movements').insert({
        user_id: user.id,
        envelope_id: item.envelope_id,
        date: new Date().toISOString().slice(0, 10),
        source_tx_id: tx.id,
        amount: -Math.round(amountCRC),
        movement_type: 'retiro',
        notes: `"${item.title}" (mejoras de casa)`,
      } as never)
    }

    patch.ledger_tx_id = tx.id
  } else if (status !== 'hecho' && item.status === 'hecho' && item.ledger_tx_id) {
    await admin.from('envelope_movements').delete().eq('source_tx_id', item.ledger_tx_id)
    await admin.from('transactions').delete().eq('id', item.ledger_tx_id)
    patch.ledger_tx_id = null
  }

  const { error } = await admin.from('home_improvement_items')
    .update(patch as never)
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  revalidatePath('/movimientos')
  revalidatePath('/resumen')
  return { error: null }
}

export async function deleteHomeImprovementItem(id: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_items').delete().eq('id', id).eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}
