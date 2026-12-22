'use server'

import { createClient } from '@/lib/supabase/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchExchangeRate } from '@/lib/exchange-rate'
import { classifyBucketTx, type BucketDef, type BucketTxRow } from '@/lib/bucketBalance'
import { revalidatePath } from 'next/cache'

function createCryptoAdminClient() {
  return createSupabaseClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false }, db: { schema: 'crypto' } }
  )
}

type ConceptMap = {
  depositConcepts: string[]
  rendimientosConcepts: string[]
  valorizacionConcepts: string[]
  liquidacionConcepts: string[]
}

type Bucket = {
  id: string
  name: string
  bucket_type: string
  vendors: string[] | null
  concept_map: ConceptMap | null
  baseline_date: string | null
  baseline_value_crc: number | null
}

type Transaction = {
  vendor: string | null
  concept: string | null
  category_code: string | null
  movement_type: string | null
  expense_group: string | null
  is_settlement: boolean
  is_passive_income: boolean
  amount: number | null
  date: string | null
  investment_bucket_id: string | null
}

type MonthlyAccumulator = {
  income_crc: number
  delta_crc: number
}

type YieldRow = {
  user_id: string
  bucket_id: string
  product_name: string
  year_month: string
  yield_usd: number
  invested_usd: number
  yield_pct: number
  exchange_rate: number
  source: 'computed'
  // Only ever set for crypto-linked snapshot_based buckets: the straight
  // sum of that month's `earn` transactions (real rewards received), kept
  // SEPARATE from yield_usd (balance-delta, total return including
  // unrealized price swings) — /inversiones' "Rendimiento por Instrumento"
  // reads yield_usd, /progreso's "Ingresos pasivos" (via the mirror below)
  // reads this instead. Collapsing them into one column was the bug: fixing
  // one view's number silently broke the other's, since both read the same
  // column. Left undefined (→ null in the DB) for every other bucket type.
  realized_income_usd?: number | null
}

function toYearMonth(date: string): string {
  // Returns "YYYY-MM-01" — first day of the month, suitable for DATE column
  return date.slice(0, 7) + '-01'
}

