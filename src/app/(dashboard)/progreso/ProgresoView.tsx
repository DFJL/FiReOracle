'use client'

import { useState, useRef, useTransition } from 'react'
import { Info, X, TrendingUp, TrendingDown } from 'lucide-react'
import Link from 'next/link'
import type { ExchangeRate } from '@/lib/exchange-rate'
import { createLifeEvent, deleteLifeEvent } from '@/app/actions/lifeEvents'
import { dismissTrendInsight, type TrendInsight } from '@/app/actions/expenseTrends'
import { displayCategory } from '../resumen/categoryUtils'
import { useCurrency, formatCurrency } from '@/lib/currency'
import { Sparkline } from '@/components/Sparkline'

export type Milestone = { date: string; label: string; kind: 'auto' | 'fire' | 'manual'; amount?: number; id?: string }

type LifestyleData = {
  inflationRate: number
  curTotal: number
  prvTotal: number
  monthly: { ym: string; label: string; necesario: number; personal: number; income: number }[]
  topCats: { code: string; name: string; curAvg: number; yoyPct: number | null; outlierCount: number; drivers: { key: string; curAvg: number; prvAvg: number; yoyPct: number | null }[] }[]
  catsByMonth: Record<string, { code: string; name: string; amount: number }[]>
  catTrend: {
    months: { ym: string; label: string }[]
    series: Record<string, { name: string; byYm: Record<string, number> }>
  }
}

type SavingsRateMonth = {
  label: string
  rate: number
  deposits: number
  income: number
}

type LiquidityTierItem = { name: string; value: number; isRental?: boolean }
export type LiquidityBreakdown = {
  liquid:     { total: number; items: LiquidityTierItem[] }
  semiLiquid: { total: number; items: LiquidityTierItem[] }
  locked:     { total: number; items: LiquidityTierItem[] }
  realEstate: { total: number; items: LiquidityTierItem[] }
}

type AhorroInversionSource = { name: string; amountMonthly: number; pct: number }
type AhorroInversionRawSource = { name: string; amount: number }

type AhorroInversionMonth = {
  label: string; ym: string; ahorro: number; inversion: number; deuda: number
  ahorroSources: AhorroInversionRawSource[]
  inversionSources: AhorroInversionRawSource[]
  deudaSources: AhorroInversionRawSource[]
}

type AhorroInversionData = {
  trend: AhorroInversionMonth[]
  ahorroMonthly: number
  inversionMonthly: number
  deudaMonthly: number
  inversionShare: number
  ahorroSources: AhorroInversionSource[]
  inversionSources: AhorroInversionSource[]
  deudaSources: AhorroInversionSource[]
}

type PassiveIncomeSubSource = { name: string; amountMonthly: number; pct: number }
type PassiveIncomeSource = { name: string; amountMonthly: number; pct: number; subSources: PassiveIncomeSubSource[] }

type PassiveIncomeData = {
  sources: PassiveIncomeSource[]
  sourcesByMonth: Record<string, PassiveIncomeSource[]>
  typeSources: PassiveIncomeSource[]
  trend: { ym: string; label: string; amount: number }[]
  topSourcePct: number
  yoyPct: number | null
  prev12m: number
  cobrado12m: number
  reinvertido12m: number
}

type WealthMap = {
  entradas: number
  salidas: number
  flujoNeto: number
  activos: number
  pasivos: number
  riquezaNeta: number
}

type Props = {
  liquidityBreakdown: LiquidityBreakdown
  wealthMap: WealthMap
  fireNumber: number
  leanFireNumber: number
  runway: number
  runwaySurvival: number
  avgMonthlyExpenses: number
  avgMonthlyObligations: number
  avgMonthlySurvivalExpenses: number
  avgMonthlyIncome: number
  avgMonthlyDeposits: number
  hasConsumerDebt: boolean
  passiveIncome12m: number
  passiveToIncomeRatio: number
  passiveIncomeData: PassiveIncomeData
  fiHistory: number[]
  fsHistory: number[]
  runwayHistory: number[]
  runwaySurvivalHistory: number[]
  yieldHistory: number[]
  savingsRateHistory: number[]
  passiveIncomeHistory: number[]
  realizedReturnRate: number | null
  forecastYears: { year: number; balance: number }[]
  snapshots: { snapshot_date: string; net_worth_crc: number; invested_crc: number; liquid_crc: number }[]
  lockedInvestedByMonth: Record<string, number>
  exchangeRate: ExchangeRate
  fireConfig: { swr: number; targetExp: number; expReturn: number; inflation: number }
  runwayGreen: number
  runwayYellow: number
  savingsRateTrend: SavingsRateMonth[]
  ahorroInversionData: AhorroInversionData
  lifestyle: LifestyleData
  trendInsights: TrendInsight[]
  milestones: Milestone[]
}

function WealthMapTile({ label, value, color, emphasized }: { label: string; value: string; color: string; emphasized?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.1em] truncate">{label}</p>
      <p className={`font-black leading-tight mt-0.5 tabular-nums truncate ${emphasized ? 'text-lg' : 'text-base'}`} style={{ color }}>
        {value}
      </p>
    </div>
  )
}

