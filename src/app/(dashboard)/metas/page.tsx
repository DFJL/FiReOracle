import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'
import { MetasView } from './MetasView'

export default async function MetasPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()

  const [
    { data: goals },
    { data: envelopes },
    { data: buckets },
    { data: config },
  ] = await Promise.all([
    admin
      .from('goals')
      .select('id, name, goal_type, target_amount_crc, target_date, manual_current_amount_crc, linked_envelope_id, linked_bucket_id, is_active, sort_order, serves')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('sort_order'),
    admin
      .from('savings_envelopes')
      .select('id, name, color')
      .eq('user_id', user.id)
      .eq('is_active', true),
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
  ])

  // Fetch envelope movements for all linked envelopes in one query
  const linkedEnvelopeIds = (goals ?? [])
    .map(g => g.linked_envelope_id)
    .filter((id): id is string => !!id)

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

  // Fetch envelope movements grouped by month for projection rhythm (last 3 months)
  // We need per-envelope monthly sums for the last 3 months
  const now = new Date()
  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 3, 1)
    .toISOString()
    .slice(0, 10)

  const envelopeMonthlyRhythm: Record<string, number> = {}
  if (linkedEnvelopeIds.length > 0) {
    const { data: recentMovements } = await admin
      .from('envelope_movements')
      .select('envelope_id, amount, created_at')
      .in('envelope_id', linkedEnvelopeIds)
      .gte('created_at', threeMonthsAgo)

    // Sum positive deposits per envelope over last 3 months, divide by 3
    const envelopeDepositSums: Record<string, number> = {}
    for (const m of recentMovements ?? []) {
      const amt = Number(m.amount)
      if (amt > 0) {
        envelopeDepositSums[m.envelope_id] = (envelopeDepositSums[m.envelope_id] ?? 0) + amt
      }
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

  // Compute current_amount, monthly rhythm, and last-checkin staleness for each goal
  const enrichedGoals = (goals ?? []).map(g => {
    let currentAmount = 0
    let monthlyRhythm = 0
    const history = checkinsByGoal[g.id] ?? []

    if (g.linked_envelope_id) {
      currentAmount = envelopeBalances[g.linked_envelope_id] ?? 0
      monthlyRhythm = envelopeMonthlyRhythm[g.linked_envelope_id] ?? 0
    } else if (g.linked_bucket_id) {
      currentAmount = bucketMap[g.linked_bucket_id] ?? 0
      // For buckets we don't compute rhythm (no movement history available here)
      monthlyRhythm = 0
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

    return {
      id: g.id,
      name: g.name,
      goal_type: g.goal_type as string,
      target_amount_crc: Number(g.target_amount_crc ?? 0),
      target_date: g.target_date as string | null,
      manual_current_amount_crc: g.manual_current_amount_crc != null ? Number(g.manual_current_amount_crc) : null,
      linked_envelope_id: g.linked_envelope_id as string | null,
      linked_bucket_id: g.linked_bucket_id as string | null,
      is_active: g.is_active,
      sort_order: g.sort_order,
      current_amount: currentAmount,
      monthly_rhythm: monthlyRhythm,
      last_checkin_date: lastCheckinDate,
      days_since_checkin: daysSinceCheckin,
      serves: g.serves as 'vision' | 'anti_vision' | null,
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
        }))}
        buckets={(buckets ?? []).map(b => ({
          id: b.id,
          name: b.name,
          current_amount: Number(b.current_amount ?? 0),
          currency_code: b.currency_code,
        }))}
        lifeVision={config?.life_vision ?? null}
        lifeAntiVision={config?.life_anti_vision ?? null}
      />
    </div>
  )
}