// Replays a vendor_based/concept_based bucket's transactions month by month
// using @/lib/bucketBalance's classifyBucketTx — the same classification
// patrimonio/progreso/inversiones/netWorthTotals/dailyFacts already use as
// the single source of truth for "what is this transaction to this bucket."
// This function used to carry its own hand-rolled copy of that classification
// (matchesVendor/matchesConcept + its own if/else chain), which had quietly
// drifted from it: no baseline_date/baseline_value_crc support (a bucket's
// pre-baseline history would still count here even though every other
// consumer ignores it), and no case for a direct expense billed straight to
// the bucket (e.g. a debit-card purchase) — silently skipped instead of
// reducing the balance. Exactly the bug class progreso/page.tsx had and
// fixed by switching to the shared helper; this was the one caller still on
// the old copy.
function computeYieldRows(
  bucket: Bucket,
  transactions: Transaction[],
  exchangeRate: number,
  userId: string,
  currentYearMonth: string,
): YieldRow[] {
  if (bucket.bucket_type === 'snapshot_based') return []

  const def: BucketDef = {
    id: bucket.id,
    name: bucket.name,
    bucket_type: bucket.bucket_type,
    vendors: bucket.vendors,
    concept_map: bucket.concept_map,
    baseline_date: bucket.baseline_date,
    baseline_value_crc: bucket.baseline_value_crc,
  }
  const baselineDate = bucket.baseline_date ?? null

  // Group transactions by year-month
  const byMonth = new Map<string, MonthlyAccumulator>()

  for (const tx of transactions) {
    if (!tx.date || tx.amount == null) continue
    if (baselineDate && tx.date <= baselineDate) continue

    const ym = toYearMonth(tx.date)
    // Skip the current (partial) month
    if (ym >= currentYearMonth) continue

    const kind = classifyBucketTx(def, tx as BucketTxRow)
    if (!kind) continue

    let isIncome = false
    let isDelta = false
    let sign = 1 // positive = increases balance

    switch (kind) {
      case 'rendimiento':
      case 'valorizacion':
        // Both count as yield for the month, whether it landed as cash
        // (rendimiento) or stayed compounding/reinvested in the fund
        // (valorizacion) — same distinction isRealizedPassiveIncome in
        // progreso/page.tsx already makes. A vendor_based bucket whose
        // rendimientos are always reinvested (TRANSCOMER: 69 rendimiento
        // rows, all movement_type null, ₡6.4M total) needs valorizacion
        // counted here too, or it never has a month with income_crc > 0 —
        // the same bug class as IBKR's missing snapshot yield.
        isIncome = true
        isDelta = true
        sign = 1
        break
      case 'deposit':
        isDelta = true
        sign = 1
        break
      case 'liquidacion':
        isDelta = true
        sign = -1
        break
      case 'gasto_directo':
        // A regular expense billed straight to the bucket (e.g. a crypto
        // debit card purchase) — leaves the bucket same as a liquidación.
        isDelta = true
        sign = -1
        break
      default:
        // 'perdida' (vendor_based mark-to-market loss) is tracked elsewhere
        // but deliberately not applied to the balance here, matching
        // computeBucketTotals' own formula.
        continue
    }

    const acc = byMonth.get(ym) ?? { income_crc: 0, delta_crc: 0 }
    if (isIncome) {
      acc.income_crc += tx.amount
    }
    if (isDelta) {
      acc.delta_crc += sign * tx.amount
    }
    byMonth.set(ym, acc)
  }

  if (byMonth.size === 0) return []

  const sortedMonths = Array.from(byMonth.keys()).sort()
  const rows: YieldRow[] = []
  let balance = bucket.baseline_value_crc ?? 0

  for (const ym of sortedMonths) {
    const { income_crc, delta_crc } = byMonth.get(ym)!

    if (income_crc > 0) {
      const yieldPct = balance > 0 ? (income_crc / balance) * 100 : 0
      rows.push({
        user_id: userId,
        bucket_id: bucket.id,
        product_name: bucket.name,
        year_month: ym,
        yield_usd: income_crc / exchangeRate,
        invested_usd: balance / exchangeRate,
        yield_pct: yieldPct,
        exchange_rate: exchangeRate,
        source: 'computed',
      })
    }

    balance += delta_crc
  }

  return rows
}

// balance change minus net new capital for the month is the total return
// (yield_usd — feeds /inversiones' "Rendimiento por Instrumento", includes
// unrealized price swings on whatever's held). Only covers months where the
// bucket already has two consecutive monthly snapshots, so it starts
// accumulating from the first full month of history forward; it doesn't
// back-fill before that. monthlyEarnUsd is optional and only passed for
// crypto-linked buckets: when present, its month's sum of real `earn`
// transactions is stored separately as realized_income_usd (feeds
// /progreso's "Ingresos pasivos" via the mirror below) — deliberately NOT
// mixed into yield_usd, since the two views need different numbers from the
// same month. A month can appear here from realized_income_usd alone (an
// earn event with no corresponding balance-delta row, e.g. the very first
// month of history, which never has a prior snapshot to diff against).
function buildSnapshotYieldRows(
  bucket: { id: string; name: string },
  userId: string,
  currentYearMonth: string,
  exchangeRate: number,
  monthlyBalance: Map<string, number>,
  monthlyFlowUsd: Map<string, number>,
  monthlyEarnUsd?: Map<string, number>,
): YieldRow[] {
  const balMonths = [...monthlyBalance.keys()].sort()
  const months = new Set<string>()
  for (let i = 1; i < balMonths.length; i++) months.add(balMonths[i])
  for (const ym of monthlyEarnUsd?.keys() ?? []) months.add(ym)

  const rows: YieldRow[] = []
  for (const ym of [...months].sort()) {
    const ymFull = `${ym}-01`
    if (ymFull >= currentYearMonth) continue

    const idx = balMonths.indexOf(ym)
    let yieldUsd = 0
    let startBal = 0
    if (idx > 0) {
      startBal = monthlyBalance.get(balMonths[idx - 1])!
      const endBal = monthlyBalance.get(ym)!
      const flow = monthlyFlowUsd.get(ym) ?? 0
      yieldUsd = endBal - startBal - flow
    }
    const realizedIncomeUsd = monthlyEarnUsd?.get(ym) ?? null
    const hasRealized = realizedIncomeUsd != null && Math.abs(realizedIncomeUsd) >= 0.005
    if (Math.abs(yieldUsd) < 0.005 && !hasRealized) continue

    rows.push({
      user_id: userId,
      bucket_id: bucket.id,
      product_name: bucket.name,
      year_month: ymFull,
      yield_usd: yieldUsd,
      invested_usd: startBal,
      yield_pct: startBal > 0 ? (yieldUsd / startBal) * 100 : 0,
      exchange_rate: exchangeRate,
      source: 'computed',
      ...(monthlyEarnUsd ? { realized_income_usd: realizedIncomeUsd } : {}),
    })
  }
  return rows
}

