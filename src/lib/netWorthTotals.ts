import type { createAdminClient } from '@/lib/supabase/admin'
import { countableEnvelopeIds, sumLiquid } from '@/lib/envelopeBalances'
import { computeBucketTotals, type ConceptMap } from '@/lib/bucketBalance'

export type NetWorthTotals = {
  liquid_crc: number
  invested_crc: number
  iliquid_crc: number
  liabilities_crc: number
  // Added for goal auto-funding (/metas) and the /liquidez headline — kept
  // additive so the two existing callers (progreso/page.tsx, the monthly
  // snapshot cron) that only destructure the four fields above are untouched.
  invested_non_pension_crc: number  // invested_crc minus ROP/FCL/Pensión Voluntaria buckets
  // Fiat liquid_crc plus anything the portfolio model (/inversiones) treats
  // as "Liquidez" too — idle brokerage cash and any bucket/asset/position
  // reclassified to the 'cash' category there (e.g. a stablecoin position).
  // Mirrors PortfolioModelPanel's cashAmount + holdingsFor('cash') exactly,
  // including its deliberate double-count against invested_crc: a stablecoin
  // still sits inside its bucket/account's own balance too, same as today's
  // live portfolio model.
  liquidez_total_crc: number
  patrimonio_total_crc: number  // net worth: liquid + invested + iliquid − liabilities
  // Per-bucket balances, straight from the loop below that already computes
  // each one to build totalInvested — added for the Zero Audit's
  // concentration check so it never needs its own copy of this dispatch
  // (snapshot_based vs. concept/vendor-based balance).
  bucketBreakdown: { id: string; name: string; balanceCrc: number; liquidityTier: string }[]
}

/**
 * Mirrors the live computation in patrimonio/page.tsx (bucket balances,
 * liquidez, activos ilíquidos, pasivos) so a snapshot can be captured
 * without a manual "photo" of the page.
 */
