import { getTrendInsightHistory } from '@/app/actions/expenseTrends'
import { displayCategory } from './categoryUtils'

function fmtCRC(n: number) {
  return new Intl.NumberFormat('es-CR', { style: 'currency', currency: 'CRC', maximumFractionDigits: 0 }).format(n)
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('es-CR', { day: 'numeric', month: 'short' })
}

// Visible record of what the AlertsServer trend detector has caught over
// time — the banner itself only ever shows what's open right now, so without
// this there'd be no way to see "comida fuera subió hace 2 semanas y ya se
// resolvió" once it's no longer active.
export async function TrendInsightsHistory() {
  const history = await getTrendInsightHistory(20)
  if (history.length === 0) return null

  return (
    <div className="bg-white/[0.03] rounded-2xl border border-white/[0.06] p-5 space-y-3">
      <div>
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-0.5">
          Tendencias de estilo de vida
        </p>
        <p className="text-[9px] text-zinc-600">
          Comida fuera, entretenimiento, gimnasio, etc. — detectado automáticamente cuando el último mes se desvía ≥25% de tu promedio reciente
        </p>
      </div>
      <div className="space-y-1.5">
        {history.map(t => {
          const isOpen = !t.resolved_at
          const label = displayCategory(t.category_code)
          const pct = Math.abs(t.pct_change * 100).toFixed(0)
          const statusLabel = t.dismissed_at ? 'descartado' : isOpen ? 'activo' : 'resuelto'
          const statusColor = t.dismissed_at ? 'text-zinc-600' : isOpen ? (t.direction === 'up' ? 'text-amber-400' : 'text-[#a3e635]') : 'text-zinc-500'
          return (
            <div key={t.id} className="flex items-center justify-between gap-2 text-[10px] px-2.5 py-1.5 rounded-lg bg-white/[0.02]">
              <span className="text-zinc-300">
                {label} {t.direction === 'up' ? '↑' : '↓'} {pct}%
              </span>
              <span className="text-zinc-600">
                {fmtCRC(t.current_amount)} vs {fmtCRC(t.baseline_amount)}
              </span>
              <span className={`font-bold shrink-0 ${statusColor}`}>
                {statusLabel} · {fmtDate(t.detected_at)}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
