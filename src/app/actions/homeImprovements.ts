'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'

export type HomeImprovementStatus = 'idea' | 'priorizado' | 'en_curso' | 'hecho'

export type HomeImprovementItem = {
  id: string
  title: string
  notes: string | null
  estimated_amount: number | null
  currency_code: 'CRC' | 'USD'
  urgency: number
  impact: number
  status: HomeImprovementStatus
  envelope_id: string | null
  created_at: string
  completed_at: string | null
}

export type AddHomeImprovementItemInput = {
  title: string
  notes?: string | null
  estimated_amount?: number | null
  currency_code?: 'CRC' | 'USD'
  urgency?: number
  impact?: number
  envelope_id?: string | null
}

export async function addHomeImprovementItem(input: AddHomeImprovementItemInput): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  if (!input.title.trim()) return { error: 'El título es requerido' }

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_items').insert({
    user_id: user.id,
    title: input.title.trim(),
    notes: input.notes?.trim() || null,
    estimated_amount: input.estimated_amount ?? null,
    currency_code: input.currency_code ?? 'CRC',
    urgency: input.urgency ?? 3,
    impact: input.impact ?? 3,
    envelope_id: input.envelope_id || null,
  } as never)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

export type UpdateHomeImprovementItemInput = {
  id: string
  title?: string
  notes?: string | null
  estimated_amount?: number | null
  currency_code?: 'CRC' | 'USD'
  urgency?: number
  impact?: number
  envelope_id?: string | null
}

export async function updateHomeImprovementItem(input: UpdateHomeImprovementItemInput): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const patch: Record<string, unknown> = {}
  if (input.title !== undefined) {
    if (!input.title.trim()) return { error: 'El título es requerido' }
    patch.title = input.title.trim()
  }
  if (input.notes !== undefined) patch.notes = input.notes?.trim() || null
  if (input.estimated_amount !== undefined) patch.estimated_amount = input.estimated_amount
  if (input.currency_code !== undefined) patch.currency_code = input.currency_code
  if (input.urgency !== undefined) patch.urgency = input.urgency
  if (input.impact !== undefined) patch.impact = input.impact
  if (input.envelope_id !== undefined) patch.envelope_id = input.envelope_id || null

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_items').update(patch as never).eq('id', input.id).eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

// Dedicated from updateHomeImprovementItem since moving through the kanban
// also needs to stamp/clear completed_at — a plain field edit never touches it.
export async function setHomeImprovementItemStatus(id: string, status: HomeImprovementStatus): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_items')
    .update({ status, completed_at: status === 'hecho' ? new Date().toISOString() : null } as never)
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

export async function deleteHomeImprovementItem(id: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('home_improvement_items').delete().eq('id', id).eq('user_id', user.id)
  if (error) return { error: error.message }

  revalidatePath('/presupuesto')
  return { error: null }
}
