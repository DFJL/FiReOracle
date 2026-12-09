// Single source of truth for "what's my real monthly lifestyle burn" — this
// outlier-cleaning logic used to be duplicated (and drifting) between
// /progreso (Runway, FIRE number) and the dashboard's runway alert banner.
// A single large one-off purchase (a car, an appliance) could otherwise
// inflate a raw 12-month average by 25%+ even though nothing recurring
// actually changed.

import { isLoanPayment } from '@/app/(dashboard)/resumen/categoryUtils'

export type LifestyleTx = {
  date: string | null
  amount: number | null
  movement_type: string | null
  expense_group: string | null
  category_code: string | null
  concept: string | null
  vendor?: string | null
  is_survival_expense?: boolean | null
}

export type CategoryRow = {
  code: string
  parent_code?: string | null
}

export function isValuation(concept: string | null): boolean {
  return /p[eé]rdida\s*valor|aumento\s*valor/i.test(concept ?? '')
}

// Extra/discretionary loan principal paydowns build equity like any other
// investment — unlike the regular monthly installment (interest + scheduled
// principal), which stays a pure obligation for Runway purposes.
// LOAN_EXTRA_PAYMENT (transaction_categories, group_gasto=objetivos_financieros)
// is the real signal going forward. Concept-text match stays as a fallback
// for rows still carrying the generic LOAN_PAYMENT code (pre-migration
// history not yet recategorized, or an entry path that hasn't picked the
// dedicated category) — never the other way around.
export function isExtraLoanPrincipalPayment(concept: string | null, categoryCode: string | null): boolean {
  if (categoryCode === 'LOAN_EXTRA_PAYMENT') return true
  if (!categoryCode || !/LOAN|PRESTAM/i.test(categoryCode)) return false
  return /extraordinari|abono\s*extra|pago\s*extra\b/i.test(concept ?? '')
}

export function buildRootCodeMap(categories: CategoryRow[]): (code: string) => string {
  const catChildMap = new Map<string, string>()
  for (const cat of categories) {
    if (cat.parent_code) catChildMap.set(cat.code, cat.parent_code)
  }
  return (code: string) => catChildMap.get(code) ?? code
}

// FOOD_SUPER (supermercado) and FOOD_OUT (comida fuera) share a DB parent
// ('FOOD') purely for the category picker's UI grouping — they're a
// necesario/personal split in disguise, not two flavors of the same
// spending. Pooling them for OUTLIER FENCING specifically is wrong: FOOD_OUT
// is many small restaurant receipts, FOOD_SUPER is fewer larger grocery
// runs, so mixing them drags the IQR fence down and flags a completely
// normal supermarket trip as an outlier. Any caller fencing outliers by
// category root should use this instead of the plain buildRootCodeMap —
// first fixed for /progreso's Lifestyle Inflation section, re-derive this
// again at your peril (Wrapped's "dónde cambió tu consumo" hit the exact
// same bug by not reusing it).
const OUTLIER_FENCE_LEAF_CODES = new Set(['FOOD_SUPER', 'FOOD_OUT'])
export function buildOutlierRootCodeMap(categories: CategoryRow[]): (code: string) => string {
  const rootOf = buildRootCodeMap(categories)
  return (code: string) => OUTLIER_FENCE_LEAF_CODES.has(code) ? code : rootOf(code)
}

export function isLifestyleTx(tx: LifestyleTx, getRootCode: (code: string) => string): boolean {
  if (tx.movement_type !== 'expense' && tx.movement_type !== 'cash_withdrawal') return false
  if (tx.expense_group === 'objetivos_financieros') return false
  if (isValuation(tx.concept)) return false
  // The regular monthly installment is a real obligation and belongs in
  // lifestyle burn, same as isSurvivalTx treats it — only an extraordinary/
  // discretionary paydown (equity-building, not spending) stays excluded.
  if (
    tx.category_code &&
    getRootCode(tx.category_code) === 'LOANS' &&
    isExtraLoanPrincipalPayment(tx.concept, tx.category_code)
  ) return false
  return true
}

// Mirrors the user's own is_survival_expense tags rather than the lifestyle
// definition above — the regular loan installment stays IN (it's a real
// obligation you can't skip), while an extraordinary/discretionary paydown
// stays OUT (already counted as savings, not a bare-minimum survival cost).
export function isSurvivalTx(tx: LifestyleTx): boolean {
  if (tx.movement_type !== 'expense' && tx.movement_type !== 'cash_withdrawal') return false
  if (!tx.is_survival_expense) return false
  if (isExtraLoanPrincipalPayment(tx.concept, tx.category_code)) return false
  if (tx.expense_group === 'objetivos_financieros' && !isLoanPayment(tx.vendor ?? null, tx.concept, tx.category_code)) return false
  return true
}

