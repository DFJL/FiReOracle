import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { redirect } from 'next/navigation'
import type { BucketData, BucketTx, BucketTxType, SellPlan, RungTriggerType } from './buckets'
import { PortfolioView } from './PortfolioView'
import { PortfolioHistory } from './PortfolioHistory'
import type { HistoryPoint, HistorySeries } from './PortfolioHistory'
import { PortfolioYield } from './PortfolioYield'
import { PortfolioAnalysis, type MonthlyContribution, type MonthlyIncome, type EnvelopeCluster } from './PortfolioAnalysis'
import { PortfolioModelPanel, type BucketOption, type AssetOption, type PositionOption } from './PortfolioModelPanel'
import { RentalPerformanceSection, type RentalAssetView } from './RentalPerformanceSection'
import { PortfolioTabs } from './PortfolioTabs'
import { getPortfolioTargets } from '@/app/actions/portfolio'
import { fetchExchangeRate } from '@/lib/exchange-rate'
import { countableEnvelopeIds, sumLiquid } from '@/lib/envelopeBalances'
import { computeBucketTotals, classifyBucketTx, normalizeVendor, type ConceptMap } from '@/lib/bucketBalance'
import { computeAutoMilestones, manualMilestones, mergeMilestones } from '@/lib/milestones'
import { computeRentalPerformance, interpolatePropertyValue } from '@/lib/rentalPerformance'
import type { PortfolioModelCategory } from '@/lib/portfolioModel'

const LIQUID_KEY = '__liquidez__'

