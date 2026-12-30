import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { TarjetasView } from './TarjetasView'
import { getAguinaldoAllocationOptions, type AguinaldoAllocationOption } from '@/app/actions/creditCards'
import { getActiveSelfLoanOptions, type SelfLoanOption } from '@/app/actions/selfLoans'
import { ModuleTabs } from '@/components/ModuleTabs'

export type { AguinaldoAllocationOption, SelfLoanOption }

export type CardCharge = {
  id: string
  date: string
  vendor: string | null
  concept: string | null
  category_code: string | null
  amount: number           // always CRC (same convention as /transactions)
  currency_code: string
  amount_usd: number | null
  exchange_rate_used: number | null
  notes: string | null
  status: 'pending' | 'paid'
  paid_envelope_id: string | null
  paid_envelope_name: string | null
  aguinaldo_label: string | null
  aguinaldo_allocation_id: string | null
  suggested_envelope_id: string | null
  suggested_envelope_name: string | null
  statement_label: string | null
}

export type CardOverview = {
  id: string
  name: string
  custodio: string | null
  last4: string | null
  statementCutoffDay: number | null
  pendingCRC: number
  pendingUSD: number
  paidCRC: number
  paidUSD: number
  charges: CardCharge[]
}

export type LeafEnvelope = { id: string; name: string; custodio: string | null; displayName: string }
export type CategoryOption = { code: string; name: string; group_gasto: string; parent_code: string | null }

