// Live detector for "is this lifestyle category getting better or worse
// lately" — the proactive version of what /progreso's Lifestyle Inflation
// section already shows (12m vs. prior-12m, by expense group), and what
// dailyFacts.ts surfaces as a single random fact per day with no memory.
// This instead watches a short list of specific discretionary categories at
// a finer grain, keeps a persisted "this is currently trending" record per
// category, and feeds AlertsServer so it shows up without having to go look.
//
// Deliberately NOT reusing cleanLifestyleOutliers from lifestyleExpenses.ts:
// that fences outliers by ROOT category pooled across the whole lifestyle
// basket, which is the wrong grain here — each of these codes is watched on
// its own (ENTERTAINMENT_DINING's typical ticket size has nothing to do with
// TRAVEL's), so the shared outlierFence primitive is reused directly instead,
// one independent fence per code.
import { outlierFence } from '@/lib/lifestyleExpenses'

export const LIFESTYLE_TREND_CATEGORIES = [
  'FOOD_OUT', 'ENTERTAINMENT', 'ENTERTAINMENT_DINING', 'ENTERTAINMENT_EVENTS',
  'ENTERTAINMENT_SUBS', 'HEALTH_GYM', 'PERSONAL_CARE', 'CLOTHING', 'TRAVEL',
] as const

// Below this, a %-change is just noise from a near-zero base (e.g. going
// from ₡2,000 to ₡5,000 a month is a "+150%" that doesn't mean anything).
const BASELINE_FLOOR_CRC = 15_000
const PCT_THRESHOLD = 0.25
const CURRENT_WINDOW_DAYS = 30
const BASELINE_WINDOW_DAYS = 90

export type TrendTx = { date: string | null; amount: number | null; category_code: string | null }

export type TrendSignal = {
  category_code: string
  direction: 'up' | 'down'
  pct_change: number
  current_amount: number
  baseline_amount: number
}

// `today` is a Date, not a string, so callers can pin "now" for deterministic
// tests instead of this reading the real clock.
export function computeTrendSignals(txs: TrendTx[], today: Date): TrendSignal[] {
  const todayMs = today.getTime()
  const dayMs = 86_400_000
  const currentStart = new Date(todayMs - CURRENT_WINDOW_DAYS * dayMs).toISOString().slice(0, 10)
  const baselineStart = new Date(todayMs - (CURRENT_WINDOW_DAYS + BASELINE_WINDOW_DAYS) * dayMs).toISOString().slice(0, 10)
  const todayStr = today.toISOString().slice(0, 10)

  const signals: TrendSignal[] = []

  for (const code of LIFESTYLE_TREND_CATEGORIES) {
    const inWindow = txs.filter(t =>
      t.category_code === code && t.date && t.amount && t.amount > 0 &&
      t.date >= baselineStart && t.date < todayStr
    )
    if (inWindow.length < 3) continue // not enough history to say anything

    // One outlier fence per category over its own recent window — a single
    // big one-off (an annual gym membership, one pricey trip) shouldn't read
    // as "this category is exploding."
    const fence = outlierFence(inWindow.map(t => t.amount as number))
    const cleaned = inWindow.filter(t => (t.amount as number) <= fence)

    const currentSum = cleaned
      .filter(t => t.date! >= currentStart)
      .reduce((s, t) => s + (t.amount as number), 0)
    const baselineSum = cleaned
      .filter(t => t.date! < currentStart)
      .reduce((s, t) => s + (t.amount as number), 0)
    // Normalized to the same 30-day unit as currentSum so the two are
    // actually comparable (90 days of history vs. 30 days of "now").
    const baselineAvg = (baselineSum / BASELINE_WINDOW_DAYS) * CURRENT_WINDOW_DAYS
    if (baselineAvg < BASELINE_FLOOR_CRC) continue

    const pct = (currentSum - baselineAvg) / baselineAvg
    if (Math.abs(pct) < PCT_THRESHOLD) continue

    signals.push({
      category_code: code,
      direction: pct > 0 ? 'up' : 'down',
      pct_change: pct,
      current_amount: currentSum,
      baseline_amount: baselineAvg,
    })
  }

  return signals
}
