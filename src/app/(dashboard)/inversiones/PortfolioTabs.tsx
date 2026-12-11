'use client'

import { useState, type ReactNode } from 'react'

type TabKey = 'resumen' | 'historial' | 'analisis' | 'bienesRaices'

// The page used to be one long scroll through every section (balances →
// historial → rendimiento → análisis → modelo → bienes raíces) — split into
// tabs so each chart gets more room instead of being squeezed to fit
// everything above the fold, same treatment as /progreso.
export function PortfolioTabs({
  resumen, historial, analisis, bienesRaices,
}: {
  resumen: ReactNode
  historial: ReactNode
  analisis: ReactNode
  bienesRaices: ReactNode | null
}) {
  const [tab, setTab] = useState<TabKey>('resumen')

  const tabs: { k: TabKey; l: string }[] = [
    { k: 'resumen', l: 'Resumen' },
    { k: 'historial', l: 'Historial y rendimiento' },
    { k: 'analisis', l: 'Análisis y modelo' },
    ...(bienesRaices ? [{ k: 'bienesRaices' as const, l: 'Bienes raíces' }] : []),
  ]

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-1 bg-white/[0.02] rounded-xl p-1 border border-white/[0.04] overflow-x-auto">
        {tabs.map(t => (
          <button key={t.k} onClick={() => setTab(t.k)}
            className={`px-3 py-1.5 rounded-lg text-[10px] font-black whitespace-nowrap transition-all ${
              tab === t.k ? 'bg-white/[0.10] text-zinc-200' : 'text-zinc-500 hover:text-zinc-300'
            }`}>
            {t.l}
          </button>
        ))}
      </div>

      {tab === 'resumen' && <div className="space-y-8">{resumen}</div>}
      {tab === 'historial' && <div className="space-y-8">{historial}</div>}
      {tab === 'analisis' && <div className="space-y-8">{analisis}</div>}
      {tab === 'bienesRaices' && bienesRaices && <div className="space-y-8">{bienesRaices}</div>}
    </div>
  )
}
