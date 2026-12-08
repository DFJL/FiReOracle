'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { revalidatePath } from 'next/cache'
import { fetchExchangeRate } from '@/lib/exchange-rate'

export type AguinaldoAllocation = {
  id: string
  year: number
  label: string
  amount: number
  real_amount: number | null
  group_name: string | null
  category_code: string | null
  envelope_id: string | null
  sort_order: number
  currency_code: 'CRC' | 'USD'
}

export type AguinaldoGrossSalaryEntry = {
  id: string
  pay_date: string
  gross_amount: number
  notes: string | null
}

export type AguinaldoAllocationItem = {
  id: string
  allocation_id: string
  item_date: string
  description: string
  amount: number
  executed: boolean
  currency_code: 'CRC' | 'USD'
}

// ── Allocations (plan: where the aguinaldo goes) ───────────────────────────────

export async function addAguinaldoAllocation(
  year: number,
  label: string,
  amount: number,
  envelopeId: string | null,
  groupName: string | null,
  sortOrder: number,
  currencyCode: 'CRC' | 'USD' = 'CRC',
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_allocations').insert({
    user_id: user.id,
    year,
    label,
    amount,
    envelope_id: envelopeId,
    group_name: groupName,
    sort_order: sortOrder,
    currency_code: currencyCode,
  })
  if (error) return { error: error.message }
  revalidatePath('/presupuesto')
  return { error: null }
}

export async function updateAguinaldoAllocation(
  id: string,
  data: {
    label?: string
    amount?: number
    real_amount?: number | null
    envelope_id?: string | null
    group_name?: string | null
    category_code?: string | null
    currency_code?: 'CRC' | 'USD'
  },
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_allocations')
    .update({ ...data, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/presupuesto')
  return { error: null }
}

export async function deleteAguinaldoAllocation(id: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_allocations')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/presupuesto')
  return { error: null }
}

// Swaps sort_order with the adjacent line within the same group — reordering
// is scoped per group, not the whole flat list, so moving a line within
// "regalos" never jumps it into "ahorros".
export async function moveAguinaldoAllocation(
  id: string,
  year: number,
  direction: 'up' | 'down',
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { data: rows, error: fetchErr } = await admin.from('aguinaldo_allocations')
    .select('id, group_name, sort_order')
    .eq('user_id', user.id)
    .eq('year', year)
    .order('sort_order')
  if (fetchErr) return { error: fetchErr.message }

  const target = (rows ?? []).find(r => r.id === id)
  if (!target) return { error: 'No encontrado' }

  const siblings = (rows ?? []).filter(r => r.group_name === target.group_name)
  const idx = siblings.findIndex(r => r.id === id)
  const swapIdx = direction === 'up' ? idx - 1 : idx + 1
  if (swapIdx < 0 || swapIdx >= siblings.length) return { error: null }

  const other = siblings[swapIdx]
  const { error: e1 } = await admin.from('aguinaldo_allocations')
    .update({ sort_order: other.sort_order }).eq('id', target.id).eq('user_id', user.id)
  if (e1) return { error: e1.message }
  const { error: e2 } = await admin.from('aguinaldo_allocations')
    .update({ sort_order: target.sort_order }).eq('id', other.id).eq('user_id', user.id)
  if (e2) return { error: e2.message }

  revalidatePath('/presupuesto')
  return { error: null }
}

// ── Allocation items (bitácora: what's already been bought/committed
// against a rubro, before the aguinaldo itself lands) ──────────────────────
// `real_amount` on the parent allocation is kept as the sum of its EXECUTED
// items only — an item logged as still-planned (executed=false) stays
// visible in the bitácora without yet counting as "gastado", so the
// bitácora can double as a wishlist/commitment log, not just a receipt log.
// Items can carry their own currency_code independent of the line's — e.g. a
// CRC-budgeted line can still log one purchase paid in USD — so once any
// items exist, real_amount is kept normalized to CRC (at the day's tipo de
// cambio) rather than in the line's own currency, since summing mixed
// currencies needs a common unit anyway.

async function syncAllocationRealAmount(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  allocationId: string,
): Promise<void> {
  const { data: items } = await admin
    .from('aguinaldo_allocation_items')
    .select('amount, currency_code')
    .eq('allocation_id', allocationId)
    .eq('user_id', userId)
    .eq('executed', true)
  const tcRate = (await fetchExchangeRate()).sell
  const total = (items ?? []).reduce(
    (s, i) => s + (i.currency_code === 'USD' ? Number(i.amount) * tcRate : Number(i.amount)),
    0,
  )
  await admin.from('aguinaldo_allocations')
    .update({ real_amount: total, updated_at: new Date().toISOString() })
    .eq('id', allocationId)
    .eq('user_id', userId)
}

export async function addAguinaldoAllocationItem(
  allocationId: string,
  itemDate: string,
  description: string,
  amount: number,
  executed: boolean = true,
  currencyCode: 'CRC' | 'USD' = 'CRC',
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_allocation_items').insert({
    user_id: user.id,
    allocation_id: allocationId,
    item_date: itemDate,
    description,
    amount,
    executed,
    currency_code: currencyCode,
  })
  if (error) return { error: error.message }
  await syncAllocationRealAmount(admin, user.id, allocationId)
  revalidatePath('/presupuesto')
  return { error: null }
}

export async function toggleAguinaldoAllocationItemExecuted(
  id: string,
  allocationId: string,
  executed: boolean,
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_allocation_items')
    .update({ executed })
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  await syncAllocationRealAmount(admin, user.id, allocationId)
  revalidatePath('/presupuesto')
  return { error: null }
}

// Bulk version of the above, for the allocation-level ✓ toggle: a line that
// has bitácora items marks/unmarks all of them at once instead of writing
// real_amount directly (which syncAllocationRealAmount would just overwrite
// on the next item change anyway).
export async function setAllAguinaldoAllocationItemsExecuted(
  allocationId: string,
  executed: boolean,
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_allocation_items')
    .update({ executed })
    .eq('allocation_id', allocationId)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  await syncAllocationRealAmount(admin, user.id, allocationId)
  revalidatePath('/presupuesto')
  return { error: null }
}

export async function deleteAguinaldoAllocationItem(
  id: string,
  allocationId: string,
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_allocation_items')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  await syncAllocationRealAmount(admin, user.id, allocationId)
  revalidatePath('/presupuesto')
  return { error: null }
}

// ── Gross salary ledger (base for the legal estimate — isolated from
// `transactions`/income metrics everywhere else in the app; read only by
// this feature's calculation) ───────────────────────────────────────────────

export async function addGrossSalaryEntry(
  payDate: string,
  grossAmount: number,
  notes: string | null,
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_gross_salary').insert({
    user_id: user.id,
    pay_date: payDate,
    gross_amount: grossAmount,
    notes,
  })
  if (error) return { error: error.message }
  revalidatePath('/presupuesto')
  return { error: null }
}

export async function updateGrossSalaryEntry(
  id: string,
  data: { pay_date?: string; gross_amount?: number; notes?: string | null },
): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_gross_salary')
    .update(data)
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/presupuesto')
  return { error: null }
}

export async function deleteGrossSalaryEntry(id: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autorizado' }

  const admin = createAdminClient()
  const { error } = await admin.from('aguinaldo_gross_salary')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/presupuesto')
  return { error: null }
}
