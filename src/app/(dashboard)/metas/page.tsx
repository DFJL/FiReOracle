import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'
import { MetasView } from './MetasView'
import { computeNetWorthTotals } from '@/lib/netWorthTotals'
import { computeEnvelopeBalances, rollupBalance } from '@/lib/envelopeBalances'
import { fetchExchangeRate } from '@/lib/exchange-rate'
import { isExtraLoanPrincipalPayment } from '@/lib/lifestyleExpenses'
import type { GoalTotalSource } from '@/app/actions/goals'

// Average monthly deltas after dropping statistical outliers (more than
// 2.5x the median absolute deviation from the median, with a floor so a
// near-flat series doesn't flag everything). This keeps a single one-off
// month — a lump-sum withdrawal, a sharp but temporary market swing — from
// getting projected forward as if it were the new ongoing rate; the
// remaining months still carry the real underlying trend (e.g. a sustained
// market decline spread across several months is kept, not excluded).
// Falls back to the plain average when there isn't enough data to tell an
// outlier apart from the trend itself.
function robustMonthlyRate(deltas: number[]): number {
  if (deltas.length === 0) return 0
  if (deltas.length < 4) return deltas.reduce((s, d) => s + d, 0) / deltas.length
  const sorted = [...deltas].sort((a, b) => a - b)
  const median = (arr: number[]) => {
    const mid = Math.floor(arr.length / 2)
    return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2
  }
  const med = median(sorted)
  const mad = median(deltas.map(d => Math.abs(d - med)).sort((a, b) => a - b))
  const threshold = Math.max(mad * 2.5, Math.abs(med) * 0.5)
  const kept = threshold > 0 ? deltas.filter(d => Math.abs(d - med) <= threshold) : deltas
  const effective = kept.length > 0 ? kept : deltas
  return effective.reduce((s, d) => s + d, 0) / effective.length
}