// Exported for callers that need to fence a *different* series (e.g. monthly
// category totals rather than individual transactions) with the same rule
// used by the tx-level pass below.
//
// A root/category with fewer than 4 non-zero values doesn't have enough of
// its own history to fit a reliable IQR. This used to fall back to a GLOBAL
// reference (the P95 across everyday spending — groceries, fuel, dining),
// which is far below what a normal transaction in a naturally sparse/lumpy
// category costs (a flight, an insurance premium, a one-off repair) — so
// EVERY value in that category got flagged and the whole category read as
// zero. Verified against real data: 2025 had exactly 2 flight purchases
// (₡601k, ₡316k) under Viajes, both above the ~₡139k global P95, both
// excluded, "Viajes" zeroed for a year that had real travel spending.
//
// Instead, a sparse series only has its single largest value excluded —
// enough to keep one freak expense from skewing an average burn rate
// (the reason this function exists), without erasing a real sparse
// category's entire signal. With 0 or 1 values there's nothing to compare
// against, so nothing is excluded.
export function outlierFence(values: number[]): number {
  const nonZero = values.filter(v => v > 0)
  if (nonZero.length < 4) {
    if (nonZero.length <= 1) return Infinity
    const sorted = [...nonZero].sort((a, b) => a - b)
    return sorted[sorted.length - 2]
  }
  const s  = [...nonZero].sort((a, b) => a - b)
  const q1 = s[Math.floor(s.length * 0.25)]
  const q3 = s[Math.floor(s.length * 0.75)]
  // 4×Q3 floor avoids over-flagging dense categories (food, fuel) where Q3 is low
  return Math.max(q3 + 1.5 * (q3 - q1), q3 * 4)
}

// Removes single-transaction outliers per root category (IQR fence with a
// 4×Q3 floor; a sparse root only loses its single largest value — see
// outlierFence) so one big purchase can't skew a monthly average. Pass in
// as much history as you reasonably can — the fence is more reliable with
// more data per category. Shared by cleanLifestyleOutliers and
// cleanSurvivalOutliers below so both "which spending counts" definitions
// get identical outlier treatment — otherwise one series could be skewed
// by a one-off purchase the other already excludes.
function cleanOutliers<T extends LifestyleTx>(
  txs: T[],
  getRootCode: (code: string) => string,
  matches: (tx: T) => boolean,
): { cleaned: T[]; excludedByRoot: Record<string, number> } {
  const matchingTxs = txs.filter(matches)

  const rootAmounts: Record<string, number[]> = {}
  for (const tx of matchingTxs) {
    const root = getRootCode(tx.category_code ?? '__na__')
    ;(rootAmounts[root] ??= []).push(Number(tx.amount ?? 0))
  }
  const rootFences = Object.fromEntries(
    Object.entries(rootAmounts).map(([root, amounts]) => [root, outlierFence(amounts)])
  )

  const excludedByRoot: Record<string, number> = {}
  const cleaned = matchingTxs.filter(tx => {
    const root      = getRootCode(tx.category_code ?? '__na__')
    const amount    = Number(tx.amount ?? 0)
    const isOutlier = amount > (rootFences[root] ?? Infinity)
    if (isOutlier) excludedByRoot[root] = (excludedByRoot[root] ?? 0) + 1
    return !isOutlier
  })

  return { cleaned, excludedByRoot }
}

export function cleanLifestyleOutliers<T extends LifestyleTx>(
  txs: T[],
  getRootCode: (code: string) => string,
): { cleaned: T[]; excludedByRoot: Record<string, number> } {
  return cleanOutliers(txs, getRootCode, tx => isLifestyleTx(tx, getRootCode))
}

export function cleanSurvivalOutliers<T extends LifestyleTx>(
  txs: T[],
  getRootCode: (code: string) => string,
): { cleaned: T[]; excludedByRoot: Record<string, number> } {
  return cleanOutliers(txs, getRootCode, tx => isSurvivalTx(tx))
}

export function avgMonthlyInWindow<T extends LifestyleTx>(
  cleaned: T[],
  windowStartStr: string,
  windowEndStr: string,
): number {
  return cleaned
    .filter(tx => tx.date && tx.date >= windowStartStr && tx.date < windowEndStr)
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0) / 12
}