// snapshot_based buckets have no concept_map to replay — computeYieldRows
// above always skips them. Every snapshot_based bucket gets BOTH numbers
// from buildSnapshotYieldRows: yield_usd (balance-delta minus flow — total
// return, feeds /inversiones) and realized_income_usd (feeds /progreso's
// "Ingresos pasivos" via the mirror below), where that second number is
// available. Where the flow/realized-income inputs come from depends on
// how the bucket is funded:
//   - crypto_portfolio_links present (e.g. Crypto/DeFi): realized_income_usd
//     is a straight sum of `earn` transactions — real rewards received, not
//     a balance delta, so unrealized price swings on what's already held
//     never show up as "ingreso pasivo." Flow (for yield_usd) comes from
//     crypto.transactions' transfer_in/transfer_out/deposit/sell-to-bucket
//     rows.
//   - no links (e.g. IBKR): no per-reward transaction type exists to sum, so
//     realized_income_usd stays null — only yield_usd (balance-delta-minus-
//     flow) is produced. Flow comes from this bucket's own regular
//     `transactions` rows (investment_bucket_id = bucket.id) — the
//     deposit/mirror rows written by cryptoSync.ts and any manual
//     "Inversión IBKR" entries. Passive-income rows (dividends) are
//     excluded from flow since they're the yield itself, already inside the
//     balance change, not new capital from outside.
async function computeSnapshotBucketYieldRows(
  admin: ReturnType<typeof createAdminClient>,
  bucket: { id: string; name: string },
  userId: string,
  currentYearMonth: string,
  exchangeRate: number,
): Promise<YieldRow[]> {
  const { data: bucketRow } = await admin
    .from('user_investment_buckets')
    .select('account_id')
    .eq('id', bucket.id)
    .maybeSingle()
  if (!bucketRow?.account_id) return []

  const { data: snaps } = await admin
    .from('account_balance_snapshots')
    .select('snapshot_date, real_balance_native')
    .eq('account_id', bucketRow.account_id)
    .order('snapshot_date', { ascending: true })
  if (!snaps || snaps.length === 0) return []

  // Last snapshot within a month wins (snaps are sorted ascending).
  const monthlyBalance = new Map<string, number>()
  for (const s of snaps) {
    if (s.real_balance_native == null || !s.snapshot_date) continue
    monthlyBalance.set(String(s.snapshot_date).slice(0, 7), Number(s.real_balance_native))
  }

  const { data: links } = await admin
    .from('crypto_portfolio_links')
    .select('portfolio_id, ownership_pct')
    .eq('bucket_id', bucket.id)
    .eq('is_active', true)

  if (links && links.length > 0) {
    const crypto = createCryptoAdminClient()
    const portfolioIds = links.map(l => l.portfolio_id)
    const { data: txs } = await crypto
      .from('transactions')
      .select('portfolio_id, type, qty, price_usd, fee_usd, date, notes, funds_bucket_id, created_at')
      .in('portfolio_id', portfolioIds)
      .range(0, 49999)

    const pctByPortfolio = new Map(links.map(l => [l.portfolio_id, Number(l.ownership_pct) / 100]))

    // realized_income_usd: real passive income, not balance-delta — a
    // straight sum of `earn` transactions (airdrops, LP fees, staking
    // rewards) valued at the price when received, weighted by ownership %.
    // yield_usd's endBal - startBal - flow also captures unrealized
    // mark-to-market swings on everything already held and any one-off
    // reconciliation write-off/top-up — neither of those is income the user
    // actually received, so a month with a big price drop (or a correction
    // entry) must not show as negative "ingreso pasivo" here. Bucketed by
    // the transaction's real date — unlike the flow map below, this never
    // reads account_balance_snapshots, so there's no snapshot-vs-entry
    // consistency to preserve, and the real receipt date is what the user
    // actually means by "this month's rewards." Reconciliation entries are
    // excluded by notes — they true up tracked vs. real holdings, not income.
    const monthlyEarnUsd = new Map<string, number>()
    // yield_usd's flow: bucketed by created_at, not date. The daily snapshot
    // cron replays all of crypto.transactions with no date filter, so a
    // backdated entry only ever shows up in snapshots from its insertion day
    // onward — never in an already-closed month's snapshot. Flow must land
    // in the same month the snapshot actually moved, or endBal - startBal -
    // flow fabricates a phantom gain/loss in whichever past month the entry
    // claims. For a same-day entry this is identical to date.
    const monthlyFlowUsd = new Map<string, number>()

    for (const t of (txs ?? []) as { portfolio_id: string; type: string; qty: number; price_usd: number; fee_usd: number | null; date: string; notes: string | null; funds_bucket_id: string | null; created_at: string }[]) {
      const pct = pctByPortfolio.get(t.portfolio_id)
      if (pct == null || !t.date) continue

      if (t.type === 'earn' && !/reconciliaci|cost-neutral/i.test(t.notes ?? '')) {
        const earnYm = t.date.slice(0, 7)
        const usd = Number(t.qty) * Number(t.price_usd) * pct
        monthlyEarnUsd.set(earnYm, (monthlyEarnUsd.get(earnYm) ?? 0) + usd)
      }

      const qty = Number(t.qty), price = Number(t.price_usd), fee = Number(t.fee_usd ?? 0)
      let flow = 0
      if (t.type === 'transfer_in' || t.type === 'deposit') flow = (qty * price + fee) * pct
      else if (t.type === 'transfer_out') flow = -(qty * price - fee) * pct
      else if (t.type === 'sell' && t.funds_bucket_id) flow = -(qty * price - fee) * pct
      else continue
      const flowYm = (t.created_at ?? t.date).slice(0, 7)
      monthlyFlowUsd.set(flowYm, (monthlyFlowUsd.get(flowYm) ?? 0) + flow)
    }

    return buildSnapshotYieldRows(bucket, userId, currentYearMonth, exchangeRate, monthlyBalance, monthlyFlowUsd, monthlyEarnUsd)
  }

  const monthlyFlowUsd = new Map<string, number>()
  const { data: bucketTxs } = await admin
    .from('transactions')
    .select('movement_type, is_settlement, is_passive_income, amount, amount_usd, date, created_at')
    .eq('investment_bucket_id', bucket.id)
    .range(0, 49999)

  for (const t of (bucketTxs ?? []) as { movement_type: string | null; is_settlement: boolean | null; is_passive_income: boolean | null; amount: number | null; amount_usd: number | null; date: string | null; created_at: string }[]) {
    if (!t.date || t.amount == null || t.is_passive_income) continue
    // Unlike the crypto-linked branch above, this balance comes from a
    // manually-synced snapshot (accountSync.ts / IBKR), not a cron that
    // only ever replays transactions as of "today" — so a snapshot taken
    // on a given date already reflects the real account state on that
    // date regardless of when a transaction row was typed in afterward.
    // Bucketing by created_at here (as tried briefly) actively miscounts:
    // a real October deposit entered in November would get shifted into
    // November's flow, understating October's true cash-adjusted return
    // (or overstating it, if the flow nets out against price movement) —
    // bucket by the transaction's real date instead.
    const ym = t.date.slice(0, 7)
    const usd = t.amount_usd != null ? Number(t.amount_usd) : Number(t.amount) / exchangeRate
    let flow = 0
    if (t.movement_type === 'expense') flow = usd
    else if (t.movement_type === 'income' && t.is_settlement) flow = -usd
    else continue
    monthlyFlowUsd.set(ym, (monthlyFlowUsd.get(ym) ?? 0) + flow)
  }

  return buildSnapshotYieldRows(bucket, userId, currentYearMonth, exchangeRate, monthlyBalance, monthlyFlowUsd)
}

