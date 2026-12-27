'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'
import { estimateHomeImprovementCost } from './homeImprovements'
import { computeEnvelopeBalances, rollupBalance } from '@/lib/envelopeBalances'

export type RatingToken = { token: string; rater_name: string; created_at: string }
export type RatingRow = { item_id: string; rater_name: string; urgency: number; impact: number }

// ---- Owner-side (authenticated) — managing links ----

export async function createRatingToken(raterName: string): Promise<{ token: string | null; error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { token: null, error: 'No autenticado' }
  if (!raterName.trim()) return { token: null, error: 'Poné un nombre' }

  const admin = createAdminClient()
  const { data, error } = await admin.from('home_improvement_rating_tokens')
    .insert({ user_id: user.id, rater_name: raterName.trim() } as never)
    .select('token')
    .single()
  if (error) return { token: null, error: error.message }

  revalidatePath('/presupuesto')
  return { token: (data as { token: string }).token, error: null }
}

export async function listRatingTokens(): Promise<RatingToken[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const admin = createAdminClient()
  const { data } = await admin.from('home_improvement_rating_tokens')
    .select('token, rater_name, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
  return (data ?? []) as RatingToken[]
}

export async function deleteRatingToken(token: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_rating_tokens').delete().eq('token', token).eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

// ---- Public (no login) — the token itself is the credential, so every
// query below resolves the owner from the token first and scopes to it.
// Reached from /calificar/[token], which never sits behind the (dashboard)
// auth wrapper. ----

export type RatingFormItem = {
  id: string
  title: string
  notes: string | null
  estimated_amount: number | null
  currency_code: 'CRC' | 'USD'
  envelope_id: string | null
  myRating: { urgency: number; impact: number } | null
}

export type RatingFormEnvelope = { id: string; name: string; balance: number }

export async function getRatingFormData(
  token: string,
): Promise<{ raterName: string; items: RatingFormItem[]; envelopes: RatingFormEnvelope[] } | null> {
  const admin = createAdminClient()
  const { data: tokenRow } = await admin.from('home_improvement_rating_tokens')
    .select('user_id, rater_name')
    .eq('token', token)
    .maybeSingle()
  if (!tokenRow) return null

  const [{ data: itemRows }, { data: ratingRows }, { data: envelopeRows }, { data: movementRows }] = await Promise.all([
    admin.from('home_improvement_items')
      .select('id, title, notes, estimated_amount, currency_code, status, envelope_id')
      .eq('user_id', tokenRow.user_id)
      .neq('status', 'hecho')
      .order('created_at'),
    admin.from('home_improvement_ratings')
      .select('item_id, urgency, impact')
      .eq('rater_name', tokenRow.rater_name),
    admin.from('savings_envelopes')
      .select('id, name, parent_envelope_id, is_active')
      .eq('user_id', tokenRow.user_id),
    admin.from('envelope_movements')
      .select('envelope_id, amount, movement_type')
      .eq('user_id', tokenRow.user_id),
  ])

  const ratingByItem = new Map((ratingRows ?? []).map(r => [r.item_id, { urgency: r.urgency, impact: r.impact }]))
  const items: RatingFormItem[] = (itemRows ?? []).map(i => ({
    id: i.id,
    title: i.title,
    notes: i.notes,
    estimated_amount: i.estimated_amount,
    currency_code: i.currency_code as 'CRC' | 'USD',
    envelope_id: i.envelope_id,
    myRating: ratingByItem.get(i.id) ?? null,
  }))

  // Same canonical rollup used on /presupuesto — only computed for the
  // envelope ids this rater's items actually reference, so "presupuesto
  // actual por rubro" matches what the account owner sees in the app.
  const { ownBalance, countableIds } = computeEnvelopeBalances(envelopeRows ?? [], movementRows ?? [])
  const childrenByParent: Record<string, { id: string; parent_envelope_id: string | null }[]> = {}
  for (const e of envelopeRows ?? []) {
    if (!e.parent_envelope_id) continue
    ;(childrenByParent[e.parent_envelope_id] ??= []).push(e)
  }
  const envelopeNameById = new Map((envelopeRows ?? []).map(e => [e.id, e.name]))
  const envelopeIdsInUse = [...new Set(items.map(i => i.envelope_id).filter((id): id is string => !!id))]
  const envelopes: RatingFormEnvelope[] = envelopeIdsInUse.map(id => ({
    id,
    name: envelopeNameById.get(id) ?? 'Sobre',
    balance: rollupBalance(id, childrenByParent, ownBalance, countableIds),
  }))

  return { raterName: tokenRow.rater_name, items, envelopes }
}

// Lets whoever has the link add something missing from the backlog
// straight from the rating page — same auto-estimate behavior as the
// authenticated add form, so it doesn't show up with a blank cost either.
export async function addRatingFormItem(token: string, title: string, notes: string | null): Promise<{ error: string | null }> {
  if (!title.trim()) return { error: 'Poné un título' }

  const admin = createAdminClient()
  const { data: tokenRow } = await admin.from('home_improvement_rating_tokens')
    .select('user_id')
    .eq('token', token)
    .maybeSingle()
  if (!tokenRow) return { error: 'Este link ya no es válido' }

  const guess = await estimateHomeImprovementCost(title, notes)

  const { error } = await admin.from('home_improvement_items').insert({
    user_id: tokenRow.user_id,
    title: title.trim(),
    notes: notes?.trim() || null,
    estimated_amount: guess.amount,
    currency_code: 'CRC',
  } as never)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

// Lets a rater add detail to an EXISTING item (not just brand-new ones via
// addRatingFormItem) so the AI cost guess can improve — same ownership
// check as submitRatings: only items this token's account actually owns.
export async function updateRatingFormItemNotes(token: string, itemId: string, notes: string | null): Promise<{ error: string | null }> {
  const admin = createAdminClient()
  const { data: tokenRow } = await admin.from('home_improvement_rating_tokens')
    .select('user_id')
    .eq('token', token)
    .maybeSingle()
  if (!tokenRow) return { error: 'Este link ya no es válido' }

  const { data: row } = await admin.from('home_improvement_items')
    .select('title').eq('id', itemId).eq('user_id', tokenRow.user_id).maybeSingle()
  if (!row) return { error: 'Ítem no encontrado' }

  const guess = await estimateHomeImprovementCost(row.title, notes)
  const patch: Record<string, unknown> = { notes: notes?.trim() || null }
  if (guess.amount != null) patch.estimated_amount = guess.amount

  const { error } = await admin.from('home_improvement_items').update(patch as never).eq('id', itemId).eq('user_id', tokenRow.user_id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

export async function submitRatings(
  token: string,
  ratings: { item_id: string; urgency: number; impact: number }[],
): Promise<{ error: string | null }> {
  const admin = createAdminClient()
  const { data: tokenRow } = await admin.from('home_improvement_rating_tokens')
    .select('user_id, rater_name')
    .eq('token', token)
    .maybeSingle()
  if (!tokenRow) return { error: 'Este link ya no es válido' }

  // Never trust item_id from the client as-is — only items actually owned by
  // this token's account can receive a vote through it.
  const { data: ownedItems } = await admin.from('home_improvement_items')
    .select('id')
    .eq('user_id', tokenRow.user_id)
  const ownedIds = new Set((ownedItems ?? []).map(i => i.id))
  const safeRatings = ratings.filter(r =>
    ownedIds.has(r.item_id) && r.urgency >= 1 && r.urgency <= 5 && r.impact >= 1 && r.impact <= 5
  )
  if (safeRatings.length === 0) return { error: null }

  const { error } = await admin.from('home_improvement_ratings')
    .upsert(
      safeRatings.map(r => ({
        item_id: r.item_id,
        rater_name: tokenRow.rater_name,
        urgency: r.urgency,
        impact: r.impact,
        updated_at: new Date().toISOString(),
      })) as never,
      { onConflict: 'item_id,rater_name' },
    )
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}