export function ProgresoView({
  liquidityBreakdown,
  wealthMap,
  fireNumber: fireNumberProp, leanFireNumber, runway, runwaySurvival,
  avgMonthlyExpenses, avgMonthlyObligations, avgMonthlySurvivalExpenses, avgMonthlyIncome, avgMonthlyDeposits, hasConsumerDebt,
  passiveIncome12m, passiveToIncomeRatio, passiveIncomeData, realizedReturnRate, fiHistory, fsHistory,
  runwayHistory, runwaySurvivalHistory, yieldHistory, savingsRateHistory, passiveIncomeHistory,
  forecastYears, snapshots, lockedInvestedByMonth, exchangeRate,
  fireConfig, runwayGreen, runwayYellow, savingsRateTrend, ahorroInversionData, lifestyle, trendInsights, milestones,
}: Props) {
  const { currency } = useCurrency()
  const rate = exchangeRate.sell
  const fmt  = (v: number) => formatCurrency(v, currency, rate)

  // Savings rate = investment deposits / total income
  const savingsRate    = avgMonthlyIncome > 0 ? Math.min(avgMonthlyDeposits / avgMonthlyIncome, 1) : 0
  const monthlySavings = avgMonthlyDeposits

  const passiveMonthlyAvg = passiveIncome12m / 12
  // FI uses avgMonthlyObligations (lifestyle + loan payments), not raw
  // avgMonthlyExpenses — avgMonthlyExpenses categorically excludes ALL loan
  // payments (root category LOANS), while avgMonthlySurvivalExpenses
  // deliberately INCLUDES the recurring loan installment (a real obligation
  // you can't skip, even bare-minimum). Comparing FI against a number that
  // excludes debt service while FS includes it could make FI > FS whenever
  // loan payments are a meaningful chunk of spend — backwards, since
  // reaching bare survival should always be easier (lower bar) than full
  // independence.
  const fiRatio = avgMonthlyObligations > 0 ? passiveMonthlyAvg / avgMonthlyObligations : 0
  const fsRatio = avgMonthlySurvivalExpenses > 0 ? passiveMonthlyAvg / avgMonthlySurvivalExpenses : 0

  const runwayColor =
    runway >= runwayGreen  ? '#a3e635' :
    runway >= runwayYellow ? '#f59e0b' : '#f43f5e'
  const runwaySurvivalColor =
    runwaySurvival >= runwayGreen  ? '#a3e635' :
    runwaySurvival >= runwayYellow ? '#f59e0b' : '#f43f5e'

  // FIRE number normally assumes loans are paid off by the time you retire
  // (avgMonthlyExpenses categorically excludes the LOANS root category) — a
  // real assumption, not a fact, and wrong if FIRE lands before the mortgages
  // are actually gone. This toggle swaps in avgMonthlyObligations (lifestyle
  // + the regular loan installment) instead, so the number stays honest for
  // "what if I retire before the house is paid off".
  const [includeLoansInFire, setIncludeLoansInFire] = useState(false)
  const targetExpWithToggle = includeLoansInFire ? avgMonthlyObligations : fireConfig.targetExp
  const fireNumber = includeLoansInFire
    ? (fireConfig.swr > 0 ? (avgMonthlyObligations * 12) / fireConfig.swr : 0)
    : fireNumberProp

  const yearsToFire = forecastYears.length > 1
    ? forecastYears.find(p => p.balance >= fireNumber)?.year ?? null
    : null

  // Alert signals
  const alerts: { level: 'danger' | 'warning'; msg: string }[] = []
  const netBurn = Math.max(avgMonthlyExpenses - passiveMonthlyAvg, 0)
  if (netBurn > 0) {
    if (runway < runwayYellow) {
      alerts.push({ level: 'danger', msg: `Runway crítico: ${runway.toFixed(1)} meses de quema neta` })
    } else if (runway < runwayGreen) {
      alerts.push({ level: 'warning', msg: `Runway bajo: ${runway.toFixed(1)} meses — meta: ${runwayGreen}m` })
    }
  }
  if (realizedReturnRate !== null && realizedReturnRate < fireConfig.inflation) {
    alerts.push({
      level: 'warning',
      msg: `Rendimiento (${(realizedReturnRate * 100).toFixed(1)}%) por debajo de inflación (${(fireConfig.inflation * 100).toFixed(0)}%)`,
    })
  }
  if (savingsRate < 0.05 && avgMonthlyIncome > 0) {
    alerts.push({ level: 'warning', msg: `Tasa de ahorro muy baja: ${(savingsRate * 100).toFixed(0)}%` })
  }

  // Escenarios de liquidez — los 4 tiers son tildables. Por default: líquido +
  // semi-líquido prendidos (práctica estándar de FIRE: solo lo que podés
  // retirar a la tasa segura), bloqueado (ROP & FCL, Pensión Voluntaria —
  // ~20+ años hasta pensión) y bienes raíces apagados. El usuario puede
  // prender/apagar cualquiera para explorar el "qué pasa si cuento esto".
  const [includeLiquid, setIncludeLiquid]         = useState(true)
  const [includeSemiLiquid, setIncludeSemiLiquid] = useState(true)
  const [includeLocked, setIncludeLocked]         = useState(false)
  const [includeRealEstate, setIncludeRealEstate] = useState(false)
  const isDefaultScenario = includeLiquid && includeSemiLiquid && !includeLocked && !includeRealEstate

  // The page used to be one long scroll through every section — split into
  // tabs so each chart gets more room (and a real X axis) instead of being
  // squeezed to fit everything above the fold.
  const [mainTab, setMainTab] = useState<'resumen' | 'proyeccion' | 'ingresos' | 'gastos'>('resumen')

  const effectiveActivos =
    (includeLiquid     ? liquidityBreakdown.liquid.total     : 0) +
    (includeSemiLiquid ? liquidityBreakdown.semiLiquid.total : 0) +
    (includeLocked     ? liquidityBreakdown.locked.total     : 0) +
    (includeRealEstate ? liquidityBreakdown.realEstate.total : 0)
  const effectiveFireProgress = fireNumber > 0 ? effectiveActivos / fireNumber : 0

  // Radial progress ring
  const R      = 54
  const circ   = 2 * Math.PI * R
  const pct    = Math.min(effectiveFireProgress, 1)
  const offset = circ * (1 - pct)

  return (
    <div className="space-y-5">

      {/* Header */}
      <div>
        <p className="text-[9px] font-black text-[#a3e635]/50 uppercase tracking-[0.18em]">Independencia Financiera</p>
        <h1 className="text-xl font-black text-white">Progreso FIRE</h1>
      </div>

      <div className="flex items-center gap-1 bg-white/[0.02] rounded-xl p-1 border border-white/[0.04] overflow-x-auto">
        {([
          { k: 'resumen' as const, l: 'Resumen' },
          { k: 'proyeccion' as const, l: 'Proyección' },
          { k: 'ingresos' as const, l: 'Ingresos y ahorro' },
          { k: 'gastos' as const, l: 'Gastos' },
        ]).map(t => (
          <button key={t.k} onClick={() => setMainTab(t.k)}
            className={`px-3 py-1.5 rounded-lg text-[10px] font-black whitespace-nowrap transition-all ${
              mainTab === t.k ? 'bg-white/[0.10] text-zinc-200' : 'text-zinc-500 hover:text-zinc-300'
            }`}>
            {t.l}
          </button>
        ))}
      </div>

      {mainTab === 'resumen' && <>

      {/* Mapa de riqueza — las 6 cifras en una sola tarjeta, de un vistazo:
          entradas/salidas/flujo neto (12m) arriba, activos/pasivos/riqueza
          neta (ahora) abajo. El detalle de cada mitad — selector de período,
          gráfico, tabla mensual, historial — sigue viviendo en /flujo y
          /patrimonio respectivamente, linkeados desde acá, para no duplicar
          esas vistas completas dentro de /progreso. */}
      <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Mapa de Riqueza</p>
          <p className="text-[9px] text-zinc-600">últimos 12 meses</p>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <WealthMapTile label="Entradas" value={fmt(wealthMap.entradas)} color="#a3e635" />
          <WealthMapTile label="Salidas" value={fmt(wealthMap.salidas)} color="#71717a" />
          <WealthMapTile
            label="Flujo Neto"
            value={fmt(wealthMap.flujoNeto)}
            color={wealthMap.flujoNeto >= 0 ? '#a3e635' : '#f43f5e'}
            emphasized
          />
        </div>
        <Link href="/flujo" className="block text-[9px] text-zinc-600 hover:text-zinc-400 transition-colors -mt-1">
          ver flujo de caja (período, gráfico, detalle mensual) →
        </Link>

        <div className="h-px bg-white/[0.06]" />

        <div className="grid grid-cols-3 gap-3">
          <WealthMapTile label="Activos" value={fmt(wealthMap.activos)} color="#a3e635" />
          <WealthMapTile label="Pasivos" value={fmt(wealthMap.pasivos)} color="#71717a" />
          <WealthMapTile
            label="Riqueza Neta"
            value={fmt(wealthMap.riquezaNeta)}
            color={wealthMap.riquezaNeta >= 0 ? '#a3e635' : '#f43f5e'}
            emphasized
          />
        </div>
        <Link href="/patrimonio" className="block text-[9px] text-zinc-600 hover:text-zinc-400 transition-colors -mt-1">
          ver patrimonio (historial, detalle de activos y pasivos) →
        </Link>
      </div>

      {/* FIRE config missing banner */}
      {fireNumber === 0 && (
        <div className="flex items-center justify-between gap-4 px-4 py-3 rounded-xl bg-[#a3e635]/[0.06] border border-[#a3e635]/20">
          <p className="text-xs text-zinc-300">
            <span className="font-bold text-[#a3e635]">FIRE Number no configurado</span>
            {' '}— definí tu gasto mensual objetivo en retiro para ver el anillo, hitos y proyección.
          </p>
          <Link href="/configuracion"
            className="shrink-0 px-3 py-1.5 rounded-lg bg-[#a3e635] text-black text-xs font-black hover:bg-[#b4f040] transition-colors">
            Configurar
          </Link>
        </div>
      )}

      {/* Alerts */}
      {alerts.length > 0 && (
        <div className="space-y-2">
          {alerts.map((a, i) => (
            <div key={i} className={`flex items-center gap-2 px-3 py-2.5 rounded-xl text-xs border ${
              a.level === 'danger'
                ? 'bg-rose-500/10 border-rose-500/20 text-rose-400'
                : 'bg-amber-500/10 border-amber-500/20 text-amber-400'
            }`}>
              <span className="shrink-0">{a.level === 'danger' ? '⚠' : '⚡'}</span>
              <span>{a.msg}</span>
            </div>
          ))}
        </div>
      )}

      {/* Hero card: radial progress + numbers — only when FIRE configured */}
      {fireNumber > 0 && <div className="bg-white/[0.03] rounded-2xl border border-white/[0.06] p-5 sm:p-7">
        <div className="flex flex-col sm:flex-row items-center gap-6 sm:gap-10">

          {/* Ring */}
          <div className="relative shrink-0">
            <svg width="148" height="148" className="-rotate-90">
              <circle cx="74" cy="74" r={R} fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="14" />
              <circle
                cx="74" cy="74" r={R} fill="none"
                stroke="#a3e635" strokeWidth="14"
                strokeLinecap="round"
                strokeDasharray={circ}
                strokeDashoffset={offset}
                style={{ transition: 'stroke-dashoffset 1s cubic-bezier(.4,0,.2,1)' }}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5">
              <p className="text-[28px] font-black text-white leading-none">{(pct * 100).toFixed(1)}%</p>
              <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-widest">FIRE</p>
            </div>
          </div>

          {/* Right side numbers */}
          <div className="flex-1 w-full space-y-5 text-center sm:text-left">
            <div>
              <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-0.5">Activos Invertibles</p>
              <p className="text-4xl font-black text-white">{fmt(effectiveActivos)}</p>
              <p className="text-[10px] text-zinc-600 mt-1">
                {[
                  includeLiquid     && `Líquido ${fmt(liquidityBreakdown.liquid.total)}`,
                  includeSemiLiquid && `Semi-líquido ${fmt(liquidityBreakdown.semiLiquid.total)}`,
                  includeLocked     && `Bloqueado ${fmt(liquidityBreakdown.locked.total)}`,
                  includeRealEstate && `Bienes raíces ${fmt(liquidityBreakdown.realEstate.total)}`,
                ].filter(Boolean).join(' · ') || 'Ningún tier seleccionado'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-[9px] font-black text-zinc-600 uppercase tracking-[0.14em] mb-0.5">FIRE Number</p>
                <p className="text-lg font-bold text-zinc-300">{fmt(fireNumber)}</p>
                <p className="text-[10px] text-zinc-600">
                  {fmt(targetExpWithToggle)}/mes · {(fireConfig.swr * 100).toFixed(1)}% SWR
                </p>
                <label className="mt-1.5 flex items-center gap-1.5 text-[10px] text-zinc-500 cursor-pointer select-none justify-center sm:justify-start">
                  <input
                    type="checkbox"
                    checked={includeLoansInFire}
                    onChange={() => setIncludeLoansInFire(v => !v)}
                    className="w-3 h-3 accent-[#a3e635]"
                  />
                  Incluir cuota de préstamos
                </label>
              </div>
              <div>
                <p className="text-[9px] font-black text-zinc-600 uppercase tracking-[0.14em] mb-0.5">
                  {effectiveFireProgress >= 1 ? 'Alcanzado 🎯' : 'Falta'}
                </p>
                <p className={`text-lg font-bold ${effectiveFireProgress >= 1 ? 'text-[#a3e635]' : 'text-rose-400'}`}>
                  {effectiveFireProgress >= 1 ? fmt(effectiveActivos - fireNumber) : fmt(fireNumber - effectiveActivos)}
                </p>
                {isDefaultScenario && yearsToFire !== null && yearsToFire > 0 && (
                  <p className="text-[10px] text-zinc-500">~{yearsToFire} {yearsToFire === 1 ? 'año' : 'años'}</p>
                )}
              </div>
            </div>
          </div>
        </div>

        <LiquidityScenarioPanel
          breakdown={liquidityBreakdown}
          includeLiquid={includeLiquid}
          includeSemiLiquid={includeSemiLiquid}
          includeLocked={includeLocked}
          includeRealEstate={includeRealEstate}
          onToggleLiquid={() => setIncludeLiquid(v => !v)}
          onToggleSemiLiquid={() => setIncludeSemiLiquid(v => !v)}
          onToggleLocked={() => setIncludeLocked(v => !v)}
          onToggleRealEstate={() => setIncludeRealEstate(v => !v)}
          fmt={fmt}
        />
      </div>}

      {/* KPI strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">

        <KpiCard
          label="Runway (estilo de vida)"
          value={runway >= 999 ? '∞' : runway.toFixed(1)}
          unit="meses"
          sub={passiveMonthlyAvg > 0
            ? `quema neta ${fmt(Math.max(avgMonthlyExpenses - passiveMonthlyAvg, 0))}/mes`
            : `${fmt(avgMonthlyExpenses)}/mes`}
          color={runwayColor}
          tooltip={`Saldo líquido ÷ quema neta, asumiendo que el gasto se mantiene igual. Obligaciones = gasto de vida + cuota regular de préstamos. Quema neta = obligaciones menos ingresos pasivos recurrentes (crypto, dividendos, alquileres, airdrops).`}
          sparkline={runwayHistory}
          sparklineTitle={monthsTrendTitle(runwayHistory, 'meses')}
        />

        <KpiCard
          label="Runway (sobrevivencia)"
          value={runwaySurvival >= 999 ? '∞' : runwaySurvival.toFixed(1)}
          unit="meses"
          sub={passiveMonthlyAvg > 0
            ? `quema mínima ${fmt(Math.max(avgMonthlySurvivalExpenses - passiveMonthlyAvg, 0))}/mes`
            : `${fmt(avgMonthlySurvivalExpenses)}/mes`}
          color={runwaySurvivalColor}
          tooltip={`Saldo líquido ÷ quema mínima, si tuvieras que cortar todo gasto de estilo de vida en una emergencia o pérdida de empleo. Usa solo tus gastos marcados como sobrevivencia (incluye la cuota regular de préstamos).`}
          sparkline={runwaySurvivalHistory}
          sparklineTitle={monthsTrendTitle(runwaySurvivalHistory, 'meses')}
        />

        <KpiCard
          label="Rendimiento real"
          value={realizedReturnRate !== null ? `${(realizedReturnRate * 100).toFixed(1)}%` : '—'}
          unit={realizedReturnRate !== null ? '/ año' : 'sin datos'}
          sub={
            realizedReturnRate !== null
              ? `vs ${(fireConfig.inflation * 100).toFixed(0)}% inflación · ${(fireConfig.expReturn * 100).toFixed(0)}% meta`
              : `meta: ${(fireConfig.expReturn * 100).toFixed(0)}%`
          }
          color={
            realizedReturnRate === null ? '#71717a' :
            realizedReturnRate >= fireConfig.expReturn ? '#a3e635' :
            realizedReturnRate >= fireConfig.inflation ? '#f59e0b' : '#f43f5e'
          }
          tooltip="Retorno anualizado efectivo de tu portafolio patrimonial. Verde = supera tu meta, amarillo = supera inflación, rojo = bajo inflación."
          sparkline={yieldHistory}
          sparklineTitle={pctTrendTitle(yieldHistory)}
        />

        <KpiCard
          label="Tasa de ahorro"
          value={`${(savingsRate * 100).toFixed(0)}%`}
          unit="últimos 12m"
          sub={`${fmt(monthlySavings)}/mes aportado`}
          color="#60a5fa"
          tooltip="Porcentaje de tus ingresos activos que fue a ahorros e inversiones (categorías SAVINGS_*) en los últimos 12 meses. Incluye compras de bienes raíces, fondos, crypto y pensión. Fórmula: aportado ÷ ingresos activos. Meta FIRE: ≥30%."
          sparkline={savingsRateHistory}
          sparklineTitle={pctTrendTitle(savingsRateHistory)}
        />

        <KpiCard
          label="Ingreso pasivo"
          value={fmt(passiveMonthlyAvg)}
          unit="/mes promedio"
          sub={`${fmt(passiveIncome12m)}/año`}
          sparkline={passiveIncomeHistory}
          sparklineTitle={
            passiveIncomeHistory.length > 1
              ? `hace ${passiveIncomeHistory.length - 1} meses: ${fmt(passiveIncomeHistory[0])} → hoy: ${fmt(passiveIncomeHistory[passiveIncomeHistory.length - 1])}`
              : undefined
          }
          color="#84cc16"
          tooltip="Promedio mensual de ingresos que no requieren tu tiempo activo: alquiler, dividendos, rendimientos de inversión, etc."
        />

        <KpiCard
          label="Independencia (FI)"
          value={`${(fiRatio * 100).toFixed(0)}%`}
          unit="pasivo / gastos + deuda"
          sub={avgMonthlyObligations > 0 ? `meta: ${fmt(avgMonthlyObligations)}/mes` : 'sin datos'}
          color={fiRatio >= 1 ? '#a3e635' : fiRatio >= 0.5 ? '#f59e0b' : '#71717a'}
          tooltip="Financial Independence: % de tus gastos totales (incluyendo cuotas de préstamos) cubiertos por ingresos pasivos. Al llegar al 100% sos financieramente independiente — no necesitás trabajar."
          sparkline={fiHistory}
          sparklineTitle={pctTrendTitle(fiHistory)}
        />

        <KpiCard
          label="Seguridad (FS)"
          value={avgMonthlySurvivalExpenses > 0 ? `${(fsRatio * 100).toFixed(0)}%` : '—'}
          unit="pasivo / gastos básicos"
          sub={avgMonthlySurvivalExpenses > 0 ? `básico: ${fmt(avgMonthlySurvivalExpenses)}/mes` : 'marcá gastos básicos'}
          color={fsRatio >= 1 ? '#a3e635' : fsRatio >= 0.75 ? '#f59e0b' : '#71717a'}
          tooltip="Financial Security: % de tus gastos básicos de sobrevivencia (vivienda, comida, salud) cubiertos por ingresos pasivos. Al 100% tenés seguridad financiera total."
          sparkline={fsHistory}
          sparklineTitle={pctTrendTitle(fsHistory)}
        />
      </div>

      </>}

      {mainTab === 'ingresos' && <>

      {/* Passive income: sources, trend, diversification */}
      <PassiveIncomeSection
        data={passiveIncomeData}
        passiveToIncomeRatio={passiveToIncomeRatio}
        fmt={fmt}
      />

      {/* Savings rate trend */}
      {savingsRateTrend.length > 0 && (
        <SavingsRateTrendChart data={savingsRateTrend} avg12m={savingsRate} fmt={fmt} />
      )}

      {/* Ahorro vs. inversión — of what you set aside each month, how much
          actually has market exposure vs. sits liquid */}
      {(ahorroInversionData.ahorroMonthly + ahorroInversionData.inversionMonthly) > 0 && (
        <AhorroInversionSection
          data={ahorroInversionData}
          fmt={fmt}
          milestones={milestones}
          avgMonthlyExpenses={avgMonthlyExpenses}
          avgMonthlyIncome={avgMonthlyIncome}
        />
      )}

      </>}

      {mainTab === 'proyeccion' && <>

      {/* Etapas de riqueza */}
      {fireNumber > 0 && (
        <WealthStagesBar
          avgMonthlyIncome={avgMonthlyIncome}
          avgMonthlySurvivalExpenses={avgMonthlySurvivalExpenses}
          hasConsumerDebt={hasConsumerDebt}
          runwaySurvival={runwaySurvival}
          runwayYellow={runwayYellow}
          effectiveFireProgress={effectiveFireProgress}
        />
      )}

      {/* FIRE milestones */}
      {fireNumber > 0 && (
        <MilestoneStrip
          activosInvertibles={effectiveActivos}
          fireNumber={fireNumber}
          leanFireNumber={leanFireNumber}
          avgMonthlyExpenses={avgMonthlyExpenses}
          forecastYears={forecastYears}
          fmt={fmt}
        />
      )}

      {/* Combined historical + forecast chart */}
      {/* Combined chart — show historical even without FIRE config, forecast only when configured */}
      <CombinedChart
        snapshots={snapshots}
        forecast={fireNumber > 0 ? forecastYears : []}
        fireNumber={fireNumber}
        leanFireNumber={leanFireNumber}
        currency={currency}
        rate={rate}
        milestones={milestones}
      />

      <MilestonesPanel milestones={milestones} />

      {/* FU Money chart */}
      <FuMoneyChart
        snapshots={snapshots}
        lockedInvestedByMonth={lockedInvestedByMonth}
        avgMonthlyObligations={avgMonthlyObligations}
        avgMonthlySurvivalExpenses={avgMonthlySurvivalExpenses}
        passiveMonthlyAvg={passiveMonthlyAvg}
        runwayGreen={runwayGreen}
        runwayYellow={runwayYellow}
        currency={currency}
        rate={rate}
      />

      {/* Footer hint */}
      {fireNumber > 0 && (
        <p className="text-[10px] text-zinc-700 text-center pb-2">
          Proyección: {(fireConfig.expReturn * 100).toFixed(0)}% retorno anual ·{' '}
          {fmt(monthlySavings)}/mes aportado ·{' '}
          <Link href="/configuracion" className="underline hover:text-zinc-500 transition-colors">
            ajustar parámetros
          </Link>
        </p>
      )}

      </>}

      {mainTab === 'gastos' && (
        <LifestyleTrendSection data={lifestyle} insights={trendInsights} />
      )}
    </div>
  )
}

function monthsTrendTitle(history: number[], unit: string): string | undefined {
  if (history.length < 2) return undefined
  const fmtV = (v: number) => (v >= 999 ? '∞' : v.toFixed(1))
  return `hace ${history.length - 1} meses: ${fmtV(history[0])} ${unit} → hoy: ${fmtV(history[history.length - 1])} ${unit}`
}

function pctTrendTitle(history: number[]): string | undefined {
  if (history.length < 2) return undefined
  return `hace ${history.length - 1} meses: ${(history[0] * 100).toFixed(0)}% → hoy: ${(history[history.length - 1] * 100).toFixed(0)}%`
}

function KpiCard({ label, value, unit, sub, color, tooltip, sparkline, sparklineTitle }: {
  label: string; value: string; unit: string; sub: string; color: string; tooltip?: string
  sparkline?: number[]; sparklineTitle?: string
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-4">
      <div className="flex items-center gap-1 mb-2">
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">{label}</p>
        {tooltip && (
          <div className="relative">
            <button
              className="text-zinc-600 hover:text-zinc-400 transition-colors"
              onMouseEnter={() => setShow(true)}
              onMouseLeave={() => setShow(false)}
              onClick={() => setShow(v => !v)}
            >
              <Info size={10} />
            </button>
            {show && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50 w-52 bg-zinc-900 border border-white/10 rounded-lg p-2.5 shadow-xl pointer-events-none">
                <p className="text-[10px] text-zinc-300 leading-relaxed">{tooltip}</p>
                <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-zinc-900" />
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex items-end justify-between gap-2">
        <div>
          <p className="text-2xl font-black leading-none" style={{ color }}>{value}</p>
          <p className="text-[10px] text-zinc-500 mt-1">{unit}</p>
          <p className="text-[10px] text-zinc-600 mt-0.5">{sub}</p>
        </div>
        {sparkline && sparkline.length > 1 && (
          <div className="shrink-0 pb-0.5 flex flex-col items-end gap-0.5">
            <Sparkline data={sparkline} label={label} title={sparklineTitle} width={72} height={26} />
            <span className="text-[8px] text-zinc-600 whitespace-nowrap">12m · tocar</span>
          </div>
        )}
      </div>
    </div>
  )
}

function LiquidityScenarioPanel({
  breakdown, includeLiquid, includeSemiLiquid, includeLocked, includeRealEstate,
  onToggleLiquid, onToggleSemiLiquid, onToggleLocked, onToggleRealEstate, fmt,
}: {
  breakdown: LiquidityBreakdown
  includeLiquid: boolean
  includeSemiLiquid: boolean
  includeLocked: boolean
  includeRealEstate: boolean
  onToggleLiquid: () => void
  onToggleSemiLiquid: () => void
  onToggleLocked: () => void
  onToggleRealEstate: () => void
  fmt: (v: number) => string
}) {
  const [expanded, setExpanded] = useState(false)

  const rows: {
    key: string; label: string; tier: LiquidityBreakdown['liquid']
    checked: boolean; onToggle: () => void; note: string
  }[] = [
    { key: 'liquid', label: 'Líquido', tier: breakdown.liquid, checked: includeLiquid, onToggle: onToggleLiquid, note: 'sobres — disponible ya' },
    { key: 'semiLiquid', label: 'Semi-líquido', tier: breakdown.semiLiquid, checked: includeSemiLiquid, onToggle: onToggleSemiLiquid, note: 'portafolio — vendible en días/semanas' },
    { key: 'locked', label: 'Bloqueado', tier: breakdown.locked, checked: includeLocked, onToggle: onToggleLocked, note: 'retiro — no disponible hasta pensión (~20+ años)' },
    { key: 'realEstate', label: 'Bienes raíces', tier: breakdown.realEstate, checked: includeRealEstate, onToggle: onToggleRealEstate, note: 'equity neto (valor − hipoteca) — ilíquido, requiere vender' },
  ]

  return (
    <div className="mt-6 pt-5 border-t border-white/[0.06]">
      <button onClick={() => setExpanded(v => !v)}
        className="w-full flex items-center justify-between text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] hover:text-zinc-400 transition-colors">
        <span>Escenarios · qué cuenta como &quot;activos invertibles&quot;</span>
        <span>{expanded ? '−' : '+'}</span>
      </button>
      {expanded && (
        <div className="mt-3 space-y-2">
          {rows.map(r => (
            <label key={r.key}
              className={`flex items-start gap-2.5 px-3 py-2.5 rounded-xl border cursor-pointer hover:border-white/[0.12] transition-colors ${
                r.checked ? 'bg-[#a3e635]/[0.06] border-[#a3e635]/20' : 'bg-white/[0.02] border-white/[0.04]'
              }`}>
              <input type="checkbox" checked={r.checked} onChange={r.onToggle}
                className="mt-0.5 shrink-0 accent-[#a3e635]" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold text-zinc-200">{r.label}</p>
                  <p className="text-xs font-black tabular-nums text-zinc-300">{fmt(r.tier.total)}</p>
                </div>
                <p className="text-[9px] text-zinc-600">{r.note}</p>
                {r.tier.items.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                    {r.tier.items.map(it => (
                      <span key={it.name} className="text-[9px] text-zinc-600 tabular-nums">
                        {it.name}{it.isRental ? ' (alquiler)' : ''}: {fmt(it.value)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Etapas de riqueza ────────────────────────────────────────────────────────
// Las 7 etapas de libertad financiera (Grant Sabatier), ancladas a los mismos
// números que el resto de /progreso ya calcula (effectiveFireProgress,
// runwaySurvival, avgMonthlyIncome/Survival) en vez de un criterio nuevo.
// Estabilidad usa runwaySurvival (gasto NECESARIO, no el estilo de vida
// completo) — es la definición estándar de "fondo de emergencia" en el
// marco de Sabatier: cuántos meses de lo básico aguantás, no cuántos meses
// de tu estilo de vida actual. Secuencial
// a propósito: un patrimonio grande con deuda de consumo activa no "salta"
// Respiro — igual que en el marco original, cada etapa exige que las
// anteriores también se sostengan.
type WealthStage = { key: string; label: string; desc: string; met: boolean }

function buildWealthStages(opts: {
  avgMonthlyIncome: number
  avgMonthlySurvivalExpenses: number
  hasConsumerDebt: boolean
  runwaySurvival: number
  runwayYellow: number
  effectiveFireProgress: number
}): WealthStage[] {
  const { avgMonthlyIncome, avgMonthlySurvivalExpenses, hasConsumerDebt, runwaySurvival, runwayYellow, effectiveFireProgress } = opts
  const stages: Omit<WealthStage, 'met'>[] = [
    { key: 'claridad',      label: 'Claridad',       desc: 'Tu situación financiera está mapeada' },
    { key: 'autosuficiencia', label: 'Autosuficiencia', desc: 'Tu ingreso activo cubre lo básico, sin depender de nadie' },
    { key: 'respiro',       label: 'Respiro',        desc: 'Libre de deuda de consumo (la hipoteca no cuenta)' },
    { key: 'estabilidad',   label: 'Estabilidad',     desc: `Colchón líquido de ${runwayYellow}+ meses de gasto básico` },
    { key: 'flexibilidad',  label: 'Flexibilidad',    desc: 'A mitad de camino de tu número FIRE' },
    { key: 'independencia', label: 'Independencia',   desc: 'Tus activos invertibles cubren tu número FIRE' },
    { key: 'abundancia',    label: 'Riqueza abundante', desc: 'Muy por encima de tu número FIRE — margen de sobra' },
  ]
  const checks = [
    true, // Claridad: ya configuraste FIRE, por eso esta barra se muestra
    avgMonthlyIncome >= avgMonthlySurvivalExpenses,
    !hasConsumerDebt,
    runwaySurvival >= runwayYellow,
    effectiveFireProgress >= 0.5,
    effectiveFireProgress >= 1,
    effectiveFireProgress >= 1.5,
  ]
  // Secuencial: una vez que un check falla, todo lo siguiente queda "no
  // alcanzado" aunque su propio número ya se cumpla — así una etapa no se
  // "salta" por delante de una anterior sin resolver.
  let broken = false
  return stages.map((s, i) => {
    if (broken) return { ...s, met: false }
    if (!checks[i]) { broken = true; return { ...s, met: false } }
    return { ...s, met: true }
  })
}

function WealthStagesBar({
  avgMonthlyIncome, avgMonthlySurvivalExpenses, hasConsumerDebt, runwaySurvival, runwayYellow, effectiveFireProgress,
}: {
  avgMonthlyIncome: number
  avgMonthlySurvivalExpenses: number
  hasConsumerDebt: boolean
  runwaySurvival: number
  runwayYellow: number
  effectiveFireProgress: number
}) {
  const stages = buildWealthStages({
    avgMonthlyIncome, avgMonthlySurvivalExpenses, hasConsumerDebt, runwaySurvival, runwayYellow, effectiveFireProgress,
  })
  const currentIdx = stages.reduce((last, s, i) => (s.met ? i : last), -1)
  // Tap/click a node (works identically on phone and laptop — a hover-only
  // tooltip never shows on touch) to see ITS OWN description, not just the
  // current/next pair. Defaults to the current stage so there's always
  // something sensible shown before the user taps anything.
  const [openIdx, setOpenIdx] = useState(currentIdx)
  const open = stages[openIdx] ?? stages[currentIdx] ?? null
  const openStatus: 'done' | 'current' | 'locked' =
    openIdx < 0 ? 'locked' : stages[openIdx]?.met ? (openIdx === currentIdx ? 'current' : 'done') : 'locked'

  return (
    <div className="bg-white/[0.03] rounded-2xl border border-white/[0.06] p-5 sm:p-7">
      <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-4">Etapas de riqueza — tocá una para ver el detalle</p>

      {/* Track — every node is a button, so tapping on mobile works the same as clicking on desktop */}
      <div className="flex items-center mb-2">
        {stages.map((s, i) => (
          <div key={s.key} className="flex items-center flex-1 last:flex-none">
            <button
              type="button"
              onClick={() => setOpenIdx(i)}
              aria-label={s.label}
              aria-pressed={openIdx === i}
              className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full shrink-0 flex items-center justify-center text-[10px] font-black transition-transform ${
                openIdx === i ? 'ring-2 ring-offset-2 ring-offset-[#0d120d] ring-white/40 scale-110' : ''
              } ${
                s.met
                  ? 'bg-[#a3e635] text-black'
                  : i === currentIdx + 1
                  ? 'bg-white/[0.08] text-[#a3e635] border border-[#a3e635]/40'
                  : 'bg-white/[0.04] text-zinc-600'
              }`}
            >
              {s.met ? '✓' : i + 1}
            </button>
            {i < stages.length - 1 && (
              <div className={`h-[2px] flex-1 ${s.met ? 'bg-[#a3e635]' : 'bg-white/[0.08]'}`} />
            )}
          </div>
        ))}
      </div>

      {/* Short labels under each node — visible on every screen size, tappable too */}
      <div className="flex justify-between mb-5 gap-0.5">
        {stages.map((s, i) => (
          <button
            type="button"
            key={s.key}
            onClick={() => setOpenIdx(i)}
            className={`text-[7px] sm:text-[8px] font-bold uppercase tracking-tight text-center flex-1 leading-tight ${
              openIdx === i ? 'text-white' : s.met ? 'text-[#a3e635]' : i === currentIdx + 1 ? 'text-zinc-300' : 'text-zinc-600'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Detail panel for whichever stage is tapped */}
      {open && (
        <div className="pt-3 border-t border-white/[0.06]">
          <div className="flex items-center gap-2 mb-1">
            <p className="text-lg font-black text-white">{open.label}</p>
            <span
              className={`text-[8px] font-black px-1.5 py-0.5 rounded-full uppercase tracking-wide ${
                openStatus === 'done' ? 'bg-[#a3e635]/15 text-[#a3e635]' :
                openStatus === 'current' ? 'bg-amber-400/15 text-amber-300' :
                'bg-white/[0.06] text-zinc-500'
              }`}
            >
              {openStatus === 'done' ? 'Alcanzada' : openStatus === 'current' ? 'Estás acá' : 'Pendiente'}
            </span>
          </div>
          <p className="text-[12px] text-zinc-400">{open.desc}</p>
        </div>
      )}
    </div>
  )
}

function MilestoneStrip({
  activosInvertibles, fireNumber, leanFireNumber,
  avgMonthlyExpenses, forecastYears, fmt,
}: {
  activosInvertibles: number
  fireNumber: number
  leanFireNumber: number
  avgMonthlyExpenses: number
  forecastYears: { year: number; balance: number }[]
  fmt: (v: number) => string
}) {
  const fuTarget  = avgMonthlyExpenses * 12
  const nowYear   = new Date().getFullYear()

  const milestones = [
    fuTarget > 0 ? {
      label: 'FU Money',
      desc: '12m de gastos',
      target: fuTarget,
      current: activosInvertibles,
      color: '#f59e0b',
    } : null,
    leanFireNumber > 0 ? {
      label: 'Lean FI',
      desc: 'gastos básicos',
      target: leanFireNumber,
      current: activosInvertibles,
      color: '#22d3ee',
    } : null,
    {
      label: 'Half FI',
      desc: '50% del FIRE',
      target: fireNumber * 0.5,
      current: activosInvertibles,
      color: '#60a5fa',
    },
    {
      label: 'Full FI',
      desc: '100% FIRE',
      target: fireNumber,
      current: activosInvertibles,
      color: '#a3e635',
    },
  ].filter((m): m is NonNullable<typeof m> => m !== null && m.target > 0)

  return (
    <div>
      <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-3">Hitos FIRE</p>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {milestones.map(m => {
          const pct      = Math.min(m.current / m.target, 1)
          const achieved = pct >= 1
          const hitPoint = !achieved
            ? forecastYears.find(p => p.balance >= m.target)
            : null
          const estYear  = hitPoint ? nowYear + hitPoint.year : null

          return (
            <div
              key={m.label}
              className={`bg-white/[0.03] rounded-xl border p-4 ${
                achieved ? 'border-[#a3e635]/25' : 'border-white/[0.06]'
              }`}
            >
              <div className="flex items-center justify-between mb-1">
                <p className="text-[9px] font-black text-zinc-400 uppercase tracking-[0.1em]">{m.label}</p>
                {achieved && (
                  <span className="text-[8px] font-bold text-[#a3e635] bg-[#a3e635]/10 px-1.5 py-0.5 rounded-full">✓</span>
                )}
              </div>
              <p className="text-[9px] text-zinc-600 mb-3">{m.desc}</p>

              {/* Progress bar */}
              <div className="h-1 rounded-full bg-white/[0.06] overflow-hidden mb-2">
                <div
                  className="h-full rounded-full transition-all duration-700"
                  style={{
                    width: `${pct * 100}%`,
                    backgroundColor: achieved ? '#a3e635' : m.color,
                  }}
                />
              </div>

              <p className="text-sm font-black leading-none" style={{ color: achieved ? '#a3e635' : m.color }}>
                {(pct * 100).toFixed(0)}%
              </p>
              {achieved ? (
                <p className="text-[9px] text-[#a3e635]/60 mt-0.5">alcanzado</p>
              ) : estYear !== null ? (
                <p className="text-[9px] mt-0.5" style={{ color: m.color, opacity: 0.7 }}>
                  ~{estYear} · falta {fmt(m.target - m.current)}
                </p>
              ) : (
                <p className="text-[9px] text-zinc-600 mt-0.5">falta {fmt(m.target - m.current)}</p>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function FuMoneyChart({
  snapshots, avgMonthlyObligations, avgMonthlySurvivalExpenses, passiveMonthlyAvg, lockedInvestedByMonth, runwayGreen, runwayYellow, currency, rate,
}: {
  snapshots: { snapshot_date: string; net_worth_crc: number; invested_crc: number; liquid_crc: number }[]
  avgMonthlyObligations: number
  avgMonthlySurvivalExpenses: number
  passiveMonthlyAvg: number
  lockedInvestedByMonth: Record<string, number>
  runwayGreen: number
  runwayYellow: number
  currency: 'CRC' | 'USD'
  rate: number
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [visible, setVisible] = useState({ fu: true, runway: true })
  const toggle = (key: 'fu' | 'runway') => setVisible(v => {
    const next = { ...v, [key]: !v[key] }
    // Never allow hiding both — a chart with nothing plotted is confusing.
    return next.fu || next.runway ? next : v
  })
  const [burnMode, setBurnMode] = useState<'survival' | 'total'>('survival')

  // Both series use the same burn rate — either gasto de sobrevivencia (the
  // bare-minimum spend you'd be stuck with in a real emergency/job loss,
  // same logic as "Runway (sobrevivencia)") or gastos totales (estilo de
  // vida + cuota de préstamo, i.e. spending exactly as it is today) —
  // togglable, since which one is "the" runway depends on what you're
  // asking. The two lines differ only in numerator scope:
  // - "Meses FU" = líquido + invertido accesible (excludes ROP & FCL /
  //   Pensión Voluntaria — locked until retirement age).
  // - "Runway" = líquido solo — invested capital isn't immediately liquid.
  const avgMonthlyBurnBase = burnMode === 'survival' ? avgMonthlySurvivalExpenses : avgMonthlyObligations
  const netBurn = Math.max(avgMonthlyBurnBase - passiveMonthlyAvg, 1)
  if (avgMonthlyBurnBase <= 0) return null

  // Backward-fill: use the latest known locked-bucket value at or before
  // each snapshot's month, so gaps between imported data points don't reset
  // to 0 mid-history.
  const lockedMonths = Object.keys(lockedInvestedByMonth).sort()
  const lockedForMonth = (ym: string): number => {
    let result = 0
    for (const m of lockedMonths) {
      if (m <= ym) result = lockedInvestedByMonth[m]
      else break
    }
    return result
  }

  const points = snapshots
    .filter(s => s.liquid_crc > 0 || s.invested_crc > 0)
    .map(s => {
      const locked = lockedForMonth(s.snapshot_date.slice(0, 7))
      const accessibleInvested = Math.max(s.invested_crc - locked, 0)
      return {
        ms: new Date(s.snapshot_date + 'T12:00:00').getTime(),
        fuMonths: (s.liquid_crc + accessibleInvested) / netBurn,
        runwayMonths: s.liquid_crc / netBurn,
        fuBalance: s.liquid_crc + accessibleInvested,
        liquid: s.liquid_crc,
      }
    })
    .sort((a, b) => a.ms - b.ms)

  if (points.length < 2) return null

  const W = 800, H = 200
  const padL = 44, padR = 20, padT = 16, padB = 36
  const chartW = W - padL - padR
  const chartH = H - padT - padB

  const minMs   = points[0].ms
  const maxMs   = points[points.length - 1].ms
  const msRange = maxMs - minMs

  const maxMonths = Math.max(
    ...(visible.fu ? points.map(p => p.fuMonths) : []),
    ...(visible.runway ? points.map(p => p.runwayMonths) : []),
    runwayGreen + 2,
  )
  const xOf = (ms: number)     => padL + ((ms - minMs) / msRange) * chartW
  const yOf = (v: number)      => padT + chartH - (Math.min(v, maxMonths * 1.1) / (maxMonths * 1.1)) * chartH

  const linePath = points.map((p, i) =>
    `${i === 0 ? 'M' : 'L'}${xOf(p.ms).toFixed(1)},${yOf(p.fuMonths).toFixed(1)}`
  ).join(' ')
  const runwayLinePath = points.map((p, i) =>
    `${i === 0 ? 'M' : 'L'}${xOf(p.ms).toFixed(1)},${yOf(p.runwayMonths).toFixed(1)}`
  ).join(' ')

  const fmtDate = (ms: number) => {
    const d = new Date(ms)
    return `${d.toLocaleString('es', { month: 'short' })} ${d.getFullYear()}`
  }

  const sym = currency === 'CRC' ? '₡' : '$'
  const fmtLiquid = (v: number) => {
    const val = currency === 'CRC' ? v : v / rate
    const abs = Math.abs(val)
    if (abs >= 1_000_000) return `${sym}${(val / 1_000_000).toFixed(1)}M`
    if (abs >= 1_000)     return `${sym}${(val / 1_000).toFixed(0)}K`
    return `${sym}${Math.round(val)}`
  }

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return
    const svgX = ((e.clientX - rect.left) / rect.width) * W
    const targetMs = minMs + ((svgX - padL) / chartW) * msRange
    let best = 0
    points.forEach((p, i) => {
      if (Math.abs(p.ms - targetMs) < Math.abs(points[best].ms - targetMs)) best = i
    })
    setHoverIdx(best)
  }

  const startYear = new Date(minMs).getFullYear()
  const endYear   = new Date(maxMs).getFullYear()
  const xLabels: { x: number; label: string }[] = []
  for (let y = startYear + 1; y <= endYear; y++) {
    const ms = new Date(y, 0, 1).getTime()
    if (ms >= minMs && ms <= maxMs) xLabels.push({ x: xOf(ms), label: String(y) })
  }

  const hovered = hoverIdx !== null ? points[hoverIdx] : null

  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Meses de FU Money / Runway</p>
          <div className="flex items-center gap-1 mt-0.5">
            <span className="text-[9px] text-zinc-600">quema:</span>
            <button
              type="button"
              onClick={() => setBurnMode('survival')}
              className="text-[9px] px-1.5 py-0.5 rounded cursor-pointer"
              style={{
                background: burnMode === 'survival' ? 'rgba(163,230,53,0.15)' : 'transparent',
                color: burnMode === 'survival' ? '#a3e635' : '#71717a',
              }}
            >
              Sobrevivencia
            </button>
            <button
              type="button"
              onClick={() => setBurnMode('total')}
              className="text-[9px] px-1.5 py-0.5 rounded cursor-pointer"
              style={{
                background: burnMode === 'total' ? 'rgba(163,230,53,0.15)' : 'transparent',
                color: burnMode === 'total' ? '#a3e635' : '#71717a',
              }}
            >
              Gastos totales
            </button>
          </div>
          <p className="text-[9px] mt-0.5 flex items-center gap-3">
            <button
              type="button"
              onClick={() => toggle('fu')}
              className="inline-flex items-center gap-1 cursor-pointer"
              style={{ opacity: visible.fu ? 1 : 0.35 }}
            >
              <span className="w-2 h-0.5 bg-amber-500 inline-block" />
              <span className="text-zinc-600">FU Money (líquido+invertido accesible)</span>
            </button>
            <button
              type="button"
              onClick={() => toggle('runway')}
              className="inline-flex items-center gap-1 cursor-pointer"
              style={{ opacity: visible.runway ? 1 : 0.35 }}
            >
              <span className="w-2 h-0.5 bg-sky-400 inline-block" />
              <span className="text-zinc-600">Runway (solo líquido)</span>
            </button>
          </p>
        </div>
        {hovered && (
          <span className="text-[10px] text-zinc-300 text-right">
            <div>{fmtDate(hovered.ms)}</div>
            {visible.fu && (
              <div className="flex items-center justify-end gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 inline-block shrink-0" />
                <span className="text-zinc-500">FU Money:</span>
                <span className="font-bold" style={{
                  color: hovered.fuMonths >= runwayGreen ? '#a3e635' :
                         hovered.fuMonths >= runwayYellow ? '#f59e0b' : '#f43f5e'
                }}>
                  {hovered.fuMonths.toFixed(1)}m
                </span>
                <span className="text-zinc-600">({fmtLiquid(hovered.fuBalance)})</span>
              </div>
            )}
            {visible.runway && (
              <div className="flex items-center justify-end gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400 inline-block shrink-0" />
                <span className="text-zinc-500">Runway:</span>
                <span className="font-bold" style={{
                  color: hovered.runwayMonths >= runwayGreen ? '#a3e635' :
                         hovered.runwayMonths >= runwayYellow ? '#f59e0b' : '#f43f5e'
                }}>
                  {hovered.runwayMonths.toFixed(1)}m
                </span>
                <span className="text-zinc-600">({fmtLiquid(hovered.liquid)})</span>
              </div>
            )}
          </span>
        )}
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        style={{ height: 180 }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {/* Threshold lines */}
        {[
          { v: runwayGreen,  color: '#a3e635', label: `${runwayGreen}m verde` },
          { v: runwayYellow, color: '#f59e0b', label: `${runwayYellow}m amarillo` },
        ].filter(t => t.v <= maxMonths * 1.1).map(t => (
          <g key={t.label}>
            <line x1={padL} x2={W - padR} y1={yOf(t.v)} y2={yOf(t.v)}
              stroke={t.color} strokeWidth={1} strokeDasharray="5 3" opacity={0.35} />
            <text x={W - padR - 2} y={yOf(t.v) - 3} textAnchor="end" fontSize={8} fill={t.color} opacity={0.6}>
              {t.label}
            </text>
          </g>
        ))}

        {/* Y ticks */}
        {[0, Math.round(maxMonths * 0.5), Math.round(maxMonths)].map(v => (
          <text key={v} x={padL - 5} y={yOf(v) + 4} textAnchor="end" fontSize={8} fill="#52525b">
            {v}m
          </text>
        ))}

        {/* Area fill */}
        <defs>
          <linearGradient id="fu-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
          </linearGradient>
        </defs>
        {visible.fu && (
          <path
            d={`${linePath} L${xOf(maxMs).toFixed(1)},${padT + chartH} L${padL},${padT + chartH} Z`}
            fill="url(#fu-grad)"
          />
        )}

        {/* FU Money line (líquido+invertido) — color by current threshold */}
        {visible.fu && (
          <path d={linePath} fill="none" stroke="#f59e0b" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        )}

        {/* Runway line (líquido solo, obligaciones totales) */}
        {visible.runway && (
          <path d={runwayLinePath} fill="none" stroke="#38bdf8" strokeWidth={1.5} strokeDasharray="4 3" strokeLinecap="round" strokeLinejoin="round" opacity={0.85} />
        )}

        {/* Hover crosshair */}
        {hovered && (
          <g>
            <line x1={xOf(hovered.ms)} x2={xOf(hovered.ms)} y1={padT} y2={padT + chartH}
              stroke="rgba(255,255,255,0.08)" strokeWidth={1} />
            {visible.fu && (
              <circle cx={xOf(hovered.ms)} cy={yOf(hovered.fuMonths)} r={4}
                fill={hovered.fuMonths >= runwayGreen ? '#a3e635' : hovered.fuMonths >= runwayYellow ? '#f59e0b' : '#f43f5e'}
                stroke="#080c08" strokeWidth={2} />
            )}
            {visible.runway && (
              <circle cx={xOf(hovered.ms)} cy={yOf(hovered.runwayMonths)} r={3.5}
                fill="#38bdf8" stroke="#080c08" strokeWidth={1.5} />
            )}
          </g>
        )}

        {/* X labels */}
        {xLabels.map((l, i) => (
          <text key={i} x={l.x} y={H - padB + 20} textAnchor="middle" fontSize={9} fill="#52525b">
            {l.label}
          </text>
        ))}
      </svg>
    </div>
  )
}

function PassiveIncomeSection({
  data, passiveToIncomeRatio, fmt,
}: {
  data: PassiveIncomeData
  passiveToIncomeRatio: number
  fmt: (v: number) => string
}) {
  const [hovIdx, setHovIdx] = useState<number | null>(null)
  const [expandedSource, setExpandedSource] = useState<string | null>(null)
  const [selectedYm, setSelectedYm] = useState<string | null>(null)
  // 'categoria' = how the transaction is tagged in the ledger (TRANSCOMER,
  // Rendimientos Farming/Crypto, etc.) — unchanged from before. 'tipo' = the
  // podcast's Interés/Dividendo/Renta/Regalía/Airdrop taxonomy, same
  // transactions regrouped by economic function instead of by source. Month
  // click-to-filter only applies to 'categoria' (no per-month breakdown
  // computed for 'tipo' — not worth doubling the server-side work for a
  // view that's meant to answer "¿de qué tipo es?", not "¿cuándo?").
  const [sourceView, setSourceView] = useState<'categoria' | 'tipo'>('categoria')
  const maxAmount = Math.max(...data.trend.map(d => d.amount), 1)
  const hov = hovIdx !== null ? data.trend[hovIdx] : null
  const selectedMonth = sourceView === 'categoria' && selectedYm ? data.trend.find(m => m.ym === selectedYm) ?? null : null
  const displaySources = sourceView === 'tipo'
    ? data.typeSources
    : selectedYm ? (data.sourcesByMonth[selectedYm] ?? []) : data.sources

  const concentrationColor = data.topSourcePct >= 70 ? '#f43f5e' : data.topSourcePct >= 45 ? '#f59e0b' : '#a3e635'
  const yoyColor = data.yoyPct === null ? '#71717a' : data.yoyPct >= 0 ? '#a3e635' : '#f43f5e'

  return (
    <div className="bg-white/[0.03] rounded-2xl border border-white/[0.06] p-5 space-y-4">
      <div>
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Ingresos pasivos — fuentes y tendencia</p>
        <p className="text-[9px] text-zinc-600 mt-0.5">De dónde viene tu ingreso pasivo, cómo evoluciona, y qué tan diversificado está</p>
      </div>

      {/* Mini KPI row */}
      <div className="grid grid-cols-3 gap-2">
        <div className="bg-black/20 rounded-xl p-3">
          <p className="text-[8px] text-zinc-500 uppercase tracking-wider">Tendencia YoY</p>
          <p className="text-sm font-black mt-1" style={{ color: yoyColor }}>
            {data.yoyPct === null ? 'n/d' : `${data.yoyPct >= 0 ? '+' : ''}${data.yoyPct.toFixed(0)}%`}
          </p>
          <p className="text-[8px] text-zinc-600 mt-0.5">vs. {fmt(data.prev12m / 12)}/mes año anterior</p>
        </div>
        <div className="bg-black/20 rounded-xl p-3">
          <p className="text-[8px] text-zinc-500 uppercase tracking-wider">Concentración</p>
          <p className="text-sm font-black mt-1" style={{ color: concentrationColor }}>
            {data.topSourcePct.toFixed(0)}%
          </p>
          <p className="text-[8px] text-zinc-600 mt-0.5 truncate">en {data.sources[0]?.name ?? 'n/d'}</p>
        </div>
        <div className="bg-black/20 rounded-xl p-3">
          <p className="text-[8px] text-zinc-500 uppercase tracking-wider">% del ingreso total</p>
          <p className="text-sm font-black mt-1 text-[#84cc16]">
            {(passiveToIncomeRatio * 100).toFixed(0)}%
          </p>
          <p className="text-[8px] text-zinc-600 mt-0.5">pasivo vs. activo+pasivo</p>
        </div>
      </div>

      {/* Cobrado (cash) vs. Reinvertido (compounding) */}
      {(data.cobrado12m + data.reinvertido12m) > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1">
            <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Cobrado vs. reinvertido (promedio mensual)</p>
            <p className="text-[9px] text-zinc-600">
              {fmt(data.cobrado12m / 12)} cobrado · {fmt(data.reinvertido12m / 12)} reinvertido
            </p>
          </div>
          <div className="flex h-3 rounded-full overflow-hidden bg-white/[0.04]">
            <div
              className="h-full bg-[#22d3ee]"
              style={{ width: `${Math.max((data.cobrado12m / (data.cobrado12m + data.reinvertido12m)) * 100, data.cobrado12m > 0 ? 2 : 0)}%` }}
              title="Cobrado en efectivo"
            />
            <div
              className="h-full bg-[#a78bfa]"
              style={{ width: `${Math.max((data.reinvertido12m / (data.cobrado12m + data.reinvertido12m)) * 100, data.reinvertido12m > 0 ? 2 : 0)}%` }}
              title="Reinvertido / compounding"
            />
          </div>
          <p className="text-[8px] text-zinc-600 mt-1">
            Reinvertido = quedó componiendo en el fondo/wallet en vez de llegar a tu cuenta — sigue siendo ingreso pasivo real, solo que no es liquidez disponible hoy.
          </p>
        </div>
      )}

      {/* Trend (24m) */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Tendencia mensual (24m) · clic para filtrar</p>
          {hov && (
            <span className="text-[10px] text-zinc-300">
              {hov.label}: <span className="font-bold text-[#84cc16]">{fmt(hov.amount)}</span>
            </span>
          )}
        </div>
        <div className="flex items-end gap-1 h-20">
          {data.trend.map((m, i) => {
            const pct        = Math.min(m.amount / (maxAmount * 1.05), 1)
            const isHov      = hovIdx === i
            const isSelected = selectedYm === m.ym
            return (
              <div
                key={i}
                className="flex-1 flex flex-col items-center relative cursor-pointer"
                style={{ height: '100%' }}
                onMouseEnter={() => setHovIdx(i)}
                onMouseLeave={() => setHovIdx(null)}
                onClick={() => setSelectedYm(isSelected ? null : m.ym)}
              >
                <div className="w-full flex flex-col justify-end" style={{ height: '100%' }}>
                  <div
                    className="w-full rounded-t-sm transition-opacity"
                    style={{
                      height: `${pct * 100}%`,
                      backgroundColor: isSelected ? '#fff' : '#84cc16',
                      opacity: isSelected ? 1 : isHov ? 0.9 : 0.5,
                      minHeight: m.amount > 0 ? '2px' : undefined,
                    }}
                  />
                </div>
                {i % 3 === 0 && (
                  <p className="text-[6px] text-zinc-700 truncate w-full text-center leading-none mt-0.5">
                    {m.label.split(' ')[0]}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Sources — by TYPE of passive income; click a row with a ▸ to drill
          into which vendor/protocol/reward-type makes it up. Filtered to a
          single month when a bar above is selected, instead of the default
          trailing-12m average. */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">
            {selectedMonth ? `Fuentes — ${selectedMonth.label}` : 'Fuentes (promedio mensual)'}
          </p>
          <div className="flex items-center gap-2">
            {selectedMonth && (
              <button
                onClick={() => setSelectedYm(null)}
                className="text-[9px] font-black text-zinc-600 uppercase tracking-wider hover:text-[#84cc16] transition-colors"
              >
                ✕ ver promedio
              </button>
            )}
            <div className="flex items-center gap-0.5 bg-white/[0.04] rounded-lg p-0.5 border border-white/[0.06]">
              {([{ k: 'categoria' as const, l: 'Categoría' }, { k: 'tipo' as const, l: 'Tipo' }]).map(o => (
                <button key={o.k} onClick={() => setSourceView(o.k)}
                  className={`px-2 py-0.5 rounded-md text-[9px] font-black tracking-wider transition-all ${
                    sourceView === o.k ? 'bg-white/[0.10] text-zinc-200' : 'text-zinc-500 hover:text-zinc-300'
                  }`}>{o.l}</button>
              ))}
            </div>
          </div>
        </div>
        {displaySources.length === 0 ? (
          <p className="text-[10px] text-zinc-600">
            {selectedMonth ? `Sin ingresos pasivos en ${selectedMonth.label}.` : 'Sin ingresos pasivos registrados en los últimos 12 meses.'}
          </p>
        ) : displaySources.slice(0, 8).map(s => {
          const canExpand = s.subSources.length > 0
          const isOpen = expandedSource === s.name
          return (
            <div key={s.name}>
              <div
                className={`flex items-center gap-2 ${canExpand ? 'cursor-pointer' : ''}`}
                onClick={() => canExpand && setExpandedSource(isOpen ? null : s.name)}
              >
                <span className="text-[9px] text-zinc-600 w-3 shrink-0">{canExpand ? (isOpen ? '▾' : '▸') : ''}</span>
                <span className="text-[10px] text-zinc-400 w-24 shrink-0 truncate">{s.name}</span>
                <div className="flex-1 h-4 bg-white/[0.04] rounded overflow-hidden">
                  <div className="h-full bg-[#84cc16]/60 rounded" style={{ width: `${Math.max(s.pct, 1.5)}%` }} />
                </div>
                <span className="text-[9px] text-zinc-500 w-16 text-right shrink-0 tabular-nums">{fmt(s.amountMonthly)}</span>
                <span className="text-[9px] text-zinc-600 w-9 text-right shrink-0 tabular-nums">{s.pct.toFixed(0)}%</span>
              </div>
              {isOpen && (
                <div className="ml-5 mt-1 space-y-1 border-l border-white/[0.06] pl-3">
                  {s.subSources.map(sub => (
                    <div key={sub.name} className="flex items-center gap-2">
                      <span className="text-[9px] text-zinc-500 w-24 shrink-0 truncate">{sub.name}</span>
                      <div className="flex-1 h-3 bg-white/[0.03] rounded overflow-hidden">
                        <div className="h-full bg-[#84cc16]/30 rounded" style={{ width: `${Math.max(sub.pct, 1.5)}%` }} />
                      </div>
                      <span className="text-[9px] text-zinc-600 w-16 text-right shrink-0 tabular-nums">{fmt(sub.amountMonthly)}</span>
                      <span className="text-[8px] text-zinc-700 w-9 text-right shrink-0 tabular-nums">{sub.pct.toFixed(0)}%</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Diversification note */}
      {data.sources.length > 0 && (
        <p className="text-[9px] text-zinc-600 leading-relaxed">
          {data.topSourcePct >= 70
            ? `⚠️ Casi todo tu ingreso pasivo depende de una sola fuente (${data.sources[0].name}, ${data.topSourcePct.toFixed(0)}%). Si esa fuente se corta, tu ingreso pasivo real cae a casi cero — vale la pena diversificar hacia otras inversiones o rentas.`
            : data.topSourcePct >= 45
            ? `Tu ingreso pasivo está moderadamente concentrado en ${data.sources[0].name} (${data.topSourcePct.toFixed(0)}%). Diversificar más reduciría el riesgo de depender de una sola fuente.`
            : `Tu ingreso pasivo está razonablemente diversificado entre ${data.sources.length} fuente(s) — ninguna concentra más del ${Math.round(data.topSourcePct)}%.`
          }
        </p>
      )}
    </div>
  )
}

function AhorroInversionSourceList({
  title, color, sources, fmt,
}: {
  title: string
  color: string
  sources: AhorroInversionSource[]
  fmt: (v: number) => string
}) {
  if (sources.length === 0) return null
  return (
    <div className="space-y-1.5">
      <p className="text-[9px] font-black uppercase tracking-wider" style={{ color }}>{title}</p>
      {sources.slice(0, 6).map(s => (
        <div key={s.name} className="flex items-center gap-2">
          <span className="text-[10px] text-zinc-400 w-32 shrink-0 truncate">{s.name}</span>
          <div className="flex-1 h-3 bg-white/[0.04] rounded overflow-hidden">
            <div className="h-full rounded" style={{ width: `${Math.max(s.pct, 1.5)}%`, backgroundColor: color, opacity: 0.5 }} />
          </div>
          <span className="text-[9px] text-zinc-500 w-16 text-right shrink-0 tabular-nums">{fmt(s.amountMonthly)}</span>
          <span className="text-[9px] text-zinc-600 w-9 text-right shrink-0 tabular-nums">{s.pct.toFixed(0)}%</span>
        </div>
      ))}
    </div>
  )
}

// Converts a month's raw {name, amount} sources into the same {name,
// amountMonthly, pct} shape the 12m aggregate list uses, with pct computed
// against that month's own total (not the 12m total) — so the drill-down
// reads correctly whichever scope is showing.
function rawSourcesToDisplay(raw: AhorroInversionRawSource[], total: number): AhorroInversionSource[] {
  return raw.map(s => ({ name: s.name, amountMonthly: s.amount, pct: total > 0 ? (s.amount / total) * 100 : 0 }))
}

function AhorroInversionSection({
  data, fmt, milestones, avgMonthlyExpenses, avgMonthlyIncome,
}: {
  data: AhorroInversionData
  fmt: (v: number) => string
  milestones: Milestone[]
  avgMonthlyExpenses: number
  avgMonthlyIncome: number
}) {
  const [hovIdx, setHovIdx] = useState<number | null>(null)
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null)
  const [expanded, setExpanded] = useState(false)
  const { trend, ahorroMonthly, inversionMonthly, deudaMonthly, inversionShare, ahorroSources, inversionSources, deudaSources } = data
  const maxTotal = Math.max(...trend.map(m => m.ahorro + m.inversion + m.deuda), 1)
  const milestonesByYm = new Map<string, Milestone[]>()
  for (const m of milestones) {
    const ym = m.date.slice(0, 7)
    if (!milestonesByYm.has(ym)) milestonesByYm.set(ym, [])
    milestonesByYm.get(ym)!.push(m)
  }
  const hov = hovIdx !== null ? trend[hovIdx] : null
  const selected = selectedIdx !== null ? trend[selectedIdx] : null
  const sharePct = inversionShare * 100
  const shareColor = sharePct >= 60 ? '#a3e661' : sharePct >= 35 ? '#f59e0b' : '#f43f5e'
  const hasDeuda = deudaMonthly > 0.5

  // Drill-down + mini-KPIs reflect the selected month when there is one,
  // otherwise fall back to the 12m aggregate.
  const displayAhorro    = selected ? selected.ahorro : ahorroMonthly
  const displayInversion = selected ? selected.inversion : inversionMonthly
  const displayDeuda     = selected ? selected.deuda : deudaMonthly
  const displayAhorroSources    = selected ? rawSourcesToDisplay(selected.ahorroSources, selected.ahorro) : ahorroSources
  const displayInversionSources = selected ? rawSourcesToDisplay(selected.inversionSources, selected.inversion) : inversionSources
  const displayDeudaSources     = selected ? rawSourcesToDisplay(selected.deudaSources, selected.deuda) : deudaSources

  return (
    <div className="bg-white/[0.03] rounded-2xl border border-white/[0.06] p-5 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Ingreso → gasto / ahorro / inversión</p>
          <p className="text-[9px] text-zinc-600 mt-0.5">
            {hasDeuda
              ? 'De tu ingreso activo: cuánto se gasta, cuánto queda líquido, cuánto trabaja con retorno esperado, y cuánto va a bajar deuda antes de tiempo'
              : 'De tu ingreso activo: cuánto se gasta, cuánto queda líquido, y cuánto trabaja con retorno esperado'}
          </p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-xs font-black" style={{ color: shareColor }}>{sharePct.toFixed(0)}% inversión</p>
          <p className="text-[9px] text-zinc-600">del total apartado (no-gasto)</p>
        </div>
      </div>

      {/* Mini KPI row — gasto/ahorro/inversión[/deuda], cada uno como % del
          ingreso activo promedio (misma base que "Tasa de ahorro" arriba en
          la página, para que nunca puedan leerse distinto entre sí) */}
      <div className={`grid gap-2 ${hasDeuda ? 'grid-cols-4' : 'grid-cols-3'}`}>
        <div className="bg-black/20 rounded-xl p-3">
          <p className="text-[8px] text-zinc-500 uppercase tracking-wider">Gasto</p>
          <p className="text-sm font-black mt-1 text-zinc-300">{fmt(avgMonthlyExpenses)}</p>
          <p className="text-[8px] text-zinc-600 mt-0.5">
            {avgMonthlyIncome > 0 ? `${((avgMonthlyExpenses / avgMonthlyIncome) * 100).toFixed(0)}% del ingreso` : 'promedio mensual'}
          </p>
        </div>
        <div className="bg-black/20 rounded-xl p-3">
          <p className="text-[8px] text-zinc-500 uppercase tracking-wider">Ahorro (líquido)</p>
          <p className="text-sm font-black mt-1 text-[#22d3ee]">{fmt(displayAhorro)}</p>
          <p className="text-[8px] text-zinc-600 mt-0.5">
            {!selected && avgMonthlyIncome > 0 ? `${((displayAhorro / avgMonthlyIncome) * 100).toFixed(0)}% del ingreso` : selected ? selected.label : 'promedio mensual'}
          </p>
        </div>
        <div className="bg-black/20 rounded-xl p-3">
          <p className="text-[8px] text-zinc-500 uppercase tracking-wider">Inversión</p>
          <p className="text-sm font-black mt-1 text-[#a78bfa]">{fmt(displayInversion)}</p>
          <p className="text-[8px] text-zinc-600 mt-0.5">
            {!selected && avgMonthlyIncome > 0 ? `${((displayInversion / avgMonthlyIncome) * 100).toFixed(0)}% del ingreso` : selected ? selected.label : 'promedio mensual'}
          </p>
        </div>
        {hasDeuda && (
          <div className="bg-black/20 rounded-xl p-3">
            <p className="text-[8px] text-zinc-500 uppercase tracking-wider">Abono extra deuda</p>
            <p className="text-sm font-black mt-1 text-[#fb923c]">{fmt(displayDeuda)}</p>
            <p className="text-[8px] text-zinc-600 mt-0.5">
              {!selected && avgMonthlyIncome > 0 ? `${((displayDeuda / avgMonthlyIncome) * 100).toFixed(0)}% del ingreso` : selected ? selected.label : 'promedio mensual'}
            </p>
          </div>
        )}
      </div>

      {/* Stacked monthly trend — click a bar to filter the drill-down below to that month */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Tendencia mensual (12m) · clic para filtrar</p>
          {hov && (
            <span className="text-[10px] text-zinc-300">
              {hov.label}: <span className="font-bold text-[#22d3ee]">{fmt(hov.ahorro)}</span> ahorro ·{' '}
              <span className="font-bold text-[#a78bfa]">{fmt(hov.inversion)}</span> inversión
              {hasDeuda && <> · <span className="font-bold text-[#fb923c]">{fmt(hov.deuda)}</span> deuda</>}
            </span>
          )}
        </div>
        <div className="flex items-end gap-1.5 h-24">
          {trend.map((m, i) => {
            const total    = m.ahorro + m.inversion + m.deuda
            // A month can go net-negative for real (e.g. spending down a
            // travel envelope faster than it's refilled) — render that as
            // a small red marker at the baseline instead of a negative
            // (invalid) bar height.
            const isNegative = total < 0
            const totalPct = isNegative ? 0 : Math.min(total / (maxTotal * 1.05), 1)
            const invPct   = total > 0 ? m.inversion / total : 0
            const deudaPct = total > 0 ? m.deuda / total : 0
            const isHov   = hovIdx === i
            const isSel   = selectedIdx === i
            return (
              <div
                key={i}
                className="flex-1 flex flex-col items-center relative cursor-pointer"
                style={{ height: '100%' }}
                onMouseEnter={() => setHovIdx(i)}
                onMouseLeave={() => setHovIdx(null)}
                onClick={() => setSelectedIdx(isSel ? null : i)}
              >
                {milestonesByYm.has(m.ym) && (
                  <span
                    className="absolute top-0 text-[8px] leading-none"
                    style={{ color: MILESTONE_COLOR[milestonesByYm.get(m.ym)![0].kind] }}
                    title={milestonesByYm.get(m.ym)!.map(ev => ev.label).join(' · ')}
                  >
                    {MILESTONE_ICON[milestonesByYm.get(m.ym)![0].kind]}
                  </span>
                )}
                <div className="w-full flex flex-col justify-end" style={{ height: '100%' }}>
                  {isNegative ? (
                    <div
                      className={`w-full rounded-sm transition-opacity ${isSel ? 'ring-1 ring-white/60' : ''}`}
                      style={{ height: '3px', backgroundColor: '#f43f5e', opacity: isHov || isSel ? 0.95 : 0.65 }}
                    />
                  ) : (
                    <div
                      className={`w-full rounded-t-sm overflow-hidden flex flex-col-reverse transition-opacity ${isSel ? 'ring-1 ring-white/60' : ''}`}
                      style={{ height: `${totalPct * 100}%`, opacity: isHov || isSel ? 0.95 : 0.65, minHeight: total > 0 ? '2px' : undefined }}
                    >
                      <div style={{ height: `${deudaPct * 100}%`, backgroundColor: '#fb923c' }} />
                      <div style={{ height: `${invPct * 100}%`, backgroundColor: '#a78bfa' }} />
                      <div style={{ height: `${(1 - invPct - deudaPct) * 100}%`, backgroundColor: '#22d3ee' }} />
                    </div>
                  )}
                </div>
                <p className={`text-[6px] truncate w-full text-center leading-none mt-0.5 ${isSel ? 'text-zinc-300 font-bold' : 'text-zinc-700'}`}>
                  {i % 2 === 0 || isSel ? m.label.split(' ')[0] : ''}
                </p>
              </div>
            )
          })}
        </div>
      </div>

      <p className="text-[9px] text-zinc-600 leading-relaxed">
        {sharePct >= 60
          ? `La mayoría de lo que apartás (${sharePct.toFixed(0)}%) va a inversión con retorno esperado — buena señal si tu colchón líquido ya está cubierto.`
          : sharePct >= 35
          ? `Vas balanceado: ${sharePct.toFixed(0)}% a inversión y el resto líquido${hasDeuda ? ' o bajando deuda' : ''}. Si tu fondo de emergencia ya está completo, podés inclinar más hacia inversión.`
          : `Solo ${sharePct.toFixed(0)}% de lo que apartás va a inversión — el resto queda líquido${hasDeuda ? ' o bajando deuda' : ''} sin generar retorno de mercado. Si ya tenés colchón de emergencia cubierto, considerá mover más hacia inversión.`
        }
      </p>

      {/* Drill-down: what's actually in each bucket */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          className="text-[9px] font-medium text-zinc-500 hover:text-zinc-300 transition-colors"
        >
          {expanded ? '▾ Ocultar desglose' : '▸ Ver desglose por fuente'}
        </button>
        {selected && (
          <button
            type="button"
            onClick={() => setSelectedIdx(null)}
            className="text-[9px] font-medium text-zinc-400 bg-white/[0.06] rounded-full px-2 py-0.5 hover:bg-white/[0.1] transition-colors"
          >
            {selected.label} ✕
          </button>
        )}
      </div>
      {expanded && (
        <div className="space-y-3 pt-1">
          <AhorroInversionSourceList title="Ahorro líquido" color="#22d3ee" sources={displayAhorroSources} fmt={fmt} />
          <AhorroInversionSourceList title="Inversión" color="#a78bfa" sources={displayInversionSources} fmt={fmt} />
          {hasDeuda && <AhorroInversionSourceList title="Abono extra a deuda" color="#fb923c" sources={displayDeudaSources} fmt={fmt} />}
        </div>
      )}
    </div>
  )
}

function SavingsRateTrendChart({
  data, avg12m, fmt,
}: {
  data: { label: string; rate: number; deposits: number; income: number }[]
  avg12m: number
  fmt: (v: number) => string
}) {
  const [hovIdx, setHovIdx] = useState<number | null>(null)

  const TARGET = 0.30
  const maxRate = Math.max(...data.map(d => d.rate), TARGET + 0.05, 0.01)
  const hov     = hovIdx !== null ? data[hovIdx] : null

  function barColor(rate: number) {
    if (rate >= TARGET)       return '#a3e635'
    if (rate >= TARGET * 0.5) return '#f59e0b'
    return '#f43f5e'
  }

  return (
    <div className="bg-white/[0.03] rounded-2xl border border-white/[0.06] p-5 space-y-3">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Tasa de ahorro mensual</p>
          <p className="text-[9px] text-zinc-600 mt-0.5">Aportes a inversiones / ingreso activo · últimos 12 meses completos</p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-xs font-black" style={{ color: barColor(avg12m) }}>
            {(avg12m * 100).toFixed(0)}% promedio
          </p>
          <p className="text-[9px] text-zinc-600">meta: 30%</p>
        </div>
      </div>

      {/* Bar chart */}
      <div className="flex items-end gap-1.5 h-28">
        {data.map((m, i) => {
          const pct    = Math.min(m.rate / (maxRate * 1.05), 1)
          const color  = barColor(m.rate)
          const isHov  = hovIdx === i
          const targetH = (TARGET / (maxRate * 1.05)) * 100

          return (
            <div
              key={i}
              className="flex-1 flex flex-col items-center relative cursor-default"
              style={{ height: '100%' }}
              onMouseEnter={() => setHovIdx(i)}
              onMouseLeave={() => setHovIdx(null)}
            >
              <div className="w-full flex flex-col justify-end relative" style={{ height: '88px' }}>
                {/* Target line indicator */}
                <div
                  className="absolute w-full border-t border-dashed border-[#a3e635]/30 pointer-events-none"
                  style={{ bottom: `${targetH}%` }}
                />
                <div
                  className="w-full rounded-t-sm transition-opacity"
                  style={{
                    height: `${pct * 100}%`,
                    backgroundColor: color,
                    opacity: isHov ? 0.9 : 0.6,
                    minHeight: m.rate > 0 ? '2px' : undefined,
                  }}
                />
              </div>
              <p className="text-[7px] text-zinc-700 truncate w-full text-center leading-none mt-0.5">
                {m.label.split(' ')[0]}
              </p>
            </div>
          )
        })}
      </div>

      {/* Legend */}
      <div className="flex items-center gap-4 text-[9px] text-zinc-600">
        <span className="flex items-center gap-1">
          <span className="w-2 h-0.5 border-t border-dashed border-[#a3e635]/50 inline-block" />
          Meta 30%
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm bg-[#a3e635]/60 inline-block" />≥30%
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm bg-amber-400/60 inline-block" />15–30%
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm bg-rose-400/60 inline-block" />&lt;15%
        </span>
      </div>

      {/* Hover detail */}
      <div className={`rounded-xl border transition-all duration-150 overflow-hidden ${
        hov ? 'border-white/[0.08] bg-white/[0.02]' : 'border-transparent bg-transparent'
      }`}>
        {hov ? (
          <div className="p-3 grid grid-cols-3 gap-3">
            <div>
              <p className="text-[8px] text-zinc-600 uppercase tracking-wider mb-0.5">{hov.label}</p>
              <p className="text-sm font-black" style={{ color: barColor(hov.rate) }}>
                {(hov.rate * 100).toFixed(0)}%
              </p>
            </div>
            <div>
              <p className="text-[8px] text-zinc-600 uppercase tracking-wider mb-0.5">Aportes</p>
              <p className="text-sm font-black text-zinc-200">{fmt(hov.deposits)}</p>
            </div>
            <div>
              <p className="text-[8px] text-zinc-600 uppercase tracking-wider mb-0.5">Ingreso activo</p>
              <p className="text-sm font-black text-zinc-200">{fmt(hov.income)}</p>
            </div>
          </div>
        ) : (
          <div className="p-3 h-[52px] flex items-center justify-center">
            <p className="text-[9px] text-zinc-700">Hover sobre un mes para ver detalle</p>
          </div>
        )}
      </div>
    </div>
  )
}

const MILESTONE_COLOR: Record<Milestone['kind'], string> = {
  auto: '#f59e0b',
  fire: '#a3e635',
  manual: '#f472b6',
}
const MILESTONE_ICON: Record<Milestone['kind'], string> = {
  auto: '●',
  fire: '★',
  manual: '◆',
}

function CombinedChart({
  snapshots, forecast, fireNumber, leanFireNumber, currency, rate, milestones,
}: {
  snapshots: { snapshot_date: string; net_worth_crc: number; invested_crc: number; liquid_crc: number }[]
  forecast: { year: number; balance: number }[]
  fireNumber: number
  leanFireNumber: number
  currency: 'CRC' | 'USD'
  rate: number
  milestones: Milestone[]
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [hoverMs, setHoverMs] = useState<number | null>(null)
  const [selectedMilestone, setSelectedMilestone] = useState<Milestone | null>(null)

  const W = 800, H = 340
  const padL = 60, padR = 20, padT = 16, padB = 40
  const chartW = W - padL - padR
  const chartH = H - padT - padB

  const convert  = (v: number) => currency === 'CRC' ? v : v / rate
  const sym      = currency === 'CRC' ? '₡' : '$'
  const fmtV     = (v: number) => {
    const val = convert(v)
    const abs = Math.abs(val)
    if (abs >= 1_000_000) return `${sym}${(val / 1_000_000).toFixed(1)}M`
    if (abs >= 1_000)     return `${sym}${(val / 1_000).toFixed(0)}K`
    return `${sym}${Math.round(val)}`
  }

  const now = new Date()

  // Historical points — liquid_crc + invested_crc, NOT net_worth_crc. The
  // forecast starts from activosInvertibles (liquid + semi-liquid only —
  // excludes illiquid real estate and locked retirement funds), so plotting
  // full net worth here created a visible cliff at "Hoy": the historical
  // line included ~₡190M of real estate equity the forecast never did.
  const histPoints = snapshots
    .map(s => ({ ms: new Date(s.snapshot_date + 'T12:00:00').getTime(), val: Number(s.liquid_crc ?? 0) + Number(s.invested_crc ?? 0) }))
    .filter(p => p.val > 0)
    .sort((a, b) => a.ms - b.ms)

  // Forecast points — anchor year 0 at today
  const forecastPoints = forecast.map(p => ({
    ms: new Date(now.getFullYear() + p.year, now.getMonth(), 15).getTime(),
    val: p.balance,
  }))

  const allMs = [...histPoints.map(p => p.ms), ...forecastPoints.map(p => p.ms)]
  if (allMs.length < 2) return null

  const minMs    = Math.min(...allMs)
  const maxMs    = Math.max(...allMs)
  const msRange  = maxMs - minMs

  const maxVal = Math.max(
    ...histPoints.map(p => p.val),
    ...forecastPoints.map(p => p.val),
    fireNumber,
  ) * 1.1

  const xOf = (ms: number)  => padL + ((ms - minMs) / msRange) * chartW
  const yOf = (val: number) => padT + chartH - (Math.max(val, 0) / maxVal) * chartH

  const nowX = xOf(now.getTime())

  // SVG paths
  const histPath = histPoints.length >= 2
    ? histPoints.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.ms).toFixed(1)},${yOf(p.val).toFixed(1)}`).join(' ')
    : null

  const fcPath = forecastPoints.length >= 2
    ? forecastPoints.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.ms).toFixed(1)},${yOf(p.val).toFixed(1)}`).join(' ')
    : null

  // Y grid ticks
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(t => Math.round(t * maxVal))

  // X labels: year marks in historical, +Ny marks in forecast
  const xLabels: { x: number; label: string }[] = []
  const startYear = new Date(minMs).getFullYear()
  for (let y = startYear + 1; y <= now.getFullYear(); y++) {
    const ms = new Date(y, 0, 1).getTime()
    if (ms >= minMs && ms <= now.getTime()) {
      xLabels.push({ x: xOf(ms), label: String(y) })
    }
  }
  forecast
    .filter(p => p.year > 0 && p.year % 5 === 0)
    .forEach(p => {
      const ms = new Date(now.getFullYear() + p.year, now.getMonth(), 15).getTime()
      if (ms <= maxMs) xLabels.push({ x: xOf(ms), label: `+${p.year}a` })
    })

  // Milestone horizontal lines
  const mLines = [
    leanFireNumber > 0 ? { val: leanFireNumber, label: 'Lean FI', color: '#22d3ee' } : null,
    { val: fireNumber, label: 'Full FI', color: '#a3e635' },
  ].filter((m): m is { val: number; label: string; color: string } =>
    m !== null && m.val > 0 && m.val <= maxVal * 1.02
  )

  const fireHitFc = forecastPoints.find(p => p.val >= fireNumber)

  // Hover: find closest point across hist + forecast
  const allPoints = [...histPoints, ...forecastPoints]
  const hoveredPt = hoverMs !== null
    ? allPoints.reduce((best, p) =>
        Math.abs(p.ms - hoverMs) < Math.abs(best.ms - hoverMs) ? p : best
      )
    : null

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return
    const svgX = ((e.clientX - rect.left) / rect.width) * W
    const targetMs = minMs + ((svgX - padL) / chartW) * msRange
    setHoverMs(targetMs)
  }

  const fmtDate = (ms: number) => {
    const d = new Date(ms)
    return `${d.toLocaleString('es', { month: 'short' })} ${d.getFullYear()}`
  }

  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Líquido + invertido · histórico y proyección FIRE</p>
        <div className="flex items-center gap-4 text-[9px] text-zinc-500">
          {histPoints.length >= 2 && (
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-3 h-0.5 rounded bg-[#22d3ee]" />Líquido + invertido
            </span>
          )}
          {forecastPoints.length >= 2 && (
            <span className="flex items-center gap-1.5">
              <span className="inline-block w-3 border-t-2 border-dashed border-[#84cc16]" />Proyección
            </span>
          )}
          {hoveredPt && (
            <span className="text-zinc-300">
              {fmtDate(hoveredPt.ms)}: <span className="font-bold text-[#a3e635]">{fmtV(hoveredPt.val)}</span>
            </span>
          )}
        </div>
      </div>

      {milestones.length > 0 && (
        <div className="flex items-center gap-3 text-[8px] text-zinc-600">
          <span className="flex items-center gap-1"><span style={{ color: MILESTONE_COLOR.auto }}>{MILESTONE_ICON.auto}</span> Movimiento grande</span>
          <span className="flex items-center gap-1"><span style={{ color: MILESTONE_COLOR.fire }}>{MILESTONE_ICON.fire}</span> Hito FIRE</span>
          <span className="flex items-center gap-1"><span style={{ color: MILESTONE_COLOR.manual }}>{MILESTONE_ICON.manual}</span> Nota tuya</span>
          <span className="text-zinc-700">· tocá un punto para ver el detalle</span>
        </div>
      )}

      {selectedMilestone && (
        <div className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 bg-white/[0.04] border border-white/[0.08]">
          <p className="text-xs text-zinc-200 min-w-0">
            <span style={{ color: MILESTONE_COLOR[selectedMilestone.kind] }}>{MILESTONE_ICON[selectedMilestone.kind]}</span>{' '}
            <span className="text-zinc-500">
              {new Date(selectedMilestone.date + 'T12:00:00').toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: 'numeric' })}:
            </span>{' '}
            {selectedMilestone.label}
          </p>
          <button onClick={() => setSelectedMilestone(null)} className="shrink-0 text-zinc-600 hover:text-zinc-300 transition-colors">
            <X size={12} />
          </button>
        </div>
      )}

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        style={{ height: 320 }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverMs(null)}
      >
        {/* Grid */}
        {yTicks.map((v, i) => (
          <g key={i}>
            <line x1={padL} x2={W - padR} y1={yOf(v)} y2={yOf(v)}
              stroke="rgba(255,255,255,0.04)" strokeWidth={1} />
            <text x={padL - 5} y={yOf(v) + 4} textAnchor="end" fontSize={9} fill="#52525b">
              {fmtV(v)}
            </text>
          </g>
        ))}

        {/* Milestone lines */}
        {mLines.map(m => (
          <g key={m.label}>
            <line x1={padL} x2={W - padR} y1={yOf(m.val)} y2={yOf(m.val)}
              stroke={m.color} strokeWidth={1} strokeDasharray="6 4" opacity={0.4} />
            <text x={W - padR - 2} y={yOf(m.val) - 4} textAnchor="end" fontSize={8} fill={m.color} opacity={0.65}>
              {m.label}
            </text>
          </g>
        ))}

        {/* Defs */}
        <defs>
          <linearGradient id="hg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#22d3ee" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="fg2" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#84cc16" stopOpacity="0.1" />
            <stop offset="100%" stopColor="#84cc16" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Historical area + line */}
        {histPath && (
          <>
            <path
              d={`${histPath} L${xOf(histPoints[histPoints.length - 1].ms).toFixed(1)},${padT + chartH} L${padL},${padT + chartH} Z`}
              fill="url(#hg)"
            />
            <path d={histPath} fill="none" stroke="#22d3ee" strokeWidth={2.5}
              strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}

        {/* Forecast area + dashed line */}
        {fcPath && (
          <>
            <path
              d={`${fcPath} L${xOf(forecastPoints[forecastPoints.length - 1].ms).toFixed(1)},${padT + chartH} L${xOf(forecastPoints[0].ms).toFixed(1)},${padT + chartH} Z`}
              fill="url(#fg2)"
            />
            <path d={fcPath} fill="none" stroke="#84cc16" strokeWidth={2} strokeDasharray="8 4"
              strokeLinecap="round" strokeLinejoin="round" opacity={0.8} />
          </>
        )}

        {/* TODAY separator */}
        {nowX >= padL && nowX <= W - padR && (
          <>
            <line x1={nowX} x2={nowX} y1={padT} y2={padT + chartH}
              stroke="rgba(255,255,255,0.12)" strokeWidth={1} strokeDasharray="3 3" />
            <text x={nowX + 3} y={padT + 11} fontSize={8} fill="#52525b">Hoy</text>
          </>
        )}

        {/* Milestone markers — auto-detected big transactions, FIRE crossings,
            manual notes. Native <title> tooltips don't fire on mobile touch,
            so a click/tap also selects the milestone and shows it as visible
            text above the chart — with a generously sized invisible circle
            as the actual tap target, since the visible dot is tiny. */}
        {milestones
          .map(m => ({ ...m, ms: new Date(m.date + 'T12:00:00').getTime() }))
          .filter(m => m.ms >= minMs && m.ms <= maxMs)
          .map((m, i) => {
            const x = xOf(m.ms)
            const color = MILESTONE_COLOR[m.kind]
            const isSelected = selectedMilestone?.kind === m.kind && selectedMilestone?.date === m.date && selectedMilestone?.label === m.label
            return (
              <g key={`${m.kind}-${m.date}-${i}`}
                opacity={0.85}
                style={{ cursor: 'pointer' }}
                onClick={() => setSelectedMilestone(isSelected ? null : m)}
              >
                <title>{`${new Date(m.date + 'T12:00:00').toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: 'numeric' })} — ${m.label}`}</title>
                <line x1={x} x2={x} y1={padT} y2={padT + chartH} stroke={color} strokeWidth={1} strokeDasharray="2 3" opacity={isSelected ? 0.7 : 0.35} />
                <circle cx={x} cy={padT + chartH + 6} r={10} fill="transparent" />
                <circle cx={x} cy={padT + chartH + 6} r={isSelected ? 5 : 3} fill={color} />
              </g>
            )
          })}

        {/* FIRE hit marker */}
        {fireHitFc && (
          <g>
            <circle cx={xOf(fireHitFc.ms)} cy={yOf(fireHitFc.val)} r={6}
              fill="#080c08" stroke="#a3e635" strokeWidth={2.5} />
            <text x={xOf(fireHitFc.ms)} y={yOf(fireHitFc.val) - 11}
              textAnchor="middle" fontSize={8} fill="#a3e635" fontWeight="bold">
              FIRE 🎯
            </text>
          </g>
        )}

        {/* Hover crosshair */}
        {hoveredPt && (
          <g>
            <line x1={xOf(hoveredPt.ms)} x2={xOf(hoveredPt.ms)} y1={padT} y2={padT + chartH}
              stroke="rgba(255,255,255,0.1)" strokeWidth={1} />
            <circle cx={xOf(hoveredPt.ms)} cy={yOf(hoveredPt.val)} r={4}
              fill="#a3e635" stroke="#080c08" strokeWidth={2} />
          </g>
        )}

        {/* X labels */}
        {xLabels.map((l, i) => (
          <text key={i} x={l.x} y={H - padB + 20} textAnchor="middle" fontSize={9} fill="#52525b">
            {l.label}
          </text>
        ))}
      </svg>
    </div>
  )
}

// ── MilestonesPanel ───────────────────────────────────────────────────────────
// Manage manual life-event notes ("Cambio de trabajo", "Compra casa Vila") —
// these show up as ◆ markers alongside auto-detected big transactions (●)
// and FIRE crossings (★) on the charts above.

function MilestonesPanel({ milestones }: { milestones: Milestone[] }) {
  const [expanded, setExpanded]   = useState(false)
  const [showAdd, setShowAdd]     = useState(false)
  const [newDate, setNewDate]     = useState(new Date().toISOString().slice(0, 10))
  const [newLabel, setNewLabel]   = useState('')
  const [error, setError]         = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const manual = milestones.filter(m => m.kind === 'manual')

  function handleAdd() {
    if (!newLabel.trim()) { setError('Escribí una etiqueta'); return }
    setError(null)
    startTransition(async () => {
      const res = await createLifeEvent({ date: newDate, label: newLabel.trim() })
      if (res?.error) { setError(res.error); return }
      setNewLabel(''); setShowAdd(false)
    })
  }

  function handleDelete(id: string) {
    startTransition(async () => { await deleteLifeEvent(id) })
  }

  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-4 space-y-3">
      <button onClick={() => setExpanded(v => !v)}
        className="w-full flex items-center justify-between text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] hover:text-zinc-400 transition-colors">
        <span>Notas y milestones {milestones.length > 0 ? `(${milestones.length})` : ''}</span>
        <span>{expanded ? '−' : '+'}</span>
      </button>
      {expanded && (
        <div className="space-y-2">
          {milestones.length === 0 && (
            <p className="text-xs text-zinc-600">Sin milestones todavía — ni grandes movimientos detectados ni notas tuyas.</p>
          )}
          {[...milestones].reverse().map((m, i) => (
            <div key={`${m.kind}-${m.date}-${i}`} className="flex items-center gap-2.5 px-3 py-2 rounded-lg bg-white/[0.02]">
              <span className="shrink-0" style={{ color: MILESTONE_COLOR[m.kind] }}>{MILESTONE_ICON[m.kind]}</span>
              <span className="text-[10px] text-zinc-500 shrink-0 tabular-nums">
                {new Date(m.date + 'T12:00:00').toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: '2-digit' })}
              </span>
              <span className="text-xs text-zinc-300 flex-1 min-w-0 truncate">{m.label}</span>
              {m.kind === 'manual' && m.id && (
                <button onClick={() => handleDelete(m.id!)} disabled={isPending}
                  className="shrink-0 text-zinc-700 hover:text-rose-400 transition-colors">
                  <X size={12} />
                </button>
              )}
            </div>
          ))}

          {showAdd ? (
            <div className="flex flex-wrap gap-2 items-end pt-1">
              <div>
                <label className="block text-[9px] text-zinc-600 mb-1">Fecha</label>
                <input type="date" value={newDate} onChange={e => setNewDate(e.target.value)}
                  className="bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#a3e635]/40" />
              </div>
              <div className="flex-1 min-w-[140px]">
                <label className="block text-[9px] text-zinc-600 mb-1">Nota</label>
                <input type="text" value={newLabel} onChange={e => setNewLabel(e.target.value)}
                  placeholder="Cambio de trabajo, compra casa…"
                  className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
              </div>
              <button onClick={handleAdd} disabled={isPending}
                className="px-3 py-1.5 rounded-lg bg-[#a3e635] text-black text-xs font-black disabled:opacity-50 transition-opacity">
                {isPending ? '…' : 'Agregar'}
              </button>
              <button onClick={() => { setShowAdd(false); setError(null) }}
                className="px-3 py-1.5 text-xs text-zinc-500 hover:text-zinc-300 transition-colors">
                Cancelar
              </button>
            </div>
          ) : (
            <button onClick={() => setShowAdd(true)}
              className="text-[10px] font-black text-[#a3e635]/70 hover:text-[#a3e635] transition-colors">
              + Nota manual
            </button>
          )}
          {error && <p className="text-xs text-rose-400">{error}</p>}
          {manual.length === 0 && !showAdd && (
            <p className="text-[9px] text-zinc-700">Agregá eventos de vida (cambio de trabajo, mudanza…) para verlos marcados en los gráficos.</p>
          )}
        </div>
      )}
    </div>
  )
}

// ── LifestyleTrendSection ─────────────────────────────────────────────────────

function fmtCRC(n: number) {
  const abs = Math.abs(n)
  if (abs >= 1_000_000) return `₡${(n / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000)     return `₡${(n / 1_000).toFixed(0)}K`
  return `₡${Math.round(n).toLocaleString('es-CR')}`
}

// Cap at 3: the dataviz palette's CVD-safe categorical limit in dark mode.
const TREND_COLORS = ['#22d3ee', '#a3e635', '#f59e0b']
const TREND_CAT_LIMIT = TREND_COLORS.length

const TREND_PERIODS = [12, 24, 36, 60] as const

// A 12m-sum-vs-12m-sum YoY% is correct but invisible month-to-month — one
// noisy month can make the underlying trend unreadable in the raw bars/line.
// Trailing average smooths that out for display only; it never touches the
// headline % itself.
function trailingAvg(values: number[], idx: number, window: number): number {
  let sum = 0, n = 0
  for (let k = Math.max(0, idx - window + 1); k <= idx; k++) { sum += values[k]; n++ }
  return n > 0 ? sum / n : 0
}

function LifestyleTrendSection({ data, insights }: { data: LifestyleData; insights: TrendInsight[] }) {
  const { inflationRate, curTotal, prvTotal, monthly, topCats, catsByMonth, catTrend } = data
  const [openCat, setOpenCat] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'crc' | 'pct'>('crc')
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null)
  const [trendCats, setTrendCats] = useState<string[]>([])
  const [trendPeriod, setTrendPeriod] = useState<typeof TREND_PERIODS[number]>(12)
  const [trendHoverIdx, setTrendHoverIdx] = useState<number | null>(null)
  const trendSvgRef = useRef<SVGSVGElement>(null)
  const [smooth, setSmooth] = useState(false)
  const SMOOTH_WINDOW = 3
  const [activeTab, setActiveTab] = useState<'general' | 'categorias' | 'historial'>('general')
  const [localInsights, setLocalInsights] = useState(insights)
  const [, startDismiss] = useTransition()

  // Adding/removing a comparison category is independent from browsing a
  // month's breakdown — it used to also clear selectedMonth, which closed
  // that view out from under the user every time they picked a category,
  // making multi-select feel like it kept "undoing itself".
  function toggleTrendCat(code: string) {
    setTrendCats(prev =>
      prev.includes(code) ? prev.filter(c => c !== code)
      : prev.length >= TREND_CAT_LIMIT ? prev
      : [...prev, code]
    )
  }

  // Jump straight to the category chart from an active-alert chip — adding
  // the category to the comparison instead of making the user go find it
  // again in the Top categorías list.
  function focusCategory(code: string) {
    setSelectedMonth(null)
    setTrendCats(prev => prev.includes(code) ? prev : [...prev.slice(-(TREND_CAT_LIMIT - 1)), code])
    setActiveTab('categorias')
  }

  function handleDismiss(id: string) {
    setLocalInsights(prev => prev.filter(i => i.id !== id))
    startDismiss(() => { dismissTrendInsight(id) })
  }

  const openInsights = localInsights.filter(i => !i.resolved_at && !i.dismissed_at)

  const totalPct    = prvTotal > 0 ? (curTotal - prvTotal) / prvTotal : null
  const delta       = totalPct !== null ? totalPct - inflationRate : null
  const isBad       = delta !== null && delta >= 0.05
  const isWarn      = delta !== null && delta >= 0 && delta < 0.05
  const signalColor = isBad ? '#f43f5e' : isWarn ? '#f59e0b' : '#a3e635'
  const signalLabel = isBad ? 'Alerta' : isWarn ? 'Atención' : 'Óptimo'
  const hasOutliers = topCats.some(c => c.outlierCount > 0)

  const necRaw = monthly.map(m => m.necesario)
  const perRaw = monthly.map(m => m.personal)
  const necVals = smooth ? necRaw.map((_, i) => trailingAvg(necRaw, i, SMOOTH_WINDOW)) : necRaw
  const perVals = smooth ? perRaw.map((_, i) => trailingAvg(perRaw, i, SMOOTH_WINDOW)) : perRaw

  const maxBar = viewMode === 'pct'
    ? Math.max(...monthly.map((m, i) => m.income > 0 ? ((necVals[i] + perVals[i]) / m.income) * 100 : 0), 1)
    : Math.max(...necVals.map((v, i) => v + perVals[i]), 1)

  // Comparison line chart — its own month axis (up to 5 years, independent
  // of the fixed 12m window above) so the period selector can zoom out.
  // No %-del-ingreso here: income is only known for the last 12m, and
  // comparing arbitrary categories against it isn't the point of this view.
  const trendVisibleMonths = catTrend.months.slice(-trendPeriod)
  // Smoothed over the FULL history, then sliced to the visible period, so
  // the trailing average has real lookback even at the start of a short
  // window instead of just the 1-2 points inside it.
  const trendValsByCode: Record<string, number[]> = {}
  for (const code of trendCats) {
    const fullRaw = catTrend.months.map(m => catTrend.series[code]?.byYm[m.ym] ?? 0)
    const fullVals = smooth ? fullRaw.map((_, i) => trailingAvg(fullRaw, i, SMOOTH_WINDOW)) : fullRaw
    trendValsByCode[code] = fullVals.slice(-trendPeriod)
  }
  const trendMaxVal = trendCats.length > 0
    ? Math.max(...trendCats.flatMap(code => trendValsByCode[code]), 1)
    : 1

  const selectedCats = selectedMonth ? catsByMonth[selectedMonth] ?? [] : []
  const selectedMonthLabel = monthly.find(m => m.ym === selectedMonth)?.label ?? null

  return (
    <div className="bg-white/[0.03] rounded-2xl border border-white/[0.06] p-5 space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-0.5">
            Inflación de Estilo de Vida
          </p>
          <p className="text-[9px] text-zinc-600">
            Últimos 12m vs período anterior · excluye inversiones y deuda
          </p>
        </div>
        <span className="shrink-0 text-[9px] font-black px-2.5 py-1 rounded-full"
          style={{ backgroundColor: `${signalColor}22`, color: signalColor }}>
          {signalLabel}
        </span>
      </div>

      {openInsights.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {openInsights.map(ins => {
            const color = ins.direction === 'up' ? '#f59e0b' : '#a3e635'
            const Icon = ins.direction === 'up' ? TrendingUp : TrendingDown
            return (
              <button key={ins.id} onClick={() => focusCategory(ins.category_code)}
                className="flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-full border text-[9px] font-bold transition-colors hover:bg-white/[0.04]"
                style={{ borderColor: `${color}44`, backgroundColor: `${color}11`, color }}>
                <Icon size={11} />
                {displayCategory(ins.category_code)} {Math.abs(ins.pct_change * 100).toFixed(0)}%
                <span onClick={e => { e.stopPropagation(); handleDismiss(ins.id) }}
                  className="text-zinc-600 hover:text-zinc-400 transition-colors ml-1 px-0.5">✕</span>
              </button>
            )
          })}
        </div>
      )}

      <div className="flex items-center gap-1 bg-white/[0.02] rounded-xl p-1 border border-white/[0.04] w-fit">
        {([
          { k: 'general' as const, l: 'General' },
          { k: 'categorias' as const, l: `Por categoría${trendCats.length > 0 ? ` (${trendCats.length})` : ''}` },
          { k: 'historial' as const, l: `Historial${localInsights.length > 0 ? ` (${localInsights.length})` : ''}` },
        ]).map(t => (
          <button key={t.k} onClick={() => setActiveTab(t.k)}
            className={`px-2.5 py-1 rounded-lg text-[9px] font-black transition-all ${
              activeTab === t.k ? 'bg-white/[0.10] text-zinc-200' : 'text-zinc-500 hover:text-zinc-300'
            }`}>
            {t.l}
          </button>
        ))}
      </div>

      {trendCats.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap bg-white/[0.02] rounded-xl px-2.5 py-1.5 border border-white/[0.04]">
          <span className="text-[9px] font-black text-zinc-500 uppercase tracking-wider shrink-0">Comparando:</span>
          {trendCats.map((code, ci) => (
            <span key={code} className="flex items-center gap-1 text-[9px] font-bold pl-2 pr-1 py-0.5 rounded-full"
              style={{ backgroundColor: `${TREND_COLORS[ci]}1a`, color: TREND_COLORS[ci] }}>
              {catTrend.series[code]?.name ?? displayCategory(code)}
              <button onClick={() => toggleTrendCat(code)} className="hover:opacity-70 transition-opacity px-0.5">✕</button>
            </span>
          ))}
          {activeTab !== 'categorias' && (
            <button onClick={() => setActiveTab('categorias')}
              className="text-[9px] font-black text-cyan-400 hover:text-cyan-300 transition-colors ml-auto shrink-0">
              Ver gráfico →
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-3 gap-3">
        <div className="bg-white/[0.02] rounded-xl p-3 border border-white/[0.04]">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider mb-1">
            Crecimiento{hasOutliers ? ' ~' : ''}
          </p>
          <p className={`text-2xl font-black leading-none ${
            totalPct === null ? 'text-zinc-500' : totalPct > inflationRate ? 'text-rose-400' : 'text-[#a3e635]'
          }`}>
            {totalPct !== null ? `${totalPct >= 0 ? '+' : ''}${(totalPct * 100).toFixed(1)}%` : '—'}
          </p>
          <p className="text-[9px] text-zinc-600 mt-0.5">
            {fmtCRC(curTotal / 12)}/mes{hasOutliers ? ' · excl. outliers' : ''}
          </p>
        </div>
        <div className="bg-white/[0.02] rounded-xl p-3 border border-white/[0.04]">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider mb-1">Inflación ref.</p>
          <p className="text-2xl font-black leading-none text-zinc-300">
            {(inflationRate * 100).toFixed(1)}%
          </p>
          <p className="text-[9px] text-zinc-600 mt-0.5">anual config.</p>
        </div>
        <div className="bg-white/[0.02] rounded-xl p-3 border border-white/[0.04]">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider mb-1">Delta</p>
          <p className="text-2xl font-black leading-none" style={{ color: signalColor }}>
            {delta !== null ? `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}%` : '—'}
          </p>
          <p className="text-[9px] text-zinc-600 mt-0.5">
            {delta === null ? '—' : delta < 0 ? 'poder adquisitivo ↑' : isBad ? 'erosión de ahorro' : 'dentro del rango'}
          </p>
        </div>
      </div>

      {monthly.length > 0 && activeTab !== 'historial' && (
        <div>
          <div className="flex items-center justify-between mb-3">
            <p className="text-[9px] font-black text-zinc-600 uppercase tracking-[0.14em]">
              {activeTab === 'categorias' ? 'Tendencia por categoría' : 'Tendencia mensual · clic para ver categorías de ese mes'}
            </p>
            <div className="flex items-center gap-1.5 shrink-0">
              <button onClick={() => setSmooth(v => !v)}
                title={`Promedio móvil de ${SMOOTH_WINDOW} meses, para ver la tendencia sin el ruido mes a mes`}
                className={`px-2 py-0.5 rounded-lg text-[9px] font-black transition-all border ${
                  smooth ? 'bg-[#a3e635]/15 text-[#a3e635] border-[#a3e635]/30' : 'bg-white/[0.04] text-zinc-500 hover:text-zinc-300 border-white/[0.06]'
                }`}>
                〜 Suavizar
              </button>
              {activeTab === 'categorias' ? (
                <div className="flex items-center gap-0.5 bg-white/[0.04] rounded-lg p-0.5 border border-white/[0.06]">
                  {TREND_PERIODS.map(p => (
                    <button key={p} onClick={() => setTrendPeriod(p)}
                      className={`px-2 py-0.5 rounded-md text-[9px] font-black transition-all ${
                        trendPeriod === p ? 'bg-white/[0.10] text-zinc-200' : 'text-zinc-500 hover:text-zinc-300'
                      }`}>{p < 60 ? `${p}m` : '5a'}</button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-0.5 bg-white/[0.04] rounded-lg p-0.5 border border-white/[0.06]">
                  {([{ k: 'crc' as const, l: '₡' }, { k: 'pct' as const, l: '%' }]).map(o => (
                    <button key={o.k} onClick={() => setViewMode(o.k)}
                      className={`px-2 py-0.5 rounded-md text-[9px] font-black transition-all ${
                        viewMode === o.k ? 'bg-white/[0.10] text-zinc-200' : 'text-zinc-500 hover:text-zinc-300'
                      }`}>{o.l}</button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {activeTab === 'categorias' ? (() => {
            const W = 800, H = 160
            const padL = 8, padR = 8, padT = 8, padB = 18
            const chartW = W - padL - padR
            const chartH = H - padT - padB
            const N = trendVisibleMonths.length
            const xOf = (i: number) => padL + (N <= 1 ? 0 : (i / (N - 1)) * chartW)
            const yOf = (v: number) => padT + chartH - (Math.max(v, 0) / trendMaxVal) * chartH
            const labelStep = Math.max(1, Math.ceil(N / 7))

            const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
              const rect = trendSvgRef.current?.getBoundingClientRect()
              if (!rect) return
              const svgX = ((e.clientX - rect.left) / rect.width) * W
              let closest = 0, minDist = Infinity
              trendVisibleMonths.forEach((_, i) => {
                const dist = Math.abs(xOf(i) - svgX)
                if (dist < minDist) { minDist = dist; closest = i }
              })
              setTrendHoverIdx(closest)
            }

            if (trendCats.length === 0) {
              return (
                <p className="text-[10px] text-zinc-600 text-center py-6">
                  Elegí una categoría en la lista de abajo para ver su tendencia en el tiempo.
                </p>
              )
            }

            return (
              <>
                <div className="relative">
                  {trendHoverIdx !== null && (
                    <div className="absolute z-10 pointer-events-none" style={{
                      left: `${Math.min(Math.max((xOf(trendHoverIdx) / W) * 100, 12), 88)}%`, top: 0, transform: 'translateX(-50%)',
                    }}>
                      <div className="bg-[#0d120d] border border-white/[0.12] rounded-lg px-2 py-1.5 text-[9px] whitespace-nowrap space-y-0.5 shadow-xl">
                        <p className="text-zinc-300 font-bold">{trendVisibleMonths[trendHoverIdx].label}{smooth ? ` · prom. ${SMOOTH_WINDOW}m` : ''}</p>
                        {trendCats.map((code, ci) => (
                          <p key={code} style={{ color: TREND_COLORS[ci] }}>
                            {catTrend.series[code]?.name ?? code}: {fmtCRC(trendValsByCode[code][trendHoverIdx])}
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                  <svg ref={trendSvgRef} viewBox={`0 0 ${W} ${H}`} className="w-full cursor-crosshair" style={{ height: '160px' }}
                    onMouseMove={handleMouseMove} onMouseLeave={() => setTrendHoverIdx(null)}>
                    {[0, 0.5, 1].map(t => (
                      <line key={t} x1={padL} x2={W - padR} y1={padT + chartH * (1 - t)} y2={padT + chartH * (1 - t)}
                        stroke="rgba(255,255,255,0.04)" strokeWidth="1" />
                    ))}
                    {trendCats.map((code, ci) => {
                      const points = trendValsByCode[code].map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ')
                      return <polyline key={code} points={points} fill="none" stroke={TREND_COLORS[ci]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                    })}
                    {trendHoverIdx !== null && (
                      <line x1={xOf(trendHoverIdx)} x2={xOf(trendHoverIdx)} y1={padT} y2={padT + chartH}
                        stroke="rgba(255,255,255,0.12)" strokeWidth="1" strokeDasharray="3 2" />
                    )}
                    {trendCats.map((code, ci) => trendHoverIdx !== null && (
                      <circle key={code} cx={xOf(trendHoverIdx)} cy={yOf(trendValsByCode[code][trendHoverIdx])}
                        r={3} fill={TREND_COLORS[ci]} stroke="#0d120d" strokeWidth="1.5" />
                    ))}
                    {trendVisibleMonths.map((m, i) => {
                      if (i % labelStep !== 0 && i !== N - 1) return null
                      return (
                        <text key={i} x={xOf(i)} y={H - 4} textAnchor="middle" fontSize="8" fill="#3f3f46">
                          {m.label}
                        </text>
                      )
                    })}
                  </svg>
                </div>
                <div className="flex items-center gap-3 mt-1 flex-wrap">
                  {trendCats.map((code, ci) => (
                    <span key={code} className="flex items-center gap-1.5 text-[9px] text-zinc-400">
                      <span className="w-2 h-0.5 rounded inline-block" style={{ backgroundColor: TREND_COLORS[ci] }} />
                      {catTrend.series[code]?.name ?? code}
                      <button onClick={() => toggleTrendCat(code)} className="text-zinc-600 hover:text-zinc-400 transition-colors">✕</button>
                    </span>
                  ))}
                  <button onClick={() => setTrendCats([])}
                    className="text-[9px] text-zinc-600 hover:text-zinc-400 transition-colors ml-auto">
                    ✕ limpiar selección
                  </button>
                </div>
              </>
            )
          })() : (
            <>
              <div className="flex items-end gap-1 h-20">
                {monthly.map((m, i) => {
                  const nec = necVals[i], per = perVals[i]
                  const total = nec + per
                  // Bar segment's value in the active unit (₡ or % del ingreso
                  // ese mes), then scaled to a 0-100 height against maxBar
                  // (which is itself in that same unit).
                  const segVal = (v: number) => viewMode === 'pct' ? (m.income > 0 ? (v / m.income) * 100 : 0) : v
                  const necH = (segVal(nec) / maxBar) * 100
                  const perH = (segVal(per) / maxBar) * 100
                  const isSelected = selectedMonth === m.ym
                  const hasCats = (catsByMonth[m.ym] ?? []).length > 0
                  return (
                    <button key={i} disabled={!hasCats}
                      onClick={() => setSelectedMonth(prev => prev === m.ym ? null : m.ym)}
                      className={`flex-1 flex flex-col items-center group relative ${hasCats ? 'cursor-pointer' : 'cursor-default'}`}>
                      <div className={`w-full flex flex-col justify-end rounded-t-sm transition-all ${isSelected ? 'ring-1 ring-white/40' : ''}`} style={{ height: '72px' }}>
                        <div className="w-full rounded-t-sm" style={{ height: `${perH}%`, backgroundColor: '#a3e635', opacity: isSelected ? 0.95 : 0.55 }} />
                        <div className="w-full"               style={{ height: `${necH}%`, backgroundColor: '#22d3ee', opacity: isSelected ? 0.95 : 0.55 }} />
                      </div>
                      <p className={`text-[7px] truncate w-full text-center leading-none mt-0.5 ${isSelected ? 'text-zinc-300 font-bold' : 'text-zinc-700'}`}>
                        {m.label.split(' ')[0]}
                      </p>
                      <div className="absolute bottom-full mb-1 left-1/2 -translate-x-1/2 hidden group-hover:flex flex-col items-center z-10 pointer-events-none">
                        <div className="bg-[#0d120d] border border-white/[0.12] rounded-lg px-2 py-1.5 text-[9px] whitespace-nowrap space-y-0.5 shadow-xl">
                          <p className="text-zinc-300 font-bold">{m.label}{smooth ? ` · prom. ${SMOOTH_WINDOW}m` : ''}</p>
                          <p className="text-cyan-400">Nec: {fmtCRC(nec)}</p>
                          <p style={{ color: '#a3e635' }}>Per: {fmtCRC(per)}</p>
                          <p className="text-zinc-400 border-t border-white/[0.06] pt-0.5">Total: {fmtCRC(total)}</p>
                          {m.income > 0 && <p className="text-zinc-500">{(total / m.income * 100).toFixed(0)}% del ingreso</p>}
                        </div>
                      </div>
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center gap-4 mt-2 text-[9px] text-zinc-600">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-sm inline-block bg-cyan-400/55" />Necesario
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-sm inline-block opacity-55" style={{ backgroundColor: '#a3e635' }} />Personal
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'general' && selectedMonth ? (
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="text-[9px] font-black text-zinc-600 uppercase tracking-[0.14em]">
              Categorías · {selectedMonthLabel}
            </p>
            <button onClick={() => setSelectedMonth(null)}
              className="text-[9px] text-zinc-600 hover:text-zinc-400 transition-colors">
              ✕ ver general (12m)
            </button>
          </div>
          {selectedCats.length > 0 ? (() => {
            const monthTotal = selectedCats.reduce((s, c) => s + c.amount, 0)
            const maxAmt = selectedCats[0].amount
            return (
              <div className="space-y-1.5">
                {selectedCats.map(c => {
                  const pct = monthTotal > 0 ? (c.amount / monthTotal) * 100 : 0
                  const trendIdx = trendCats.indexOf(c.code)
                  return (
                    <div key={c.code} className="flex items-center gap-2">
                      <button
                        onClick={() => toggleTrendCat(c.code)}
                        title={trendIdx >= 0 ? 'Quitar de comparación' : 'Ver tendencia / comparar'}
                        className="shrink-0 w-2.5 h-2.5 rounded-full border transition-colors"
                        style={{
                          borderColor: trendIdx >= 0 ? TREND_COLORS[trendIdx] : '#52525b',
                          backgroundColor: trendIdx >= 0 ? TREND_COLORS[trendIdx] : 'transparent',
                        }}
                      />
                      <p className="text-[10px] text-zinc-400 w-28 truncate shrink-0">{c.name}</p>
                      <div className="flex-1 h-1.5 bg-white/[0.04] rounded-full overflow-hidden">
                        <div className="h-full rounded-full bg-cyan-400/60" style={{ width: `${(c.amount / maxAmt) * 100}%` }} />
                      </div>
                      <p className="text-[10px] tabular-nums text-zinc-400 w-16 text-right shrink-0">{fmtCRC(c.amount)}</p>
                      <p className="text-[9px] font-black tabular-nums text-zinc-500 w-10 text-right shrink-0">{pct.toFixed(0)}%</p>
                    </div>
                  )
                })}
              </div>
            )
          })() : (
            <p className="text-[10px] text-zinc-600 text-center py-2">Sin gastos registrados ese mes.</p>
          )}
        </div>
      ) : activeTab !== 'historial' && topCats.length > 0 && (
        <div>
          <p className="text-[9px] font-black text-zinc-600 uppercase tracking-[0.14em] mb-2">
            Top categorías · promedio mensual
          </p>
          <div className="space-y-0.5">
            {topCats.map(c => {
              const yoy    = c.yoyPct
              const color  = yoy === null ? '#71717a' : yoy > inflationRate ? '#f43f5e' : yoy >= 0 ? '#f59e0b' : '#a3e635'
              const maxAvg = topCats[0].curAvg
              const isOpen = openCat === c.code
              const trendIdx = trendCats.indexOf(c.code)
              return (
                <div key={c.code}>
                  {/* Category row — clickable */}
                  <div
                    className="flex items-center gap-2 cursor-pointer hover:bg-white/[0.03] rounded-lg px-1 -mx-1 py-1 transition-colors"
                    onClick={() => setOpenCat(prev => prev === c.code ? null : c.code)}
                  >
                    <button
                      onClick={e => { e.stopPropagation(); toggleTrendCat(c.code) }}
                      title={trendIdx >= 0 ? 'Quitar de comparación' : 'Ver tendencia / comparar'}
                      className="shrink-0 w-2.5 h-2.5 rounded-full border transition-colors"
                      style={{
                        borderColor: trendIdx >= 0 ? TREND_COLORS[trendIdx] : '#52525b',
                        backgroundColor: trendIdx >= 0 ? TREND_COLORS[trendIdx] : 'transparent',
                      }}
                    />
                    <span className="text-[9px] text-zinc-600 w-2.5 shrink-0 select-none" style={{
                      display: 'inline-block',
                      transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                      transition: 'transform 0.15s',
                    }}>›</span>
                    <p className="text-[10px] text-zinc-400 w-28 truncate shrink-0">{c.name}</p>
                    <div className="flex-1 h-1.5 bg-white/[0.04] rounded-full overflow-hidden">
                      <div className="h-full rounded-full" style={{
                        width: `${(c.curAvg / maxAvg) * 100}%`,
                        backgroundColor: color, opacity: 0.6,
                      }} />
                    </div>
                    <p className="text-[10px] tabular-nums text-zinc-400 w-16 text-right shrink-0">{fmtCRC(c.curAvg)}</p>
                    <p className="text-[9px] font-black tabular-nums w-12 text-right shrink-0" style={{ color }}>
                      {c.outlierCount > 0 && <span className="text-zinc-600 font-normal" title={`${c.outlierCount} mes${c.outlierCount > 1 ? 'es' : ''} atípico${c.outlierCount > 1 ? 's' : ''} excluido${c.outlierCount > 1 ? 's' : ''}`}>~</span>}
                      {yoy !== null ? `${yoy >= 0 ? '+' : ''}${(yoy * 100).toFixed(0)}%` : '—'}
                    </p>
                  </div>

                  {/* Driver drill-down */}
                  {isOpen && c.drivers.length > 0 && (
                    <div className="ml-5 pl-2.5 border-l border-white/[0.06] mt-0.5 mb-1.5 space-y-0.5">
                      {c.drivers.map(d => {
                        const dColor = d.yoyPct === null ? '#52525b'
                          : d.yoyPct > inflationRate ? '#f43f5e'
                          : d.yoyPct >= 0 ? '#f59e0b' : '#a3e635'
                        const isNew  = d.prvAvg === 0 && d.curAvg > 0
                        return (
                          <div key={d.key} className="flex items-center gap-2">
                            <p className="text-[9px] text-zinc-500 w-28 truncate shrink-0">{d.key}</p>
                            <div className="flex-1 h-1 bg-white/[0.04] rounded-full overflow-hidden">
                              <div className="h-full rounded-full opacity-50" style={{
                                width: `${Math.min((d.curAvg / c.curAvg) * 100, 100)}%`,
                                backgroundColor: dColor,
                              }} />
                            </div>
                            <p className="text-[9px] tabular-nums text-zinc-500 w-14 text-right shrink-0">{fmtCRC(d.curAvg)}</p>
                            <p className="text-[9px] font-black tabular-nums w-12 text-right shrink-0" style={{ color: dColor }}>
                              {d.yoyPct !== null ? `${d.yoyPct >= 0 ? '+' : ''}${(d.yoyPct * 100).toFixed(0)}%` : '—'}
                            </p>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          <p className="text-[8px] text-zinc-700 mt-2">
            Clic en categoría para ver drivers · YoY = últimos 12m vs período anterior · configurar exclusiones en Configuración → Perfil &amp; FIRE
          </p>
        </div>
      )}

      {activeTab === 'historial' && (
        <div>
          <p className="text-[9px] text-zinc-600 mb-2">
            Comida fuera, entretenimiento, gimnasio, etc. — detectado automáticamente cuando el último mes se desvía ≥25% de tu promedio reciente.
          </p>
          {localInsights.length > 0 ? (
            <div className="space-y-1.5">
              {localInsights.map(t => {
                const isOpen = !t.resolved_at
                const label = displayCategory(t.category_code)
                const pct = Math.abs(t.pct_change * 100).toFixed(0)
                const statusLabel = t.dismissed_at ? 'descartado' : isOpen ? 'activo' : 'resuelto'
                const statusColor = t.dismissed_at ? 'text-zinc-600' : isOpen ? (t.direction === 'up' ? 'text-amber-400' : 'text-[#a3e635]') : 'text-zinc-500'
                return (
                  <button key={t.id} onClick={() => focusCategory(t.category_code)}
                    className="flex items-center justify-between gap-2 text-[10px] px-2.5 py-1.5 rounded-lg bg-white/[0.02] hover:bg-white/[0.04] transition-colors w-full text-left">
                    <span className="text-zinc-300">
                      {label} {t.direction === 'up' ? '↑' : '↓'} {pct}%
                    </span>
                    <span className="text-zinc-600">
                      {fmtCRC(t.current_amount)} vs {fmtCRC(t.baseline_amount)}
                    </span>
                    <span className={`font-bold shrink-0 ${statusColor}`}>
                      {statusLabel} · {fmtDate(t.detected_at)}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="text-[10px] text-zinc-600 text-center py-2">Sin detecciones todavía.</p>
          )}
        </div>
      )}

      {activeTab === 'general' && prvTotal === 0 && (
        <p className="text-[10px] text-zinc-600 text-center py-2">Sin datos del período anterior para comparar.</p>
      )}
    </div>
  )
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('es-CR', { day: 'numeric', month: 'short' })
}
