'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'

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
  myRating: { urgency: number; impact: number } | null
}

export async function getRatingFormData(token: string): Promise<{ raterName: string; items: RatingFormItem[] } | null> {
  const admin = createAdminClient()
  const { data: tokenRow } = await admin.from('home_improvement_rating_tokens')
    .select('user_id, rater_name')
    .eq('token', token)
    .maybeSingle()
  if (!tokenRow) return null

  const [{ data: itemRows }, { data: ratingRows }] = await Promise.all([
    admin.from('home_improvement_items')
      .select('id, title, notes, status')
      .eq('user_id', tokenRow.user_id)
      .neq('status', 'hecho')
      .order('created_at'),
    admin.from('home_improvement_ratings')
      .select('item_id, urgency, impact')
      .eq('rater_name', tokenRow.rater_name),
  ])

  const ratingByItem = new Map((ratingRows ?? []).map(r => [r.item_id, { urgency: r.urgency, impact: r.impact }]))
  const items: RatingFormItem[] = (itemRows ?? []).map(i => ({
    id: i.id,
    title: i.title,
    notes: i.notes,
    myRating: ratingByItem.get(i.id) ?? null,
  }))

  return { raterName: tokenRow.rater_name, items }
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
