import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import { fetchExchangeRate } from '@/lib/exchange-rate'
import { computeNetWorthTotals } from '@/lib/netWorthTotals'
import { ProgresoView } from './ProgresoView'
import { isLoanPayment } from '../resumen/categoryUtils'
import { buildOutlierRootCodeMap, cleanLifestyleOutliers, cleanSurvivalOutliers, avgMonthlyInWindow, outlierFence, isExtraLoanPrincipalPayment } from '@/lib/lifestyleExpenses'
import { GENERIC_PASSIVE_CATEGORIES, normalizeVendorKey } from '@/lib/passiveIncomeCategory'
import { computeBucketTotals, type ConceptMap } from '@/lib/bucketBalance'
import { computeAutoMilestones, computeFireMilestones, manualMilestones, mergeMilestones } from '@/lib/milestones'
import { getTrendInsightHistory } from '@/app/actions/expenseTrends'
import {
  isRealizedPassiveIncome,
  isSavingsCategoryCode,
  INVERSION_CATEGORY_CODES,
} from '@/lib/incomeAllocation'

export default async function ProgresoPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()

  // Strictly last 12 complete months (excludes current partial month)
  const now = new Date()
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const rolling12Start    = new Date(now.getFullYear(), now.getMonth() - 12, 1)
  const rolling12StartStr = rolling12Start.toISOString().slice(0, 10)
  const rolling12EndStr   = currentMonthStart.toISOString().slice(0, 10)

  const [
    [
      { data: fireConfig },
      { data: bucketRows },
      { data: txs },
      { data: movements },
      { data: envelopes },
      { data: assetRows },
      { data: snapshotRows },
      { data: categories },
      { data: loanRows },
      { data: lifeEventRows },
    ],
    exchangeRate,
  ] = await Promise.all([
    Promise.all([
      admin.from('user_financial_config').select('*').eq('user_id', user.id).maybeSingle(),
      admin.from('user_investment_buckets')
        .select('id, name, bucket_type, vendors, concept_map, account_id, baseline_date, baseline_value_crc, liquidity_tier')
        .eq('user_id', user.id).eq('is_active', true),
      admin.from('transactions')
        .select('vendor, concept, movement_type, expense_group, is_settlement, is_passive_income, is_survival_expense, amount, date, category_code, investment_bucket_id, notes, detail')
        .eq('user_id', user.id)
        .not('amount', 'is', null)
        .range(0, 49999),
      admin.from('envelope_movements')
        .select('amount, movement_type, envelope_id, date, notes, self_loan_id')
        .eq('user_id', user.id),
      admin.from('savings_envelopes')
        .select('id, name, parent_envelope_id, envelope_type, counts_as_ahorro')
        .eq('user_id', user.id).eq('is_active', true),
      admin.from('assets')
        .select('name, value_crc, is_investable, is_rental, loan_id')
        .eq('user_id', user.id).eq('is_active', true),
      admin.from('net_worth_snapshots')
        .select('snapshot_date, net_worth_crc, invested_crc, liquid_crc')
        .eq('user_id', user.id)
        .order('snapshot_date', { ascending: true }),
      admin.from('transaction_categories')
        .select('code, name, group_gasto, parent_code')
        .eq('is_active', true)
        .order('sort_order'),
      admin.from('loans')
        .select('id, current_balance, currency_code, loan_type')
        .eq('user_id', user.id),
      admin.from('life_events')
        .select('id, date, label')
        .eq('user_id', user.id)
        .order('date', { ascending: true }),
    ]),
    fetchExchangeRate(),
  ])

  // FU Money chart: exclude locked retirement funds (liquidity_tier='locked'
  // — ROP & FCL, Pensión Voluntaria: not accessible before retirement age
  // without penalty) from the "invertido" side of the numerator.
  const lockedBucketIds = (bucketRows ?? [])
    .filter(b => b.liquidity_tier === 'locked')
    .map(b => b.id)
  const { data: lockedYieldRows } = lockedBucketIds.length > 0
    ? await admin.from('investment_yield_history')
        .select('bucket_id, year_month, invested_usd, exchange_rate')
        .in('bucket_id', lockedBucketIds)
        .order('year_month', { ascending: true })
    : { data: [] as { bucket_id: string; year_month: string; invested_usd: number; exchange_rate: number }[] }

  const lockedInvestedByMonth: Record<string, number> = {}
  for (const r of lockedYieldRows ?? []) {
    const ym = String(r.year_month).slice(0, 7)
    lockedInvestedByMonth[ym] = (lockedInvestedByMonth[ym] ?? 0) + Number(r.invested_usd) * Number(r.exchange_rate)
  }

  // Snapshot-based bucket balances
  const snapshotBuckets = (bucketRows ?? []).filter(b => b.bucket_type === 'snapshot_based' && b.account_id)
  const snapshotResults = await Promise.all(
    snapshotBuckets.map(async b => {
      const { data } = await admin
        .from('account_balance_snapshots')
        .select('real_balance')
        .eq('account_id', b.account_id!)
        .order('snapshot_date', { ascending: false })
        .limit(1).maybeSingle()
      return { id: b.id, balance: data?.real_balance ? Number(data.real_balance) : 0 }
    })
  )
  const snapshotBalances: Record<string, number> = Object.fromEntries(snapshotResults.map(r => [r.id, r.balance]))

  // Liquid balance (leaf envelopes only)
  const parentEnvelopeIds = new Set(
    (envelopes ?? []).filter(e => e.parent_envelope_id !== null).map(e => e.parent_envelope_id as string)
  )
  const liquidBalance = (movements ?? [])
    .filter(m => m.movement_type !== 'interes' && !parentEnvelopeIds.has(m.envelope_id))
    .reduce((s, m) => s + Number(m.amount), 0)

  // Total invested — canonical shared rule (@/lib/bucketBalance), same as
  // /inversiones and /patrimonio. Used to be a hand-copied loop here that
  // had drifted: it didn't honor baseline_date/baseline_value_crc, didn't
  // split is_passive_income into rendimientos/passiveValuation, and had no
  // path for a plain expense billed to a bucket (e.g. a crypto debit card
  // purchase) to reduce it.
  const bucketBalances = (bucketRows ?? []).map(def => {
    const balance = def.bucket_type === 'snapshot_based'
      ? snapshotBalances[def.id] ?? 0
      : computeBucketTotals(
          { ...def, concept_map: def.concept_map as unknown as ConceptMap | null },
          txs ?? []
        ).balance
    return { id: def.id, name: def.name, tier: def.liquidity_tier, balance }
  })
  const semiLiquidInvested = bucketBalances.filter(b => b.tier === 'semi_liquid').reduce((s, b) => s + b.balance, 0)
  const lockedInvested     = bucketBalances.filter(b => b.tier === 'locked').reduce((s, b) => s + b.balance, 0)

  // Real estate counts as NET equity (value minus any linked mortgage
  // balance), not gross value — a house with a ₡78M loan against it isn't
  // ₡122.85M of retirable net worth, it's the ~₡44.8M difference. Linked by
  // loan_id (set explicitly in /patrimonio), not by name-matching.
  const loanBalanceById = new Map(
    (loanRows ?? []).map(l => [
      l.id,
      l.currency_code === 'USD' ? Number(l.current_balance) * exchangeRate.sell : Number(l.current_balance),
    ])
  )
  // "Respiro"/"Estabilidad" (etapas de riqueza) exigen estar libre de deuda
  // de consumo — la hipoteca no cuenta, construye equity en un activo.
  const hasConsumerDebt = (loanRows ?? []).some(l => l.loan_type && l.loan_type !== 'mortgage' && Number(l.current_balance) > 0)
  const realEstateAssets = (assetRows ?? [])
    .filter(a => a.is_investable)
    .map(a => {
      const loanBalance = a.loan_id ? loanBalanceById.get(a.loan_id) ?? 0 : 0
      return { name: a.name, value: Number(a.value_crc) - loanBalance, isRental: a.is_rental }
    })
  const iliquidInvestable = realEstateAssets.reduce((s, a) => s + a.value, 0)

  // Activos invertibles — el denominador del % FIRE. Práctica estándar: solo
  // líquido + semi-líquido (lo que de verdad podés retirar a la tasa segura).
  // "Bloqueado" (ROP & FCL, Pensión Voluntaria — inaccesibles ~20+ años hasta
  // pensión) y bienes raíces quedan fuera del número por default — se
  // muestran aparte en liquidityBreakdown para que el usuario pueda explorar
  // el escenario "qué pasa si los cuento" desde la UI.
  const activosInvertibles = liquidBalance + semiLiquidInvested

  const liquidityBreakdown = {
    liquid: {
      total: liquidBalance,
      items: [{ name: 'Líquido (sobres)', value: liquidBalance }],
    },
    semiLiquid: {
      total: semiLiquidInvested,
      items: bucketBalances.filter(b => b.tier === 'semi_liquid').map(b => ({ name: b.name, value: b.balance })),
    },
    locked: {
      total: lockedInvested,
      items: bucketBalances.filter(b => b.tier === 'locked').map(b => ({ name: b.name, value: b.balance })),
    },
    realEstate: {
      total: iliquidInvestable,
      items: realEstateAssets.map(a => ({ name: a.name, value: a.value, isRental: a.isRental })),
    },
  }

  // Strictly last 12 complete months
  const recent = (txs ?? []).filter(tx =>
    tx.date && tx.date >= rolling12StartStr && tx.date < rolling12EndStr
  )

  // ── cleanedLifestyleTxs prep ─────────────────────────────────────────────
  // Built early so Runway/FIRE below reuse the same outlier-cleaned set as the
  // Lifestyle Inflation section — one purchase (e.g. a car) used to be able to
  // inflate avgMonthlyExpenses by 25%+ on its own even though the Inflation
  // section already had IQR-based cleaning for exactly this. Shared with the
  // dashboard's runway alert banner via @/lib/lifestyleExpenses so the two
  // can't drift apart again.
  const MONTH_LABELS_LIFESTYLE = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic']
  const catNameMap  = new Map<string, string>()  // code → display name
  for (const cat of categories ?? []) {
    catNameMap.set(cat.code, cat.name)
  }
  // FOOD_SUPER (supermercado) and FOOD_OUT (comida fuera) share a parent
  // ('FOOD') purely for the category picker's UI grouping — they're a
  // necesario/personal split in disguise, not two flavors of the same
  // spending, so the Lifestyle Inflation breakdown (and its outlier
  // fencing) keeps them apart instead of rolling both into one "FOOD" line.
  // Centralized in @/lib/lifestyleExpenses (this was the original source of
  // that rule — now every other caller reuses it instead of redefining it).
  const liGroupCode = buildOutlierRootCodeMap((categories ?? []) as { code: string; parent_code?: string | null }[])

  const liCurEnd   = new Date(now.getFullYear(), now.getMonth(), 1)
  const liCurStart = new Date(now.getFullYear(), now.getMonth() - 12, 1)
  const liPrvStart = new Date(now.getFullYear(), now.getMonth() - 24, 1)
  const liCurEndStr   = liCurEnd.toISOString().slice(0, 10)
  const liCurStartStr = liCurStart.toISOString().slice(0, 10)
  const liPrvStartStr = liPrvStart.toISOString().slice(0, 10)

  // Top categories — two-pass outlier removal for fair YoY comparison:
  // Pass 1 (tx-level): remove single large one-off purchases per category (el sofá)
  // Pass 2 (monthly): remove atypical months from cleaned totals (el viaje)

  const toYM = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  const allYMs = Array.from({ length: 24 }, (_, i) =>
    toYM(new Date(liPrvStart.getFullYear(), liPrvStart.getMonth() + i, 1))
  )
  const curYMs = allYMs.slice(12)
  const prvYMs = allYMs.slice(0, 12)

  // Pass 1: tx-level outlier fence, computed from the user's full history
  const { cleaned: cleanedLifestyleTxs, excludedByRoot: rootTxExcluded } =
    cleanLifestyleOutliers(txs ?? [], liGroupCode)

  // Lifestyle expenses: excludes savings/investments (objetivos_financieros), loan
  // payments, and outlier transactions (a car purchase, etc.) — same cleaning as
  // the Lifestyle Inflation section, so Runway/FIRE aren't skewed by one-off buys
  const avgMonthlyExpenses = avgMonthlyInWindow(cleanedLifestyleTxs, rolling12StartStr, rolling12EndStr)

  // Survival expenses: trust the user's is_survival_expense tags directly,
  // then run the same per-root-category outlier fence as the lifestyle set
  // (@/lib/lifestyleExpenses) — a one-off large purchase tagged as survival
  // (e.g. an emergency repair) shouldn't skew this any more than it's
  // allowed to skew avgMonthlyExpenses above. The regular mortgage/loan
  // installment IS a real monthly obligation and stays in — but an
  // extraordinary/discretionary paydown is exactly the kind of thing you'd
  // stop making in a real emergency, so it's excluded the same way it's
  // excluded from the main Runway.
  const { cleaned: cleanedSurvivalTxs } = cleanSurvivalOutliers(txs ?? [], liGroupCode)
  const avgMonthlySurvivalExpenses = avgMonthlyInWindow(cleanedSurvivalTxs, rolling12StartStr, rolling12EndStr)

  // Include settlement income — salary may be tagged as settlement in some setups
  const avgMonthlyIncome = recent
    .filter(tx => tx.movement_type === 'income' && !tx.is_passive_income)
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0) / 12

  // Savings envelopes: explicitly classified via counts_as_ahorro (toggled
  // in /liquidez, right next to each envelope's own header) — the user's
  // own call on which envelopes represent real "ahorro" flow, rather than
  // an inferred rule (envelope_type / budget_type) that silently included
  // or excluded envelopes the user never actually reviewed.
  const savingsEnvelopeIds = new Set(
    (envelopes ?? [])
      .filter(e => (e as { counts_as_ahorro?: boolean }).counts_as_ahorro === true)
      .map(e => e.id)
  )
  const envelopeNameMap = new Map(
    (envelopes ?? []).map(e => [e.id, (e as { name?: string | null }).name ?? 'Sobre'])
  )

  // Envelope balance evolution moved to /liquidez (Saldos en sobres) —
  // that's where the envelopes themselves already live and get managed.

  // Genuine envelope contributions — "Plan transferencias: <sobre>"
  // quincenal deposits that move money from Líquido BAC (salary) into a
  // savings envelope. That's the real ahorro event from the user's own
  // mental model, distinct from a withdrawal (spending previously-saved
  // money) or a self-loan traslado (money moving between envelopes the
  // user already had) — neither of which represent new money being set
  // aside this period.
  // A retiro only subtracts back out when it's the autopréstamo DRAW itself
  // (self_loan_id set) — that's the deposit above getting staged out again
  // within the window, not new savings. A retiro that just pays for
  // ordinary spending (no self_loan_id) was never added here in the first
  // place (deposito-only above), so it's already correctly left alone.
  const avgMonthlyEnvelopeContribs = (movements ?? [])
    .filter(m =>
      savingsEnvelopeIds.has(m.envelope_id) &&
      (m.movement_type === 'deposito' || (m.movement_type === 'retiro' && !!(m as { self_loan_id?: string | null }).self_loan_id)) &&
      !/restauraci[oó]n\s*(de\s*)?saldo|ajuste\s*de\s*saldo/i.test((m as { notes?: string | null }).notes ?? '') &&
      (m as { date?: string | null }).date &&
      (m as { date: string }).date >= rolling12StartStr &&
      (m as { date: string }).date < rolling12EndStr
    )
    .reduce((s, m) => s + Number(m.amount), 0) / 12

  // Actual investment deposits — SAVINGS_* categories, extra/discretionary
  // loan principal paydowns, and genuine envelope contributions (above). No
  // outlier removal: real estate and large one-off purchases ARE genuine
  // investments and should count.
  const avgMonthlyDeposits = recent
    .filter(tx =>
      (tx.movement_type === 'expense' || tx.movement_type === 'cash_withdrawal') &&
      !tx.is_settlement &&
      !/p[eé]rdida\s*valor|aumento\s*valor|valorizaci[oó]n/i.test(tx.concept ?? '') &&
      (
        (tx.expense_group === 'objetivos_financieros' && isSavingsCategoryCode(tx.category_code)) ||
        isExtraLoanPrincipalPayment(tx.concept, tx.category_code)
      )
    )
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0) / 12
    + avgMonthlyEnvelopeContribs

  // A "rendimiento" counts as passive income whether it landed as cash
  // ("Cobrado", movement_type 'income') or stayed compounding in the fund/
  // wallet ("Valorización — se reinvirtió", movement_type null) — both are
  // real yield the user earned. Only category_code 'APPRECIATION' (pure
  // unrealized mark-to-market, e.g. "Aumento de valor Criptomonedas") is a
  // paper gain rather than earned income, so that one stays excluded.
  // (Previously this required movement_type === 'income', which silently
  // dropped nearly all reinvested TRANSCOMER/crypto-farming yield — the
  // "¿por qué tan bajo?" the user flagged.)
  // A few valuation entries were imported under the generic PASSIVE_INCOME
  // code instead of APPRECIATION (e.g. "Aumento de valor Criptomonedas") —
  // isRealizedPassiveIncome catches those by concept text so they don't
  // sneak back in.
  const passiveIncome12m = recent
    .filter(isRealizedPassiveIncome)
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)
  const passiveCashCobrado12m = recent
    .filter(tx => isRealizedPassiveIncome(tx) && tx.movement_type === 'income')
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)
  const passiveReinvested12m = passiveIncome12m - passiveCashCobrado12m

  // ── Ingresos pasivos: fuentes, tendencia y diversificación ─────────────────
  // Full history (not just `recent`'s 12m window) so the trend chart and the
  // YoY comparison below have real prior-year data to compare against.
  const passiveTxsAll = (txs ?? []).filter(isRealizedPassiveIncome)

  const passiveIncomePrev12m = passiveTxsAll
    .filter(tx => tx.date && prvYMs.includes(tx.date.slice(0, 7)))
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)
  const passiveYoyPct = passiveIncomePrev12m > 0
    ? ((passiveIncome12m - passiveIncomePrev12m) / passiveIncomePrev12m) * 100
    : null

  // Sub-source disaggregation — deliberately generic, not crypto-specific,
  // so a brand-new investment bucket or a source we've never audited gets
  // the same treatment for free: no per-category allowlist to keep updated.
  // 1) If `notes` OR `detail` names the reward mechanism (the user always
  //    writes this by hand — "LP fees btc-hype", "Airdrop Aligned" —
  //    regardless of category), use that. These are two DIFFERENT columns
  //    fed by two different paths: the app's manual-entry form writes to
  //    `notes`, while the Google-Sheets sync writes the sheet's "Detalle"
  //    column to `detail` and reserves `notes` for its own
  //    "CATEGORY_UNMAPPED:" bookkeeping — so a sheet-synced row's real
  //    hand-written description lives in `detail`, not `notes`. Missing
  //    this was why sheet-synced crypto rows kept falling back to vendor
  //    even though the user always filled in the reward type.
  // 2) Otherwise fall back to vendor/protocol — this is what separates
  //    TRANSCOMER from Dominion/Meatex/SH Mining/Multimoney (all share the
  //    category_code INVESTMENT_RETURN) and one rental property from
  //    another (RENTAL_INCOME has 4 distinct vendors in this account).
  function passiveSubtype(notes: string | null, detail: string | null): string | null {
    const n = `${notes ?? ''} ${detail ?? ''}`.toLowerCase()
    if (/airdrop/.test(n))        return 'Airdrops'
    if (/lp\s*fees?/.test(n))     return 'LP fees'
    if (/staking/.test(n))        return 'Staking'
    if (/mineria|miner[ií]a|mining/.test(n)) return 'Minería'
    if (/nodo/.test(n))           return 'Nodos'
    return null
  }

  // The podcast's own taxonomy (Intereses / Dividendos / Rentas / Regalías)
  // plus Airdrop, which the podcast doesn't have a clean bucket for — it's
  // not a recurring yield on an asset you hold, it's a one-off protocol
  // allocation, so it gets its own type rather than being forced into
  // Regalía (licensing/royalty income) where it doesn't actually belong.
  // Reuses passiveSubtype's detection first (it already reads the same
  // notes/detail text the user hand-writes); falls back to the resolved
  // category_code for everything passiveSubtype doesn't recognize (bank
  // interest, rental income, crypto farming with no detail written in).
  // Minería/Nodos and the generic PASSIVE_INCOME code don't map cleanly to
  // any of the four — those land in 'Otro' instead of a wrong guess.
  function passiveIncomeType(tx: { notes: string | null; detail: string | null; category_code: string | null; vendor: string | null }): string {
    const sub = passiveSubtype(tx.notes, tx.detail)
    if (sub === 'Airdrops') return 'Airdrop'
    if (sub === 'LP fees')  return 'Renta'
    if (sub === 'Staking')  return 'Interés'
    if (sub === 'Minería' || sub === 'Nodos') return 'Otro'
    const resolvedCode = resolveCategoryCode(tx)
    switch (resolvedCode) {
      case 'INTEREST':
      case 'SAVINGS_INTEREST':
      case 'SAVINGS_EXCEDENTES':
      case 'INVESTMENT_RETURN':
      case 'INVESTMENT_RETURN_LIQUID':
        return 'Interés'
      case 'RENTAL_INCOME':
        return 'Renta'
      case 'INVESTMENT_RETURN_CRYPTO':
        // No detail written in and no vendor-votes match a specific
        // mechanism — most of this user's undetailed crypto farming rows
        // are LP/yield-farming, so that's the default, not a hard rule.
        return 'Renta'
      case 'INVESTMENT_RETURN_MINING':
      default:
        return 'Otro'
    }
  }

  // Data drift correction #1: some entries (mostly AI-parsed quick-entry,
  // by the look of the dates) land on a generic catch-all category_code
  // (PASSIVE_INCOME, MISC_INCOME) instead of the specific one the same
  // vendor otherwise uses — e.g. 6 TRANSCOMER rows tagged PASSIVE_INCOME
  // while 57 others from the same vendor are INVESTMENT_RETURN. Rather than
  // hardcode "TRANSCOMER → INVESTMENT_RETURN", derive each vendor's
  // dominant *specific* category from its own history and use that instead
  // of the generic one — self-healing for any future vendor, not just the
  // ones audited today.
  const vendorCategoryVotes: Record<string, Record<string, number>> = {}
  for (const tx of passiveTxsAll) {
    if (!tx.vendor || !tx.category_code || GENERIC_PASSIVE_CATEGORIES.has(tx.category_code)) continue
    const key = normalizeVendorKey(tx.vendor)
    vendorCategoryVotes[key] ??= {}
    vendorCategoryVotes[key][tx.category_code] = (vendorCategoryVotes[key][tx.category_code] ?? 0) + Number(tx.amount ?? 0)
  }
  const vendorDominantCategory: Record<string, string> = {}
  for (const [key, votes] of Object.entries(vendorCategoryVotes)) {
    vendorDominantCategory[key] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0]
  }
  function resolveCategoryCode(tx: { category_code: string | null; vendor: string | null }): string | null {
    if (tx.category_code && GENERIC_PASSIVE_CATEGORIES.has(tx.category_code) && tx.vendor) {
      const resolved = vendorDominantCategory[normalizeVendorKey(tx.vendor)]
      if (resolved) return resolved
    }
    return tx.category_code
  }

  // Data drift correction #2: the same protocol/vendor sometimes appears
  // under multiple spellings ("Bluefin"/"BlueFin", "Pancake Swap"/
  // "PancakeSwap", "etherfi"/"Etherfi"/"Ether Fi") — normalize the grouping
  // key so they don't fragment the drill-down, and display whichever
  // spelling carries the largest amount as the canonical label.
  const vendorDisplayTotals: Record<string, Record<string, number>> = {}
  for (const tx of passiveTxsAll) {
    if (!tx.vendor) continue
    const key = normalizeVendorKey(tx.vendor)
    vendorDisplayTotals[key] ??= {}
    const label = tx.vendor.trim()
    vendorDisplayTotals[key][label] = (vendorDisplayTotals[key][label] ?? 0) + Number(tx.amount ?? 0)
  }
  const vendorCanonicalLabel: Record<string, string> = {}
  for (const [key, labels] of Object.entries(vendorDisplayTotals)) {
    vendorCanonicalLabel[key] = Object.entries(labels).sort((a, b) => b[1] - a[1])[0][0]
  }

  // Sources — top level is grouped by TYPE of passive income (catNameMap
  // from transaction_categories, after resolving drifted generic codes
  // above), matching how the user thinks about this ("¿de qué TIPO viene mi
  // ingreso pasivo?"), not by vendor. Vendor/notes subtype becomes
  // drill-down detail on demand instead of flattening everything together.
  // Factored out so the same grouping (by TYPE, with vendor/notes drill-down)
  // can build either the trailing-12m average shown by default, or a single
  // month's actual breakdown when the user clicks a bar in the trend chart.
  // `divideBy` controls whether amounts come back as a monthly average (12m
  // view) or as that period's actual total (single-month view).
  function buildPassiveSources(yms: string[], divideBy: number) {
    const sourceMap: Record<string, number> = {}
    const subMap: Record<string, Record<string, number>> = {}
    for (const tx of passiveTxsAll) {
      if (!tx.date || !yms.includes(tx.date.slice(0, 7))) continue
      const resolvedCode = resolveCategoryCode(tx)
      const baseName = (resolvedCode && catNameMap.get(resolvedCode))
        || resolvedCode
        || tx.concept
        || tx.vendor
        || 'Otros'
      const vendorLabel = tx.vendor && !/^na$/i.test(tx.vendor.trim())
        ? vendorCanonicalLabel[normalizeVendorKey(tx.vendor)]
        : null
      const subName = passiveSubtype(tx.notes, tx.detail) || vendorLabel || baseName
      const amt = Number(tx.amount ?? 0)
      sourceMap[baseName] = (sourceMap[baseName] ?? 0) + amt
      subMap[baseName] ??= {}
      subMap[baseName][subName] = (subMap[baseName][subName] ?? 0) + amt
    }
    const periodTotal = Object.values(sourceMap).reduce((s, v) => s + v, 0)
    return Object.entries(sourceMap)
      .sort((a, b) => b[1] - a[1])
      .map(([name, amountSum]) => {
        const subEntries = Object.entries(subMap[name] ?? {})
          .sort((a, b) => b[1] - a[1])
          .map(([subName, subSum]) => ({
            name: subName,
            amountMonthly: subSum / divideBy,
            pct: amountSum > 0 ? (subSum / amountSum) * 100 : 0,
          }))
        // Nothing to drill into when the only "sub-source" is the category itself.
        const subSources = subEntries.length === 1 && subEntries[0].name === name ? [] : subEntries
        return {
          name,
          amountMonthly: amountSum / divideBy,
          pct: periodTotal > 0 ? (amountSum / periodTotal) * 100 : 0,
          subSources,
        }
      })
  }
  // Values are shown as a monthly average (12m total ÷ 12) — a "typical
  // month" reads much more naturally than a 12-month lump sum.
  const passiveSources = buildPassiveSources(curYMs, 12)
  // Concentration risk: how much of the total rides on the single biggest
  // source — a useful diversification signal independent of the amount.
  const passiveTopSourcePct = passiveSources[0]?.pct ?? 0

  // Per-month breakdown for the trend chart's click-to-filter — single month,
  // so amounts are that month's actual total, not divided into an average.
  const passiveSourcesByMonth: Record<string, ReturnType<typeof buildPassiveSources>> = {}
  for (const ym of allYMs) {
    passiveSourcesByMonth[ym] = buildPassiveSources([ym], 1)
  }

  // Same aggregation as buildPassiveSources, grouped by the podcast's
  // Interés/Dividendo/Renta/Regalía/Airdrop/Otro instead of by raw category —
  // a second lens on the same underlying transactions, not a different
  // dataset, so it can never disagree with passiveIncome12m's total.
  function buildPassiveTypeSources(yms: string[], divideBy: number) {
    const sourceMap: Record<string, number> = {}
    const subMap: Record<string, Record<string, number>> = {}
    for (const tx of passiveTxsAll) {
      if (!tx.date || !yms.includes(tx.date.slice(0, 7))) continue
      const typeName = passiveIncomeType(tx)
      const resolvedCode = resolveCategoryCode(tx)
      const vendorLabel = tx.vendor && !/^na$/i.test(tx.vendor.trim())
        ? vendorCanonicalLabel[normalizeVendorKey(tx.vendor)]
        : null
      const subName = (resolvedCode && catNameMap.get(resolvedCode)) || vendorLabel || tx.concept || typeName
      const amt = Number(tx.amount ?? 0)
      sourceMap[typeName] = (sourceMap[typeName] ?? 0) + amt
      subMap[typeName] ??= {}
      subMap[typeName][subName] = (subMap[typeName][subName] ?? 0) + amt
    }
    const periodTotal = Object.values(sourceMap).reduce((s, v) => s + v, 0)
    return Object.entries(sourceMap)
      .sort((a, b) => b[1] - a[1])
      .map(([name, amountSum]) => {
        const subEntries = Object.entries(subMap[name] ?? {})
          .sort((a, b) => b[1] - a[1])
          .map(([subName, subSum]) => ({
            name: subName,
            amountMonthly: subSum / divideBy,
            pct: amountSum > 0 ? (subSum / amountSum) * 100 : 0,
          }))
        const subSources = subEntries.length === 1 && subEntries[0].name === name ? [] : subEntries
        return {
          name,
          amountMonthly: amountSum / divideBy,
          pct: periodTotal > 0 ? (amountSum / periodTotal) * 100 : 0,
          subSources,
        }
      })
  }
  const passiveTypeSources = buildPassiveTypeSources(curYMs, 12)

  // 24-month trend, same month range as the Lifestyle Inflation section above.
  const passiveTrend = allYMs.map(ym => {
    const [y, m] = ym.split('-')
    const amount = passiveTxsAll
      .filter(tx => tx.date?.startsWith(ym))
      .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)
    return { ym, label: `${MONTH_LABELS_LIFESTYLE[Number(m) - 1]} ${y.slice(2)}`, amount }
  })

  // Yield: passive income / avg invested (last 12 snapshots) — avoids point-in-time outliers
  const last12Snapshots = (snapshotRows ?? []).slice(-12)
  const avgInvestedCrc = last12Snapshots.length > 0
    ? last12Snapshots.reduce((s, r) => s + Number(r.invested_crc ?? 0), 0) / last12Snapshots.length
    : 0
  const realizedReturnRate = avgInvestedCrc > 0 && passiveIncome12m > 0
    ? passiveIncome12m / avgInvestedCrc
    : null

  // FIRE metrics
  const swr        = fireConfig?.fire_withdrawal_rate   ?? 0.04
  // targetExp prefers the real trailing-12m average (lifestyle-only: in
  // retirement the loans are paid off) whenever there's enough transaction
  // history to compute one. The manual config value is only a bootstrap
  // fallback for a brand-new user with no spending history yet — once real
  // data exists it always wins, so a stale hand-typed number can't silently
  // keep overriding actual spending for months.
  const targetExp  = avgMonthlyExpenses > 0 ? avgMonthlyExpenses : (fireConfig?.fire_target_monthly_exp ?? 0)
  const expReturn  = fireConfig?.fire_expected_return   ?? 0.07
  const inflation  = fireConfig?.fire_inflation_rate    ?? 0.04
  const fireNumber = targetExp > 0 ? (targetExp * 12) / swr : 0
  // Runway uses total monthly obligations: lifestyle + loan payments.
  // Only the regular scheduled installment counts here — extraordinary/
  // discretionary principal paydowns are the first thing to stop in a
  // real cash crunch, so they don't belong in what runway is meant to
  // measure (they already count toward avgMonthlyDeposits as savings).
  const avgMonthlyLoanPayments = recent
    .filter(tx =>
      (tx.movement_type === 'expense' || tx.movement_type === 'cash_withdrawal') &&
      isLoanPayment(tx.vendor, tx.concept, tx.category_code) &&
      !isExtraLoanPrincipalPayment(tx.concept, tx.category_code)
    )
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0) / 12
  const avgMonthlyObligations  = avgMonthlyExpenses + avgMonthlyLoanPayments
  const avgMonthlyPassiveIncome = passiveIncome12m / 12

  // FI/FS ratio history — same trailing-12m formula as the snapshot above,
  // just re-run month by month so the KPI cards can show a sparkline instead
  // of only today's number. Reuses the already-outlier-cleaned arrays
  // (cleanLifestyleOutliers/cleanSurvivalOutliers run once, independent of
  // the window) so this doesn't redo outlier detection per month.
  const FI_FS_HISTORY_MONTHS = 13
  const fiHistory: number[] = []
  const fsHistory: number[] = []
  const runwayHistory: number[] = []
  const runwaySurvivalHistory: number[] = []
  const yieldHistory: number[] = []

  const sortedSnapshots = [...(snapshotRows ?? [])].sort((a, b) =>
    (a.snapshot_date ?? '').localeCompare(b.snapshot_date ?? '')
  )
  // Latest snapshot at or before `dateStr`, and the trailing-12 average of
  // invested_crc ending there — same "avoid point-in-time outliers" idea
  // realizedReturnRate already uses, just re-run per month in history.
  const snapshotAsOf = (dateStr: string) => {
    let latest: typeof sortedSnapshots[number] | null = null
    const window: typeof sortedSnapshots = []
    for (const s of sortedSnapshots) {
      if (!s.snapshot_date || s.snapshot_date > dateStr) continue
      latest = s
      window.push(s)
      if (window.length > 12) window.shift()
    }
    const avgInvested = window.length > 0
      ? window.reduce((sum, s) => sum + Number(s.invested_crc ?? 0), 0) / window.length
      : 0
    return { liquidCrc: Number(latest?.liquid_crc ?? 0), avgInvested }
  }

  for (let i = FI_FS_HISTORY_MONTHS - 1; i >= 0; i--) {
    const end   = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const start = new Date(end.getFullYear(), end.getMonth() - 12, 1)
    const endStr   = end.toISOString().slice(0, 10)
    const startStr = start.toISOString().slice(0, 10)

    const monthlyExpenses = avgMonthlyInWindow(cleanedLifestyleTxs, startStr, endStr)
    const monthlySurvival = avgMonthlyInWindow(cleanedSurvivalTxs, startStr, endStr)
    const monthlyLoanPayments = (txs ?? [])
      .filter(tx =>
        tx.date && tx.date >= startStr && tx.date < endStr &&
        (tx.movement_type === 'expense' || tx.movement_type === 'cash_withdrawal') &&
        isLoanPayment(tx.vendor, tx.concept, tx.category_code) &&
        !isExtraLoanPrincipalPayment(tx.concept, tx.category_code)
      )
      .reduce((s, tx) => s + Number(tx.amount ?? 0), 0) / 12
    const monthlyObligations = monthlyExpenses + monthlyLoanPayments
    const monthlyPassiveSum = passiveTxsAll
      .filter(tx => tx.date && tx.date >= startStr && tx.date < endStr)
      .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)
    const monthlyPassive = monthlyPassiveSum / 12

    fiHistory.push(monthlyObligations > 0 ? monthlyPassive / monthlyObligations : 0)
    fsHistory.push(monthlySurvival > 0 ? monthlyPassive / monthlySurvival : 0)

    const { liquidCrc, avgInvested } = snapshotAsOf(endStr)
    const netBurn = Math.max(monthlyObligations - monthlyPassive, 0)
    runwayHistory.push(
      netBurn > 0 ? liquidCrc / netBurn : monthlyObligations > 0 ? liquidCrc / monthlyObligations : 0
    )
    const survivalNetBurn = Math.max(monthlySurvival - monthlyPassive, 0)
    runwaySurvivalHistory.push(
      survivalNetBurn > 0 ? liquidCrc / survivalNetBurn : monthlySurvival > 0 ? liquidCrc / monthlySurvival : 0
    )
    yieldHistory.push(avgInvested > 0 ? monthlyPassiveSum / avgInvested : 0)
  }
  // Share of TOTAL income (active + passive) that's passive — a diversification
  // gauge distinct from the FI/FS ratios below (which compare against expenses,
  // not income): this one tracks how much you still depend on active work.
  const passiveToIncomeRatio = (avgMonthlyIncome + avgMonthlyPassiveIncome) > 0
    ? avgMonthlyPassiveIncome / (avgMonthlyIncome + avgMonthlyPassiveIncome)
    : 0
  const avgNetBurn = Math.max(avgMonthlyObligations - avgMonthlyPassiveIncome, 0)
  const runway = avgNetBurn > 0
    ? liquidBalance / avgNetBurn
    : avgMonthlyObligations > 0 ? liquidBalance / avgMonthlyObligations : 0

  // Survival runway: how long liquidity lasts against the bare-minimum burn
  // if lifestyle spending got cut in a real emergency/job loss — vs. `runway`
  // above, which assumes spending stays exactly as-is. avgMonthlySurvivalExpenses
  // already includes the regular loan installment (via is_survival_expense),
  // so it isn't added again here.
  const avgSurvivalNetBurn = Math.max(avgMonthlySurvivalExpenses - avgMonthlyPassiveIncome, 0)
  const runwaySurvival = avgSurvivalNetBurn > 0
    ? liquidBalance / avgSurvivalNetBurn
    : avgMonthlySurvivalExpenses > 0 ? liquidBalance / avgMonthlySurvivalExpenses : 0

  const leanFireNumber = avgMonthlySurvivalExpenses > 0
    ? (avgMonthlySurvivalExpenses * 12) / swr
    : 0

  // Year-by-year forecast
  const monthlyReturn     = Math.pow(1 + expReturn, 1 / 12) - 1
  const avgMonthlySavings = avgMonthlyDeposits
  const forecastYears: { year: number; balance: number }[] = []

  if (fireNumber > 0) {
    let balance = activosInvertibles
    for (let y = 0; y <= 40; y++) {
      forecastYears.push({ year: y, balance })
      if (balance >= fireNumber && y > 0) break
      for (let m = 0; m < 12; m++) {
        balance = balance * (1 + monthlyReturn) + avgMonthlySavings
      }
    }
  }

  // ── Milestones: context markers for the trend charts ──────────────────────
  // Shared with /patrimonio and /inversiones via @/lib/milestones so the
  // same event shows up consistently everywhere instead of three drifting
  // copies of the same detection logic.
  const milestones = mergeMilestones(
    computeAutoMilestones(txs ?? [], categories ?? [], { now }),
    computeFireMilestones(snapshotRows ?? [], fireNumber, leanFireNumber),
    manualMilestones(lifeEventRows ?? []),
  )

  // ── Lifestyle Inflation ────────────────────────────────────────────────────
  // (category hierarchy + outlier-cleaned tx set now built earlier — see
  // "cleanedLifestyleTxs prep" above — and reused by Runway/FIRE too)

  // Headline totals use cleaned transactions for consistency with per-category YoY%
  const liCurTotal = cleanedLifestyleTxs
    .filter(tx => tx.date && tx.date >= liCurStartStr && tx.date < liCurEndStr)
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)
  const liPrvTotal = cleanedLifestyleTxs
    .filter(tx => tx.date && tx.date >= liPrvStartStr && tx.date < liCurStartStr)
    .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)

  // Monthly trend — last 12 complete months (uses cleaned txs, outliers excluded)
  // income per month is the same filter as avgMonthlyIncome below (active,
  // non-passive) so "% del ingreso" here reads against the same base that
  // number already uses elsewhere on this page.
  type LiMonth = { ym: string; label: string; necesario: number; personal: number; income: number }
  const liMonthly: LiMonth[] = []
  for (let i = 11; i >= 0; i--) {
    const d   = new Date(now.getFullYear(), now.getMonth() - 1 - i, 1)
    const ym  = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const lbl = `${MONTH_LABELS_LIFESTYLE[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`
    const monthTxs = cleanedLifestyleTxs.filter(tx => tx.date?.slice(0, 7) === ym)
    const monthIncome = (txs ?? [])
      .filter(tx => tx.date?.slice(0, 7) === ym && tx.movement_type === 'income' && !tx.is_passive_income)
      .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)
    liMonthly.push({
      ym,
      label:     lbl,
      necesario: monthTxs.filter(tx => tx.expense_group === 'necesario').reduce((s, tx) => s + Number(tx.amount ?? 0), 0),
      personal:  monthTxs.filter(tx => tx.expense_group === 'personal').reduce((s, tx) => s + Number(tx.amount ?? 0), 0),
      income:    monthIncome,
    })
  }

  // Pass 2: build monthly totals from cleaned transactions
  const rootMonthly: Record<string, Record<string, number>> = {}
  for (const tx of cleanedLifestyleTxs) {
    const root   = liGroupCode(tx.category_code ?? '__na__')
    const month  = tx.date?.slice(0, 7)
    const amount = Number(tx.amount ?? 0)
    if (!month) continue
    if (!rootMonthly[root]) rootMonthly[root] = {}
    rootMonthly[root][month] = (rootMonthly[root][month] ?? 0) + amount
  }

  // Per-month category breakdown — for "clic un mes → ver de qué estuvo
  // hecho ese mes" below the trend bars, instead of the Top categorías
  // list always showing the 12m aggregate regardless of what's clicked.
  // Same rootMonthly pass 2 data above, just sliced by month instead of
  // summed across curYMs/prvYMs.
  const liCatsByMonth: Record<string, { code: string; name: string; amount: number }[]> = {}
  for (const ym of curYMs) {
    const entries = Object.entries(rootMonthly)
      .map(([code, monthly]) => ({ code, name: catNameMap.get(code) ?? code, amount: monthly[ym] ?? 0 }))
      .filter(c => c.amount > 0)
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 8)
    if (entries.length > 0) liCatsByMonth[ym] = entries
  }

  // Full per-category monthly series, on its own month axis independent of
  // the fixed 12m/24m YoY window above (5 years, so the period selector can
  // zoom out past 12m) — powers the trend-selection/comparison view: pick a
  // category from Top categorías or from a month's breakdown and see its
  // whole history, or compare a few side by side.
  const TREND_MONTH_COUNT = 60
  const trendMonths: { ym: string; label: string }[] = []
  for (let i = TREND_MONTH_COUNT - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - 1 - i, 1)
    trendMonths.push({ ym: toYM(d), label: `${MONTH_LABELS_LIFESTYLE[d.getMonth()]} ${String(d.getFullYear()).slice(2)}` })
  }
  const liCatTrendSeries: Record<string, { name: string; byYm: Record<string, number> }> = {}
  for (const [code, monthlyAmts] of Object.entries(rootMonthly)) {
    const byYm: Record<string, number> = {}
    let hasActivity = false
    for (const { ym } of trendMonths) {
      const amt = monthlyAmts[ym] ?? 0
      byYm[ym] = amt
      if (amt > 0) hasActivity = true
    }
    if (hasActivity) liCatTrendSeries[code] = { name: catNameMap.get(code) ?? code, byYm }
  }

  // Pass 3: monthly IQR on cleaned totals
  const liTopCats = Object.entries(rootMonthly)
    .filter(([, monthly]) => curYMs.some(m => (monthly[m] ?? 0) > 0))
    .map(([code, monthly]) => {
      const fence         = outlierFence(allYMs.map(m => monthly[m] ?? 0))
      const monthOutliers = new Set(allYMs.filter(m => (monthly[m] ?? 0) > fence))
      const curSum        = curYMs.filter(m => !monthOutliers.has(m)).reduce((s, m) => s + (monthly[m] ?? 0), 0)
      const prvSum        = prvYMs.filter(m => !monthOutliers.has(m)).reduce((s, m) => s + (monthly[m] ?? 0), 0)
      return {
        code,
        name:         catNameMap.get(code) ?? code,
        curAvg:       curSum / 12,
        yoyPct:       prvSum > 0 ? (curSum - prvSum) / prvSum : null,
        outlierCount: (rootTxExcluded[code] ?? 0) + monthOutliers.size,
      }
    })
    .filter(c => c.curAvg > 0)
    .sort((a, b) => b.curAvg - a.curAvg)
    .slice(0, 8)

  // Driver breakdown: group by concept using cleaned transactions (outliers excluded)
  const liTopCatsWithDrivers = liTopCats.map(cat => {
    const catTxs = cleanedLifestyleTxs.filter(tx =>
      liGroupCode(tx.category_code ?? '__na__') === cat.code
    )
    const subSums: Record<string, { cur: number; prv: number }> = {}
    for (const tx of catTxs) {
      const key = tx.concept?.trim()
        || catNameMap.get(tx.category_code ?? '')
        || tx.vendor?.trim()
        || '(sin etiqueta)'
      if (!subSums[key]) subSums[key] = { cur: 0, prv: 0 }
      if (tx.date && tx.date >= liCurStartStr && tx.date < liCurEndStr)   subSums[key].cur += Number(tx.amount ?? 0)
      if (tx.date && tx.date >= liPrvStartStr && tx.date < liCurStartStr) subSums[key].prv += Number(tx.amount ?? 0)
    }
    const drivers = Object.entries(subSums)
      .filter(([, v]) => v.cur > 0 || v.prv > 0)
      .map(([key, v]) => ({
        key,
        curAvg: v.cur / 12,
        prvAvg: v.prv / 12,
        yoyPct: v.prv > 0 ? (v.cur - v.prv) / v.prv : null,
      }))
      .sort((a, b) => b.curAvg - a.curAvg)
      .slice(0, 8)
    return { ...cat, drivers }
  })

  const MONTH_LABELS_ES = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic']

  // Savings rate trend — month-by-month for the last 12 complete months.
  // Also splits those same deposits THREE ways:
  //   - Ahorro líquido: SAVINGS/SAVINGS_TRAVEL/SAVINGS_DAUGHTERS/SAVINGS_FU
  //     + envelope-routed deposits — no market exposure, no expected return.
  //   - Inversión: SAVINGS_INVESTMENT/SAVINGS_PENSION — market exposure,
  //     expected return.
  //   - Abono extra a deuda: discretionary/"extraordinario" loan principal
  //     paydowns (isExtraLoanPrincipalPayment). This is NOT liquid savings —
  //     it retires debt, it doesn't sit anywhere — and in this account it's
  //     ~4x bigger than actual SAVINGS_* deposits, so folding it into
  //     "ahorro" made that bucket look enormous and disconnected from what
  //     the user means by ahorro. Kept as its own group instead.
  // Envelope-routed deposits count as ahorro — no envelope in this account
  // is tagged envelope_type='inversion' (that split lives in category_code).
  // Destination detail for a deposit tx — "Inversión" alone doesn't say
  // whether it went to TRANSCOMER, IBKR, crypto, etc. Vendor is the real
  // destination; fall back to concept for the odd row where vendor is 'NA'
  // (e.g. "Compra Bitcoins" logged with no vendor).
  function depositDestination(tx: { vendor: string | null; concept: string | null }): string | null {
    const v = tx.vendor?.trim()
    if (v && !/^na$/i.test(v)) return v
    return tx.concept?.trim() || null
  }

  type SourceMap = Record<string, number>
  function addSource(map: SourceMap, baseName: string, destination: string | null, amt: number) {
    const name = destination && destination !== baseName ? `${baseName} · ${destination}` : baseName
    map[name] = (map[name] ?? 0) + amt
  }
  const toSourceList = (map: SourceMap, total: number) =>
    Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .map(([name, amt]) => ({ name, amountMonthly: amt / 12, pct: total > 0 ? (amt / total) * 100 : 0 }))

  const savingsRateTrend: { label: string; rate: number; deposits: number; income: number }[] = []
  const ahorroInversionTrend: {
    label: string; ym: string; ahorro: number; inversion: number; deuda: number
    ahorroSources: { name: string; amount: number }[]
    inversionSources: { name: string; amount: number }[]
    deudaSources: { name: string; amount: number }[]
  }[] = []
  const ahorroSourceMap: SourceMap = {}
  const inversionSourceMap: SourceMap = {}
  const deudaSourceMap: SourceMap = {}

  for (let i = 12; i >= 1; i--) {
    const d  = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const monthTxs = (txs ?? []).filter(tx => tx.date?.slice(0, 7) === ym)

    const income = monthTxs
      .filter(tx => tx.movement_type === 'income' && !tx.is_passive_income)
      .reduce((s, tx) => s + Number(tx.amount ?? 0), 0)

    const depositTxs = monthTxs.filter(tx =>
      (tx.movement_type === 'expense' || tx.movement_type === 'cash_withdrawal') &&
      !tx.is_settlement &&
      !/p[eé]rdida\s*valor|aumento\s*valor|valorizaci[oó]n/i.test(tx.concept ?? '') &&
      (
        (tx.expense_group === 'objetivos_financieros' && isSavingsCategoryCode(tx.category_code)) ||
        isExtraLoanPrincipalPayment(tx.concept, tx.category_code)
      )
    )

    // Per-month maps too, so the UI can filter the drill-down to one
    // selected month instead of always showing the 12m aggregate.
    const monthAhorroMap: SourceMap = {}
    const monthInversionMap: SourceMap = {}
    const monthDeudaMap: SourceMap = {}

    let txAhorro = 0, txInversion = 0, txDeuda = 0
    for (const tx of depositTxs) {
      const amt = Number(tx.amount ?? 0)
      const dest = depositDestination(tx)
      if (isExtraLoanPrincipalPayment(tx.concept, tx.category_code)) {
        txDeuda += amt
        const name = tx.concept || tx.vendor || 'Abono extra'
        deudaSourceMap[name] = (deudaSourceMap[name] ?? 0) + amt
        monthDeudaMap[name] = (monthDeudaMap[name] ?? 0) + amt
      } else if (INVERSION_CATEGORY_CODES.has(tx.category_code ?? '')) {
        txInversion += amt
        const baseName = (tx.category_code && catNameMap.get(tx.category_code)) || tx.category_code || 'Inversión'
        addSource(inversionSourceMap, baseName, dest, amt)
        addSource(monthInversionMap, baseName, dest, amt)
      } else {
        txAhorro += amt
        const baseName = (tx.category_code && catNameMap.get(tx.category_code)) || tx.category_code || 'Ahorro'
        addSource(ahorroSourceMap, baseName, dest, amt)
        addSource(monthAhorroMap, baseName, dest, amt)
      }
    }

    // Envelope CONTRIBUTIONS count too — specifically the recurring
    // "Plan transferencias: <sobre>" quincenal deposits that move money
    // from Líquido BAC (salary) into a savings envelope. That's the actual
    // ahorro event from the user's own mental model: money moving from
    // spendable liquidity into something set aside. An ordinary retiro
    // (groceries, a trip, a car — anything with no self_loan_id) is left
    // out here just like before: it was never added as ahorro, so it
    // doesn't need subtracting either. Only the autopréstamo DRAW itself
    // (self_loan_id set) subtracts — that's the deposit above getting
    // staged back out before the window closes, not new liquidity kept.
    const envelopeContribs = (movements ?? []).filter(m =>
      savingsEnvelopeIds.has(m.envelope_id) &&
      (m.movement_type === 'deposito' || (m.movement_type === 'retiro' && !!(m as { self_loan_id?: string | null }).self_loan_id)) &&
      !/restauraci[oó]n\s*(de\s*)?saldo|ajuste\s*de\s*saldo/i.test((m as { notes?: string | null }).notes ?? '') &&
      (m as { date?: string | null }).date?.slice(0, 7) === ym
    )
    const envelopeAhorro = envelopeContribs.reduce((s, m) => s + Number(m.amount), 0)
    for (const m of envelopeContribs) {
      const name = envelopeNameMap.get(m.envelope_id) ?? 'Sobre'
      ahorroSourceMap[name] = (ahorroSourceMap[name] ?? 0) + Number(m.amount)
      monthAhorroMap[name] = (monthAhorroMap[name] ?? 0) + Number(m.amount)
    }

    const ahorro = txAhorro + envelopeAhorro
    const deposits = ahorro + txInversion + txDeuda

    savingsRateTrend.push({
      label:    `${MONTH_LABELS_ES[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`,
      rate:     income > 0 ? deposits / income : 0,
      deposits,
      income,
    })
    ahorroInversionTrend.push({
      label:     `${MONTH_LABELS_ES[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`,
      ym,
      inversion: txInversion,
      ahorro,
      deuda:     txDeuda,
      ahorroSources:    Object.entries(monthAhorroMap).sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({ name, amount })),
      inversionSources: Object.entries(monthInversionMap).sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({ name, amount })),
      deudaSources:     Object.entries(monthDeudaMap).sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({ name, amount })),
    })
  }

  const ahorroInversion12m = ahorroInversionTrend.reduce(
    (acc, m) => ({ ahorro: acc.ahorro + m.ahorro, inversion: acc.inversion + m.inversion, deuda: acc.deuda + m.deuda }),
    { ahorro: 0, inversion: 0, deuda: 0 }
  )
  const ahorroInversionTotal = ahorroInversion12m.ahorro + ahorroInversion12m.inversion + ahorroInversion12m.deuda
  const inversionShare = ahorroInversionTotal > 0 ? ahorroInversion12m.inversion / ahorroInversionTotal : 0

  const ahorroSources    = toSourceList(ahorroSourceMap, ahorroInversion12m.ahorro)
  const inversionSources = toSourceList(inversionSourceMap, ahorroInversion12m.inversion)
  const deudaSources     = toSourceList(deudaSourceMap, ahorroInversion12m.deuda)

  // Mapa de riqueza — all 6 numbers in one glance (the podcast's whole
  // point: see where you stand before diving into the FIRE number). Each
  // half still lives in its own detail page for the real work — /flujo has
  // the period selector, chart and monthly table for entradas/salidas;
  // /patrimonio has the history chart and the full asset/liability editor
  // for activos/pasivos — this card just surfaces the headline numbers with
  // a link to each, instead of re-deriving (and risking drifting from)
  // either one. Activos/pasivos reuse computeNetWorthTotals verbatim — the
  // exact same function /patrimonio's own snapshot tooling calls — so this
  // card can never show a different riqueza neta than that page does.
  const netWorthTotals = await computeNetWorthTotals(admin, user.id)
  const trendInsights = await getTrendInsightHistory(30)
  const wealthMapActivos = netWorthTotals.liquid_crc + netWorthTotals.invested_crc + netWorthTotals.iliquid_crc
  const wealthMapEntradas = avgMonthlyIncome + avgMonthlyPassiveIncome
  const wealthMapSalidas  = avgMonthlyObligations
  const wealthMap = {
    entradas: wealthMapEntradas,
    salidas: wealthMapSalidas,
    flujoNeto: wealthMapEntradas - wealthMapSalidas,
    activos: wealthMapActivos,
    pasivos: netWorthTotals.liabilities_crc,
    riquezaNeta: wealthMapActivos - netWorthTotals.liabilities_crc,
  }

  return (
    <div className="p-4 md:p-8 max-w-4xl mx-auto space-y-6">
      <ProgresoView
        liquidityBreakdown={liquidityBreakdown}
        wealthMap={wealthMap}
        milestones={milestones}
        fireNumber={fireNumber}
        leanFireNumber={leanFireNumber}
        runway={runway}
        runwaySurvival={runwaySurvival}
        avgMonthlyExpenses={avgMonthlyExpenses}
        avgMonthlyObligations={avgMonthlyObligations}
        avgMonthlySurvivalExpenses={avgMonthlySurvivalExpenses}
        avgMonthlyIncome={avgMonthlyIncome}
        avgMonthlyDeposits={avgMonthlyDeposits}
        hasConsumerDebt={hasConsumerDebt}
        passiveIncome12m={passiveIncome12m}
        fiHistory={fiHistory}
        fsHistory={fsHistory}
        runwayHistory={runwayHistory}
        runwaySurvivalHistory={runwaySurvivalHistory}
        yieldHistory={yieldHistory}
        savingsRateHistory={savingsRateTrend.map(m => m.rate)}
        passiveIncomeHistory={passiveTrend.slice(-13).map(m => m.amount)}
        passiveToIncomeRatio={passiveToIncomeRatio}
        passiveIncomeData={{
          sources: passiveSources,
          sourcesByMonth: passiveSourcesByMonth,
          typeSources: passiveTypeSources,
          trend: passiveTrend,
          topSourcePct: passiveTopSourcePct,
          yoyPct: passiveYoyPct,
          prev12m: passiveIncomePrev12m,
          cobrado12m: passiveCashCobrado12m,
          reinvertido12m: passiveReinvested12m,
        }}
        realizedReturnRate={realizedReturnRate}
        forecastYears={forecastYears}
        snapshots={(snapshotRows ?? []).map(s => ({
          snapshot_date: s.snapshot_date,
          net_worth_crc: Number(s.net_worth_crc),
          invested_crc:  Number(s.invested_crc ?? 0),
          liquid_crc:    Number((s as { liquid_crc?: number | null }).liquid_crc ?? 0),
        }))}
        lockedInvestedByMonth={lockedInvestedByMonth}
        exchangeRate={exchangeRate}
        fireConfig={{ swr, targetExp, expReturn, inflation }}
        runwayGreen={fireConfig?.runway_green_months  ?? 6}
        runwayYellow={fireConfig?.runway_yellow_months ?? 3}
        savingsRateTrend={savingsRateTrend}
        ahorroInversionData={{
          trend: ahorroInversionTrend,
          ahorroMonthly: ahorroInversion12m.ahorro / 12,
          inversionMonthly: ahorroInversion12m.inversion / 12,
          deudaMonthly: ahorroInversion12m.deuda / 12,
          inversionShare,
          ahorroSources,
          inversionSources,
          deudaSources,
        }}
        lifestyle={{
          inflationRate: inflation,
          curTotal:      liCurTotal,
          prvTotal:      liPrvTotal,
          monthly:       liMonthly,
          topCats:       liTopCatsWithDrivers,
          catsByMonth:   liCatsByMonth,
          catTrend:      { months: trendMonths, series: liCatTrendSeries },
        }}
        trendInsights={trendInsights}
      />
    </div>
  )
}