export default async function MetasPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()

  const [
    { data: goals },
    { data: envelopes },
    { data: envelopeMovements },
    { data: buckets },
    { data: config },
    { data: loans },
    { data: loanPaymentTxs },
    exchangeRate,
    netWorth,
  ] = await Promise.all([
    admin
      .from('goals')
      .select('id, name, goal_type, target_amount_crc, target_date, manual_current_amount_crc, linked_envelope_id, linked_bucket_id, linked_total_source, linked_loan_id, reference_envelope_id, is_active, sort_order, serves, created_at')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('sort_order'),
    admin
      .from('savings_envelopes')
      .select('id, name, color, custodio, parent_envelope_id')
      .eq('user_id', user.id)
      .eq('is_active', true),
    admin
      .from('envelope_movements')
      .select('envelope_id, amount, movement_type, date, created_at')
      .eq('user_id', user.id),
    admin
      .from('savings_buckets')
      .select('id, name, current_amount, currency_code')
      .eq('user_id', user.id)
      .eq('is_active', true),
    admin
      .from('user_financial_config')
      .select('life_vision, life_anti_vision')
      .eq('user_id', user.id)
      .maybeSingle(),
    admin
      .from('loans')
      .select('id, name, lender')
      .eq('user_id', user.id)
      .eq('is_active', true),
    // Both loan-payment categories — isExtraLoanPrincipalPayment below still
    // filters out the regular installment (it isn't progress toward a
    // "pay extra" goal), covering any LOAN_PAYMENT row not yet recategorized.
    admin
      .from('transactions')
      .select('vendor, concept, category_code, movement_type, amount, date')
      .eq('user_id', user.id)
      .in('category_code', ['LOAN_PAYMENT', 'LOAN_EXTRA_PAYMENT']),
    fetchExchangeRate(),
    computeNetWorthTotals(admin, user.id),
  ])

  // Canonical envelope balance rule, shared with /liquidez and /patrimonio —
  // every envelope gets a balance here (not just ones linked to a goal), so
  // a goal's "reference_envelope_id" (an informational, non-authoritative
  // pointer) can look up any sobre's balance too.
  const { ownBalance, countableIds } = computeEnvelopeBalances(envelopes ?? [], envelopeMovements ?? [])
  const childrenByParent: Record<string, { id: string; parent_envelope_id: string | null }[]> = {}
  for (const e of envelopes ?? []) {
    if (!e.parent_envelope_id) continue
    ;(childrenByParent[e.parent_envelope_id] ??= []).push(e)
  }
  const envelopeBalanceMap: Record<string, number> = {}
  for (const e of envelopes ?? []) {
    envelopeBalanceMap[e.id] = rollupBalance(e.id, childrenByParent, ownBalance, countableIds)
  }

  // Monthly rhythm for envelope-linked goals (last 3 months of deposits) —
  // only needed for envelopes a goal is actually linked to.
  const linkedEnvelopeIds = (goals ?? [])
    .map(g => g.linked_envelope_id)
    .filter((id): id is string => !!id)

  const now = new Date()
  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 3, 1)
    .toISOString()
    .slice(0, 10)

  const envelopeMonthlyRhythm: Record<string, number> = {}
  if (linkedEnvelopeIds.length > 0) {
    const envelopeDepositSums: Record<string, number> = {}
    for (const m of envelopeMovements ?? []) {
      if (!linkedEnvelopeIds.includes(m.envelope_id)) continue
      const createdAt = (m as { created_at?: string | null }).created_at
      if (!createdAt || createdAt < threeMonthsAgo) continue
      const amt = Number(m.amount)
      if (amt > 0) envelopeDepositSums[m.envelope_id] = (envelopeDepositSums[m.envelope_id] ?? 0) + amt
    }
    for (const [envId, total] of Object.entries(envelopeDepositSums)) {
      envelopeMonthlyRhythm[envId] = total / 3
    }
  }

  // Build bucket map for quick lookup
  const bucketMap: Record<string, number> = {}
  for (const b of buckets ?? []) {
    bucketMap[b.id] = Number(b.current_amount ?? 0)
  }

  // Debt-paydown goals: current_amount = that loan's extra/discretionary
  // principal payments (never the regular scheduled installment) dated on
  // or after the goal's own creation — a goal shouldn't retroactively claim
  // progress that happened before it existed. Matched by lender rather than
  // loan name/concept text (fragile, varies run to run) — safe today since
  // no two active loans share a lender; revisit if that changes.
  const loanIdByLender: Record<string, string> = {}
  for (const l of loans ?? []) {
    if (l.lender) loanIdByLender[l.lender] = l.id
  }
  const extraPaymentsByLoan: Record<string, { amount: number; date: string }[]> = {}
  for (const tx of loanPaymentTxs ?? []) {
    if (tx.movement_type !== 'expense' && tx.movement_type !== 'cash_withdrawal') continue
    if (!isExtraLoanPrincipalPayment(tx.concept, tx.category_code)) continue
    const loanId = tx.vendor ? loanIdByLender[tx.vendor] : undefined
    if (!loanId || !tx.date) continue
    ;(extraPaymentsByLoan[loanId] ??= []).push({ amount: Number(tx.amount ?? 0), date: tx.date })
  }

  // The three auto-fed totals a goal can point to instead of a specific
  // sobre/bucket — same canonical figures shown on /liquidez, /inversiones
  // and /patrimonio (computeNetWorthTotals is the shared source of truth).
  const totalSourceMap: Record<GoalTotalSource, number> = {
    liquidez: netWorth.liquidez_total_crc,
    inversiones: netWorth.invested_non_pension_crc,
    patrimonio: netWorth.patrimonio_total_crc,
  }

  // Checkin history for manual goals — gives them a rhythm/projection and a
  // "last updated" staleness signal, the same way envelope-linked goals get
  // theirs from envelope_movements.
  const goalIds = (goals ?? []).map(g => g.id)
  const checkinsByGoal: Record<string, { amount_crc: number; checkin_date: string }[]> = {}
  if (goalIds.length > 0) {
    const { data: checkins } = await admin
      .from('goal_checkins')
      .select('goal_id, amount_crc, checkin_date')
      .in('goal_id', goalIds)
      .order('checkin_date', { ascending: true })
    for (const c of checkins ?? []) {
      (checkinsByGoal[c.goal_id] ??= []).push({ amount_crc: Number(c.amount_crc), checkin_date: c.checkin_date as string })
    }
  }

  const MS_PER_DAY = 1000 * 60 * 60 * 24
  const todayStr = now.toISOString().slice(0, 10)

  // Monthly history for the auto-fed totals (liquidez/inversiones/patrimonio)
  // a goal can point to — the same real snapshots the monthly cron writes,
  // not a replay, so it reflects what each month's balance actually was
  // (a bucket seeded mid-year can't retroactively have held money before it
  // existed, the way a transaction replay would get wrong).
  const { data: netWorthSnapshotRows } = await admin
    .from('net_worth_snapshots')
    .select('snapshot_date, liquid_crc, invested_crc, invested_non_pension_crc, net_worth_crc')
    .eq('user_id', user.id)
    .order('snapshot_date', { ascending: true })

  // 'inversiones' means invested_non_pension_crc everywhere else (ROP/FCL/
  // Pensión Voluntaria excluded — see totalSourceMap below) — the trend has
  // to match, or the line wouldn't end where the goal's own "today" dot is.
  // Falls back to the raw total only for a pre-backfill/manual row that was
  // never given the split figure (none currently, but a future manual entry
  // could be).
  const totalSourceTrendValue: Record<GoalTotalSource, (r: NonNullable<typeof netWorthSnapshotRows>[number]) => number> = {
    liquidez: r => Number(r.liquid_crc),
    inversiones: r => Number(r.invested_non_pension_crc ?? r.invested_crc),
    patrimonio: r => Number(r.net_worth_crc),
  }

  function envelopeSubtreeIds(rootId: string): string[] {
    const ids = [rootId]
    for (const child of childrenByParent[rootId] ?? []) ids.push(...envelopeSubtreeIds(child.id))
    return ids
  }

  // A running-balance trend for an envelope-linked goal, built the same way
  // its current_amount is (rollupBalance) but incrementally per month instead
  // of once as of today — so the line is exactly what the balance actually
  // was each month, not an approximation.
  function computeEnvelopeTrend(envelopeId: string): { date: string; value: number }[] {
    const subtreeIds = new Set(envelopeSubtreeIds(envelopeId))
    const relevant = (envelopeMovements ?? [])
      .filter(m => subtreeIds.has(m.envelope_id) && countableIds.has(m.envelope_id) && m.movement_type !== 'interes' && m.date)
      .sort((a, b) => (a.date as string).localeCompare(b.date as string))
    if (relevant.length === 0) return []
    const monthlyDelta = new Map<string, number>()
    for (const m of relevant) {
      const month = (m.date as string).slice(0, 7)
      monthlyDelta.set(month, (monthlyDelta.get(month) ?? 0) + Number(m.amount))
    }
    let running = 0
    return [...monthlyDelta.keys()].sort().map(month => {
      running += monthlyDelta.get(month)!
      return { date: `${month}-01`, value: running }
    })
  }

  // Cumulative extra-principal-paid trend for a debt-paydown goal, same
  // payments/cutoff rule as its current_amount above.
  function computeLoanTrend(loanId: string, createdAtDate: string): { date: string; value: number }[] {
    const payments = (extraPaymentsByLoan[loanId] ?? [])
      .filter(p => p.date >= createdAtDate)
      .sort((a, b) => a.date.localeCompare(b.date))
    let running = 0
    return payments.map(p => {
      running += p.amount
      return { date: p.date, value: running }
    })
  }

  // Compute current_amount, monthly rhythm, and last-checkin staleness for each goal
  const enrichedGoals = (goals ?? []).map(g => {
    let currentAmount = 0
    let monthlyRhythm = 0
    const history = checkinsByGoal[g.id] ?? []
    const totalSource = g.linked_total_source as GoalTotalSource | null

    // How this goal's value has actually moved over time — computed before
    // monthlyRhythm below so a totalSource goal can derive its rhythm from
    // this same real series instead of checkins it likely never gets (its
    // current_amount is auto-fed, not manually logged). Envelope: balance
    // replayed monthly from envelope_movements. Loan: extra payments summed
    // cumulatively. totalSource: the real monthly net_worth_snapshots row.
    // Manual: this goal's own checkin log.
    let trend: { date: string; value: number }[] = []
    if (g.linked_envelope_id) {
      trend = computeEnvelopeTrend(g.linked_envelope_id)
    } else if (g.linked_loan_id) {
      const createdAtDate = ((g as { created_at?: string }).created_at ?? '').slice(0, 10)
      trend = computeLoanTrend(g.linked_loan_id, createdAtDate)
    } else if (totalSource) {
      const valueOf = totalSourceTrendValue[totalSource]
      trend = (netWorthSnapshotRows ?? []).map(r => ({ date: r.snapshot_date as string, value: valueOf(r) }))
    } else if (!g.linked_bucket_id) {
      trend = history.map(h => ({ date: h.checkin_date, value: h.amount_crc }))
    }

    if (g.linked_envelope_id) {
      currentAmount = envelopeBalanceMap[g.linked_envelope_id] ?? 0
      monthlyRhythm = envelopeMonthlyRhythm[g.linked_envelope_id] ?? 0
    } else if (g.linked_bucket_id) {
      currentAmount = bucketMap[g.linked_bucket_id] ?? 0
      // For buckets we don't compute rhythm (no movement history available here)
      monthlyRhythm = 0
    } else if (g.linked_loan_id) {
      const createdAtDate = ((g as { created_at?: string }).created_at ?? '').slice(0, 10)
      const payments = (extraPaymentsByLoan[g.linked_loan_id] ?? []).filter(p => p.date >= createdAtDate)
      currentAmount = payments.reduce((s, p) => s + p.amount, 0)
      const recentPayments = payments.filter(p => p.date >= threeMonthsAgo)
      monthlyRhythm = recentPayments.reduce((s, p) => s + p.amount, 0) / 3
    } else if (totalSource) {
      currentAmount = totalSourceMap[totalSource] ?? 0
      // Prefer the real recent trend over checkins — an auto-fed total
      // rarely gets manual checkins, so without this a goal like this would
      // never get a rhythm (or a projection) at all. Uses up to the last 6
      // monthly deltas (not just last-vs-first over 3 months) and drops
      // outlier months via robustMonthlyRate, so a one-off intervention
      // (e.g. a lump-sum withdrawal) doesn't get projected forward as the
      // ongoing rate while a genuine sustained trend still comes through.
      if (trend.length >= 2) {
        const recent = trend.slice(-7)
        const deltas: number[] = []
        for (let i = 1; i < recent.length; i++) deltas.push(recent[i].value - recent[i - 1].value)
        monthlyRhythm = robustMonthlyRate(deltas)
      } else if (history.length >= 2) {
        const first = history[0]
        const last = history[history.length - 1]
        const daysBetween = (new Date(last.checkin_date).getTime() - new Date(first.checkin_date).getTime()) / MS_PER_DAY
        if (daysBetween >= 1) monthlyRhythm = (last.amount_crc - first.amount_crc) / (daysBetween / 30)
      }
    } else {
      currentAmount = Number(g.manual_current_amount_crc ?? 0)
      // Rhythm from checkin history: total change from first to last checkin, spread
      // over the months between them. Needs at least 2 checkins on different days.
      if (history.length >= 2) {
        const first = history[0]
        const last = history[history.length - 1]
        const daysBetween = (new Date(last.checkin_date).getTime() - new Date(first.checkin_date).getTime()) / MS_PER_DAY
        if (daysBetween >= 1) {
          monthlyRhythm = (last.amount_crc - first.amount_crc) / (daysBetween / 30)
        }
      }
    }

    const lastCheckinDate = history.length > 0 ? history[history.length - 1].checkin_date : null
    const daysSinceCheckin = lastCheckinDate
      ? Math.floor((new Date(todayStr).getTime() - new Date(lastCheckinDate).getTime()) / MS_PER_DAY)
      : null

    const referenceEnvelopeId = g.reference_envelope_id as string | null
    const referenceEnvelope = referenceEnvelopeId
      ? (envelopes ?? []).find(e => e.id === referenceEnvelopeId)
      : null

    return {
      id: g.id,
      name: g.name,
      goal_type: g.goal_type as string,
      target_amount_crc: Number(g.target_amount_crc ?? 0),
      target_date: g.target_date as string | null,
      manual_current_amount_crc: g.manual_current_amount_crc != null ? Number(g.manual_current_amount_crc) : null,
      linked_envelope_id: g.linked_envelope_id as string | null,
      linked_bucket_id: g.linked_bucket_id as string | null,
      linked_total_source: totalSource,
      linked_loan_id: g.linked_loan_id as string | null,
      reference_envelope_id: referenceEnvelopeId,
      reference_envelope_name: referenceEnvelope?.name ?? null,
      reference_envelope_balance: referenceEnvelopeId ? (envelopeBalanceMap[referenceEnvelopeId] ?? 0) : null,
      is_active: g.is_active,
      sort_order: g.sort_order,
      current_amount: currentAmount,
      monthly_rhythm: monthlyRhythm,
      last_checkin_date: lastCheckinDate,
      days_since_checkin: daysSinceCheckin,
      serves: g.serves as 'vision' | 'anti_vision' | null,
      trend,
    }
  })

  return (
    <div className="p-4 md:p-8 max-w-4xl mx-auto">
      <MetasView
        goals={enrichedGoals}
        envelopes={(envelopes ?? []).map(e => ({
          id: e.id,
          name: e.name,
          color: e.color as string | null,
          custodio: e.custodio as string | null,
          parent_envelope_id: e.parent_envelope_id,
        }))}
        buckets={(buckets ?? []).map(b => ({
          id: b.id,
          name: b.name,
          current_amount: Number(b.current_amount ?? 0),
          currency_code: b.currency_code,
        }))}
        totalSources={totalSourceMap}
        loans={(loans ?? []).map(l => ({ id: l.id, name: l.name, lender: l.lender ?? '' }))}
        lifeVision={config?.life_vision ?? null}
        lifeAntiVision={config?.life_anti_vision ?? null}
        exchangeRate={exchangeRate}
      />
    </div>
  )
}