export default async function TarjetasPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()

  const [{ data: cardAccounts }, { data: envelopes }, { data: categories }, aguinaldoOptions, selfLoanOptions] = await Promise.all([
    admin.from('financial_accounts')
      .select('id, name, custodio, last4, statement_cutoff_day')
      .eq('user_id', user.id)
      .eq('account_type', 'credit_card')
      .eq('is_active', true)
      .order('name'),
    admin.from('savings_envelopes')
      .select('id, name, custodio, parent_envelope_id')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('sort_order'),
    admin.from('transaction_categories')
      .select('code, name, group_gasto, parent_code')
      .eq('is_active', true)
      .eq('category_type', 'expense')
      .order('sort_order'),
    getAguinaldoAllocationOptions(),
    getActiveSelfLoanOptions(),
  ])

  const cardIds = (cardAccounts ?? []).map(c => c.id)

  const { data: txRows } = cardIds.length > 0
    ? await admin.from('transactions')
        .select('id, date, vendor, concept, category_code, amount, currency_code, amount_usd, exchange_rate_used, account_id, notes, suggested_envelope_id, statement_label')
        .eq('user_id', user.id)
        .in('account_id', cardIds)
        .eq('movement_type', 'expense')
        .order('date', { ascending: false })
    : { data: [] as never[] }

  const txIds = (txRows ?? []).map(t => t.id)

  const [{ data: movRows }, { data: aguItems }] = txIds.length > 0
    ? await Promise.all([
        admin.from('envelope_movements')
          .select('source_tx_id, envelope_id')
          .in('source_tx_id', txIds),
        admin.from('aguinaldo_allocation_items')
          .select('linked_transaction_id, allocation_id, aguinaldo_allocations(label)')
          .in('linked_transaction_id', txIds),
      ])
    : [{ data: [] as never[] }, { data: [] as never[] }]

  const aguinaldoLabelByTx: Record<string, string> = {}
  const aguinaldoAllocationIdByTx: Record<string, string> = {}
  for (const it of aguItems ?? []) {
    const txId = (it as { linked_transaction_id?: string | null }).linked_transaction_id
    const allocationId = (it as { allocation_id?: string | null }).allocation_id
    const alloc = (it as { aguinaldo_allocations?: { label?: string } | { label?: string }[] | null }).aguinaldo_allocations
    const label = Array.isArray(alloc) ? alloc[0]?.label : alloc?.label
    if (txId && label) aguinaldoLabelByTx[txId] = label
    if (txId && allocationId) aguinaldoAllocationIdByTx[txId] = allocationId
  }

  const envelopeNameById: Record<string, string> = {}
  for (const e of envelopes ?? []) envelopeNameById[e.id] = e.name
  const envelopeIdByTx: Record<string, string> = {}
  for (const m of movRows ?? []) {
    if (m.source_tx_id) envelopeIdByTx[m.source_tx_id as string] = m.envelope_id as string
  }

  const chargesByCard: Record<string, CardCharge[]> = {}
  for (const tx of txRows ?? []) {
    const paidEnvelopeId = envelopeIdByTx[tx.id] ?? null
    const suggestedEnvelopeId = (tx as { suggested_envelope_id?: string | null }).suggested_envelope_id ?? null
    const charge: CardCharge = {
      id: tx.id,
      date: tx.date as string,
      vendor: tx.vendor,
      concept: tx.concept,
      category_code: tx.category_code,
      amount: Number(tx.amount),
      currency_code: tx.currency_code ?? 'CRC',
      amount_usd: tx.amount_usd !== null ? Number(tx.amount_usd) : null,
      exchange_rate_used: tx.exchange_rate_used !== null && tx.exchange_rate_used !== undefined ? Number(tx.exchange_rate_used) : null,
      notes: tx.notes,
      status: paidEnvelopeId ? 'paid' : 'pending',
      paid_envelope_id: paidEnvelopeId,
      paid_envelope_name: paidEnvelopeId ? (envelopeNameById[paidEnvelopeId] ?? null) : null,
      aguinaldo_label: aguinaldoLabelByTx[tx.id] ?? null,
      aguinaldo_allocation_id: aguinaldoAllocationIdByTx[tx.id] ?? null,
      suggested_envelope_id: suggestedEnvelopeId,
      suggested_envelope_name: suggestedEnvelopeId ? (envelopeNameById[suggestedEnvelopeId] ?? null) : null,
      statement_label: (tx as { statement_label?: string | null }).statement_label ?? null,
    }
    const accId = tx.account_id as string
    ;(chargesByCard[accId] ??= []).push(charge)
  }

  const parentIds = new Set((envelopes ?? []).filter(e => e.parent_envelope_id !== null).map(e => e.parent_envelope_id as string))
  const nameById = new Map((envelopes ?? []).map(e => [e.id, e.name as string]))
  const leafEnvelopes: LeafEnvelope[] = (envelopes ?? [])
    .filter(e => !parentIds.has(e.id))
    .map(e => {
      const parentName = e.parent_envelope_id ? (nameById.get(e.parent_envelope_id) ?? null) : null
      return {
        id: e.id,
        name: e.name,
        custodio: (e as { custodio?: string | null }).custodio ?? null,
        displayName: parentName ? `${parentName} › ${e.name}` : e.name,
      }
    })

  const cards: CardOverview[] = (cardAccounts ?? []).map(c => {
    const charges = (chargesByCard[c.id] ?? []).sort((a, b) => b.date.localeCompare(a.date))
    let pendingCRC = 0, pendingUSD = 0, paidCRC = 0, paidUSD = 0
    for (const ch of charges) {
      const isUSD = ch.currency_code === 'USD'
      if (ch.status === 'pending') {
        if (isUSD) pendingUSD += ch.amount_usd ?? 0; else pendingCRC += ch.amount
      } else {
        if (isUSD) paidUSD += ch.amount_usd ?? 0; else paidCRC += ch.amount
      }
    }
    return {
      id: c.id,
      name: c.name,
      custodio: c.custodio,
      last4: c.last4,
      statementCutoffDay: c.statement_cutoff_day,
      pendingCRC, pendingUSD, paidCRC, paidUSD,
      charges,
    }
  })

  const categoryOptions: CategoryOption[] = (categories ?? []).map(c => ({
    code: c.code, name: c.name, group_gasto: c.group_gasto ?? 'personal', parent_code: c.parent_code,
  }))

  return (
    <>
      <div className="px-4 md:px-8 pt-4 md:pt-8 max-w-3xl mx-auto">
        <ModuleTabs active="tarjetas" />
      </div>
      <TarjetasView cards={cards} leafEnvelopes={leafEnvelopes} categories={categoryOptions} aguinaldoOptions={aguinaldoOptions} selfLoanOptions={selfLoanOptions} />
    </>
  )
}
