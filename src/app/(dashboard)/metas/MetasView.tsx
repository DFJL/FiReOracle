'use client'

import { useState, useRef, useTransition } from 'react'
import Link from 'next/link'
import {
  createGoal, updateGoal, deleteGoal, logGoalCheckin, updateLifeVision,
  type GoalType, type GoalServes, type GoalTotalSource,
} from '@/app/actions/goals'
import { useCurrency, formatCurrency } from '@/lib/currency'
import type { ExchangeRate } from '@/lib/exchange-rate'

// ── Types ──────────────────────────────────────────────────────────────────────

type Goal = {
  id: string
  name: string
  goal_type: string
  target_amount_crc: number
  target_date: string | null
  manual_current_amount_crc: number | null
  linked_envelope_id: string | null
  linked_bucket_id: string | null
  linked_total_source: GoalTotalSource | null
  linked_loan_id: string | null
  reference_envelope_id: string | null
  reference_envelope_name: string | null
  reference_envelope_balance: number | null
  is_active: boolean
  sort_order: number | null
  current_amount: number
  monthly_rhythm: number
  last_checkin_date: string | null
  days_since_checkin: number | null
  serves: GoalServes | null
  trend: { date: string; value: number }[]
}

type Envelope = {
  id: string
  name: string
  color: string | null
}

type Bucket = {
  id: string
  name: string
  current_amount: number
  currency_code: string | null
}

type Loan = {
  id: string
  name: string
  lender: string
}

type Props = {
  goals: Goal[]
  envelopes: Envelope[]
  buckets: Bucket[]
  totalSources: Record<GoalTotalSource, number>
  loans: Loan[]
  lifeVision: string | null
  lifeAntiVision: string | null
  exchangeRate: ExchangeRate
}

const TOTAL_SOURCE_OPTIONS: { value: GoalTotalSource; label: string }[] = [
  { value: 'liquidez',    label: 'Liquidez (sobres + stablecoins)' },
  { value: 'inversiones', label: 'Inversiones (sin pensiones)' },
  { value: 'patrimonio',  label: 'Patrimonio neto' },
]

const SERVES_OPTIONS: { value: '' | GoalServes; label: string }[] = [
  { value: '',             label: 'Ninguna' },
  { value: 'vision',       label: 'Sirve a la Visión' },
  { value: 'anti_vision',  label: 'Sirve a la Anti-visión' },
]

// ── Constants ──────────────────────────────────────────────────────────────────

const GOAL_TYPES: { value: GoalType; label: string }[] = [
  { value: 'retirement', label: 'Retiro anticipado' },
  { value: 'purchase',   label: 'Compra' },
  { value: 'education',  label: 'Educación' },
  { value: 'emergency',  label: 'Fondo de emergencia' },
  { value: 'travel',     label: 'Viaje' },
  { value: 'other',      label: 'Otro' },
]

const GOAL_TYPE_MAP: Record<string, string> = Object.fromEntries(
  GOAL_TYPES.map(t => [t.value, t.label])
)

const MONTH_NAMES_ES = [
  'Ene','Feb','Mar','Abr','May','Jun',
  'Jul','Ago','Sep','Oct','Nov','Dic'
]

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtMonthYear(dateStr: string) {
  const d = new Date(dateStr + 'T12:00:00')
  return `${MONTH_NAMES_ES[d.getMonth()]} ${d.getFullYear()}`
}

// ── Empty form state ───────────────────────────────────────────────────────────

type FundingMode = 'envelope' | 'bucket' | 'total_source' | 'loan' | 'manual'

type FormState = {
  name: string
  goal_type: GoalType
  target_amount_crc: string
  target_date: string
  funding_mode: FundingMode
  linked_envelope_id: string
  linked_bucket_id: string
  linked_total_source: GoalTotalSource
  linked_loan_id: string
  manual_current_amount_crc: string
  reference_envelope_id: string
  serves: '' | GoalServes
}

function emptyForm(): FormState {
  return {
    name: '',
    goal_type: 'other',
    target_amount_crc: '',
    target_date: '',
    funding_mode: 'manual',
    linked_envelope_id: '',
    linked_bucket_id: '',
    linked_total_source: 'liquidez',
    linked_loan_id: '',
    manual_current_amount_crc: '',
    reference_envelope_id: '',
    serves: '',
  }
}

function goalToForm(g: Goal): FormState {
  let funding_mode: FundingMode = 'manual'
  if (g.linked_envelope_id) funding_mode = 'envelope'
  else if (g.linked_bucket_id) funding_mode = 'bucket'
  else if (g.linked_loan_id) funding_mode = 'loan'
  else if (g.linked_total_source) funding_mode = 'total_source'

  return {
    name: g.name,
    goal_type: g.goal_type as GoalType,
    target_amount_crc: g.target_amount_crc > 0 ? String(g.target_amount_crc) : '',
    target_date: g.target_date ?? '',
    funding_mode,
    linked_envelope_id: g.linked_envelope_id ?? '',
    linked_bucket_id: g.linked_bucket_id ?? '',
    linked_total_source: g.linked_total_source ?? 'liquidez',
    linked_loan_id: g.linked_loan_id ?? '',
    manual_current_amount_crc: g.manual_current_amount_crc != null ? String(g.manual_current_amount_crc) : '',
    reference_envelope_id: g.reference_envelope_id ?? '',
    serves: g.serves ?? '',
  }
}

