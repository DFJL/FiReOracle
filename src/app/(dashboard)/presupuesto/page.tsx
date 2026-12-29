import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'
import { PresupuestoClient } from './PresupuestoClient'
import type { Envelope, TxCategory, FinancialAccount } from './PresupuestoClient'
import { AguinaldoSection } from './AguinaldoSection'
import type { AguinaldoAllocation, AguinaldoAllocationItem } from '@/app/actions/aguinaldo'
import { MejorasCasaSection } from './MejorasCasaSection'
import type { HomeImprovementItem } from '@/app/actions/homeImprovements'
import type { RatingToken } from '@/app/actions/homeImprovementRatings'
import { PresupuestoTabs } from './PresupuestoTabs'
import { getGroupLabel, displayCategory } from '../resumen/categoryUtils'
import { fetchExchangeRate } from '@/lib/exchange-rate'
import { computeEnvelopeBalances, rollupBalance } from '@/lib/envelopeBalances'

export default async function PresupuestoPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string; ay?: string; gy?: string }>
}) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { m, ay, gy } = await searchParams
  const now = new Date()
  const [yearStr, monthStr] = (m ?? '').split('-')
  const year  = parseInt(yearStr)  || now.getFullYear()
  const month = parseInt(monthStr) || (now.getMonth() + 1)
  // "Vista anual" (rubro × mes) has its own year, independent of the month
  // being browsed in Mensual above — defaults to that month's year, but is
  // freely switchable (e.g. keep reviewing 2025/2026 after 2027 starts).
  const gridYear = parseInt(gy ?? '') || year

  const admin  = createAdminClient()
  const tcRate = (await fetchExchangeRate()).sell

  // Previous 3 complete months for historical averages
  const prevMonths: [number, number][] = []
  for (let i = 1; i <= 3; i++) {
    const d = new Date(year, month - 1 - i, 1)
    prevMonths.push([d.getFullYear(), d.getMonth() + 1])
  }
  // Last 12 months INCLUDING the viewed month — for the Gasto/Ahorro/
  // Inversión/Ingreso trend chart (oldest first). A superset of prevMonths
  // above, so the same histRows/envelope-deposit fetches below can serve
  // both this and the existing 3-month budget average without a second
  // round-trip.
  const TREND_MONTHS_COUNT = 12
  const trendMonths: [number, number][] = []
  for (let i = TREND_MONTHS_COUNT - 1; i >= 0; i--) {
    const d = new Date(year, (month - 1) - i, 1)
    trendMonths.push([d.getFullYear(), d.getMonth() + 1])
  }
  const trendYears     = [...new Set(trendMonths.map(([y]) => y))]
  const trendMonthN    = [...new Set(trendMonths.map(([, mn]) => mn))]
  const trendStartDate = `${trendMonths[0][0]}-${String(trendMonths[0][1]).padStart(2, '0')}-01`

  // Last day of the viewed month (for temporal budget filtering)
  const lastDayOfMonth = new Date(year, month, 0).toISOString().slice(0, 10)

  // Aguinaldo (CR 13th-month bonus): legal base is gross ordinary + extraordinary
  // salary earned Dec 1 (prev year) through Nov 30 — independent of which month
  // is being browsed above, always anchored to today's real date so it doesn't
  // shift while paging through past/future budget months.
  const aguinaldoYear = parseInt(ay ?? '') || now.getFullYear()
  const hasExplicitAguinaldoYear = !!ay
  const aguinaldoPeriodStart = `${aguinaldoYear - 1}-12-01`
  const aguinaldoPeriodEnd   = `${aguinaldoYear}-11-30`

  const [
    { data: allBudgetRows },
    { data: txRows },
    { data: histRows },
    { data: incomeTxRows },
    { data: catRows },
    { data: envelopeRows },
    { data: accountRows },
    { data: monthlyDoneRows },
    { data: aguinaldoBaseTxRows },
    { data: aguinaldoPaidTxRows },
    { data: aguinaldoAllocRows },
    { data: aguinaldoGrossRows },
    { data: envelopeDepositRows },
    { data: aguinaldoYearRows },
    { data: envelopeMovementRows },
    { data: homeImprovementRows },
    { data: homeImprovementRatingRows },
    { data: homeImprovementRatingTokenRows },
    { data: allActiveBudgetVersions },
    { data: yearTxRows },
    { data: yearMonthlyDoneRows },
  ] = await Promise.all([
    admin.from('budgets')
      .select('id, category, monthly_limit, q1_amount, q2_amount, q1_done, q2_done, sort_order, budget_type, effective_from, notes, envelope_id, auto_tx_category_code, auto_tx_account_id')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .lte('effective_from', lastDayOfMonth)
      .order('sort_order')
      .order('category')
      .order('effective_from', { ascending: false }),

    // Current month expenses split by day (for Q1/Q2 actuals)
    admin.from('transactions')
      .select('category_code, amount, currency_code, amount_usd, expense_group, day')
      .eq('user_id', user.id)
      .in('movement_type', ['expense', 'cash_withdrawal'])
      .eq('year', year)
      .eq('month', month)
      .not('amount', 'is', null),

    // Last 12 months (trendMonths ⊇ the 3-month prevMonths window) —
    // serves both the 3-month budget average below and the 12-month trend.
    admin.from('transactions')
      .select('category_code, amount, currency_code, amount_usd, expense_group, year, month, day')
      .eq('user_id', user.id)
      .in('movement_type', ['expense', 'cash_withdrawal'])
      .in('year', trendYears)
      .in('month', trendMonthN)
      .not('amount', 'is', null),

    // Income over the same 12-month trend window — incomeActual below
    // filters this down to just the viewed month.
    admin.from('transactions')
      .select('amount, currency_code, amount_usd, year, month')
      .eq('user_id', user.id)
      .eq('movement_type', 'income')
      .eq('is_settlement', false)
      .in('year', trendYears)
      .in('month', trendMonthN)
      .not('amount', 'is', null),

    admin.from('transaction_categories')
      .select('code, name')
      .eq('is_active', true)
      .order('name'),

    admin.from('savings_envelopes')
      .select('id, name, parent_envelope_id, custodio, counts_as_ahorro')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('name'),

    admin.from('financial_accounts')
      .select('id, name, account_type')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('name'),

    // Per-month done state + manual actuals
    admin.from('budget_monthly_done')
      .select('category, q1_done, q2_done, q1_actual, q2_actual')
      .eq('user_id', user.id)
      .eq('year', year)
      .eq('month', month),

    // Salary + bono earned during the legal aguinaldo period — the base for
    // the estimate, independent of the browsed month/year above. `date` is
    // needed (not just the sum) so the net path can project missing
    // quincenas the same way the gross ledger does below.
    admin.from('transactions')
      .select('amount, currency_code, amount_usd, date')
      .eq('user_id', user.id)
      .eq('movement_type', 'income')
      .in('category_code', ['SALARY', 'BONO'])
      .gte('date', aguinaldoPeriodStart)
      .lte('date', aguinaldoPeriodEnd)
      .not('amount', 'is', null),

    // Already-deposited aguinaldo for this cycle, if the real payment already
    // landed in December — takes priority over the estimate once it exists.
    admin.from('transactions')
      .select('amount, currency_code, amount_usd')
      .eq('user_id', user.id)
      .eq('movement_type', 'income')
      .eq('category_code', 'AGUINALDO')
      .gte('date', `${aguinaldoYear}-12-01`)
      .lte('date', `${aguinaldoYear}-12-31`)
      .not('amount', 'is', null),

    admin.from('aguinaldo_allocations')
      .select('id, year, label, amount, real_amount, group_name, category_code, envelope_id, sort_order, currency_code')
      .eq('user_id', user.id)
      .eq('year', aguinaldoYear)
      .order('sort_order'),

    // Real gross-salary ledger (per quincena, entered manually from payslips)
    // — isolated from `transactions`, used only for this estimate. Takes
    // priority over the net-deposit approximation above whenever it has
    // entries, since net salary excludes CCSS/renta withholdings and
    // understates the legal (gross-based) aguinaldo formula.
    admin.from('aguinaldo_gross_salary')
      .select('id, pay_date, gross_amount, notes')
      .eq('user_id', user.id)
      .order('pay_date'),

    // Gross ahorro — raw deposits into counts_as_ahorro envelopes, this
    // month and the previous 3 (for the historical average below). NOT
    // netted against later withdrawals (unlike /resumen's "Ahorro" card):
    // a sobre you fund monthly and later spend down for its own purpose
    // (vacaciones, marchamo, Emma, Mariam) nets toward zero over a wide
    // window on /resumen, which is correct for "what's left unspent" but
    // hides the actual month-to-month saving habit — the thing this card
    // answers instead. See that chat thread for the full reasoning.
    admin.from('envelope_movements')
      .select('amount, envelope_id, date, notes')
      .eq('user_id', user.id)
      .eq('movement_type', 'deposito')
      .gte('date', trendStartDate)
      .lte('date', lastDayOfMonth),

    // Every year that already has aguinaldo allocations — for the year
    // switcher, so past cycles stay reachable and aren't just inferred
    // from "now".
    admin.from('aguinaldo_allocations')
      .select('year')
      .eq('user_id', user.id),

    // Every envelope movement — needed to compute current balances for
    // allocation lines linked to a sobre (so a linked sobre's real balance
    // counts as that line's "real", instead of a manually-typed figure).
    admin.from('envelope_movements')
      .select('envelope_id, amount, movement_type')
      .eq('user_id', user.id),

    admin.from('home_improvement_items')
      .select('id, title, notes, estimated_amount, currency_code, urgency, impact, status, envelope_id, created_at, completed_at, ledger_tx_id')
      .eq('user_id', user.id)
      .order('created_at'),

    admin.from('home_improvement_ratings')
      .select('item_id, rater_name, urgency, impact, home_improvement_items!inner(user_id)')
      .eq('home_improvement_items.user_id', user.id),

    admin.from('home_improvement_rating_tokens')
      .select('token, rater_name, created_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false }),

    // ── "Vista anual" (rubro × mes) — independent of the viewed month above,
    // scoped to `gridYear` (its own switchable year, not the Mensual month's
    // year). Every active version ever (no effective_from upper bound) so
    // each of the 12 months can resolve which version applied to IT
    // specifically, same rule the per-month query above already uses
    // (lte(effective_from) + take the latest).
    admin.from('budgets')
      .select('category, budget_type, q1_amount, q2_amount, effective_from, sort_order, envelope_id, auto_tx_category_code, auto_tx_account_id')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('category')
      .order('effective_from', { ascending: false }),

    admin.from('transactions')
      .select('category_code, amount, currency_code, amount_usd, expense_group, month')
      .eq('user_id', user.id)
      .in('movement_type', ['expense', 'cash_withdrawal'])
      .eq('year', gridYear)
      .not('amount', 'is', null),

    admin.from('budget_monthly_done')
      .select('category, month, q1_actual, q2_actual')
      .eq('user_id', user.id)
      .eq('year', gridYear),
  ])

  // Dedup: keep only the most recent effective row per category + budget_type
  // (rows are already sorted effective_from DESC, so first occurrence wins).
  // Keyed by category ALONE used to silently drop a whole line whenever the
  // same category name is reused across types (e.g. "Pago extra préstamo
  // casa" tracked as both an expense line and a savings line) — the loser
  // just vanished from the table and from every total, no matter what got
  // edited on it.
  // Done-state priority: monthly_done record > budget-row value (current month only) > false
  // This prevents marks from one month bleeding into other months while keeping the budget-row
  // as a safe fallback for the current month (avoids optimistic-rollback flicker).
  const isCurrentViewMonth = year === now.getFullYear() && month === now.getMonth() + 1
  const seen = new Set<string>()
  const monthlyDoneMap = new Map((monthlyDoneRows ?? []).map(d => [d.category, d]))
  const budgetRows = (allBudgetRows ?? []).filter(b => {
    const key = `${b.category}|${b.budget_type}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).map(b => {
    const md = monthlyDoneMap.get(b.category)
    const q1_done   = md ? md.q1_done   : (isCurrentViewMonth ? b.q1_done : false)
    const q2_done   = md ? md.q2_done   : (isCurrentViewMonth ? b.q2_done : false)
    const q1_actual = md?.q1_actual ?? null
    const q2_actual = md?.q2_actual ?? null
    return { ...b, q1_done, q2_done, q1_actual, q2_actual }
  })

  function toCRC(tx: { amount: number | null; currency_code: string | null; amount_usd: number | null }) {
    return tx.currency_code === 'CRC'
      ? Number(tx.amount ?? 0)
      : Number(tx.amount_usd ?? 0) * tcRate
  }

  // Actual Q1 (day 1-15) and Q2 (day 16+)
  // Indexed by BOTH group label AND raw category_code so budget rows match
  // regardless of whether they use auto_tx_category_code or a free-text name.
  const actualQ1: Record<string, number> = {}
  const actualQ2: Record<string, number> = {}
  for (const tx of txRows ?? []) {
    if (tx.expense_group === 'objetivos_financieros') continue
    const code  = tx.category_code ?? 'MISC_EXPENSE'
    const group = getGroupLabel(code)
    const crc   = toCRC(tx)
    const day   = tx.day ?? 0
    if (day <= 15) {
      actualQ1[group] = (actualQ1[group] ?? 0) + crc
      if (code !== group) actualQ1[code] = (actualQ1[code] ?? 0) + crc
    } else {
      actualQ2[group] = (actualQ2[group] ?? 0) + crc
      if (code !== group) actualQ2[code] = (actualQ2[code] ?? 0) + crc
    }
  }

  // Historical avg (last 3 months) per L1 group, split by quincena
  const histQ1PerGroupMonth: Record<string, Record<string, number>> = {}
  const histQ2PerGroupMonth: Record<string, Record<string, number>> = {}
  for (const tx of histRows ?? []) {
    const key = `${tx.year}-${tx.month}`
    if (!prevMonths.some(([py, pm]) => py === tx.year && pm === tx.month)) continue
    if (tx.expense_group === 'objetivos_financieros') continue
    const group = getGroupLabel(tx.category_code ?? 'MISC_EXPENSE')
    const crc = toCRC(tx)
    const day = tx.day ?? 0
    if (day <= 15) {
      if (!histQ1PerGroupMonth[group]) histQ1PerGroupMonth[group] = {}
      histQ1PerGroupMonth[group][key] = (histQ1PerGroupMonth[group][key] ?? 0) + crc
    } else {
      if (!histQ2PerGroupMonth[group]) histQ2PerGroupMonth[group] = {}
      histQ2PerGroupMonth[group][key] = (histQ2PerGroupMonth[group][key] ?? 0) + crc
    }
  }
  const histQ1: Record<string, number> = {}
  const histQ2: Record<string, number> = {}
  for (const [group, byMonth] of Object.entries(histQ1PerGroupMonth)) {
    const vals = Object.values(byMonth)
    if (vals.length) histQ1[group] = vals.reduce((a, b) => a + b, 0) / vals.length
  }
  for (const [group, byMonth] of Object.entries(histQ2PerGroupMonth)) {
    const vals = Object.values(byMonth)
    if (vals.length) histQ2[group] = vals.reduce((a, b) => a + b, 0) / vals.length
  }

  // Single per-quincena historical reference (avg of Q1 avg and Q2 avg)
  const history: Record<string, number> = {}
  for (const group of new Set([...Object.keys(histQ1), ...Object.keys(histQ2)])) {
    const hasQ1 = histQ1[group] !== undefined
    const hasQ2 = histQ2[group] !== undefined
    if (hasQ1 && hasQ2) history[group] = (histQ1[group] + histQ2[group]) / 2
    else if (hasQ1)     history[group] = histQ1[group]
    else                history[group] = histQ2[group]
  }

  // Actual income — incomeTxRows spans a 12-month window (left wide from
  // when the trend chart used to include it), filtered down to just the
  // viewed month for incomeActual.
  const incomeByMonth: Record<string, number> = {}
  for (const tx of incomeTxRows ?? []) {
    const ym = `${tx.year}-${String(tx.month).padStart(2, '0')}`
    incomeByMonth[ym] = (incomeByMonth[ym] ?? 0) + toCRC(tx)
  }
  const incomeActual = incomeByMonth[`${year}-${String(month).padStart(2, '0')}`] ?? 0

  // Ahorro real (bruto) — the one figure here that's genuinely
  // presupuesto-specific, not a duplicate of /resumen. Gasto and Inversión
  // used to live here too (same transactional data /resumen's funnel
  // already classifies via classifyFlowTx), recomputed with a cruder rule
  // that didn't even agree with it — e.g. loan payments counted as "Gasto"
  // here but correctly split into Cuotas/Deuda there. Removed rather than
  // kept in sync forever: /resumen (período "Este mes") is the one place
  // for gasto/inversión/margen now. Ahorro stays because /resumen only
  // shows the NET figure (deposits − withdrawals), which washes a sobre
  // you fund monthly and later spend down for its own purpose (vacaciones,
  // marchamo, Emma, Mariam) toward zero over a wide window — this is the
  // gross monthly habit that number hides. Same "balance-correction noise"
  // exclusion ahorroInversionFlow.ts uses for the real deposit/withdrawal
  // rule.
  const ahorroEnvelopeIds = new Set(
    (envelopeRows ?? []).filter(e => e.counts_as_ahorro === true).map(e => e.id)
  )
  const isRealDeposit = (m: { envelope_id: string; notes: string | null }) =>
    ahorroEnvelopeIds.has(m.envelope_id) &&
    !/restauraci[oó]n\s*(de\s*)?saldo|ajuste\s*de\s*saldo/i.test(m.notes ?? '')
  const ahorroByMonth: Record<string, number> = {}
  for (const m of envelopeDepositRows ?? []) {
    if (!m.date || !isRealDeposit(m)) continue
    const ym = m.date.slice(0, 7)
    ahorroByMonth[ym] = (ahorroByMonth[ym] ?? 0) + Number(m.amount)
  }
  const thisMonthKey = `${year}-${String(month).padStart(2, '0')}`
  function histAvg(byMonth: Record<string, number>) {
    const vals = prevMonths
      .map(([py, pm]) => byMonth[`${py}-${String(pm).padStart(2, '0')}`])
      .filter((v): v is number => v !== undefined)
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0
  }
  const ahorroGrossThisMonth = ahorroByMonth[thisMonthKey] ?? 0
  const ahorroGrossHistAvg   = histAvg(ahorroByMonth)

  // Segundo nivel — qué sobres componen el ahorro de este mes.
  function toBreakdown(map: Record<string, number>) {
    return Object.entries(map)
      .map(([name, amount]) => ({ name, amount }))
      .filter(r => r.amount > 0)
      .sort((a, b) => b.amount - a.amount)
  }
  const envelopeNameMap = new Map((envelopeRows ?? []).map(e => [e.id, e.name]))
  const ahorroBreakdownMap: Record<string, number> = {}
  for (const m of envelopeDepositRows ?? []) {
    if (!m.date || !isRealDeposit(m) || m.date.slice(0, 7) !== thisMonthKey) continue
    const label = envelopeNameMap.get(m.envelope_id) ?? 'Sobre'
    ahorroBreakdownMap[label] = (ahorroBreakdownMap[label] ?? 0) + Number(m.amount)
  }
  const ahorroBreakdownThisMonth = toBreakdown(ahorroBreakdownMap)

  // 12-month trend — ahorro bruto por mes, oldest first.
  const trendData = trendMonths.map(([ty, tm]) => {
    const ym = `${ty}-${String(tm).padStart(2, '0')}`
    return { month: ym, ahorro: ahorroByMonth[ym] ?? 0 }
  })

  // Suggestions for combobox (from DB — no hardcoding)
  const suggSet = new Set<string>()
  for (const cat of catRows ?? []) {
    suggSet.add(getGroupLabel(cat.code))
    suggSet.add(displayCategory(cat.code))
    suggSet.add(cat.name)
  }
  const suggestions = [...suggSet].filter(Boolean).sort()

  // Aguinaldo estimate, in priority order:
  // 1. Already deposited (real AGUINALDO-coded transaction in December) — no
  //    point projecting once the actual number is known.
  // 2. Real gross-salary ledger (payslip data entered by hand) within the
  //    legal period — literal sum ÷ 12. Most accurate when coverage is full;
  //    reported months-covered lets the UI flag a partial/understated figure.
  // 3. Net salary deposits (SALARY + BONO transactions) ÷ 12 — a fallback
  //    approximation that understates the true (gross-based) amount, since
  //    it's net of CCSS/renta withholdings. Projects missing quincenas the
  //    same way the gross ledger does, so a future year that never gets a
  //    manual payslip entry still gets a live-updating projection instead of
  //    sitting on a stale strict-sum estimate all year.
  const grossEntriesInPeriod = (aguinaldoGrossRows ?? []).filter(
    e => e.pay_date >= aguinaldoPeriodStart && e.pay_date <= aguinaldoPeriodEnd
  )
  const aguinaldoGrossSum = grossEntriesInPeriod.reduce((s, e) => s + Number(e.gross_amount), 0)
  const grossMonthsCovered = new Set(grossEntriesInPeriod.map(e => e.pay_date.slice(0, 7))).size

  const netEntriesInPeriod = (aguinaldoBaseTxRows ?? [])
    .filter((tx): tx is typeof tx & { date: string } => !!tx.date)
    .map(tx => ({ pay_date: tx.date, amount: toCRC(tx) }))
  const aguinaldoNetBase  = netEntriesInPeriod.reduce((s, e) => s + e.amount, 0)
  const netMonthsCovered  = new Set(netEntriesInPeriod.map(e => e.pay_date.slice(0, 7))).size
  const aguinaldoReceived = (aguinaldoPaidTxRows ?? []).reduce((s, tx) => s + toCRC(tx), 0)

  const aguinaldoEstimated = aguinaldoGrossSum > 0 ? aguinaldoGrossSum / 12 : aguinaldoNetBase / 12
  const aguinaldoSource: 'gross' | 'net' = aguinaldoGrossSum > 0 ? 'gross' : 'net'
  const monthsCovered = aguinaldoSource === 'gross' ? grossMonthsCovered : netMonthsCovered

  // Fills any quincena missing from the period (out of the expected 2 per
  // month) — more accurate than the strict sum ÷ 12 above when the gap is
  // unpaid-yet months (e.g. Oct/Nov) rather than genuinely unknown ones,
  // since those months really will be paid, not zero. A month with one
  // known quincena (e.g. Dec — II recorded, I missing) fills the gap with
  // THAT month's own rate, not the latest one — a month with zero entries
  // (e.g. unpaid Oct/Nov) forward-fills from the latest known rate instead,
  // since a flat "use the latest rate everywhere" would wrongly apply the
  // current post-raise rate to a pre-raise historical gap.
  function projectWithGapFill(entries: { pay_date: string; amount: number }[], sum: number): number | null {
    if (entries.length === 0) return null
    const latestRate = [...entries].sort((a, b) => b.pay_date.localeCompare(a.pay_date))[0].amount
    const entriesByMonth: Record<string, number[]> = {}
    for (const e of entries) {
      const ym = e.pay_date.slice(0, 7)
      ;(entriesByMonth[ym] ??= []).push(e.amount)
    }
    let missingAmount = 0
    const cursor = new Date(aguinaldoPeriodStart + 'T00:00:00')
    for (let i = 0; i < 12; i++) {
      const ym = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`
      const known = entriesByMonth[ym] ?? []
      const missingCount = Math.max(0, 2 - known.length)
      if (missingCount > 0) {
        const fillRate = known.length > 0 ? known.reduce((s, v) => s + v, 0) / known.length : Number(latestRate)
        missingAmount += missingCount * fillRate
      }
      cursor.setMonth(cursor.getMonth() + 1)
    }
    return (sum + missingAmount) / 12
  }

  const aguinaldoProjected = aguinaldoSource === 'gross'
    ? projectWithGapFill(
        grossEntriesInPeriod.map(e => ({ pay_date: e.pay_date, amount: Number(e.gross_amount) })),
        aguinaldoGrossSum,
      )
    : projectWithGapFill(netEntriesInPeriod, aguinaldoNetBase)

  // Bitácora items (purchases/commitments already logged against a rubro,
  // ahead of the aguinaldo itself landing) — fetched after allocations are
  // known since it's scoped by their ids, not by year directly.
  const aguinaldoAllocIds = (aguinaldoAllocRows ?? []).map(a => a.id)
  const { data: aguinaldoItemRows } = aguinaldoAllocIds.length > 0
    ? await admin.from('aguinaldo_allocation_items')
        .select('id, allocation_id, item_date, description, amount, executed, currency_code')
        .in('allocation_id', aguinaldoAllocIds)
        .order('item_date', { ascending: false })
    : { data: [] }

  // Year switcher options — every year with existing allocations, plus
  // today's real year and whatever year is currently being viewed, so
  // navigating always has somewhere to land even before any line exists.
  const availableAguinaldoYears = [...new Set([
    ...(aguinaldoYearRows ?? []).map(r => r.year),
    now.getFullYear(),
    aguinaldoYear,
  ])].sort((a, b) => b - a)

  // Balance of every sobre, rolled up through its subtree — lets an
  // allocation line linked to a sobre show that sobre's real balance as
  // its "real" instead of a manually-entered figure.
  const { ownBalance: envOwnBalance, countableIds: envCountableIds } =
    computeEnvelopeBalances(envelopeRows ?? [], envelopeMovementRows ?? [])
  const envChildrenByParent: Record<string, { id: string; parent_envelope_id: string | null }[]> = {}
  for (const e of envelopeRows ?? []) {
    if (!e.parent_envelope_id) continue
    ;(envChildrenByParent[e.parent_envelope_id] ??= []).push(e)
  }
  const envelopeBalanceMap: Record<string, number> = {}
  for (const e of envelopeRows ?? []) {
    envelopeBalanceMap[e.id] = rollupBalance(e.id, envChildrenByParent, envOwnBalance, envCountableIds)
  }

  // Active monthly budget per sobre — lets the Mejoras de casa recommendation
  // estimate how long until an item becomes affordable, not just whether it
  // is right now. Any budget_type counts here (not just 'savings'): e.g. the
  // CrossFit sobre's line is a recurring 'expense' (membership), but it's
  // still the rate money moves through that sobre, so it's still the right
  // number to measure a home-gym item's timeline against.
  const envelopeMonthlyBudgetMap: Record<string, number> = {}
  for (const b of budgetRows) {
    if (!b.envelope_id) continue
    envelopeMonthlyBudgetMap[b.envelope_id] = (envelopeMonthlyBudgetMap[b.envelope_id] ?? 0) + Number(b.monthly_limit ?? 0)
  }

  // ── Vista anual (rubro × mes) ────────────────────────────────────────────────
  // One row per (category, budget_type), its plan resolved month-by-month from
  // the same effective_from versioning the Mensual view already uses — just
  // applied across the whole calendar year instead of a single viewed month.
  const versionsByCategoryKey = new Map<string, typeof allActiveBudgetVersions>()
  for (const b of allActiveBudgetVersions ?? []) {
    const key = `${b.category}|${b.budget_type}`
    const list = versionsByCategoryKey.get(key) ?? []
    list.push(b)
    versionsByCategoryKey.set(key, list)
  }

  // Real spend per resolved group key, by month (1-12) — same expense_group
  // exclusion and group/code double-indexing actualQ1/Q2 above already use.
  const yearActualByKeyMonth: Record<string, Record<number, number>> = {}
  for (const tx of yearTxRows ?? []) {
    if (tx.expense_group === 'objetivos_financieros') continue
    const code  = tx.category_code ?? 'MISC_EXPENSE'
    const group = getGroupLabel(code)
    const crc   = toCRC(tx)
    const mo    = tx.month ?? 0
    for (const key of code !== group ? [group, code] : [group]) {
      const byMonth = yearActualByKeyMonth[key] ?? {}
      byMonth[mo] = (byMonth[mo] ?? 0) + crc
      yearActualByKeyMonth[key] = byMonth
    }
  }
  const allYearActualKeys = new Set(Object.keys(yearActualByKeyMonth))

  // Same priority rule as PresupuestoClient's resolveKey(): exact auto_tx
  // code → exact category name → prefix fuzzy match.
  function resolveGroupKey(category: string, autoTxCode: string | null): string {
    if (autoTxCode) return autoTxCode
    if (allYearActualKeys.has(category)) return category
    const catLower = category.toLowerCase()
    const hit = [...allYearActualKeys].find(k => {
      const kl = k.toLowerCase()
      return catLower.startsWith(kl) || kl.startsWith(catLower)
    })
    return hit ?? category
  }

  const yearDoneByKey = new Map(
    (yearMonthlyDoneRows ?? []).map(d => [`${d.category}|${d.month}`, d]),
  )

  const annualBudgetRows = [...versionsByCategoryKey.entries()].map(([key, versions]) => {
    const [category, budgetType] = key.split('|')
    const sorted = [...(versions ?? [])].sort((a, b) => b.effective_from.localeCompare(a.effective_from))
    const latest = sorted[0]
    const resolvedKey = resolveGroupKey(category, latest.auto_tx_category_code)

    const months = Array.from({ length: 12 }, (_, i) => i + 1).map(mo => {
      const monthStart = `${gridYear}-${String(mo).padStart(2, '0')}-01`
      const version = sorted.find(v => v.effective_from <= monthStart)
      const planned = version ? Number(version.q1_amount ?? 0) + Number(version.q2_amount ?? 0) : 0

      const override = yearDoneByKey.get(`${category}|${mo}`)
      const manualActual = override && (override.q1_actual !== null || override.q2_actual !== null)
        ? Number(override.q1_actual ?? 0) + Number(override.q2_actual ?? 0)
        : null
      const actual = manualActual ?? (yearActualByKeyMonth[resolvedKey]?.[mo] ?? 0)

      return { month: mo, planned, actual }
    })

    return {
      category, budgetType: budgetType as 'expense' | 'savings' | 'income',
      sortOrder: latest.sort_order, envelopeId: latest.envelope_id,
      autoTxCategoryCode: latest.auto_tx_category_code, autoTxAccountId: latest.auto_tx_account_id,
      months,
    }
  }).sort((a, b) => a.sortOrder - b.sortOrder || a.category.localeCompare(b.category))

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto">
      <PresupuestoTabs
        mensual={
          <PresupuestoClient
            budgets={budgetRows ?? []}
            actualQ1={actualQ1}
            actualQ2={actualQ2}
            history={history}
            incomeActual={incomeActual}
            year={year}
            month={month}
            suggestions={suggestions}
            envelopes={(envelopeRows ?? []) as Envelope[]}
            txCategories={(catRows ?? []) as TxCategory[]}
            accounts={(accountRows ?? []) as FinancialAccount[]}
            ahorroGrossThisMonth={ahorroGrossThisMonth}
            ahorroGrossHistAvg={ahorroGrossHistAvg}
            trendData={trendData}
            ahorroBreakdownThisMonth={ahorroBreakdownThisMonth}
            annualBudget={{ year: gridYear, rows: annualBudgetRows }}
          />
        }
        aguinaldo={
          <AguinaldoSection
            year={aguinaldoYear}
            periodStart={aguinaldoPeriodStart}
            periodEnd={aguinaldoPeriodEnd}
            estimatedAmount={aguinaldoEstimated}
            estimateSource={aguinaldoSource}
            monthsCovered={monthsCovered}
            projectedAmount={aguinaldoProjected}
            receivedAmount={aguinaldoReceived}
            allocations={(aguinaldoAllocRows ?? []) as AguinaldoAllocation[]}
            allocationItems={(aguinaldoItemRows ?? []) as AguinaldoAllocationItem[]}
            grossSalaryEntries={aguinaldoGrossRows ?? []}
            envelopes={(envelopeRows ?? []) as Envelope[]}
            txCategories={(catRows ?? []) as TxCategory[]}
            envelopeBalanceMap={envelopeBalanceMap}
            availableYears={availableAguinaldoYears}
            hasExplicitYear={hasExplicitAguinaldoYear}
            tcRate={tcRate}
          />
        }
        mejorasCasa={
          <MejorasCasaSection
            items={(homeImprovementRows ?? []) as HomeImprovementItem[]}
            envelopes={(envelopeRows ?? []) as Envelope[]}
            envelopeBalanceMap={envelopeBalanceMap}
            envelopeMonthlyBudgetMap={envelopeMonthlyBudgetMap}
            tcRate={tcRate}
            ratings={(homeImprovementRatingRows ?? []).map(r => ({
              item_id: r.item_id, rater_name: r.rater_name, urgency: r.urgency, impact: r.impact,
            }))}
            ratingTokens={(homeImprovementRatingTokenRows ?? []) as RatingToken[]}
          />
        }
      />
    </div>
  )
}
