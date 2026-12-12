'use server'

import { createClient } from '@/lib/supabase/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchExchangeRate } from '@/lib/exchange-rate'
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
}

type Transaction = {
  vendor: string | null
  concept: string | null
  movement_type: string | null
  expense_group: string | null
  is_settlement: boolean
  is_passive_income: boolean
  amount: number | null
  date: string | null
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
}

function toYearMonth(date: string): string {
  // Returns "YYYY-MM-01" — first day of the month, suitable for DATE column
  return date.slice(0, 7) + '-01'
}

// Strips stray punctuation (typos like a trailing backtick/quote) and collapses
// whitespace so "TRANSCOMER`" still matches the bucket's "TRANSCOMER" vendor.
function normalizeVendor(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9áéíóúñ ]/g, '').trim().replace(/\s+/g, ' ')
}

function matchesVendor(vendor: string | null, vendors: string[]): boolean {
  if (!vendor) return false
  const norm = normalizeVendor(vendor)
  return vendors.some((v) => normalizeVendor(v) === norm)
}

function matchesConcept(concept: string | null, concepts: string[]): boolean {
  if (!concept) return false
  const lower = concept.toLowerCase()
  return concepts.some((c) => c.toLowerCase() === lower)
}

function computeYieldRows(
  bucket: Bucket,
  transactions: Transaction[],
  exchangeRate: number,
  userId: string,
  currentYearMonth: string,
): YieldRow[] {
  if (bucket.bucket_type === 'snapshot_based') return []

  // Group transactions by year-month
  const byMonth = new Map<string, MonthlyAccumulator>()

  for (const tx of transactions) {
    if (!tx.date || tx.amount == null) continue

    const ym = toYearMonth(tx.date)
    // Skip the current (partial) month
    if (ym >= currentYearMonth) continue

    let isIncome = false
    let isDelta = false
    let sign = 1 // positive = increases balance

    if (bucket.bucket_type === 'vendor_based') {
      const vendors = bucket.vendors ?? []
      if (!matchesVendor(tx.vendor, vendors)) continue

      if (tx.is_passive_income && (tx.movement_type === 'income' || tx.movement_type == null)) {
        // Passive income: yield for the month, whether it landed as cash
        // (movement_type 'income') or stayed compounding/reinvested in the
        // fund (movement_type null) — same distinction isRealizedPassiveIncome
        // in progreso/page.tsx already makes. Requiring movement_type ===
        // 'income' here meant a vendor_based bucket whose rendimientos are
        // always reinvested (TRANSCOMER: 69 rendimiento rows, all null,
        // ₡6.4M total) never had a single month with income_crc > 0 below,
        // so it silently never appeared in "Rendimiento por Instrumento" at
        // all — the same bug class as IBKR's missing snapshot yield.
        isIncome = true
        isDelta = true
        sign = 1
      } else if (
        tx.expense_group === 'objetivos_financieros' &&
        !tx.is_settlement
      ) {
        // Deposit: increases balance
        isDelta = true
        sign = 1
      } else if (tx.is_settlement) {
        // Liquidacion: decreases balance
        isDelta = true
        sign = -1
      } else {
        continue
      }
    } else if (bucket.bucket_type === 'concept_based') {
      const cm = bucket.concept_map
      if (!cm) continue

      if (matchesConcept(tx.concept, cm.rendimientosConcepts)) {
        // Income: yield for the month
        isIncome = true
        isDelta = true
        sign = 1
      } else if (
        matchesConcept(tx.concept, cm.depositConcepts) ||
        matchesConcept(tx.concept, cm.valorizacionConcepts)
      ) {
        // Deposit / valuation: increases balance
        isDelta = true
        sign = 1
      } else if (matchesConcept(tx.concept, cm.liquidacionConcepts)) {
        // Liquidacion: decreases balance
        isDelta = true
        sign = -1
      } else {
        continue
      }
    } else {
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
  let balance = 0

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

// Used by the non-linked (IBKR-style) snapshot_based path below: balance
// change minus net new capital for the month is the actual gain. Only covers
// months where the bucket already has two consecutive monthly snapshots, so
// it starts accumulating from the first full month of history forward; it
// doesn't back-fill before that. The crypto-linked path uses
// buildEarnYieldRows instead — see there for why.
function buildSnapshotYieldRows(
  bucket: { id: string; name: string },
  userId: string,
  currentYearMonth: string,
  exchangeRate: number,
  monthlyBalance: Map<string, number>,
  monthlyFlowUsd: Map<string, number>,
): YieldRow[] {
  const months = [...monthlyBalance.keys()].sort()
  const rows: YieldRow[] = []
  for (let i = 1; i < months.length; i++) {
    const ym = months[i]
    const ymFull = `${ym}-01`
    if (ymFull >= currentYearMonth) continue

    const startBal = monthlyBalance.get(months[i - 1])!
    const endBal = monthlyBalance.get(ym)!
    const flow = monthlyFlowUsd.get(ym) ?? 0
    const yieldUsd = endBal - startBal - flow
    if (Math.abs(yieldUsd) < 0.005) continue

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
    })
  }
  return rows
}

// Crypto-linked snapshot_based path: yield_usd is a straight sum of that
// month's `earn` transactions (see the caller for why, not a balance delta).
// Unlike buildSnapshotYieldRows, a month needs no snapshot pair to appear —
// an `earn` event is self-contained — so this can report the very first
// month of history. invested_usd/yield_pct still borrow the prior month's
// snapshot purely for percentage context; they're 0 if none exists yet.
function buildEarnYieldRows(
  bucket: { id: string; name: string },
  userId: string,
  currentYearMonth: string,
  exchangeRate: number,
  monthlyBalance: Map<string, number>,
  monthlyEarnUsd: Map<string, number>,
): YieldRow[] {
  const rows: YieldRow[] = []
  for (const ym of [...monthlyEarnUsd.keys()].sort()) {
    const ymFull = `${ym}-01`
    if (ymFull >= currentYearMonth) continue

    const yieldUsd = monthlyEarnUsd.get(ym)!
    if (Math.abs(yieldUsd) < 0.005) continue

    const prevMonthDate = new Date(`${ym}-01T00:00:00Z`)
    prevMonthDate.setUTCMonth(prevMonthDate.getUTCMonth() - 1)
    const startBal = monthlyBalance.get(prevMonthDate.toISOString().slice(0, 7)) ?? 0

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
    })
  }
  return rows
}