// ── GoalTrendChart ───────────────────────────────────────────────────────────
// Shown when a goal is selected — how its value has actually moved over
// time (envelope_movements replayed monthly, a real net_worth_snapshots row,
// cumulative extra loan payments, or the goal's own checkin log, chosen in
// page.tsx to match whatever current_amount is backed by) — plus a dashed
// projection continuing from the last real point at the goal's own monthly
// rhythm, out to its target_date (or a year out, with no target_date to aim
// for). Points are placed by real elapsed time, not by index, so the
// projected segment lines up correctly against irregular real intervals.

const MS_PER_DAY_CHART = 86_400_000
const MS_PER_MONTH_CHART = MS_PER_DAY_CHART * 30.44

function GoalTrendChart({
  points, target, targetDate, monthlyRhythm, fmt,
}: {
  points: { date: string; value: number }[]
  target: number
  targetDate: string | null
  monthlyRhythm: number
  fmt: (v: number) => string
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  if (points.length < 2) {
    return <p className="text-[10px] text-zinc-600 italic py-2">Sin historial suficiente todavía para graficar la tendencia.</p>
  }

  const toT = (d: string) => new Date(d + 'T12:00:00').getTime()
  const lastReal = points[points.length - 1]
  const lastT = toT(lastReal.date)

  // Projection: a dashed continuation from the last real point, stepped
  // monthly at the goal's own rhythm — same "is this goal on track" figure
  // already shown as text elsewhere on the card, drawn out instead of just
  // stated. Skipped when there's no rhythm to extrapolate from.
  const projection: { date: string; value: number }[] = []
  if (monthlyRhythm !== 0) {
    const horizonMonths = targetDate
      ? Math.min(60, Math.max(1, Math.round((toT(targetDate) - lastT) / MS_PER_MONTH_CHART)))
      : 12
    for (let m = 0; m <= horizonMonths; m++) {
      const t = lastT + m * MS_PER_MONTH_CHART
      projection.push({ date: new Date(t).toISOString().slice(0, 10), value: lastReal.value + monthlyRhythm * m })
    }
  }

  // Hoverable/combined set — real points plus every projected point after
  // the shared first one, each tagged so the tooltip can say "(proyectado)".
  const hoverPoints = [
    ...points.map(p => ({ ...p, isProjected: false })),
    ...projection.slice(1).map(p => ({ ...p, isProjected: true })),
  ]
  const allT = hoverPoints.map(p => toT(p.date))
  const minT = Math.min(...allT)
  const maxT = Math.max(...allT)
  const tRange = maxT - minT || 1

  const W = 400, H = 130
  const padL = 8, padR = 8, padT = 10, padB = 18
  const chartW = W - padL - padR
  const chartH = H - padT - padB

  const values = hoverPoints.map(p => p.value)
  const maxV = Math.max(...values, target, 1)
  const minV = Math.min(...values, 0)
  const range = maxV - minV || 1

  const xOfT = (t: number) => padL + ((t - minT) / tRange) * chartW
  const xOf = (d: string) => xOfT(toT(d))
  const yOf = (v: number) => padT + chartH - ((v - minV) / range) * chartH
  const linePts = points.map(p => `${xOf(p.date).toFixed(1)},${yOf(p.value).toFixed(1)}`).join(' ')
  const projPts = projection.map(p => `${xOf(p.date).toFixed(1)},${yOf(p.value).toFixed(1)}`).join(' ')
  const fmtDate = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: 'numeric' })
  const fmtAxisDate = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('es-CR', { month: 'short', year: '2-digit' })

  // A handful of evenly time-spaced x-axis ticks across the whole span
  // (real history + projection) — fixed positions in time, not tied to
  // where an actual data point happens to fall, so the axis reads correctly
  // even over long sparse gaps (a checkin log) or the monthly-stepped
  // projection tail.
  const TICKS = 4
  const axisTicks = Array.from({ length: TICKS + 1 }, (_, i) => minT + (i / TICKS) * tRange)

  function handleMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return
    const svgX = ((e.clientX - rect.left) / rect.width) * W
    let closest = 0, minDist = Infinity
    hoverPoints.forEach((p, i) => {
      const d = Math.abs(xOf(p.date) - svgX)
      if (d < minDist) { minDist = d; closest = i }
    })
    setHoverIdx(closest)
  }

  const hovered = hoverIdx !== null ? hoverPoints[hoverIdx] : null

  return (
    <div className="relative mt-1">
      {hovered && (
        <div className="absolute z-10 pointer-events-none" style={{ left: `${(xOf(hovered.date) / W) * 100}%`, top: 0, transform: 'translateX(-50%)' }}>
          <div className={`bg-[#111811] border rounded-lg px-2 py-1.5 shadow-xl whitespace-nowrap text-[10px] ${hovered.isProjected ? 'border-sky-400/20' : 'border-[#a3e635]/20'}`}>
            <p className="text-zinc-500">{fmtDate(hovered.date)}{hovered.isProjected && <span className="text-sky-400/70"> (proyectado)</span>}</p>
            <p className={`font-black ${hovered.isProjected ? 'text-sky-400/70' : 'text-sky-400'}`}>{fmt(hovered.value)}</p>
          </div>
        </div>
      )}
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full cursor-crosshair" style={{ height: '130px' }}
        onMouseMove={handleMove} onMouseLeave={() => setHoverIdx(null)}>
        {target > 0 && (
          <>
            <line x1={padL} x2={W - padR} y1={yOf(target)} y2={yOf(target)}
              stroke="#a3e635" strokeOpacity={0.35} strokeWidth={1} strokeDasharray="3 3" />
            <text x={W - padR} y={yOf(target) - 2} textAnchor="end" fontSize="8" fill="#a3e635" opacity={0.7}>meta</text>
          </>
        )}
        {projection.length > 1 && (
          <>
            <line x1={xOf(lastReal.date)} x2={xOf(lastReal.date)} y1={padT} y2={padT + chartH}
              stroke="rgba(255,255,255,0.08)" strokeWidth={1} strokeDasharray="2 2" />
            <polyline points={projPts} fill="none" stroke="#38bdf8" strokeOpacity={0.4} strokeWidth={1.5}
              strokeDasharray="4 3" strokeLinejoin="round" strokeLinecap="round" />
            <text x={xOf(projection[projection.length - 1].date)} y={yOf(projection[projection.length - 1].value) - 5}
              textAnchor="end" fontSize="8" fill="#38bdf8" opacity={0.6}>proyección</text>
          </>
        )}
        <polyline points={linePts} fill="none" stroke="#38bdf8" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hovered === null && (
          <circle cx={xOf(lastReal.date)} cy={yOf(lastReal.value)} r={3} fill="#38bdf8" />
        )}
        {hovered !== null && (
          <>
            <line x1={xOf(hovered.date)} y1={padT} x2={xOf(hovered.date)} y2={padT + chartH}
              stroke="rgba(255,255,255,0.12)" strokeWidth={1} strokeDasharray="3 2" />
            <circle cx={xOf(hovered.date)} cy={yOf(hovered.value)} r={3.5}
              fill={hovered.isProjected ? '#0d120d' : '#38bdf8'}
              stroke="#38bdf8" strokeWidth={hovered.isProjected ? 1.5 : 1.5} />
          </>
        )}
        {axisTicks.map((t, i) => (
          <text key={i} x={xOfT(t)} y={H - 4} fontSize="8" fill="#3f3f46"
            textAnchor={i === 0 ? 'start' : i === TICKS ? 'end' : 'middle'}>
            {fmtAxisDate(new Date(t).toISOString().slice(0, 10))}
          </text>
        ))}
      </svg>
    </div>
  )
}