export default async function InversionesPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()

  const [
    { data: bucketRows },
    { data: txs },
    { data: movements },
    { data: envelopes },
    { data: yieldRows },
    { data: incomeTxs },
    { data: categories },
    { data: lifeEventRows },
    { data: assetRows },
    { data: loanRows },
    { data: modelTargetRows },
    { data: loanPaymentRows },
  ] = await Promise.all([
    admin
      .from('user_investment_buckets')
      .select('id, bucket_type, name, industry, color, vendors, concept_map, account_id, sort_order, baseline_date, baseline_value_crc, portfolio_model_category, liquidity_tier')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('sort_order'),
    admin
      .from('transactions')
      .select('id, vendor, concept, category_code, movement_type, expense_group, is_settlement, is_passive_income, amount, date, investment_bucket_id')
      .eq('user_id', user.id)
      .not('amount', 'is', null)
      // Supabase/PostgREST caps unpaginated selects at 1000 rows by default —
      // silently, with no error. A single user here already has ~8,800
      // transactions, so every unpatched call like this one was quietly
      // replaying on <12% of the real ledger.
      .range(0, 49999),
    admin
      .from('envelope_movements')
      .select('amount, date, movement_type, envelope_id')
      .eq('user_id', user.id),
    admin
      .from('savings_envelopes')
      .select('id, name, custodio, color, parent_envelope_id, sort_order, envelope_type')
      .eq('user_id', user.id)
      .eq('is_active', true)
      .order('sort_order'),
    admin
      .from('investment_yield_history')
      .select('product_name, year_month, yield_usd, invested_usd, yield_pct, exchange_rate, source, bucket_id')
      .eq('user_id', user.id)
      .order('year_month', { ascending: true }),
    admin
      .from('transactions')
      .select('date, amount, movement_type')
      .eq('user_id', user.id)
      .eq('movement_type', 'income')
      .not('amount', 'is', null)
      .range(0, 49999),
    admin.from('transaction_categories')
      .select('code, parent_code')
      .eq('is_active', true),
    admin.from('life_events')
      .select('id, date, label')
      .eq('user_id', user.id)
      .order('date', { ascending: true }),
    admin.from('assets')
      .select('id, name, value_crc, as_of_date, is_investable, is_rental, loan_id, purchase_price_crc, purchase_date, purchase_price_usd, value_usd, portfolio_model_category')
      .eq('user_id', user.id).eq('is_active', true),
    admin.from('loans')
      .select('id, current_balance, currency_code, interest_rate, end_date')
      .eq('user_id', user.id),
    admin.from('portfolio_model_targets')
      .select('category, target_pct')
      .eq('user_id', user.id),
    // Real historical loan balances (vs. the loan's single current_balance)
    // — used to build a real, not modeled, debt line for the real-estate
    // equity history below.
    admin.from('loan_payments')
      .select('loan_id, payment_date, balance_before, balance_after')
      .eq('user_id', user.id)
      // Same-day rows (e.g. an "extra" paydown alongside the normal
      // installment) chain balance_before→balance_after in entry order —
      // created_at as the tiebreaker keeps that chain intact instead of an
      // unstable default order scrambling which balance "wins" for the day.
      .order('payment_date', { ascending: true })
      .order('created_at', { ascending: true }),
  ])

  const milestones = mergeMilestones(
    computeAutoMilestones(txs ?? [], categories ?? []),
    manualMilestones(lifeEventRows ?? []),
  )

  // Authoritative history. Replaying transaction deltas cannot reconstruct what
  // a bucket held before it existed: ROP & FCL and Pensión Voluntaria carry years
  // of value but were migrated with a single seed dated 2026-07-01, so a replayed
  // series sits at zero and then steps up by ₡40.9M. net_worth_snapshots holds the
  // real monthly position back to 2018 and always included those funds, so the
  // headline lines are taken from it and the replay is only a fallback for months
  // it does not cover.
  const { data: nwSnapshots } = await admin
    .from('net_worth_snapshots')
    .select('snapshot_date, invested_crc, liquid_crc')
    .eq('user_id', user.id)
    .order('snapshot_date', { ascending: true })

  const snapshotInvestedByMonth: Record<string, number> = {}
  const snapshotLiquidByMonth: Record<string, number> = {}
  const snapshotTotalByMonth: Record<string, number> = {}
  for (const s of nwSnapshots ?? []) {
    if (!s.snapshot_date) continue
    // Later snapshot within a month wins (a month-end cut supersedes an earlier one)
    const m = s.snapshot_date.slice(0, 7)
    // Full total (pension included) on purpose: invested_non_pension_crc only
    // has a real split from 2026-07 on (no historical pension balances to
    // backfill it before that), so using it here would draw a fake cliff in
    // the middle of the line instead of the smooth real history this page
    // has always shown. /metas and /patrimonio need the non-pension figure
    // for their own math and accept that cliff; this page is a full-portfolio
    // view and doesn't need to.
    snapshotInvestedByMonth[m] = Number(s.invested_crc ?? 0)
    snapshotLiquidByMonth[m]   = Number(s.liquid_crc ?? 0)
    snapshotTotalByMonth[m]    = Number(s.invested_crc ?? 0) + Number(s.liquid_crc ?? 0)
  }

  const exchangeRate = await fetchExchangeRate()

  // Real estate equity: the loan side has real history (loan_payments,
  // every payment's balance_after, back to 2018) — no modeling needed,
  // same "last known real value carried forward" pattern as the bucket
  // lines above. The value side still has only a single appraisal
  // (assets.value_crc/as_of_date, no asset_value_history rows for this
  // property), so that part stays an interpolation between purchase price
  // and that one known value — labeled "(estimado)" in the legend because
  // of that half, not the debt.
  const REAL_ESTATE_KEY = '__inmuebles__'
  const REAL_ESTATE_COLOR = '#b45309'
  const realEstateAssetRows = (assetRows ?? []).filter(a => a.is_rental)
  const loanBalanceHistoryByLoan: Record<string, { date: string; balance: number }[]> = {}
  const firstBalanceBeforeByLoan: Record<string, number> = {}
  for (const p of loanPaymentRows ?? []) {
    if (!p.loan_id || !p.payment_date) continue
    if (!(p.loan_id in firstBalanceBeforeByLoan)) firstBalanceBeforeByLoan[p.loan_id] = Number(p.balance_before)
    ;(loanBalanceHistoryByLoan[p.loan_id] ??= []).push({ date: p.payment_date, balance: Number(p.balance_after) })
  }
  function loanBalanceAt(loan: NonNullable<typeof loanRows>[number], targetDateStr: string): number {
    const history = loanBalanceHistoryByLoan[loan.id]
    if (!history?.length) return Number(loan.current_balance ?? 0)
    // History is already sorted ascending (query order) — last payment on
    // or before the target date wins; before the earliest recorded
    // payment, carry its balance_before back rather than assume zero debt.
    let result: number | null = null
    for (const h of history) {
      if (h.date > targetDateStr) break
      result = h.balance
    }
    return result ?? firstBalanceBeforeByLoan[loan.id] ?? Number(loan.current_balance ?? 0)
  }
  const realEstateDetails = realEstateAssetRows.map(a => ({
    purchaseValueCrc: Number(a.purchase_price_crc ?? 0),
    purchaseDate: a.purchase_date,
    currentValueCrc: Number(a.value_crc ?? 0),
    asOfDate: a.as_of_date ?? new Date().toISOString().slice(0, 10),
    loan: a.loan_id ? (loanRows ?? []).find(l => l.id === a.loan_id) ?? null : null,
  }))
  function realEstateEquityAt(targetDate: Date): number {
    const targetDateStr = targetDate.toISOString().slice(0, 10)
    return realEstateDetails.reduce((sum, re) => {
      if (!re.purchaseDate || !re.purchaseValueCrc) return sum
      const value = interpolatePropertyValue(re.purchaseValueCrc, re.purchaseDate, re.currentValueCrc, re.asOfDate, targetDate)
      if (value <= 0) return sum
      let loanBalanceCrc = 0
      if (re.loan) {
        const native = loanBalanceAt(re.loan, targetDateStr)
        loanBalanceCrc = (re.loan.currency_code ?? 'CRC') === 'USD' ? native * exchangeRate.sell : native
      }
      return sum + (value - loanBalanceCrc)
    }, 0)
  }

  // Real, manually-verified per-bucket monthly values (source: 'imported') —
  // preferred over the transaction replay for any month they cover, same
  // principle as snapshotInvestedByMonth above but per bucket instead of
  // portfolio-wide. A 'computed' row (written by computeYieldHistory) never
  // overrides anything; only a human-verified 'imported' one does.
  const realBucketMonthByBucket: Record<string, Record<string, number>> = {}
  for (const r of yieldRows ?? []) {
    if (r.source !== 'imported' || !r.bucket_id || !r.year_month) continue
    const m = String(r.year_month).slice(0, 7)
    const crc = Number(r.invested_usd) * Number(r.exchange_rate)
    ;(realBucketMonthByBucket[r.bucket_id] ??= {})[m] = crc
  }

  // Fetch snapshot balances + positions + history for snapshot_based buckets
  const snapshotBuckets = (bucketRows ?? []).filter(b => b.bucket_type === 'snapshot_based' && b.account_id)
  const snapshotResults = await Promise.all(
    snapshotBuckets.map(async b => {
      const [{ data: history }, { data: positions }] = await Promise.all([
        admin
          .from('account_balance_snapshots')
          .select('snapshot_date, real_balance, real_balance_native')
          .eq('account_id', b.account_id!)
          .order('snapshot_date', { ascending: false }),
        admin
          .from('account_positions')
          .select('id, symbol, quantity, market_value_usd, avg_cost_usd, portfolio_model_category')
          .eq('account_id', b.account_id!)
          .order('market_value_usd', { ascending: false }),
      ])
      const latest = history?.[0]
      return {
        id: b.id,
        bucketName: b.name,
        balance: latest?.real_balance ? Number(latest.real_balance) : 0,
        balanceNative: latest?.real_balance_native != null ? Number(latest.real_balance_native) : null,
        history: (history ?? []).map(h => ({
          date: h.snapshot_date,
          balance: Number(h.real_balance),
          balanceNative: h.real_balance_native != null ? Number(h.real_balance_native) : null,
        })),
        positions: (positions ?? []).map(p => ({
          id: p.id,
          symbol: p.symbol,
          quantity: Number(p.quantity),
          market_value_usd: Number(p.market_value_usd),
          avg_cost_usd: p.avg_cost_usd != null ? Number(p.avg_cost_usd) : null,
          category: (p.portfolio_model_category ?? null) as PortfolioModelCategory | null,
        })),
      }
    })
  )
  const snapshotBalances: Record<string, number> = Object.fromEntries(snapshotResults.map(r => [r.id, r.balance]))
  const snapshotBalanceNative: Record<string, number | null> = Object.fromEntries(snapshotResults.map(r => [r.id, r.balanceNative]))
  const snapshotHistory: Record<string, typeof snapshotResults[number]['history']> = Object.fromEntries(snapshotResults.map(r => [r.id, r.history]))
  const snapshotPositions: Record<string, typeof snapshotResults[number]['positions']> = Object.fromEntries(snapshotResults.map(r => [r.id, r.positions]))

  // Real balance per bucket per month, for the trend chart — history is
  // sorted newest-first, so the first hit per month is the latest snapshot
  // within it ("later snapshot within a month wins", same rule as
  // snapshotInvestedByMonth above).
  const snapshotBucketByMonth: Record<string, Record<string, number>> = {}
  for (const b of snapshotBuckets) {
    const monthMap: Record<string, number> = {}
    for (const h of snapshotHistory[b.id] ?? []) {
      const m = h.date.slice(0, 7)
      if (monthMap[m] === undefined) monthMap[m] = h.balance
    }
    snapshotBucketByMonth[b.id] = monthMap
  }

  const { data: snapshotAccounts } = snapshotBuckets.length > 0
    ? await admin.from('financial_accounts').select('id, currency_code')
        .in('id', snapshotBuckets.map(b => b.account_id!))
    : { data: [] }
  const accountCurrencyById: Record<string, string> = Object.fromEntries(
    (snapshotAccounts ?? []).map(a => [a.id, a.currency_code])
  )

  // Take-profit sell plans (one per account+symbol) — fetched once for the
  // user, then grouped per account below, same N+1-avoidance pattern as
  // snapshotAccounts above.
  const { data: sellPlanRows } = await admin
    .from('crypto_sell_plans')
    .select('id, account_id, symbol, notes')
    .eq('user_id', user.id)
  const sellPlanRungsByPlan: Record<string, SellPlan['rungs']> = {}
  if (sellPlanRows && sellPlanRows.length > 0) {
    const { data: rungRows } = await admin
      .from('crypto_sell_plan_rungs')
      .select('id, plan_id, sort_order, trigger_type, trigger_value, sell_pct, executed, executed_at, executed_qty, executed_price, notes')
      .in('plan_id', sellPlanRows.map(p => p.id))
      .order('sort_order')
    for (const r of rungRows ?? []) {
      const arr = sellPlanRungsByPlan[r.plan_id] ?? []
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
      sellPlanRungsByPlan[r.plan_id] = arr
    }
  }
  const sellPlansByAccount: Record<string, SellPlan[]> = {}
  for (const p of sellPlanRows ?? []) {
    const arr = sellPlansByAccount[p.account_id] ?? []
    arr.push({ id: p.id, account_id: p.account_id, symbol: p.symbol, notes: p.notes, rungs: sellPlanRungsByPlan[p.id] ?? [] })
    sellPlansByAccount[p.account_id] = arr
  }

  // Canonical envelope rule, shared with /liquidez, /patrimonio and /auditoria
  const countableIds = countableEnvelopeIds(envelopes ?? [])
  const liquidBalance = sumLiquid(movements ?? [], countableIds)

  // Per-leaf envelope balances for drilldown
  const envelopeBalances: Record<string, number> = {}
  for (const m of movements ?? []) {
    if (m.movement_type === 'interes') continue
    if (!countableIds.has(m.envelope_id)) continue
    envelopeBalances[m.envelope_id] = (envelopeBalances[m.envelope_id] ?? 0) + Number(m.amount)
  }

  type EnvEntry = { id: string; name: string; color: string | null; balance: number }
  type CustodioGroup = { name: string; total: number; envelopes: EnvEntry[] }
  const custodioMap: Record<string, CustodioGroup> = {}
  for (const env of envelopes ?? []) {
    if (!countableIds.has(env.id)) continue
    const cust = (env as { id: string; name: string; custodio: string; color: string | null; parent_envelope_id: string | null; sort_order: number | null }).custodio
    if (!custodioMap[cust]) custodioMap[cust] = { name: cust, total: 0, envelopes: [] }
    const balance = envelopeBalances[env.id] ?? 0
    custodioMap[cust].total += balance
    custodioMap[cust].envelopes.push({
      id: env.id,
      name: (env as { id: string; name: string; custodio: string; color: string | null; parent_envelope_id: string | null; sort_order: number | null }).name,
      color: (env as { id: string; name: string; custodio: string; color: string | null; parent_envelope_id: string | null; sort_order: number | null }).color ?? null,
      balance,
    })
  }
  const liquidBreakdown: CustodioGroup[] = Object.values(custodioMap)
    .map(g => ({
      ...g,
      envelopes: g.envelopes
        .filter(e => Math.round(e.balance) !== 0)
        .sort((a, b) => b.balance - a.balance),
    }))
    .sort((a, b) => b.total - a.total)

  // Snapshot_based buckets fed by DeFiReTracker (vs. ones synced by hand, like
  // IBKR) get the ownership-%/live-sync panel instead of the manual form.
  const { data: cryptoLinkedBucketRows } = await admin
    .from('crypto_portfolio_links')
    .select('bucket_id, portfolio_id, ownership_pct')
    .eq('user_id', user.id)
    .eq('is_active', true)
  const cryptoLinkedBucketIds = new Set((cryptoLinkedBucketRows ?? []).map(r => r.bucket_id))

  // Real capital flow (DCA to/from another bucket, IBKR funding sells) for a
  // crypto-linked bucket only ever lives in crypto.transactions — it's never
  // mirrored into public.transactions, unlike the earn-based "rendimientos"
  // computeBucketTotals picks up below. Deposits/liquidaciones tiles would
  // otherwise always read $0.00 for every crypto-linked bucket, regardless
  // of real DCA activity.
  const cryptoFlowCrcByBucket: Record<string, { deposits: number; liquidaciones: number }> = {}
  if (cryptoLinkedBucketRows && cryptoLinkedBucketRows.length > 0) {
    const cryptoAdmin = createSupabaseClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false }, db: { schema: 'crypto' } }
    )
    const portfolioIds = [...new Set(cryptoLinkedBucketRows.map(r => r.portfolio_id))]
    const { data: cryptoFlowTxs } = await cryptoAdmin
      .from('transactions')
      .select('portfolio_id, type, qty, price_usd, fee_usd, funds_bucket_id')
      .in('portfolio_id', portfolioIds)
      .range(0, 49999)

    for (const link of cryptoLinkedBucketRows) {
      const pct = Number(link.ownership_pct) / 100
      let depositsUsd = 0, liquidacionesUsd = 0
      for (const t of (cryptoFlowTxs ?? []) as { portfolio_id: string; type: string; qty: number; price_usd: number; fee_usd: number | null; funds_bucket_id: string | null }[]) {
        if (t.portfolio_id !== link.portfolio_id) continue
        const qty = Number(t.qty), price = Number(t.price_usd), fee = Number(t.fee_usd ?? 0)
        if (t.type === 'transfer_in' || t.type === 'deposit') depositsUsd += (qty * price + fee) * pct
        else if (t.type === 'transfer_out') liquidacionesUsd += (qty * price - fee) * pct
        else if (t.type === 'sell' && t.funds_bucket_id) liquidacionesUsd += (qty * price - fee) * pct
      }
      const acc = cryptoFlowCrcByBucket[link.bucket_id] ?? { deposits: 0, liquidaciones: 0 }
      acc.deposits += depositsUsd * exchangeRate.sell
      acc.liquidaciones += liquidacionesUsd * exchangeRate.sell
      cryptoFlowCrcByBucket[link.bucket_id] = acc
    }
  }

  // "Rendimientos" for a snapshot_based bucket must be the total-return
  // number (yield_usd: balance-delta, includes unrealized price swings),
  // never the computeYieldHistory mirror — that mirror now carries
  // realized_income_usd for crypto-linked buckets (real earn-only passive
  // income, for /progreso), a different number on purpose. Summed straight
  // from investment_yield_history instead of through the mirror/
  // computeBucketTotals round-trip, CRC-converted via each row's own
  // exchange_rate (the rate at the time that month was computed, not
  // today's).
  const yieldUsdCrcByBucket: Record<string, number> = {}
  for (const r of (yieldRows ?? []) as { bucket_id: string | null; yield_usd: number; exchange_rate: number }[]) {
    if (!r.bucket_id) continue
    yieldUsdCrcByBucket[r.bucket_id] = (yieldUsdCrcByBucket[r.bucket_id] ?? 0) + Number(r.yield_usd) * Number(r.exchange_rate)
  }

  // Compute bucket balances (current)
  const buckets: BucketData[] = (bucketRows ?? []).map(def => {
    if (def.bucket_type === 'snapshot_based') {
      const balance = snapshotBalances[def.id] ?? 0
      // Deposits/liquidaciones still come from public.transactions (manually-
      // tagged entries) plus the crypto.transactions flow added on top, since
      // that's the one thing never mirrored there. Rendimientos comes
      // straight from investment_yield_history (yieldUsdCrcByBucket above),
      // not from this mirror-derived total.
      const totals = computeBucketTotals({ ...def, concept_map: def.concept_map as unknown as ConceptMap | null }, txs ?? [])
      const flow = cryptoFlowCrcByBucket[def.id]
      const rendimientoCrc = yieldUsdCrcByBucket[def.id] ?? 0
      return {
        key: def.id,
        name: def.name,
        industry: def.industry ?? '',
        color: def.color ?? '#888',
        vendors: [],
        deposits: totals.deposits + (flow?.deposits ?? 0),
        liquidaciones: totals.liquidaciones + (flow?.liquidaciones ?? 0),
        rendimientos: 0,
        passiveValuation: rendimientoCrc,
        markToMarketLoss: totals.markToMarketLoss,
        directSpend: totals.directSpend,
        balance, valorizationNet: rendimientoCrc - totals.markToMarketLoss,
        balanceNative: snapshotBalanceNative[def.id] ?? undefined,
        balanceHistory: snapshotHistory[def.id] ?? [],
        positions: snapshotPositions[def.id] ?? [],
        sellPlans: def.account_id ? (sellPlansByAccount[def.account_id] ?? []) : [],
        accountId: def.account_id,
        accountCurrency: def.account_id ? (accountCurrencyById[def.account_id] ?? 'CRC') : undefined,
        cryptoLinked: cryptoLinkedBucketIds.has(def.id),
      }
    }

    const { deposits, liquidaciones, rendimientos, passiveValuation, markToMarketLoss, directSpend, balance } =
      computeBucketTotals({ ...def, concept_map: def.concept_map as unknown as ConceptMap | null }, txs ?? [])
    return {
      key: def.id,
      name: def.name,
      industry: def.industry ?? '',
      color: def.color ?? '#888',
      vendors: (def.vendors ?? []) as string[],
      deposits, liquidaciones, rendimientos, passiveValuation, markToMarketLoss, directSpend,
      balance, valorizationNet: passiveValuation - markToMarketLoss,
    }
  })

  const totalInvested = buckets.reduce((s, b) => s + b.balance, 0)
  const totalPatrimony = totalInvested + liquidBalance

  // ── Per-bucket transaction history ──────────────────────────────────────────
  // Snapshot-based buckets don't derive their BALANCE from these — that comes
  // from account_balance_snapshots — but the underlying transactions (a deposit,
  // a wire fee) are still real records worth showing, matched by vendor name
  // or an explicit investment_bucket_id link.
  const bucketTransactions: Record<string, BucketTx[]> = {}
  for (const def of bucketRows ?? []) {
    bucketTransactions[def.id] = []
  }
  for (const tx of txs ?? []) {
    if (!tx.date) continue
    const amt = Number(tx.amount ?? 0)
    for (const def of bucketRows ?? []) {
      const txType = classifyBucketTx({ ...def, concept_map: def.concept_map as unknown as ConceptMap | null }, tx) as BucketTxType | null
      if (txType) {
        bucketTransactions[def.id].push({
          id: tx.id,
          date: tx.date,
          amount: amt,
          concept: tx.concept ?? null,
          vendor: tx.vendor ?? null,
          tx_type: txType,
        })
      }
    }
  }
  for (const id of Object.keys(bucketTransactions)) {
    bucketTransactions[id].sort((a, b) => b.date.localeCompare(a.date))
  }

  // ── Historical monthly computation ──────────────────────────────────────────

  // Step 1: per-bucket monthly deltas (vendor/concept only; snapshot has no history)
  const bucketDefs = (bucketRows ?? []).filter(b => b.bucket_type !== 'snapshot_based')
  const bucketDeltas: Record<string, Record<string, number>> = {}

  for (const def of bucketDefs) {
    const deltas: Record<string, number> = {}
    bucketDeltas[def.id] = deltas

    for (const tx of txs ?? []) {
      if (!tx.date) continue
      const month = tx.date.slice(0, 7)
      const amt = Number(tx.amount ?? 0)
      let delta = 0

      if (def.bucket_type === 'concept_based' && def.concept_map) {
        const cm = def.concept_map as unknown as ConceptMap
        const c = (tx.concept ?? '').toLowerCase()
        const ciIncludes = (arr: string[]) => arr.some(s => s.toLowerCase() === c)
        if ((tx as { investment_bucket_id?: string | null }).investment_bucket_id === def.id) {
          if (tx.movement_type === 'income' && tx.is_settlement) delta = -amt
          else if (tx.expense_group === 'objetivos_financieros' && !tx.is_settlement) delta = amt
          else if (tx.is_passive_income) delta = amt
          // Spent straight from the bucket (e.g. a crypto debit card purchase) —
          // same directSpend case computeBucketTotals subtracts; missing here
          // let real card spend keep inflating this chart's replay.
          else if (tx.movement_type === 'expense') delta = -amt
        } else if (ciIncludes(cm.depositConcepts))       delta = amt
        else if (ciIncludes(cm.rendimientosConcepts))    delta = amt
        else if (ciIncludes(cm.valorizacionConcepts))    delta = amt
        else if (ciIncludes(cm.liquidacionConcepts))     delta = -amt
      } else if (def.bucket_type === 'vendor_based') {
        const txVendor = normalizeVendor(tx.vendor ?? '')
        const vendors = (def.vendors ?? []).map((v: string) => normalizeVendor(v))
        if (!vendors.includes(txVendor)) continue

        if (tx.expense_group === 'objetivos_financieros' && !tx.is_settlement) delta = amt
        else if (tx.is_settlement)                                               delta = -amt
        else if (tx.is_passive_income && tx.movement_type === 'income')          delta = amt
        else if (tx.is_passive_income && !tx.movement_type)                      delta = amt
      }

      if (delta !== 0) deltas[month] = (deltas[month] ?? 0) + delta
    }
  }

  // Step 2: liquidez monthly deltas from envelope_movements (leaf envelopes only, no interes)
  const liquidezDeltas: Record<string, number> = {}
  for (const m of movements ?? []) {
    if (!m.date) continue
    if (m.movement_type === 'interes') continue
    if (!countableIds.has(m.envelope_id)) continue
    const month = m.date.slice(0, 7)
    liquidezDeltas[month] = (liquidezDeltas[month] ?? 0) + Number(m.amount)
  }

  // Step 3: collect all months in range
  const allMonthsSet = new Set<string>()
  for (const deltas of Object.values(bucketDeltas)) Object.keys(deltas).forEach(m => allMonthsSet.add(m))
  Object.keys(liquidezDeltas).forEach(m => allMonthsSet.add(m))
  // Snapshots reach further back than any transaction, so let them set the start
  Object.keys(snapshotInvestedByMonth).forEach(m => allMonthsSet.add(m))
  Object.values(snapshotBucketByMonth).forEach(monthMap => Object.keys(monthMap).forEach(m => allMonthsSet.add(m)))

  const historyPoints: HistoryPoint[] = []

  if (allMonthsSet.size > 0) {
    const earliest = [...allMonthsSet].sort()[0]
    const months: string[] = []
    let cursor = new Date(earliest + '-01')
    const nowStr = new Date().toISOString().slice(0, 7)
    while (cursor.toISOString().slice(0, 7) <= nowStr) {
      months.push(cursor.toISOString().slice(0, 7))
      cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1)
    }

    const running: Record<string, number> = {}
    let runningLiquidez = 0
    // Snapshots are monthly but not guaranteed for every month; carry the last
    // known values forward so the lines have no phantom drops to zero.
    let lastInvested: number | null = null
    let lastLiquid: number | null = null
    let lastTotal: number | null = null

    // Per-bucket real-value anchor: once a month has a verified real value,
    // later un-verified months show `real anchor + replay delta since then`
    // instead of the raw (possibly drifted) cumulative replay — same idea as
    // the baseline on the current total, applied month by month for the chart.
    const bucketLastReal: Record<string, number> = {}
    const bucketReplayAtLastReal: Record<string, number> = {}
    // Snapshot_based buckets (e.g. IBKR) have no transaction replay at all —
    // their balance only ever comes from account_balance_snapshots — so carry
    // the last known real balance forward the same way liquid/invested do,
    // instead of leaving them out of bucketBalances entirely (which is why
    // the trend chart used to show IBKR flat at zero for its whole history).
    const snapshotBucketLast: Record<string, number> = {}

    for (const month of months) {
      for (const def of bucketDefs) {
        running[def.id] = (running[def.id] ?? 0) + (bucketDeltas[def.id]?.[month] ?? 0)
      }
      for (const b of snapshotBuckets) {
        if (snapshotBucketByMonth[b.id]?.[month] !== undefined) snapshotBucketLast[b.id] = snapshotBucketByMonth[b.id][month]
      }
      runningLiquidez += (liquidezDeltas[month] ?? 0)
      if (snapshotInvestedByMonth[month] !== undefined) lastInvested = snapshotInvestedByMonth[month]
      if (snapshotLiquidByMonth[month] !== undefined)   lastLiquid   = snapshotLiquidByMonth[month]
      if (snapshotTotalByMonth[month] !== undefined)    lastTotal    = snapshotTotalByMonth[month]

      const bucketBalances: Record<string, number> = {}
      for (const def of bucketDefs) {
        const real = realBucketMonthByBucket[def.id]?.[month]
        if (real !== undefined) {
          bucketLastReal[def.id] = real
          bucketReplayAtLastReal[def.id] = running[def.id] ?? 0
          bucketBalances[def.id] = real
        } else if (def.id in bucketLastReal) {
          bucketBalances[def.id] = bucketLastReal[def.id] + ((running[def.id] ?? 0) - bucketReplayAtLastReal[def.id])
        } else {
          bucketBalances[def.id] = running[def.id] ?? 0
        }
      }
      for (const b of snapshotBuckets) {
        if (snapshotBucketLast[b.id] !== undefined) bucketBalances[b.id] = snapshotBucketLast[b.id]
      }

      historyPoints.push({
        month,
        balances: {
          ...bucketBalances,
          // envelope_movements only start 2025-01, so replaying them leaves the
          // liquidez line flat at zero for 2018-2024. Snapshots know the real
          // position; fall back to the replay only where no snapshot exists.
          [LIQUID_KEY]: lastLiquid ?? runningLiquidez,
          ...(realEstateAssetRows.length > 0 ? { [REAL_ESTATE_KEY]: realEstateEquityAt(new Date(month + '-15')) } : {}),
        },
        // Authoritative values; the chart falls back to the replayed sum only
        // for months with no snapshot at all.
        ...(lastTotal    !== null ? { total: lastTotal }       : {}),
        ...(lastInvested !== null ? { invested: lastInvested } : {}),
      })
    }
  }

  const historySeries: HistorySeries[] = [
    ...buckets
      .filter(b => b.key !== LIQUID_KEY)
      .map(b => ({ key: b.key, name: b.name, color: b.color })),
    { key: LIQUID_KEY, name: 'Liquidez', color: '#f59e0b' },
    ...(realEstateAssetRows.length > 0 ? [{ key: REAL_ESTATE_KEY, name: 'Bienes inmuebles (valor estimado)', color: REAL_ESTATE_COLOR }] : []),
  ]

  // ── Portfolio analysis data ─────────────────────────────────────────────────

  // Monthly contributions per bucket (deposits only, not returns) — uses the
  // same canonical classifyBucketTx rule as the per-bucket transaction history
  // above. Used to be a hand-copied loop restricted to bucketDefs (non-snapshot
  // buckets only), so IBKR — a snapshot_based bucket that gets real wire
  // deposits — always showed "sin aportes" regardless of what actually
  // happened; classifyBucketTx already knows how to match a snapshot_based
  // bucket's deposits (by investment_bucket_id or vendor name).
  const contributions: MonthlyContribution[] = []
  for (const def of bucketRows ?? []) {
    for (const tx of txs ?? []) {
      if (!tx.date) continue
      const txType = classifyBucketTx({ ...def, concept_map: def.concept_map as unknown as ConceptMap | null }, tx)
      if (txType === 'deposit') {
        contributions.push({ month: tx.date.slice(0, 7), bucketId: def.id, amount: Number(tx.amount ?? 0) })
      }
    }
  }

  // Monthly income
  const incomeByMonth: Record<string, number> = {}
  for (const tx of incomeTxs ?? []) {
    if (!tx.date) continue
    const m = tx.date.slice(0, 7)
    incomeByMonth[m] = (incomeByMonth[m] ?? 0) + Number(tx.amount ?? 0)
  }
  const monthlyIncome: MonthlyIncome[] = Object.entries(incomeByMonth).map(([month, amount]) => ({ month, amount }))

  // Envelope clusters by envelope_type
  type EnvRow = { id: string; name: string; custodio: string; color: string | null; parent_envelope_id: string | null; sort_order: number | null; envelope_type: string | null }
  const envClusters: Record<string, EnvelopeCluster> = {
    liquidez:        { type: 'liquidez',        label: 'Liquidez',        balance: 0, envelopes: [] },
    emergencia:      { type: 'emergencia',       label: 'Emergencia',      balance: 0, envelopes: [] },
    meta_especifica: { type: 'meta_especifica',  label: 'Metas',           balance: 0, envelopes: [] },
    inversion:       { type: 'inversion',        label: 'Inversión',       balance: 0, envelopes: [] },
    sin_tipo:        { type: 'sin_tipo',         label: 'Sin clasificar',  balance: 0, envelopes: [] },
  }
  for (const env of envelopes ?? []) {
    if (!countableIds.has(env.id)) continue
    const balance = envelopeBalances[env.id] ?? 0
    const eType = (env as EnvRow).envelope_type ?? 'sin_tipo'
    const cluster = envClusters[eType] ?? envClusters.sin_tipo
    cluster.balance += balance
    cluster.envelopes.push({
      id: env.id,
      name: (env as EnvRow).name,
      custodio: (env as EnvRow).custodio,
      balance,
    })
  }
  const clusters: EnvelopeCluster[] = Object.values(envClusters)

  // Portfolio targets
  const portfolioTargets = await getPortfolioTargets()

  // ── Tropicalized portfolio model (Golden Butterfly CR) ──────────────────────
  // Real estate counts as NET equity (value minus any linked mortgage), same
  // rule as /progreso and /patrimonio — linked by loan_id, not name-matching.
  const loanBalanceById = new Map(
    (loanRows ?? []).map(l => [
      l.id,
      l.currency_code === 'USD' ? Number(l.current_balance) * exchangeRate.sell : Number(l.current_balance),
    ])
  )
  // Snapshot_based buckets (real brokerage accounts) are excluded here and
  // represented via modelPositions instead — a brokerage account can hold
  // several asset classes at once (a stock ETF and a gold ETF both in IBKR),
  // so the model category has to live on the position, not the whole bucket.
  const modelBuckets: BucketOption[] = buckets
    .filter(b => b.key !== LIQUID_KEY)
    .flatMap(b => {
      const def = (bucketRows ?? []).find(d => d.id === b.key)
      if (def?.bucket_type === 'snapshot_based') return []
      return [{
        id: b.key,
        name: b.name,
        balance: b.balance,
        category: (def?.portfolio_model_category ?? null) as PortfolioModelCategory | null,
      }]
    })
  const modelPositions: PositionOption[] = snapshotResults.flatMap(r =>
    r.positions.map(p => ({
      id: p.id,
      symbol: p.symbol,
      bucketName: r.bucketName,
      amount: p.market_value_usd * exchangeRate.sell,
      category: p.category,
    }))
  )
  // Cash sitting idle in a brokerage account (not tied to any position) is
  // still cash — folded into the same liquidity figure rather than shown as
  // an unclassifiable phantom holding.
  const brokerageIdleCash = snapshotResults.reduce((s, r) => {
    const posTotal = r.positions.reduce((x, p) => x + p.market_value_usd * exchangeRate.sell, 0)
    return s + Math.max(0, r.balance - posTotal)
  }, 0)
  const modelAssets: AssetOption[] = (assetRows ?? [])
    .filter(a => a.is_investable)
    .map(a => {
      const loanBalance = a.loan_id ? loanBalanceById.get(a.loan_id) ?? 0 : 0
      return {
        id: a.id,
        name: a.name,
        netEquity: Number(a.value_crc) - loanBalance,
        category: (a.portfolio_model_category ?? null) as PortfolioModelCategory | null,
      }
    })
  const modelTargets = (modelTargetRows ?? []).map(t => ({
    category: t.category as PortfolioModelCategory,
    target_pct: Number(t.target_pct),
  }))

  const rentalAssets: RentalAssetView[] = (assetRows ?? [])
    .filter(a => a.is_rental)
    .map(a => {
      const loan = (loanRows ?? []).find(l => l.id === a.loan_id) ?? null
      const perf = computeRentalPerformance({
        asset: {
          value_crc: a.value_crc,
          as_of_date: a.as_of_date,
          purchase_price_crc: a.purchase_price_crc,
          purchase_date: a.purchase_date,
          purchase_price_usd: a.purchase_price_usd,
          value_usd: a.value_usd,
        },
        loan,
        txs: txs ?? [],
        fxRate: exchangeRate.sell,
      })
      return {
        id: a.id,
        name: a.name,
        valueCrc: Number(a.value_crc ?? 0),
        equityCrc: perf.equityCrc,
        noiMonthly: perf.noiMonthly,
        dscr: perf.dscr,
        capRate: perf.capRate,
        cashOnCash: perf.cashOnCash,
        appreciationCAGR: perf.appreciationCAGR,
        totalReturn: perf.totalReturn,
      }
    })

  return (
    <div className="p-4 md:p-8 max-w-5xl mx-auto">
      <PortfolioTabs
        resumen={
          <PortfolioView
            buckets={buckets}
            liquidBalance={liquidBalance}
            totalInvested={totalInvested}
            totalPatrimony={totalPatrimony}
            exchangeRate={exchangeRate}
            liquidBreakdown={liquidBreakdown}
            bucketTransactions={bucketTransactions}
            targets={portfolioTargets}
            realEstateItems={rentalAssets.map(a => ({ key: a.id, name: a.name, equity: a.equityCrc }))}
          />
        }
        historial={
          <>
            <PortfolioHistory
              points={historyPoints}
              series={historySeries}
              exchangeRate={exchangeRate}
              milestones={milestones}
            />
            <PortfolioYield
              rows={(yieldRows ?? []).map(r => ({
                product_name: r.product_name as string,
                year_month:   r.year_month as string,
                yield_usd:    Number(r.yield_usd),
                invested_usd: Number(r.invested_usd),
                yield_pct:    Number(r.yield_pct),
                exchange_rate: Number(r.exchange_rate),
              }))}
              exchangeRate={exchangeRate}
              rentalAssets={rentalAssets.map(a => ({ name: a.name, equityCrc: a.equityCrc, cashOnCash: a.cashOnCash }))}
              lockedProductNames={(bucketRows ?? []).filter(b => b.liquidity_tier === 'locked').map(b => b.name as string)}
            />
          </>
        }
        analisis={
          <>
            <PortfolioAnalysis
              buckets={buckets.filter(b => b.key !== LIQUID_KEY)}
              contributions={contributions}
              income={monthlyIncome}
              clusters={clusters}
              targets={portfolioTargets}
            />
            <PortfolioModelPanel
              buckets={modelBuckets}
              assets={modelAssets}
              positions={modelPositions}
              cashAmount={liquidBalance + brokerageIdleCash}
              targets={modelTargets}
              exchangeRate={exchangeRate}
            />
          </>
        }
        bienesRaices={rentalAssets.length > 0 ? <RentalPerformanceSection assets={rentalAssets} /> : null}
      />
    </div>
  )
}
