'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'

export type RungTriggerType = 'pct_gain' | 'price' | 'cost_recovery'

export type SellPlanRung = {
  id: string
  sort_order: number
  trigger_type: RungTriggerType
  trigger_value: number | null
  sell_pct: number | null
  executed: boolean
  executed_at: string | null
  executed_qty: number | null
  executed_price: number | null
  notes: string | null
}

export type SellPlan = {
  id: string
  account_id: string
  symbol: string
  notes: string | null
  rungs: SellPlanRung[]
}

// One plan per (account, symbol) — mirrors account_positions' own unique key,
// so a plan always lines up with exactly the position it's for.
export async function getSellPlans(accountId: string): Promise<SellPlan[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return []

  const admin = createAdminClient()
  const { data: plans } = await admin
    .from('crypto_sell_plans')
    .select('id, account_id, symbol, notes')
    .eq('user_id', user.id)
    .eq('account_id', accountId)
  if (!plans || plans.length === 0) return []

  const { data: rungs } = await admin
    .from('crypto_sell_plan_rungs')
    .select('id, plan_id, sort_order, trigger_type, trigger_value, sell_pct, executed, executed_at, executed_qty, executed_price, notes')
    .in('plan_id', plans.map(p => p.id))
    .order('sort_order')

  const rungsByPlan = new Map<string, SellPlanRung[]>()
  for (const r of rungs ?? []) {
    const arr = rungsByPlan.get(r.plan_id) ?? []
    arr.push({
      id: r.id,
      sort_order: r.sort_order,
      trigger_type: r.trigger_type as RungTriggerType,
      trigger_value: r.trigger_value != null ? Number(r.trigger_value) : null,
      sell_pct: r.sell_pct != null ? Number(r.sell_pct) : null,
      executed: r.executed,
      executed_at: r.executed_at,
      executed_qty: r.executed_qty != null ? Number(r.executed_qty) : null,
      executed_price: r.executed_price != null ? Number(r.executed_price) : null,
      notes: r.notes,
    })
    rungsByPlan.set(r.plan_id, arr)
  }

  return plans.map(p => ({ ...p, rungs: rungsByPlan.get(p.id) ?? [] }))
}

export async function createSellPlan(accountId: string, symbol: string): Promise<{ error: string | null; id?: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('crypto_sell_plans')
    .insert({ user_id: user.id, account_id: accountId, symbol })
    .select('id')
    .single()
  if (error) return { error: error.message }
  revalidatePath('/inversiones')
  return { error: null, id: data.id }
}

export async function deleteSellPlan(planId: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('crypto_sell_plans').delete().eq('id', planId).eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/inversiones')
  return { error: null }
}

export type AddRungInput = {
  plan_id: string
  trigger_type: RungTriggerType
  trigger_value?: number | null  // required for pct_gain/price, must be absent for cost_recovery
  sell_pct?: number | null       // required for pct_gain/price, must be absent for cost_recovery
  notes?: string
}

function validateRungShape(input: Pick<AddRungInput, 'trigger_type' | 'trigger_value' | 'sell_pct'>): string | null {
  if (input.trigger_type === 'cost_recovery') {
    if (input.trigger_value != null || input.sell_pct != null) {
      return 'Un peldaño de "recuperar costo" no lleva % de ganancia ni % a vender — se calcula solo'
    }
    return null
  }
  if (input.trigger_value == null || input.trigger_value <= 0) return 'Falta el valor del disparador (% de ganancia o precio objetivo)'
  if (input.sell_pct == null || input.sell_pct <= 0 || input.sell_pct > 100) return 'El % a vender debe estar entre 0 y 100'
  return null
}

export async function addRung(input: AddRungInput): Promise<{ error: string | null; id?: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const shapeError = validateRungShape(input)
  if (shapeError) return { error: shapeError }

  const admin = createAdminClient()
  const { data: existing } = await admin
    .from('crypto_sell_plan_rungs')
    .select('sort_order')
    .eq('plan_id', input.plan_id)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle()
  const nextOrder = (existing?.sort_order ?? -1) + 1

  const { data, error } = await admin
    .from('crypto_sell_plan_rungs')
    .insert({
      user_id: user.id,
      plan_id: input.plan_id,
      sort_order: nextOrder,
      trigger_type: input.trigger_type,
      trigger_value: input.trigger_value ?? null,
      sell_pct: input.sell_pct ?? null,
      notes: input.notes?.trim() || null,
    })
    .select('id')
    .single()
  if (error) return { error: error.message }
  revalidatePath('/inversiones')
  return { error: null, id: data.id }
}

export type UpdateRungInput = {
  id: string
  trigger_type?: RungTriggerType
  trigger_value?: number | null
  sell_pct?: number | null
  notes?: string | null
}

// Only touches a rung that hasn't fired yet — once marked executed it's a
// record of what you actually did, not a live plan parameter to keep editing.
export async function updateRung(input: UpdateRungInput): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { data: current } = await admin
    .from('crypto_sell_plan_rungs')
    .select('trigger_type, trigger_value, sell_pct, executed')
    .eq('id', input.id)
    .eq('user_id', user.id)
    .maybeSingle()
  if (!current) return { error: 'Peldaño no encontrado' }
  if (current.executed) return { error: 'Ese peldaño ya se ejecutó — no se puede editar, solo revertir' }

  const merged = {
    trigger_type: input.trigger_type ?? (current.trigger_type as RungTriggerType),
    trigger_value: input.trigger_value !== undefined ? input.trigger_value : (current.trigger_value != null ? Number(current.trigger_value) : null),
    sell_pct: input.sell_pct !== undefined ? input.sell_pct : (current.sell_pct != null ? Number(current.sell_pct) : null),
  }
  const shapeError = validateRungShape(merged)
  if (shapeError) return { error: shapeError }

  const patch: {
    trigger_type: RungTriggerType
    trigger_value: number | null
    sell_pct: number | null
    notes?: string | null
  } = { ...merged }
  if (input.notes !== undefined) patch.notes = input.notes?.trim() || null

  const { error } = await admin.from('crypto_sell_plan_rungs').update(patch).eq('id', input.id).eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/inversiones')
  return { error: null }
}

export async function deleteRung(rungId: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('crypto_sell_plan_rungs').delete().eq('id', rungId).eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/inversiones')
  return { error: null }
}

export async function markRungExecuted(
  rungId: string,
  input: { executed_qty: number; executed_price: number; executed_at: string },
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  if (!input.executed_qty || input.executed_qty <= 0) return { error: 'Cantidad inválida' }
  if (!input.executed_price || input.executed_price <= 0) return { error: 'Precio inválido' }

  const admin = createAdminClient()
  const { error } = await admin
    .from('crypto_sell_plan_rungs')
    .update({
      executed: true,
      executed_at: input.executed_at,
      executed_qty: input.executed_qty,
      executed_price: input.executed_price,
    })
    .eq('id', rungId)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/inversiones')
  return { error: null }
}

// Undoes a mis-click — clears the execution record so the rung goes back to
// pending instead of leaving a dangling "executed" row the user can't fix.
export async function unmarkRungExecuted(rungId: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin
    .from('crypto_sell_plan_rungs')
    .update({ executed: false, executed_at: null, executed_qty: null, executed_price: null })
    .eq('id', rungId)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/inversiones')
  return { error: null }
}
