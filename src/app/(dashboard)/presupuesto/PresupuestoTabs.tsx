'use client'

import { useState, type ReactNode } from 'react'

type TabKey = 'mensual' | 'aguinaldo' | 'mejorasCasa'

// The page used to stack three unrelated submodules (mensual budget table,
// aguinaldo planning, mejoras de casa kanban) in one long scroll even
// though none of them share data or a time scope in common — split into
// tabs instead, same treatment as /inversiones (PortfolioTabs) and /progreso.
export function PresupuestoTabs({
  mensual, aguinaldo, mejorasCasa,
}: {
  mensual: ReactNode
  aguinaldo: ReactNode
  mejorasCasa: ReactNode
}) {
  const [tab, setTab] = useState<TabKey>('mensual')

  const tabs: { k: TabKey; l: string }[] = [
    { k: 'mensual', l: 'Mensual' },
    { k: 'aguinaldo', l: '🎄 Aguinaldo' },
    { k: 'mejorasCasa', l: '🏠 Mejoras de casa' },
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

      {tab === 'mensual' && mensual}
      {tab === 'aguinaldo' && aguinaldo}
      {tab === 'mejorasCasa' && mejorasCasa}
    </div>
  )
}
