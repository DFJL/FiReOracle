'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'

export type GoalType = 'retirement' | 'purchase' | 'education' | 'emergency' | 'travel' | 'other'
export type GoalServes = 'vision' | 'anti_vision'
export type GoalTotalSource = 'liquidez' | 'inversiones' | 'patrimonio'

export type GoalInput = {
  name: string
  goal_type: GoalType
  target_amount_crc: number
  target_date?: string | null
  manual_current_amount_crc?: number | null
  linked_envelope_id?: string | null
  linked_bucket_id?: string | null
  linked_total_source?: GoalTotalSource | null
  // Debt-paydown goals: current_amount = sum of that loan's extra/
  // discretionary principal payments (isExtraLoanPrincipalPayment) dated on
  // or after the goal's own created_at — a regular scheduled installment
  // isn't progress toward "pay down extra", so it's excluded the same way
  // /progreso excludes it from lifestyle burn.
  linked_loan_id?: string | null
  serves?: GoalServes | null
  // Purely informational — shown alongside a goal (e.g. "abono extra" to a
  // loan) as a reference for its potential impact, without taking over
  // current_amount the way linked_envelope_id does.
  reference_envelope_id?: string | null
}

export async function createGoal(input: GoalInput) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()

  // Get next sort_order
  const { data: existing } = await admin
    .from('goals')
    .select('sort_order')
    .eq('user_id', user.id)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle()

  const sort_order = (existing?.sort_order ?? 0) + 1

  const { data: inserted, error } = await admin.from('goals').insert({
    user_id: user.id,
    name: input.name.trim(),
    goal_type: input.goal_type,
    target_amount_crc: input.target_amount_crc,
    target_date: input.target_date ?? null,
    manual_current_amount_crc: input.manual_current_amount_crc ?? null,
    linked_envelope_id: input.linked_envelope_id ?? null,
    linked_bucket_id: input.linked_bucket_id ?? null,
    linked_total_source: input.linked_total_source ?? null,
    linked_loan_id: input.linked_loan_id ?? null,
    reference_envelope_id: input.reference_envelope_id ?? null,
    serves: input.serves ?? null,
    is_active: true,
    sort_order,
  }).select('id').single()

  if (error) return { error: error.message }

  // Seed an initial checkin so pace/projection math has a starting point,
  // even for manual goals that won't get another one until the user logs it.
  await admin.from('goal_checkins').insert({
    goal_id: inserted.id,
    user_id: user.id,
    amount_crc: input.manual_current_amount_crc ?? 0,
  })

  revalidatePath('/metas')
  return { error: null }
}

export async function logGoalCheckin(goalId: string, amountCrc: number, note?: string | null) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()

  const { data: goal, error: goalError } = await admin
    .from('goals')
    .select('id, linked_envelope_id, linked_bucket_id, linked_total_source, linked_loan_id')
    .eq('id', goalId)
    .eq('user_id', user.id)
    .maybeSingle()
  if (goalError) return { error: goalError.message }
  if (!goal) return { error: 'Meta no encontrada' }

  const { error: checkinError } = await admin.from('goal_checkins').insert({
    goal_id: goalId,
    user_id: user.id,
    amount_crc: amountCrc,
    note: note?.trim() || null,
  })
  if (checkinError) return { error: checkinError.message }

  // Only manual-funded goals store their current amount on the goal row —
  // envelope/bucket/total-source-linked goals derive it live, so a checkin
  // there is just a log entry.
  if (!goal.linked_envelope_id && !goal.linked_bucket_id && !goal.linked_total_source && !goal.linked_loan_id) {
    const { error: updateError } = await admin
      .from('goals')
      .update({ manual_current_amount_crc: amountCrc, updated_at: new Date().toISOString() })
      .eq('id', goalId)
      .eq('user_id', user.id)
    if (updateError) return { error: updateError.message }
  }

  revalidatePath('/metas')
  return { error: null }
}

export async function updateGoal(id: string, input: GoalInput & { is_active?: boolean }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()

  const isManual = !input.linked_envelope_id && !input.linked_bucket_id && !input.linked_total_source && !input.linked_loan_id
  if (isManual && input.manual_current_amount_crc != null) {
    const { data: prev } = await admin
      .from('goals')
      .select('manual_current_amount_crc')
      .eq('id', id)
      .eq('user_id', user.id)
      .maybeSingle()
    if (prev && Number(prev.manual_current_amount_crc ?? 0) !== Number(input.manual_current_amount_crc)) {
      await admin.from('goal_checkins').insert({
        goal_id: id,
        user_id: user.id,
        amount_crc: input.manual_current_amount_crc,
      })
    }
  }

  const { error } = await admin
    .from('goals')
    .update({
      name: input.name.trim(),
      goal_type: input.goal_type,
      target_amount_crc: input.target_amount_crc,
      target_date: input.target_date ?? null,
      manual_current_amount_crc: input.manual_current_amount_crc ?? null,
      linked_envelope_id: input.linked_envelope_id ?? null,
      linked_bucket_id: input.linked_bucket_id ?? null,
      linked_total_source: input.linked_total_source ?? null,
      linked_loan_id: input.linked_loan_id ?? null,
      reference_envelope_id: input.reference_envelope_id ?? null,
      serves: input.serves ?? null,
      is_active: input.is_active ?? true,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/metas')
  return { error: null }
}

export async function updateLifeVision(vision: string, antiVision: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin
    .from('user_financial_config')
    .update({
      life_vision: vision.trim() || null,
      life_anti_vision: antiVision.trim() || null,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/metas')
  return { error: null }
}

export async function deleteGoal(id: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin
    .from('goals')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/metas')
  return { error: null }
}
