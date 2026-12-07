import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'
import { RevisionView } from './RevisionView'

export default async function RevisionPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()
  const currentYear = new Date().getFullYear()

  const [
    { data: goals },
    { data: thisYearReview },
    { data: priorYearReview },
  ] = await Promise.all([
    admin
      .from('goals')
      .select('id, name, target_amount_crc, target_date, manual_current_amount_crc, linked_envelope_id, linked_bucket_id')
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
  ])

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
      />
    </div>
  )
}
