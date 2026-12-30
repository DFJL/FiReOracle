'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import type { SobreEvolucion } from './page'
import { Section } from '@/components/ui/Section'
import { Sparkline } from '@/components/Sparkline'

function fmtCRC(n: number) {
  return `₡${Math.round(n).toLocaleString('es-CR')}`
}

function fmtSince(d: string) {
  return new Date(d + 'T12:00:00').toLocaleDateString('es-CR', { month: 'short', year: '2-digit' })
}

export function SobresEvolucionSection({ sobres }: { sobres: SobreEvolucion[] }) {
  const [custodioTab, setCustodioTab] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  if (sobres.length === 0) return null

  // First-appearance order, same convention used everywhere else this data
  // is grouped by custodio (e.g. EnvelopeSelect) — not alphabetical.
  const custodios = [...new Set(sobres.map(s => s.custodio))]
  const shown = (custodioTab ? sobres.filter(s => s.custodio === custodioTab) : sobres).slice(0, 15)
  const selectedSobre = sobres.find(s => s.name === selected) ?? null

  return (
    <Section
      title="Evolución de saldos"
      subtitle="Saldo actual y cómo se mueve cada sobre en el tiempo"
      sectionId="liquidez.evolucion-saldos"
      defaultOpen={false}
      accent="blue"
    >
      <p className="text-[9px] text-zinc-600 -mt-1 mb-2">
        Tocá un sobre para ver su gráfico detallado — el cambio es desde hace ~12 meses, o desde que empezó a trackearse, si es menos
      </p>

      {custodios.length > 1 && (
        <div className="flex gap-1 mb-2 overflow-x-auto">
          {[{ k: null, label: 'Todos' }, ...custodios.map(c => ({ k: c, label: c }))].map(t => (
            <button
              key={t.label}
              onClick={() => { setCustodioTab(t.k); setSelected(null) }}
              className={`px-2 py-1 rounded-md text-[9px] font-black uppercase tracking-wide whitespace-nowrap transition-colors ${
                custodioTab === t.k ? 'bg-blue-400/15 text-blue-300' : 'text-zinc-600 hover:text-zinc-400'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      <div className="space-y-0.5">
        {shown.map(s => {
          // Most envelopes are younger than the 12-month window, so there's
          // no "before" balance to diff against — change === balance isn't
          // a real trend, it's just the whole balance again. Only show it
          // as a delta when it's genuinely a change since some prior point.
          const isNew = Math.abs(s.change - s.balance) < 1
          const changeColor = s.change > 0 ? '#a3e635' : s.change < 0 ? '#f43f5e' : '#71717a'
          const trendColor = s.change > 0 ? '#a3e635' : s.change < 0 ? '#f43f5e' : '#60a5fa'
          const isSelected = selected === s.name
          return (
            <button
              key={s.name}
              onClick={() => setSelected(isSelected ? null : s.name)}
              className={`w-full flex items-center gap-2 text-left rounded-lg px-1.5 py-1.5 -mx-1.5 transition-colors ${
                isSelected ? 'bg-blue-400/[0.08]' : 'hover:bg-white/[0.03]'
              }`}
            >
              <span className="text-[10px] text-zinc-300 flex-1 min-w-0 truncate">{s.name}</span>
              <div className="text-right shrink-0">
                <p className="text-[10px] font-bold tabular-nums text-zinc-200">{fmtCRC(s.balance)}</p>
                <p className="text-[8px] tabular-nums" style={{ color: isNew ? '#52525b' : changeColor }}>
                  {isNew ? `nuevo · ${fmtSince(s.since)}` : `${s.change >= 0 ? '+' : ''}${fmtCRC(s.change)} desde ${fmtSince(s.since)}`}
                </p>
              </div>
              <div className="w-16 shrink-0 flex justify-end">
                <Sparkline
                  data={s.monthly}
                  color={trendColor}
                  width={60}
                  height={20}
                  label={s.name}
                  title={`Desde ${fmtSince(s.since)}: ${fmtCRC(s.monthly[0])} → hoy: ${fmtCRC(s.monthly[s.monthly.length - 1])}`}
                />
              </div>
            </button>
          )
        })}
      </div>

      {selectedSobre && (
        <EnvelopeDetailChart sobre={selectedSobre} onClose={() => setSelected(null)} />
      )}
    </Section>
  )
}

function EnvelopeDetailChart({ sobre, onClose }: { sobre: SobreEvolucion; onClose: () => void }) {
  const [hovIdx, setHovIdx] = useState<number | null>(null)
  const { monthly, monthlyDates } = sobre
  if (monthly.length < 2) return null

  const color = sobre.change > 0 ? '#a3e635' : sobre.change < 0 ? '#f43f5e' : '#60a5fa'
  const max = Math.max(...monthly, 0)
  const min = Math.min(...monthly, 0)
  const range = max - min || 1
  const n = monthly.length
  const xPct = (i: number) => (n > 1 ? (i / (n - 1)) * 100 : 50)
  const yPct = (v: number) => 100 - ((v - min) / range) * 100
  const linePts = monthly.map((v, i) => `${xPct(i)},${yPct(v)}`).join(' ')
  const areaPts = `${xPct(0)},100 ${linePts} ${xPct(n - 1)},100`
  const hov = hovIdx !== null ? monthly[hovIdx] : null

  // Only label every Nth month so labels don't collide when there are many.
  const labelEvery = Math.max(1, Math.ceil(n / 6))

  return (
    <div className="mt-3 rounded-xl bg-white/[0.02] border border-white/[0.06] p-3 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[10px] font-black text-zinc-300 truncate">{sobre.name}</p>
        <button onClick={onClose} className="text-zinc-600 hover:text-zinc-300 transition-colors shrink-0 ml-2">
          <X size={12} />
        </button>
      </div>

      <div className="relative h-32">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
          <polygon points={areaPts} fill={color} opacity={0.12} />
          <polyline points={linePts} fill="none" stroke={color} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {hovIdx !== null && (
            <line x1={xPct(hovIdx)} x2={xPct(hovIdx)} y1={0} y2={100} stroke="white" strokeOpacity={0.12} vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {hovIdx !== null && (
          <div
            className="absolute w-2 h-2 rounded-full -translate-x-1/2 -translate-y-1/2 pointer-events-none"
            style={{ left: `${xPct(hovIdx)}%`, top: `${yPct(monthly[hovIdx])}%`, backgroundColor: color }}
          />
        )}
        <div className="absolute inset-0 flex">
          {monthly.map((_, i) => (
            <div key={i} className="flex-1 h-full" onMouseEnter={() => setHovIdx(i)} onMouseLeave={() => setHovIdx(null)} />
          ))}
        </div>
      </div>

      <div className="flex text-[8px] text-zinc-700 px-0.5">
        {monthlyDates.map((d, i) => (
          <span key={i} className="flex-1 text-center truncate">
            {i % labelEvery === 0 || i === n - 1 ? fmtSince(d) : ''}
          </span>
        ))}
      </div>

      <div className="rounded-lg bg-black/20 px-3 py-2 min-h-[38px] flex items-center justify-between">
        {hov !== null && hovIdx !== null ? (
          <>
            <span className="text-[9px] text-zinc-500">{fmtSince(monthlyDates[hovIdx])}</span>
            <span className="text-xs font-black tabular-nums" style={{ color }}>{fmtCRC(hov)}</span>
          </>
        ) : (
          <span className="text-[9px] text-zinc-700">Pasá el mouse sobre el gráfico para ver el saldo de cada mes</span>
        )}
      </div>
    </div>
  )
}