export async function computeYieldHistory(): Promise<{
  error: string | null
  rows: number
}> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado', rows: 0 }

  const admin = createAdminClient()

  // 1. Fetch active buckets
  const { data: bucketsRaw, error: bucketsErr } = await admin
    .from('user_investment_buckets')
    .select('id, name, bucket_type, vendors, concept_map, baseline_date, baseline_value_crc')
    .eq('user_id', user.id)
    .eq('is_active', true)

  if (bucketsErr) return { error: bucketsErr.message, rows: 0 }
  if (!bucketsRaw?.length) return { error: null, rows: 0 }

  const buckets = bucketsRaw as Bucket[]

  // 2. Fetch transactions
  const { data: txRaw, error: txErr } = await admin
    .from('transactions')
    .select(
      'vendor, concept, category_code, movement_type, expense_group, is_settlement, is_passive_income, amount, date, investment_bucket_id',
    )
    .eq('user_id', user.id)
    .not('date', 'is', null)
    .not('amount', 'is', null)
    // PostgREST caps unpaginated selects at 1000 rows silently — this user
    // has ~8,800 transactions, so this was quietly truncating.
    .range(0, 49999)

  if (txErr) return { error: txErr.message, rows: 0 }

  const transactions = (txRaw ?? []) as Transaction[]

  // 3. Fetch exchange rate
  const { sell: exchangeRate } = await fetchExchangeRate()

  // 4. Current year-month (first day), for excluding partial months
  const now = new Date()
  const currentYearMonth =
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`

  // 5. Compute yield rows for each bucket
  const allRows: YieldRow[] = []
  for (const bucket of buckets) {
    const rows = bucket.bucket_type === 'snapshot_based'
      ? await computeSnapshotBucketYieldRows(admin, bucket, user.id, currentYearMonth, exchangeRate)
      : computeYieldRows(bucket, transactions, exchangeRate, user.id, currentYearMonth)
    allRows.push(...rows)
  }

  if (allRows.length === 0) {
    revalidatePath('/inversiones')
    return { error: null, rows: 0 }
  }

  // 6. Protect imported rows — only upsert months not already covered by manual imports
  const { data: importedRows } = await admin
    .from('investment_yield_history')
    .select('product_name, year_month')
    .eq('user_id', user.id)
    .eq('source', 'imported')

  const importedKeys = new Set(
    (importedRows ?? []).map((r: { product_name: string; year_month: string }) => `${r.product_name}|${r.year_month}`)
  )
  const rowsToUpsert = allRows.filter(r => !importedKeys.has(`${r.product_name}|${r.year_month}`))

  if (rowsToUpsert.length === 0) {
    revalidatePath('/inversiones')
    return { error: null, rows: 0 }
  }

  const { error: upsertErr } = await admin
    .from('investment_yield_history')
    .upsert(rowsToUpsert, { onConflict: 'user_id,product_name,year_month' })

  if (upsertErr) return { error: upsertErr.message, rows: 0 }

  // 7. Mirror snapshot_based buckets' computed yield into `transactions` as
  // real is_passive_income rows — every consumer of "ingreso pasivo"
  // (resumen, progreso's FI/FS/runway, the funnel) reads transactions, not
  // investment_yield_history, so without this a bucket like Crypto/DeFi or
  // IBKR — whose yield only ever exists as a balance-delta computation, no
  // underlying transaction — was invisible everywhere except /inversiones'
  // own yield card. Re-reads the table fresh (not allRows) so an
  // 'imported'-protected month mirrors the human-corrected value, not
  // whatever this run happened to compute for it.
  await mirrorSnapshotYieldToTransactions(admin, user.id, buckets)

  revalidatePath('/inversiones')
  revalidatePath('/resumen')
  revalidatePath('/progreso')
  return { error: null, rows: allRows.length }
}

async function mirrorSnapshotYieldToTransactions(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  buckets: Bucket[],
): Promise<void> {
  const snapshotBuckets = buckets.filter(b => b.bucket_type === 'snapshot_based')
  if (snapshotBuckets.length === 0) return

  const bucketIds = snapshotBuckets.map(b => b.id)
  const bucketById = new Map(snapshotBuckets.map(b => [b.id, b]))

  // Robust crypto-linked check (not a name guess): determines which number
  // this bucket mirrors as "ingreso pasivo" — see below.
  const { data: links } = await admin
    .from('crypto_portfolio_links')
    .select('bucket_id')
    .in('bucket_id', bucketIds)
    .eq('is_active', true)
  const cryptoLinkedBucketIds = new Set((links ?? []).map(l => l.bucket_id as string))

  const { data: yieldRows } = await admin
    .from('investment_yield_history')
    .select('bucket_id, product_name, year_month, yield_usd, realized_income_usd, exchange_rate')
    .eq('user_id', userId)
    .in('bucket_id', bucketIds)

  if (!yieldRows?.length) return

  const mirrorRows = (yieldRows as { bucket_id: string; product_name: string; year_month: string; yield_usd: number; realized_income_usd: number | null; exchange_rate: number }[])
    .map(r => {
      const bucket = bucketById.get(r.bucket_id)
      const name = bucket?.name ?? r.product_name
      const isCrypto = cryptoLinkedBucketIds.has(r.bucket_id)
      // Crypto-linked: mirror realized_income_usd (earn-sum) — a month with
      // no `earn` transactions genuinely had no passive income, so it must
      // mirror as 0 (and get dropped below), never fall back to yield_usd
      // (balance-delta), which would leak unrealized price swings back in
      // here as fake "ingreso pasivo." IBKR-style buckets have no
      // realized_income_usd at all, so yield_usd (balance-delta) is the
      // only number there is.
      const mirrorUsd = isCrypto ? Number(r.realized_income_usd ?? 0) : Number(r.yield_usd)
      return { r, name, isCrypto, mirrorUsd }
    })
    .filter(({ mirrorUsd }) => Math.abs(mirrorUsd) >= 0.5) // skip rounding-noise months
    .map(({ r, name, isCrypto, mirrorUsd }) => {
      const rate = Number(r.exchange_rate)
      const ym = String(r.year_month).slice(0, 7)
      const [y, m] = ym.split('-').map(Number)
      const lastDay = new Date(y, m, 0).getDate()
      return {
        user_id: userId,
        external_id: `yield_mirror::${r.bucket_id}::${ym}`,
        date: `${ym}-${String(lastDay).padStart(2, '0')}`,
        vendor: name,
        concept: `Rendimiento ${name}`,
        detail: `Sincronizado desde rendimiento calculado — ${ym}`,
        category_code: isCrypto ? 'INVESTMENT_RETURN_CRYPTO' : 'INVESTMENT_RETURN',
        movement_type: null,
        amount: Math.round(mirrorUsd * rate * 100) / 100,
        currency_code: 'USD',
        exchange_rate_used: rate,
        amount_usd: mirrorUsd,
        expense_group: 'na',
        is_settlement: false,
        is_passive_income: true,
        investment_bucket_id: r.bucket_id,
        source: 'import' as const,
      }
    })

  // Full rebuild, same as investment_yield_history itself: delete every
  // previously-mirrored row for these buckets first, so a month that no
  // longer qualifies (e.g. a crypto month with no earn this run, after
  // qualifying under an older formula) doesn't linger forever — upsert
  // alone only ever overwrites rows that still qualify, never removes ones
  // that stopped qualifying.
  await admin.from('transactions').delete().in('investment_bucket_id', bucketIds).like('external_id', 'yield_mirror::%')
  if (mirrorRows.length === 0) return
  await admin.from('transactions').upsert(mirrorRows, { onConflict: 'external_id' })
}

// Alias used by PortfolioYield component
export const recomputeYieldHistory = computeYieldHistory