// ── GoalCard ──────────────────────────────────────────────────────────────────

const MILESTONES = [0.25, 0.5, 0.75, 1]

function GoalCard({
  goal,
  onEdit,
  onDelete,
  onCheckin,
  isPending,
  rate,
}: {
  goal: Goal
  onEdit: () => void
  onDelete: () => void
  onCheckin: (amount: number, note: string) => void
  isPending: boolean
  rate: number
}) {
  const [showCheckin, setShowCheckin] = useState(false)
  const [checkinAmount, setCheckinAmount] = useState('')
  const [checkinNote, setCheckinNote] = useState('')
  const [showTrend, setShowTrend] = useState(false)
  const { currency } = useCurrency()
  const fmt = (v: number) => formatCurrency(v, currency, rate, { compact: false })

  const isManual = !goal.linked_envelope_id && !goal.linked_bucket_id && !goal.linked_total_source && !goal.linked_loan_id
  const rawPct = goal.target_amount_crc > 0 ? goal.current_amount / goal.target_amount_crc : 0
  const pct = Math.min(rawPct, 1)
  const pctDisplay = (pct * 100).toFixed(1)

  // Reference envelope: purely informational — what applying its whole
  // balance toward this goal right now would do to its % funded, without
  // this envelope being the goal's actual current_amount.
  const refBalance = goal.reference_envelope_balance ?? 0
  const refPct = goal.target_amount_crc > 0
    ? Math.min((goal.current_amount + refBalance) / goal.target_amount_crc, 1) * 100
    : 0

  function submitCheckin(e: React.FormEvent) {
    e.preventDefault()
    const amount = parseFloat(checkinAmount)
    if (!Number.isFinite(amount)) return
    onCheckin(amount, checkinNote)
    setShowCheckin(false)
    setCheckinNote('')
  }

  // Projection
  let projectionEl: React.ReactNode = null
  if (goal.target_date && goal.monthly_rhythm > 0) {
    const today = new Date()
    const target = new Date(goal.target_date + 'T12:00:00')
    const monthsRemaining = Math.max(
      (target.getFullYear() - today.getFullYear()) * 12 +
      (target.getMonth() - today.getMonth()),
      0
    )
    const projected = goal.current_amount + goal.monthly_rhythm * monthsRemaining
    const onTrack = projected >= goal.target_amount_crc

    projectionEl = (
      <p className={`text-[10px] font-bold mt-1 ${onTrack ? 'text-[#a3e635]' : 'text-rose-400'}`}>
        {onTrack
          ? '✓ En camino'
          : `✗ Déficit de ${fmt(goal.target_amount_crc - projected)}`}
      </p>
    )
  } else if (goal.target_date && goal.monthly_rhythm === 0) {
    // Has target date but no rhythm data
    projectionEl = (
      <p className="text-[10px] text-zinc-600 mt-1">Sin historial de depósitos</p>
    )
  }

  return (
    <div className="bg-white/[0.03] border border-white/[0.06] rounded-2xl p-5 flex flex-col gap-3">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-black text-white leading-tight truncate">{goal.name}</h2>
          <div className="flex items-center gap-1.5 mt-1">
            <span className="inline-block px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-[0.12em] bg-white/[0.06] text-zinc-400">
              {GOAL_TYPE_MAP[goal.goal_type] ?? goal.goal_type}
            </span>
            {goal.serves && (
              <span className={`inline-block px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-[0.12em] ${
                goal.serves === 'vision' ? 'bg-[#a3e635]/10 text-[#a3e635]' : 'bg-rose-500/10 text-rose-400'
              }`}>
                {goal.serves === 'vision' ? '↗ Visión' : '↘ Anti-visión'}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {isManual && (
            <button
              onClick={() => setShowCheckin(v => !v)}
              disabled={isPending}
              className="px-2.5 py-1 text-[10px] font-black text-[#a3e635] hover:text-[#b4f040] bg-[#a3e635]/[0.08] hover:bg-[#a3e635]/[0.14] rounded-lg transition-colors disabled:opacity-40"
            >
              Actualizar
            </button>
          )}
          <button
            onClick={() => setShowTrend(v => !v)}
            disabled={isPending}
            className={`px-2.5 py-1 text-[10px] font-black rounded-lg transition-colors disabled:opacity-40 ${
              showTrend ? 'text-sky-300 bg-sky-400/[0.14]' : 'text-sky-400/80 hover:text-sky-300 bg-sky-400/[0.06] hover:bg-sky-400/[0.12]'
            }`}
          >
            📈 Tendencia
          </button>
          <button
            onClick={onEdit}
            disabled={isPending}
            className="px-2.5 py-1 text-[10px] font-black text-zinc-400 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] rounded-lg transition-colors disabled:opacity-40"
          >
            Editar
          </button>
          <button
            onClick={onDelete}
            disabled={isPending}
            className="px-2.5 py-1 text-[10px] font-black text-rose-400 hover:text-rose-300 bg-rose-500/[0.08] hover:bg-rose-500/[0.14] rounded-lg transition-colors disabled:opacity-40"
          >
            Eliminar
          </button>
        </div>
      </div>

      {/* Quick checkin form */}
      {showCheckin && (
        <form onSubmit={submitCheckin} className="bg-white/[0.04] border border-white/[0.08] rounded-xl p-3 space-y-2">
          <input
            type="number"
            required
            autoFocus
            value={checkinAmount}
            onChange={e => setCheckinAmount(e.target.value)}
            placeholder={`Capital actual (hoy: ${fmt(goal.current_amount)})`}
            className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-2 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40"
          />
          <input
            type="text"
            value={checkinNote}
            onChange={e => setCheckinNote(e.target.value)}
            placeholder="Nota (opcional)"
            className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-2 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={isPending}
              className="px-3 py-1.5 bg-[#a3e635] text-black text-[10px] font-black rounded-lg hover:bg-[#b4f040] transition-colors disabled:opacity-50"
            >
              Guardar
            </button>
            <button
              type="button"
              onClick={() => setShowCheckin(false)}
              disabled={isPending}
              className="px-3 py-1.5 text-[10px] font-bold text-zinc-400 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] rounded-lg transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      {showTrend && (
        <div className="bg-white/[0.02] border border-white/[0.06] rounded-xl p-2.5">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1">Tendencia</p>
          <GoalTrendChart
            points={goal.trend}
            target={goal.target_amount_crc}
            targetDate={goal.target_date}
            monthlyRhythm={goal.monthly_rhythm}
            fmt={fmt}
          />
        </div>
      )}

      {/* Amount display */}
      <div>
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1">Progreso</p>
        <p className="text-[10px] text-zinc-400">
          {fmt(goal.current_amount)}
          <span className="text-zinc-600"> de </span>
          {fmt(goal.target_amount_crc)}
        </p>

        {/* Progress bar */}
        <div className="mt-2 h-1.5 bg-white/[0.06] rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-700"
            style={{
              width: `${(pct * 100).toFixed(1)}%`,
              backgroundColor: pct >= 1 ? '#a3e635' : pct >= 0.5 ? '#84cc16' : '#4d7c0f',
            }}
          />
        </div>

        {/* Reference envelope — informational only, not part of current_amount */}
        {goal.reference_envelope_id && (
          <div className="mt-2 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.03] border border-white/[0.06]">
            <p className="text-[9px] text-zinc-500">
              💰 Sobre <span className="text-zinc-300 font-bold">{goal.reference_envelope_name}</span>: {fmt(refBalance)}
            </p>
            <p className="text-[9px] text-zinc-600 shrink-0">
              aplicarlo → <span className="text-[#a3e635] font-bold">{refPct.toFixed(0)}%</span>
            </p>
          </div>
        )}

        {/* Milestone badges */}
        <div className="flex gap-1.5 mt-2">
          {MILESTONES.map(m => {
            const hit = rawPct >= m
            return (
              <span
                key={m}
                className={`px-1.5 py-0.5 rounded text-[8px] font-black ${
                  hit ? 'bg-[#a3e635]/15 text-[#a3e635]' : 'bg-white/[0.04] text-zinc-600'
                }`}
              >
                {hit ? '✓ ' : ''}{Math.round(m * 100)}%
              </span>
            )
          })}
        </div>

        {/* Last updated (manual goals only) */}
        {isManual && (
          <p className={`text-[9px] mt-1.5 ${
            goal.days_since_checkin == null ? 'text-zinc-600'
              : goal.days_since_checkin > 30 ? 'text-amber-400'
              : 'text-zinc-600'
          }`}>
            {goal.days_since_checkin == null
              ? 'Sin actualizar'
              : goal.days_since_checkin === 0
                ? 'Actualizado hoy'
                : `Actualizado hace ${goal.days_since_checkin} día${goal.days_since_checkin === 1 ? '' : 's'}`}
          </p>
        )}
      </div>

      {/* % funded */}
      <div className="flex items-end justify-between gap-2">
        <p
          className="text-3xl font-black leading-none"
          style={{ color: pct >= 1 ? '#a3e635' : pct >= 0.5 ? '#84cc16' : '#71717a' }}
        >
          {pctDisplay}%
        </p>
        <div className="text-right">
          {goal.target_date && (
            <p className="text-[10px] text-zinc-500">
              Para {fmtMonthYear(goal.target_date)}
            </p>
          )}
          {projectionEl}
        </div>
      </div>
    </div>
  )
}

// ── GoalForm (create/edit modal) ───────────────────────────────────────────────

function GoalForm({
  initial,
  envelopes,
  buckets,
  totalSources,
  loans,
  rate,
  onCancel,
  onSubmit,
  isPending,
  submitLabel,
}: {
  initial: FormState
  envelopes: Envelope[]
  buckets: Bucket[]
  totalSources: Record<GoalTotalSource, number>
  loans: Loan[]
  rate: number
  onCancel: () => void
  onSubmit: (f: FormState) => void
  isPending: boolean
  submitLabel: string
}) {
  const [form, setForm] = useState<FormState>(initial)
  const { currency } = useCurrency()
  const fmt = (v: number) => formatCurrency(v, currency, rate, { compact: false })

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm(prev => ({ ...prev, [key]: value }))
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    onSubmit(form)
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-white/[0.03] border border-white/[0.08] rounded-2xl p-5 space-y-4"
    >
      {/* Nombre */}
      <div>
        <label className="block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1.5">
          Nombre
        </label>
        <input
          type="text"
          required
          value={form.name}
          onChange={e => set('name', e.target.value)}
          placeholder="Ej: Fondo de emergencia"
          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40 transition-colors"
        />
      </div>

      {/* Serves */}
      <div>
        <label className="block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1.5">
          A cuál sirve <span className="text-zinc-600 normal-case font-normal">— tu visión o tu anti-visión de vida</span>
        </label>
        <select
          value={form.serves}
          onChange={e => set('serves', e.target.value as '' | GoalServes)}
          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#a3e635]/40 transition-colors appearance-none"
        >
          {SERVES_OPTIONS.map(o => (
            <option key={o.value} value={o.value} className="bg-zinc-900">{o.label}</option>
          ))}
        </select>
      </div>

      {/* Tipo */}
      <div>
        <label className="block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1.5">
          Tipo de meta
        </label>
        <select
          value={form.goal_type}
          onChange={e => set('goal_type', e.target.value as GoalType)}
          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#a3e635]/40 transition-colors appearance-none"
        >
          {GOAL_TYPES.map(t => (
            <option key={t.value} value={t.value} className="bg-zinc-900">{t.label}</option>
          ))}
        </select>
      </div>

      {/* Monto objetivo */}
      <div>
        <label className="block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1.5">
          Monto objetivo (₡ CRC)
        </label>
        <input
          type="number"
          required
          min={1}
          value={form.target_amount_crc}
          onChange={e => set('target_amount_crc', e.target.value)}
          placeholder="Ej: 5000000"
          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40 transition-colors"
        />
      </div>

      {/* Fecha objetivo */}
      <div>
        <label className="block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1.5">
          Fecha objetivo <span className="text-zinc-600 normal-case font-normal">(opcional)</span>
        </label>
        <input
          type="date"
          value={form.target_date}
          onChange={e => set('target_date', e.target.value)}
          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#a3e635]/40 transition-colors"
        />
      </div>

      {/* Capital actual: radio options */}
      <div>
        <label className="block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-2">
          Capital actual
        </label>
        <div className="space-y-2">
          {/* Envelope option */}
          <label className="flex items-center gap-2.5 cursor-pointer group">
            <input
              type="radio"
              name="funding_mode"
              value="envelope"
              checked={form.funding_mode === 'envelope'}
              onChange={() => set('funding_mode', 'envelope')}
              className="accent-[#a3e635]"
            />
            <span className="text-xs text-zinc-300 group-hover:text-white transition-colors">
              Vinculado a sobre de ahorro
            </span>
          </label>
          {form.funding_mode === 'envelope' && (
            <div className="ml-5">
              <select
                value={form.linked_envelope_id}
                onChange={e => set('linked_envelope_id', e.target.value)}
                required={form.funding_mode === 'envelope'}
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40 transition-colors appearance-none"
              >
                <option value="" className="bg-zinc-900">Seleccionar sobre...</option>
                {envelopes.map(e => (
                  <option key={e.id} value={e.id} className="bg-zinc-900">{e.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Bucket option */}
          <label className="flex items-center gap-2.5 cursor-pointer group">
            <input
              type="radio"
              name="funding_mode"
              value="bucket"
              checked={form.funding_mode === 'bucket'}
              onChange={() => set('funding_mode', 'bucket')}
              className="accent-[#a3e635]"
            />
            <span className="text-xs text-zinc-300 group-hover:text-white transition-colors">
              Vinculado a bucket de ahorro
            </span>
          </label>
          {form.funding_mode === 'bucket' && (
            <div className="ml-5">
              <select
                value={form.linked_bucket_id}
                onChange={e => set('linked_bucket_id', e.target.value)}
                required={form.funding_mode === 'bucket'}
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40 transition-colors appearance-none"
              >
                <option value="" className="bg-zinc-900">Seleccionar bucket...</option>
                {buckets.map(b => (
                  <option key={b.id} value={b.id} className="bg-zinc-900">
                    {b.name} ({fmt(b.current_amount)})
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Loan option */}
          <label className="flex items-center gap-2.5 cursor-pointer group">
            <input
              type="radio"
              name="funding_mode"
              value="loan"
              checked={form.funding_mode === 'loan'}
              onChange={() => set('funding_mode', 'loan')}
              className="accent-[#a3e635]"
            />
            <span className="text-xs text-zinc-300 group-hover:text-white transition-colors">
              Abonos extra a un préstamo
            </span>
          </label>
          {form.funding_mode === 'loan' && (
            <div className="ml-5">
              <select
                value={form.linked_loan_id}
                onChange={e => set('linked_loan_id', e.target.value)}
                required={form.funding_mode === 'loan'}
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40 transition-colors appearance-none"
              >
                <option value="" className="bg-zinc-900">Seleccionar préstamo...</option>
                {loans.map(l => (
                  <option key={l.id} value={l.id} className="bg-zinc-900">{l.name} ({l.lender})</option>
                ))}
              </select>
              <p className="text-[9px] text-zinc-600 mt-1">
                Suma automáticamente los abonos extra (fuera de la cuota regular) de este préstamo, desde que se creó esta meta.
              </p>
            </div>
          )}

          {/* Total-source option */}
          <label className="flex items-center gap-2.5 cursor-pointer group">
            <input
              type="radio"
              name="funding_mode"
              value="total_source"
              checked={form.funding_mode === 'total_source'}
              onChange={() => set('funding_mode', 'total_source')}
              className="accent-[#a3e635]"
            />
            <span className="text-xs text-zinc-300 group-hover:text-white transition-colors">
              Vinculado a un total (Liquidez / Inversiones / Patrimonio)
            </span>
          </label>
          {form.funding_mode === 'total_source' && (
            <div className="ml-5">
              <select
                value={form.linked_total_source}
                onChange={e => set('linked_total_source', e.target.value as GoalTotalSource)}
                required={form.funding_mode === 'total_source'}
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40 transition-colors appearance-none"
              >
                {TOTAL_SOURCE_OPTIONS.map(o => (
                  <option key={o.value} value={o.value} className="bg-zinc-900">
                    {o.label} ({fmt(totalSources[o.value])})
                  </option>
                ))}
              </select>
              <p className="text-[9px] text-zinc-600 mt-1">
                Se actualiza solo con el total real — no hace falta registrar avances a mano.
              </p>
            </div>
          )}

          {/* Manual option */}
          <label className="flex items-center gap-2.5 cursor-pointer group">
            <input
              type="radio"
              name="funding_mode"
              value="manual"
              checked={form.funding_mode === 'manual'}
              onChange={() => set('funding_mode', 'manual')}
              className="accent-[#a3e635]"
            />
            <span className="text-xs text-zinc-300 group-hover:text-white transition-colors">
              Ingreso manual
            </span>
          </label>
          {form.funding_mode === 'manual' && (
            <div className="ml-5">
              <input
                type="number"
                min={0}
                value={form.manual_current_amount_crc}
                onChange={e => set('manual_current_amount_crc', e.target.value)}
                placeholder="Capital actual en ₡"
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40 transition-colors"
              />
            </div>
          )}
        </div>
      </div>

      {/* Sobre de referencia — solo informativo, no cambia el capital actual */}
      <div>
        <label className="block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1.5">
          Sobre de referencia <span className="text-zinc-600 normal-case font-normal">(opcional — para estimar el impacto potencial, ej. un abono extra)</span>
        </label>
        <select
          value={form.reference_envelope_id}
          onChange={e => set('reference_envelope_id', e.target.value)}
          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#a3e635]/40 transition-colors appearance-none"
        >
          <option value="" className="bg-zinc-900">— ninguno —</option>
          {envelopes.map(e => (
            <option key={e.id} value={e.id} className="bg-zinc-900">{e.name}</option>
          ))}
        </select>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 pt-1">
        <button
          type="submit"
          disabled={isPending}
          className="px-4 py-2 bg-[#a3e635] text-black text-xs font-black rounded-xl hover:bg-[#b4f040] transition-colors disabled:opacity-50"
        >
          {isPending ? 'Guardando...' : submitLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={isPending}
          className="px-4 py-2 text-xs font-bold text-zinc-400 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] rounded-xl transition-colors disabled:opacity-50"
        >
          Cancelar
        </button>
      </div>
    </form>
  )
}

// ── LifeVisionBanner ────────────────────────────────────────────────────────────

function LifeVisionBanner({ vision, antiVision }: { vision: string | null; antiVision: string | null }) {
  const [editing, setEditing] = useState(false)
  const [visionDraft, setVisionDraft] = useState(vision ?? '')
  const [antiDraft, setAntiDraft] = useState(antiVision ?? '')
  const [isPending, startTransition] = useTransition()
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  function save() {
    setErrorMsg(null)
    startTransition(async () => {
      const result = await updateLifeVision(visionDraft, antiDraft)
      if (result.error) setErrorMsg(result.error)
      else setEditing(false)
    })
  }

  if (!editing && !vision && !antiVision) {
    return (
      <button
        onClick={() => setEditing(true)}
        className="w-full text-left px-4 py-3 rounded-xl border border-dashed border-white/[0.1] text-xs text-zinc-500 hover:text-zinc-300 hover:border-white/[0.2] transition-colors"
      >
        + Escribí tu visión y anti-visión de vida (o hacelas en la{' '}
        <span className="text-[#a3e635]">Revisión anual</span>)
      </button>
    )
  }

  if (editing) {
    return (
      <div className="bg-white/[0.03] border border-white/[0.08] rounded-xl p-4 space-y-2">
        <input
          type="text"
          value={visionDraft}
          onChange={e => setVisionDraft(e.target.value)}
          placeholder="Visión — lo que estás construyendo"
          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 py-2 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40"
        />
        <input
          type="text"
          value={antiDraft}
          onChange={e => setAntiDraft(e.target.value)}
          placeholder="Anti-visión — lo que te niegas a que tu vida sea"
          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 py-2 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40"
        />
        {errorMsg && <p className="text-[10px] text-rose-400">{errorMsg}</p>}
        <div className="flex gap-2">
          <button
            onClick={save}
            disabled={isPending}
            className="px-3 py-1.5 bg-[#a3e635] text-black text-[10px] font-black rounded-lg hover:bg-[#b4f040] transition-colors disabled:opacity-50"
          >
            Guardar
          </button>
          <button
            onClick={() => { setEditing(false); setVisionDraft(vision ?? ''); setAntiDraft(antiVision ?? '') }}
            disabled={isPending}
            className="px-3 py-1.5 text-[10px] font-bold text-zinc-400 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] rounded-lg transition-colors disabled:opacity-50"
          >
            Cancelar
          </button>
        </div>
      </div>
    )
  }

  return (
    <button
      onClick={() => setEditing(true)}
      className="w-full text-left bg-white/[0.03] border border-white/[0.06] rounded-xl p-4 space-y-1 hover:border-white/[0.12] transition-colors"
    >
      {vision && (
        <p className="text-xs text-zinc-300 italic leading-snug">
          <span className="text-[#a3e635] not-italic font-black">↗ </span>{vision}
        </p>
      )}
      {antiVision && (
        <p className="text-xs text-zinc-500 italic leading-snug">
          <span className="text-rose-400 not-italic font-black">↘ </span>{antiVision}
        </p>
      )}
    </button>
  )
}

// ── Main View ─────────────────────────────────────────────────────────────────

export function MetasView({ goals, envelopes, buckets, totalSources, loans, lifeVision, lifeAntiVision, exchangeRate }: Props) {
  const [isPending, startTransition] = useTransition()
  const [showCreate, setShowCreate] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const rate = exchangeRate.sell

  function buildInput(form: FormState) {
    return {
      name: form.name,
      goal_type: form.goal_type,
      target_amount_crc: parseFloat(form.target_amount_crc) || 0,
      target_date: form.target_date || null,
      linked_envelope_id: form.funding_mode === 'envelope' ? form.linked_envelope_id || null : null,
      linked_bucket_id: form.funding_mode === 'bucket' ? form.linked_bucket_id || null : null,
      linked_total_source: form.funding_mode === 'total_source' ? form.linked_total_source : null,
      linked_loan_id: form.funding_mode === 'loan' ? form.linked_loan_id || null : null,
      manual_current_amount_crc:
        form.funding_mode === 'manual'
          ? parseFloat(form.manual_current_amount_crc) || 0
          : null,
      reference_envelope_id: form.reference_envelope_id || null,
      serves: form.serves || null,
    }
  }

  function handleCreate(form: FormState) {
    setErrorMsg(null)
    startTransition(async () => {
      const result = await createGoal(buildInput(form))
      if (result.error) {
        setErrorMsg(result.error)
      } else {
        setShowCreate(false)
      }
    })
  }

  function handleUpdate(id: string, form: FormState) {
    setErrorMsg(null)
    startTransition(async () => {
      const result = await updateGoal(id, { ...buildInput(form), is_active: true })
      if (result.error) {
        setErrorMsg(result.error)
      } else {
        setEditingId(null)
      }
    })
  }

  function handleCheckin(id: string, amount: number, note: string) {
    setErrorMsg(null)
    startTransition(async () => {
      const result = await logGoalCheckin(id, amount, note)
      if (result.error) setErrorMsg(result.error)
    })
  }

  function handleDelete(id: string, name: string) {
    if (!confirm(`¿Eliminar la meta "${name}"? Esta acción no se puede deshacer.`)) return
    setErrorMsg(null)
    startTransition(async () => {
      const result = await deleteGoal(id)
      if (result.error) setErrorMsg(result.error)
    })
  }

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[9px] font-black text-[#a3e635]/50 uppercase tracking-[0.18em]">Planificación</p>
          <h1 className="text-xl font-black text-white">Metas Financieras</h1>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/metas/revision"
            className="px-3 py-1.5 bg-white/[0.04] text-zinc-300 text-xs font-black rounded-xl hover:bg-white/[0.08] transition-colors"
          >
            Revisión anual
          </Link>
          {!showCreate && (
            <button
              onClick={() => { setShowCreate(true); setEditingId(null) }}
              className="px-3 py-1.5 bg-[#a3e635] text-black text-xs font-black rounded-xl hover:bg-[#b4f040] transition-colors"
            >
              + Nueva meta
            </button>
          )}
        </div>
      </div>

      {/* Life vision / anti-vision */}
      <LifeVisionBanner vision={lifeVision} antiVision={lifeAntiVision} />

      {/* Error banner */}
      {errorMsg && (
        <div className="px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-400">
          {errorMsg}
        </div>
      )}

      {/* Create form */}
      {showCreate && (
        <GoalForm
          initial={emptyForm()}
          envelopes={envelopes}
          buckets={buckets}
          totalSources={totalSources}
          loans={loans}
          rate={rate}
          onCancel={() => setShowCreate(false)}
          onSubmit={handleCreate}
          isPending={isPending}
          submitLabel="Crear meta"
        />
      )}

      {/* Empty state */}
      {goals.length === 0 && !showCreate && (
        <div className="flex flex-col items-center justify-center gap-4 py-20 text-center">
          <div className="w-16 h-16 rounded-2xl bg-white/[0.03] border border-white/[0.06] flex items-center justify-center">
            <span className="text-2xl">🎯</span>
          </div>
          <div>
            <p className="text-sm font-bold text-zinc-400">Sin metas todavía</p>
            <p className="text-xs text-zinc-600 mt-1">Crea tu primera meta financiera para comenzar a hacer seguimiento</p>
          </div>
          <button
            onClick={() => setShowCreate(true)}
            className="px-4 py-2 bg-[#a3e635] text-black text-xs font-black rounded-xl hover:bg-[#b4f040] transition-colors"
          >
            Crear primera meta
          </button>
        </div>
      )}

      {/* Goals grid */}
      {goals.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {goals.map(goal => (
            <div key={goal.id}>
              {editingId === goal.id ? (
                <GoalForm
                  initial={goalToForm(goal)}
                  envelopes={envelopes}
                  buckets={buckets}
                  totalSources={totalSources}
                  loans={loans}
                  rate={rate}
                  onCancel={() => setEditingId(null)}
                  onSubmit={form => handleUpdate(goal.id, form)}
                  isPending={isPending}
                  submitLabel="Guardar cambios"
                />
              ) : (
                <GoalCard
                  goal={goal}
                  onEdit={() => { setEditingId(goal.id); setShowCreate(false) }}
                  onDelete={() => handleDelete(goal.id, goal.name)}
                  onCheckin={(amount, note) => handleCheckin(goal.id, amount, note)}
                  isPending={isPending}
                  rate={rate}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