// snapshot_based buckets have no concept_map to replay — computeYieldRows
// above always skips them. Two different yield methods depending on how
// this bucket is funded:
//   - crypto_portfolio_links present (e.g. Crypto/DeFi): yield is a straight
//     sum of `earn` transactions (see buildEarnYieldRows) — real rewards
//     received, not a balance delta, so unrealized price swings on what's
//     already held never show up as "ingreso pasivo."
//   - no links (e.g. IBKR): no per-reward transaction type exists to sum, so
//     this falls back to balance-delta-minus-flow (buildSnapshotYieldRows).
//     Flow comes from this bucket's own regular `transactions` rows
//     (investment_bucket_id = bucket.id) — the deposit/mirror rows written
//     by cryptoSync.ts and any manual "Inversión IBKR" entries.
//     Passive-income rows (dividends) are excluded from flow since they're
//     the yield itself, already inside the balance change, not new capital
//     from outside.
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
    // Real passive income, not balance-delta: a straight sum of `earn`
    // transactions (airdrops, LP fees, staking rewards) valued at the price
    // when received, weighted by ownership %. endBal - startBal - flow (the
    // old approach, still used below for IBKR-style buckets) also captures
    // unrealized mark-to-market swings on everything already held and any
    // one-off reconciliation write-off/top-up — neither of those is income
    // the user actually received, so a month with a big HYPE price drop (or
    // a correction entry) must not show as negative "ingreso pasivo" here.
    // Bucketed by the transaction's real date — unlike the flow case, this
    // never reads account_balance_snapshots, so there's no snapshot-vs-entry
    // consistency to preserve, and the real receipt date is what the user
    // actually means by "this month's rewards." Reconciliation entries are
    // excluded by notes — they true up tracked vs. real holdings, not income.
    const crypto = createCryptoAdminClient()
    const portfolioIds = links.map(l => l.portfolio_id)
    const { data: txs } = await crypto
      .from('transactions')
      .select('portfolio_id, type, qty, price_usd, date, notes')
      .in('portfolio_id', portfolioIds)
      .range(0, 49999)

    const pctByPortfolio = new Map(links.map(l => [l.portfolio_id, Number(l.ownership_pct) / 100]))
    const monthlyEarnUsd = new Map<string, number>()
    for (const t of (txs ?? []) as { portfolio_id: string; type: string; qty: number; price_usd: number; date: string; notes: string | null }[]) {
      const pct = pctByPortfolio.get(t.portfolio_id)
      if (pct == null || !t.date || t.type !== 'earn') continue
      if (/reconciliaci|cost-neutral/i.test(t.notes ?? '')) continue
      const ym = t.date.slice(0, 7)
      const usd = Number(t.qty) * Number(t.price_usd) * pct
      monthlyEarnUsd.set(ym, (monthlyEarnUsd.get(ym) ?? 0) + usd)
    }

    return buildEarnYieldRows(bucket, userId, currentYearMonth, exchangeRate, monthlyBalance, monthlyEarnUsd)
  }

  const monthlyFlowUsd = new Map<string, number>()
  const { data: bucketTxs } = await admin
    .from('transactions')
    .select('movement_type, is_settlement, is_passive_income, amount, amount_usd, date, created_at')
    .eq('investment_bucket_id', bucket.id)
    .range(0, 49999)

  for (const t of (bucketTxs ?? []) as { movement_type: string | null; is_settlement: boolean | null; is_passive_income: boolean | null; amount: number | null; amount_usd: number | null; date: string | null; created_at: string }[]) {
    if (!t.date || t.amount == null || t.is_passive_income) continue
    // Same created_at-bucketing rationale as the linked-portfolio branch above.
    const ym = (t.created_at ?? t.date).slice(0, 7)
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
    .select('id, name, bucket_type, vendors, concept_map')
    .eq('user_id', user.id)
    .eq('is_active', true)

  if (bucketsErr) return { error: bucketsErr.message, rows: 0 }
  if (!bucketsRaw?.length) return { error: null, rows: 0 }

  const buckets = bucketsRaw as Bucket[]

  // 2. Fetch transactions
  const { data: txRaw, error: txErr } = await admin
    .from('transactions')
    .select(
      'vendor, concept, movement_type, expense_group, is_settlement, is_passive_income, amount, date',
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

  const { data: yieldRows } = await admin
    .from('investment_yield_history')
    .select('bucket_id, product_name, year_month, yield_usd, exchange_rate')
    .eq('user_id', userId)
    .in('bucket_id', bucketIds)

  if (!yieldRows?.length) return

  const mirrorRows = (yieldRows as { bucket_id: string; product_name: string; year_month: string; yield_usd: number; exchange_rate: number }[])
    .filter(r => Math.abs(Number(r.yield_usd)) >= 0.5) // skip rounding-noise months
    .map(r => {
      const bucket = bucketById.get(r.bucket_id)
      const name = bucket?.name ?? r.product_name
      const isCrypto = /crypto|defi/i.test(name)
      const yieldUsd = Number(r.yield_usd)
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
        amount: Math.round(yieldUsd * rate * 100) / 100,
        currency_code: 'USD',
        exchange_rate_used: rate,
        amount_usd: yieldUsd,
        expense_group: 'na',
        is_settlement: false,
        is_passive_income: true,
        investment_bucket_id: r.bucket_id,
        source: 'import' as const,
      }
    })

  if (mirrorRows.length === 0) return
  await admin.from('transactions').upsert(mirrorRows, { onConflict: 'external_id' })
}

// Alias used by PortfolioYield component
export const recomputeYieldHistory = computeYieldHistory
