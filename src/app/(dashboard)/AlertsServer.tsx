import { createAdminClient } from '@/lib/supabase/admin'
import { computeAlerts, type Alert } from '@/lib/alerts'
import { AlertsBanner } from '@/components/AlertsBanner'
import { isLoanPayment, displayCategory } from './resumen/categoryUtils'
import { buildOutlierRootCodeMap, cleanLifestyleOutliers, avgMonthlyInWindow, isExtraLoanPrincipalPayment } from '@/lib/lifestyleExpenses'
import { syncExpenseTrendInsights } from '@/app/actions/expenseTrends'

function fmtCRC(n: number) {
  return new Intl.NumberFormat('es-CR', { style: 'currency', currency: 'CRC', maximumFractionDigits: 0 }).format(n)
}

export async function AlertsServer({ userId }: { userId: string }) {
  const admin = createAdminClient()

  const { data: config } = await admin
    .from('user_financial_config')
    .select('runway_yellow_months, runway_green_months, goal_funding_alert_ratio')
    .eq('user_id', userId)
    .maybeSingle()

  if (!config) return null

  // Liquid balance from leaf envelope movements (same source as FIRE progreso page)
  const { data: envelopes } = await admin
    .from('savings_envelopes')
    .select('id, parent_envelope_id')
    .eq('user_id', userId)
    .eq('is_active', true)

  const { data: allMovements } = await admin
    .from('envelope_movements')
    .select('amount, movement_type, envelope_id')
    .eq('user_id', userId)

  const parentEnvelopeIds = new Set(
    (envelopes ?? []).filter(e => e.parent_envelope_id !== null).map(e => e.parent_envelope_id as string)
  )
  const liquidBalance = (allMovements ?? [])
    .filter(m => m.movement_type !== 'interes' && !parentEnvelopeIds.has(m.envelope_id))
    .reduce((s, m) => s + Number(m.amount), 0)

  // 12-month window (excludes current partial month) — matches progreso's exact window
  const now = new Date()
  const thisMonthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
  const twelveMonthsBack = new Date(now.getFullYear(), now.getMonth() - 12, 1)
  const twelveMonthsBackStr = `${twelveMonthsBack.getFullYear()}-${String(twelveMonthsBack.getMonth() + 1).padStart(2, '0')}-01`

  // Full history (not just 12 months) — the outlier fence needs as much data
  // per category as /progreso gets, or the two disagree on what counts as a
  // one-off purchase and land on different runway numbers for no real reason.
  const [{ data: allTx }, { data: categories }] = await Promise.all([
    admin.from('transactions')
      .select('amount, date, category_code, movement_type, expense_group, concept, vendor, is_passive_income, is_settlement')
      .eq('user_id', userId)
      .not('amount', 'is', null)
      .range(0, 49999),
    admin.from('transaction_categories')
      .select('code, parent_code')
      .eq('is_active', true),
  ])

  // Lifestyle expenses, outlier-cleaned the same way as /progreso's
  // avgMonthlyExpenses (@/lib/lifestyleExpenses) — a single large one-off
  // purchase can't skew this banner's runway differently from the FIRE page.
  let loanTotal = 0
  let passiveTotal = 0
  for (const tx of allTx ?? []) {
    if (!tx.date || tx.date < twelveMonthsBackStr || tx.date >= thisMonthStart) continue
    if (tx.movement_type === 'income' && tx.is_passive_income && !tx.is_settlement) {
      passiveTotal += Number(tx.amount)
    } else if (
      (tx.movement_type === 'expense' || tx.movement_type === 'cash_withdrawal') &&
      isLoanPayment(tx.vendor, tx.concept, tx.category_code) &&
      !isExtraLoanPrincipalPayment(tx.concept, tx.category_code)
    ) {
      loanTotal += Number(tx.amount)
    }
  }
  const getRootCode = buildOutlierRootCodeMap((categories ?? []) as { code: string; parent_code?: string | null }[])
  const { cleaned: cleanedLifestyleTxs } = cleanLifestyleOutliers(allTx ?? [], getRootCode)
  const avgMonthlyLifestyle = avgMonthlyInWindow(cleanedLifestyleTxs, twelveMonthsBackStr, thisMonthStart)

  // Obligations = lifestyle + loans (both are real monthly cash requirements)
  const avgMonthlyExpense = avgMonthlyLifestyle + loanTotal / 12
  const avgMonthlyPassive = passiveTotal / 12
  const avgNetBurn = Math.max(avgMonthlyExpense - avgMonthlyPassive, 0)

  // This month's spending by category_code (for budget alerts)
  const { data: thisMoTx } = await admin
    .from('transactions')
    .select('amount, category_code')
    .eq('user_id', userId)
    .in('movement_type', ['expense', 'cash_withdrawal'])
    .gte('date', thisMonthStart)

  const thisMonthSpendByCode: Record<string, number> = {}
  for (const tx of thisMoTx ?? []) {
    if (tx.category_code) {
      thisMonthSpendByCode[tx.category_code] = (thisMonthSpendByCode[tx.category_code] ?? 0) + Number(tx.amount)
    }
  }

  // Active budgets with a category code mapping
  const { data: budgets } = await admin
    .from('budgets')
    .select('id, category, auto_tx_category_code, monthly_limit')
    .eq('user_id', userId)
    .eq('is_active', true)
    .not('auto_tx_category_code', 'is', null)

  const budgetsWithCode = (budgets ?? [])
    .filter((b) => b.auto_tx_category_code)
    .map((b) => ({
      id: b.id,
      category: b.category,
      auto_tx_category_code: b.auto_tx_category_code as string,
      monthly_limit: Number(b.monthly_limit),
    }))

  // Active goals with current capital
  const { data: rawGoals } = await admin
    .from('goals')
    .select('id, name, target_amount_crc, target_date, manual_current_amount_crc, linked_envelope_id, linked_bucket_id, created_at')
    .eq('user_id', userId)
    .eq('is_active', true)

  const linkedEnvelopeIds = (rawGoals ?? []).filter((g) => g.linked_envelope_id).map((g) => g.linked_envelope_id as string)

  // Batch fetch envelope balances + last-3-months deposit rhythm (same window as /metas)
  const envelopeBalances: Record<string, number> = {}
  const envelopeMonthlyRhythm: Record<string, number> = {}
  if (linkedEnvelopeIds.length > 0) {
    const { data: envMovements } = await admin
      .from('envelope_movements')
      .select('envelope_id, amount')
      .in('envelope_id', linkedEnvelopeIds)
    for (const m of envMovements ?? []) {
      envelopeBalances[m.envelope_id] = (envelopeBalances[m.envelope_id] ?? 0) + Number(m.amount)
    }

    const threeMonthsAgoStr = new Date(now.getFullYear(), now.getMonth() - 3, 1).toISOString().slice(0, 10)
    const { data: recentMovements } = await admin
      .from('envelope_movements')
      .select('envelope_id, amount, created_at')
      .in('envelope_id', linkedEnvelopeIds)
      .gte('created_at', threeMonthsAgoStr)
    const envelopeDepositSums: Record<string, number> = {}
    for (const m of recentMovements ?? []) {
      const amt = Number(m.amount)
      if (amt > 0) envelopeDepositSums[m.envelope_id] = (envelopeDepositSums[m.envelope_id] ?? 0) + amt
    }
    for (const [envId, total] of Object.entries(envelopeDepositSums)) envelopeMonthlyRhythm[envId] = total / 3
  }

  const linkedBucketIds = (rawGoals ?? []).filter((g) => g.linked_bucket_id).map((g) => g.linked_bucket_id as string)
  const bucketBalances: Record<string, number> = {}
  if (linkedBucketIds.length > 0) {
    const { data: buckets } = await admin
      .from('savings_buckets')
      .select('id, current_amount')
      .in('id', linkedBucketIds)
    for (const b of buckets ?? []) {
      bucketBalances[b.id] = Number(b.current_amount ?? 0)
    }
  }

  // Checkin history for manual goals — gives them a rhythm + staleness signal too
  const manualGoalIds = (rawGoals ?? [])
    .filter((g) => !g.linked_envelope_id && !g.linked_bucket_id)
    .map((g) => g.id)
  const checkinsByGoal: Record<string, { amount_crc: number; checkin_date: string }[]> = {}
  if (manualGoalIds.length > 0) {
    const { data: checkins } = await admin
      .from('goal_checkins')
      .select('goal_id, amount_crc, checkin_date')
      .in('goal_id', manualGoalIds)
      .order('checkin_date', { ascending: true })
    for (const c of checkins ?? []) {
      (checkinsByGoal[c.goal_id] ??= []).push({ amount_crc: Number(c.amount_crc), checkin_date: c.checkin_date as string })
    }
  }

  const MS_PER_DAY = 1000 * 60 * 60 * 24
  const todayStr = now.toISOString().slice(0, 10)

  const goals = (rawGoals ?? []).map((g) => {
    let current_amount = Number(g.manual_current_amount_crc ?? 0)
    let monthly_rhythm = 0
    let days_since_checkin: number | null = null

    if (g.linked_envelope_id) {
      current_amount = envelopeBalances[g.linked_envelope_id] ?? 0
      monthly_rhythm = envelopeMonthlyRhythm[g.linked_envelope_id] ?? 0
    } else if (g.linked_bucket_id) {
      current_amount = bucketBalances[g.linked_bucket_id] ?? 0
    } else {
      const history = checkinsByGoal[g.id] ?? []
      if (history.length >= 2) {
        const first = history[0]
        const last = history[history.length - 1]
        const daysBetween = (new Date(last.checkin_date).getTime() - new Date(first.checkin_date).getTime()) / MS_PER_DAY
        if (daysBetween >= 1) monthly_rhythm = (last.amount_crc - first.amount_crc) / (daysBetween / 30)
      }
      const lastCheckinDate = history.length > 0 ? history[history.length - 1].checkin_date : null
      days_since_checkin = lastCheckinDate
        ? Math.floor((new Date(todayStr).getTime() - new Date(lastCheckinDate).getTime()) / MS_PER_DAY)
        : null
    }

    return {
      id: g.id,
      name: g.name,
      target_amount_crc: Number(g.target_amount_crc),
      target_date: g.target_date as string | null,
      current_amount,
      monthly_rhythm,
      created_at: g.created_at as string,
      is_manual: !g.linked_envelope_id && !g.linked_bucket_id,
      days_since_checkin,
    }
  })

  const alerts = computeAlerts({
    liquidBalance,
    avgMonthlyExpense: avgNetBurn > 0 ? avgNetBurn : avgMonthlyExpense,
    runwayYellowMonths: Number(config.runway_yellow_months ?? 3),
    runwayGreenMonths: Number(config.runway_green_months ?? 6),
    budgetsWithCode,
    thisMonthSpendByCode,
    goals,
    goalFundingAlertRatio: Number(config.goal_funding_alert_ratio ?? 0.8),
  })

  // Lifestyle trend insights — recomputed live on every render (no cron),
  // persisted so /resumen can show a history of what was detected and when.
  const trendInsights = await syncExpenseTrendInsights(userId)
  const trendAlerts: Alert[] = trendInsights.map(t => ({
    id: `trend-${t.id}`,
    type: 'trend',
    severity: t.direction === 'up' ? 'warning' : 'warning',
    title: displayCategory(t.category_code),
    message: t.direction === 'up'
      ? `Subió ${Math.abs(t.pct_change * 100).toFixed(0)}% en el último mes vs. tu promedio reciente (${fmtCRC(t.current_amount)} vs ${fmtCRC(t.baseline_amount)}).`
      : `Bajó ${Math.abs(t.pct_change * 100).toFixed(0)}% en el último mes vs. tu promedio reciente (${fmtCRC(t.current_amount)} vs ${fmtCRC(t.baseline_amount)}) — buen trabajo.`,
  }))

  const allAlerts = [...alerts, ...trendAlerts]
  if (allAlerts.length === 0) return null

  return <AlertsBanner alerts={allAlerts} />
}