export async function computeNetWorthTotals(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  asOfDate?: string, // 'YYYY-MM-DD' — restrict transactions/movements to this date or earlier; omit for "as of now"
): Promise<NetWorthTotals> {
  const [
    { data: bucketRows },
    { data: txs },
    { data: movements },
    { data: envelopes },
    { data: assetRows },
    { data: liabilityRows },
    { data: loansRaw },
  ] = await Promise.all([
    admin.from('user_investment_buckets')
      .select('id, name, bucket_type, vendors, concept_map, account_id, display_category, baseline_date, baseline_value_crc, portfolio_model_category, liquidity_tier')
      .eq('user_id', userId)
      .eq('is_active', true),
    (() => {
      let q = admin.from('transactions')
        .select('date, vendor, concept, movement_type, expense_group, is_settlement, is_passive_income, amount, investment_bucket_id')
        .eq('user_id', userId)
        .not('amount', 'is', null)
        // PostgREST caps unpaginated selects at 1000 rows silently — this user
        // has ~8,800 transactions, so this was quietly truncating.
        .range(0, 49999)
      if (asOfDate) q = q.lte('date', asOfDate)
      return q
    })(),
    (() => {
      let q = admin.from('envelope_movements')
        .select('amount, movement_type, envelope_id')
        .eq('user_id', userId)
      if (asOfDate) q = q.lte('date', asOfDate)
      return q
    })(),
    admin.from('savings_envelopes')
      .select('id, parent_envelope_id')
      .eq('user_id', userId)
      .eq('is_active', true),
    admin.from('assets')
      .select('id, value_crc, is_investable, loan_id, portfolio_model_category')
      .eq('user_id', userId)
      .eq('is_active', true),
    admin.from('liabilities')
      .select('current_balance')
      .eq('user_id', userId)
      .eq('is_active', true),
    admin.from('loans')
      .select('id, current_balance, currency_code')
      .eq('user_id', userId)
      .eq('is_active', true),
  ])

  // Manually-tracked pension/retirement items (net_worth_items, category
  // 'invertido' — OPC/ROP values not captured by any transaction-based
  // bucket) — patrimonio/page.tsx adds these to its own activos total, so
  // this canonical function has to as well or the auto snapshot cron (which
  // calls only this function) silently undercounts activos the moment a
  // user adds one of these. Same dedup rule as page.tsx: each item_name is
  // a running value corrected over time via new dated rows, not a sum of
  // all of them — take only the latest row per item_name (as of asOfDate).
  const { data: investedItemsRaw } = await (() => {
    let q = admin.from('net_worth_items')
      .select('item_name, value_crc, snapshot_date')
      .eq('user_id', userId)
      .eq('category', 'invertido')
    if (asOfDate) q = q.lte('snapshot_date', asOfDate)
    return q.order('snapshot_date', { ascending: false })
  })()
  const seenItemNames = new Set<string>()
  let itemsInvertido = 0
  for (const item of investedItemsRaw ?? []) {
    if (seenItemNames.has(item.item_name)) continue
    seenItemNames.add(item.item_name)
    itemsInvertido += Number(item.value_crc)
  }

  const exchangeRate = await import('@/lib/exchange-rate').then(m => m.fetchExchangeRate())

  // account_positions has no history (it's overwritten on each sync, unlike
  // account_balance_snapshots) — fine here since it only feeds the
  // best-effort stablecoin/idle-cash figures below, not the core totals.
  const snapshotBuckets = (bucketRows ?? []).filter(b => b.bucket_type === 'snapshot_based' && b.account_id)
  const snapshotResults = await Promise.all(
    snapshotBuckets.map(async b => {
      let q = admin
        .from('account_balance_snapshots')
        .select('real_balance')
        .eq('account_id', b.account_id!)
      if (asOfDate) q = q.lte('snapshot_date', asOfDate)
      const [{ data }, { data: positions }] = await Promise.all([
        q.order('snapshot_date', { ascending: false }).limit(1).maybeSingle(),
        admin.from('account_positions')
          .select('market_value_usd, portfolio_model_category')
          .eq('account_id', b.account_id!),
      ])
      return {
        id: b.id,
        balance: data?.real_balance ? Number(data.real_balance) : 0,
        positions: (positions ?? []).map(p => ({
          market_value_usd: Number(p.market_value_usd),
          category: p.portfolio_model_category as string | null,
        })),
      }
    })
  )
  const snapshotBalances: Record<string, number> = Object.fromEntries(snapshotResults.map(r => [r.id, r.balance]))

  const liquidBalance = sumLiquid(movements ?? [], countableEnvelopeIds(envelopes ?? []))

  // Manual OPC/ROP entries (itemsInvertido) count as pension, same as a
  // bucket tagged display_category 'invertido' — excluded from the
  // "Inversiones" goal/display total, which is meant to be actionable
  // growth money, not forced retirement savings.
  let totalInvested = itemsInvertido
  let pensionTotal = itemsInvertido
  let cashTaggedBucketsCrc = 0
  const bucketBreakdown: { id: string; name: string; balanceCrc: number; liquidityTier: string }[] = []
  for (const def of bucketRows ?? []) {
    const bal = def.bucket_type === 'snapshot_based'
      ? snapshotBalances[def.id] ?? 0
      : computeBucketTotals(
          { ...def, concept_map: def.concept_map as unknown as ConceptMap | null },
          txs ?? []
        ).balance
    totalInvested += bal
    bucketBreakdown.push({ id: def.id, name: def.name, balanceCrc: bal, liquidityTier: def.liquidity_tier ?? 'liquid' })
    if (def.display_category === 'invertido') pensionTotal += bal
    // Snapshot-based buckets are represented via their individual positions
    // instead (a brokerage/crypto account can hold several categories at
    // once) — only a concept/vendor-based bucket's category applies to its
    // whole balance, mirroring PortfolioModelPanel's modelBuckets filter.
    if (def.bucket_type !== 'snapshot_based' && def.portfolio_model_category === 'cash') {
      cashTaggedBucketsCrc += bal
    }
  }
  const investedNonPensionTotal = totalInvested - pensionTotal

  const loanBalanceById = new Map(
    (loansRaw ?? []).map(l => [l.id, l.currency_code === 'USD' ? Number(l.current_balance) * exchangeRate.sell : Number(l.current_balance)])
  )
  const iliquidTotal = (assetRows ?? []).reduce((s, a) => s + Number(a.value_crc), 0)
  const cashTaggedAssetsCrc = (assetRows ?? [])
    .filter(a => a.is_investable && a.portfolio_model_category === 'cash')
    .reduce((s, a) => s + (Number(a.value_crc) - (a.loan_id ? loanBalanceById.get(a.loan_id) ?? 0 : 0)), 0)

  let brokerageIdleCash = 0
  let cashTaggedPositionsCrc = 0
  for (const r of snapshotResults) {
    const posTotalUsd = r.positions.reduce((s, p) => s + p.market_value_usd, 0)
    brokerageIdleCash += Math.max(0, r.balance - posTotalUsd * exchangeRate.sell)
    cashTaggedPositionsCrc += r.positions
      .filter(p => p.category === 'cash')
      .reduce((s, p) => s + p.market_value_usd * exchangeRate.sell, 0)
  }
  const stablecoinCashExtra = brokerageIdleCash + cashTaggedBucketsCrc + cashTaggedAssetsCrc + cashTaggedPositionsCrc

  const loansCRCTotal = (loansRaw ?? []).reduce((s, l) =>
    s + (l.currency_code === 'USD' ? Number(l.current_balance) * exchangeRate.sell : Number(l.current_balance)), 0)
  const manualLiabTotal = (liabilityRows ?? []).reduce((s, l) => s + Number(l.current_balance), 0)
  const liabilitiesTotal = loansCRCTotal + manualLiabTotal

  return {
    liquid_crc: liquidBalance,
    invested_crc: totalInvested,
    iliquid_crc: iliquidTotal,
    liabilities_crc: liabilitiesTotal,
    invested_non_pension_crc: investedNonPensionTotal,
    liquidez_total_crc: liquidBalance + stablecoinCashExtra,
    patrimonio_total_crc: liquidBalance + totalInvested + iliquidTotal - liabilitiesTotal,
    bucketBreakdown,
  }
}
