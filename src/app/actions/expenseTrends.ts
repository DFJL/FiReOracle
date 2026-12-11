'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'
import { computeTrendSignals, LIFESTYLE_TREND_CATEGORIES, type TrendSignal } from '@/lib/expenseTrends'

export type TrendInsight = {
  id: string
  category_code: string
  direction: 'up' | 'down'
  pct_change: number
  current_amount: number
  baseline_amount: number
  detected_at: string
  last_seen_at: string
  resolved_at: string | null
  dismissed_at: string | null
}

// Called from AlertsServer on every render — no cron. Recomputes the signal
// set fresh and reconciles it against whatever's currently open:
//   - a signal with no open row yet            → open one (detected_at = now)
//   - a signal whose open row changed direction → close the old one, open a new one
//   - a signal matching its open row            → just refresh the numbers, keep detected_at
//   - an open row with no matching signal anymore → resolved_at = now (closed, not deleted)
// Returns the open (resolved_at is null), non-dismissed rows for the caller
// to turn into alerts — recomputing here means AlertsServer never needs a
// separate read before it can show today's state.
export async function syncExpenseTrendInsights(userId: string): Promise<TrendInsight[]> {
  const admin = createAdminClient()

  const sinceDays = 130 // 30 current + 90 baseline + a few days of slack
  const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString().slice(0, 10)

  const { data: txs } = await admin
    .from('transactions')
    .select('date, amount, category_code')
    .eq('user_id', userId)
    .in('movement_type', ['expense', 'cash_withdrawal'])
    .in('category_code', LIFESTYLE_TREND_CATEGORIES as unknown as string[])
    .gte('date', since)

  const signals = computeTrendSignals((txs ?? []).map(t => ({ ...t, amount: Number(t.amount ?? 0) })), new Date())
  const signalByCode = new Map<string, TrendSignal>(signals.map(s => [s.category_code, s]))

  const { data: openRows } = await admin
    .from('expense_trend_insights')
    .select('id, category_code, direction')
    .eq('user_id', userId)
    .is('resolved_at', null)

  const nowIso = new Date().toISOString()
  const toClose: string[] = []
  const toUpdate: { id: string; signal: TrendSignal }[] = []

  for (const row of openRows ?? []) {
    const signal = signalByCode.get(row.category_code)
    if (!signal) { toClose.push(row.id); continue }
    if (signal.direction !== row.direction) {
      // Flipped direction — this is a new episode, not a continuation.
      toClose.push(row.id)
    } else {
      toUpdate.push({ id: row.id, signal })
    }
  }

  // Anything not already being updated in place needs a fresh row — either
  // a genuinely new signal, or one whose open row just got closed above for
  // flipping direction.
  const updatedCodes = new Set(toUpdate.map(u => u.signal.category_code))
  const freshInserts = signals.filter(s => !updatedCodes.has(s.category_code))

  await Promise.all([
    toClose.length > 0
      ? admin.from('expense_trend_insights').update({ resolved_at: nowIso }).in('id', toClose)
      : Promise.resolve(),
    ...toUpdate.map(({ id, signal }) =>
      admin.from('expense_trend_insights').update({
        pct_change: signal.pct_change,
        current_amount: signal.current_amount,
        baseline_amount: signal.baseline_amount,
        last_seen_at: nowIso,
      }).eq('id', id)
    ),
    freshInserts.length > 0
      ? admin.from('expense_trend_insights').insert(freshInserts.map(s => ({
          user_id: userId,
          category_code: s.category_code,
          direction: s.direction,
          pct_change: s.pct_change,
          current_amount: s.current_amount,
          baseline_amount: s.baseline_amount,
          detected_at: nowIso,
          last_seen_at: nowIso,
        })))
      : Promise.resolve(),
  ])

  const { data: current } = await admin
    .from('expense_trend_insights')
    .select('id, category_code, direction, pct_change, current_amount, baseline_amount, detected_at, last_seen_at, resolved_at, dismissed_at')
    .eq('user_id', userId)
    .is('resolved_at', null)
    .is('dismissed_at', null)

  return (current ?? []) as TrendInsight[]
}

// History for /resumen — every insight ever detected, newest first, whether
// still open, resolved, or dismissed.
export async function getTrendInsightHistory(limit = 20): Promise<TrendInsight[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const { data } = await createAdminClient()
    .from('expense_trend_insights')
    .select('id, category_code, direction, pct_change, current_amount, baseline_amount, detected_at, last_seen_at, resolved_at, dismissed_at')
    .eq('user_id', user.id)
    .order('detected_at', { ascending: false })
    .limit(limit)

  return (data ?? []) as TrendInsight[]
}

export async function dismissTrendInsight(id: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const { error } = await createAdminClient()
    .from('expense_trend_insights')
    .update({ dismissed_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/progreso')
  return { error: null }
}
