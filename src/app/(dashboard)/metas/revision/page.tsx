import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'
import { RevisionView } from './RevisionView'
import { computeNetWorthTotals } from '@/lib/netWorthTotals'
import { getFinancialConfig } from '@/app/actions/financialConfig'
import { buildOutlierRootCodeMap, cleanLifestyleOutliers, cleanSurvivalOutliers, avgMonthlyInWindow, type LifestyleTx } from '@/lib/lifestyleExpenses'
import { computeZeroAudit, type ZeroAuditFinding } from '@/lib/zeroAudit'

export default async function RevisionPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()
  const currentYear = new Date().getFullYear()
  const now = new Date()
  const rolling12StartStr = new Date(now.getFullYear(), now.getMonth() - 12, 1).toISOString().slice(0, 10)
  const rolling12EndStr   = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10)
  const fiveYearsOutStr   = new Date(now.getFullYear() + 5, now.getMonth(), now.getDate()).toISOString().slice(0, 10)
  const todayStr          = now.toISOString().slice(0, 10)

  const [
    { data: goals },
    { data: thisYearReview },
    { data: priorYearReview },
    { data: lifestyleTxs },
    { data: categories },
    { data: loansRaw },
    netWorth,
    financialConfig,
  ] = await Promise.all([
    admin
      .from('goals')
      .select('id, name, target_amount_crc, target_date, manual_current_amount_crc, linked_envelope_id, linked_bucket_id, linked_total_source')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('sort_order'),
    admin
      .from('life_reviews')
      .select('*')
      .eq('user_id', user.id)
      .eq('review_year', currentYear)
      .maybeSingle(),
    admin
      .from('life_reviews')
      .select('*')
      .eq('user_id', user.id)
      .eq('review_year', currentYear - 1)
      .maybeSingle(),
    admin
      .from('transactions')
      .select('date, amount, movement_type, expense_group, category_code, concept, vendor, is_survival_expense')
      .eq('user_id', user.id)
      .gte('date', rolling12StartStr)
      .lt('date', rolling12EndStr),
    admin.from('transaction_categories').select('code, parent_code').eq('is_active', true),
    admin
      .from('loans')
      .select('id, name, interest_rate, current_balance, currency_code')
      .eq('user_id', user.id)
      .eq('is_active', true),
    computeNetWorthTotals(admin, user.id),
    getFinancialConfig(),
  ])

  // "Meses de libertad" — the article's simpler liquid ÷ actual-spend
  // definition. Deliberately NOT /progreso's net-burn "Runway" (which nets
  // out passive income against obligations) — a different, simpler number,
  // so the two are never confused.
  const rootCode = buildOutlierRootCodeMap((categories ?? []) as { code: string; parent_code?: string | null }[])
  const { cleaned: cleanedLifestyleTxs } = cleanLifestyleOutliers((lifestyleTxs ?? []) as LifestyleTx[], rootCode)
  const { cleaned: cleanedSurvivalTxs } = cleanSurvivalOutliers((lifestyleTxs ?? []) as LifestyleTx[], rootCode)
  const avgMonthlyExpenses = avgMonthlyInWindow(cleanedLifestyleTxs, rolling12StartStr, rolling12EndStr)
  const avgMonthlySurvivalExpenses = avgMonthlyInWindow(cleanedSurvivalTxs, rolling12StartStr, rolling12EndStr)
  const freedomMonths = avgMonthlyExpenses > 0 ? netWorth.liquid_crc / avgMonthlyExpenses : 0
  const freedomMonthsFloor = financialConfig?.runway_yellow_months ?? 3
  const expectedReturn = financialConfig?.fire_expected_return ?? 0.07

  // "Enough" — same formula as /progreso's fireNumber/leanFireNumber,
  // recomputed here (not imported) because it's a two-line arithmetic
  // definition, not a pipeline worth sharing a function for.
  const swr = financialConfig?.fire_withdrawal_rate ?? 0.04
  const targetExp = avgMonthlyExpenses > 0 ? avgMonthlyExpenses : (financialConfig?.fire_target_monthly_exp ?? 0)
  const fireNumber = targetExp > 0 ? (targetExp * 12) / swr : 0
  const leanFireNumber = avgMonthlySurvivalExpenses > 0 ? (avgMonthlySurvivalExpenses * 12) / swr : 0

  const goalsDueSoonIlliquid = (goals ?? [])
    .filter(g => g.target_date && g.target_date <= fiveYearsOutStr && g.target_date >= todayStr)
    .filter(g => g.linked_total_source === 'inversiones' || g.linked_total_source === 'patrimonio')
    .map(g => ({ name: g.name, targetDate: g.target_date as string }))

  const zeroAuditFindings: ZeroAuditFinding[] = computeZeroAudit({
    loans: (loansRaw ?? []).map(l => ({
      name: l.name,
      interestRate: Number(l.interest_rate) / 100,
      balanceCrc: Number(l.current_balance),
    })),
    expensiveDebtThreshold: expectedReturn,
    freedomMonths,
    freedomMonthsFloor,
    buckets: netWorth.bucketBreakdown.map(b => ({ name: b.name, balanceCrc: b.balanceCrc, liquidityTier: b.liquidityTier })),
    investedCrc: netWorth.invested_crc,
    goalsDueSoonIlliquid,
  })

  // Real numbers only — current amount per goal, same funding-mode logic as /metas.
  const linkedEnvelopeIds = (goals ?? []).map(g => g.linked_envelope_id).filter((id): id is string => !!id)
  const linkedBucketIds = (goals ?? []).map(g => g.linked_bucket_id).filter((id): id is string => !!id)

  const envelopeBalances: Record<string, number> = {}
  if (linkedEnvelopeIds.length > 0) {
    const { data: movements } = await admin
      .from('envelope_movements')
      .select('envelope_id, amount')
      .in('envelope_id', linkedEnvelopeIds)
    for (const m of movements ?? []) {
      envelopeBalances[m.envelope_id] = (envelopeBalances[m.envelope_id] ?? 0) + Number(m.amount)
    }
  }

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

  const goalStatuses = (goals ?? []).map(g => {
    let currentAmount = Number(g.manual_current_amount_crc ?? 0)
    if (g.linked_envelope_id) currentAmount = envelopeBalances[g.linked_envelope_id] ?? 0
    else if (g.linked_bucket_id) currentAmount = bucketBalances[g.linked_bucket_id] ?? 0
    return {
      id: g.id,
      name: g.name,
      target_amount_crc: Number(g.target_amount_crc ?? 0),
      target_date: g.target_date as string | null,
      current_amount: currentAmount,
    }
  })

  return (
    <div className="p-4 md:p-8 max-w-2xl mx-auto">
      <RevisionView
        year={currentYear}
        goalStatuses={goalStatuses}
        thisYearReview={thisYearReview ?? null}
        priorYearReview={priorYearReview ?? null}
        operatingManual={{
          fireNumber,
          leanFireNumber,
          lifeVision: financialConfig?.life_vision ?? null,
          freedomMonths,
          avgMonthlyExpenses,
          zeroAuditFindings,
        }}
      />
    </div>
  )
}
