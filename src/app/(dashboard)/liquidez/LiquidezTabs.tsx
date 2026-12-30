'use client'

import { useState } from 'react'
import { EnvelopeSection } from './EnvelopeSection'
import { SobresEvolucionSection } from './SobresEvolucionSection'
import { SelfLoansSection } from './SelfLoansSection'
import type { Envelope, SubEnvelope, SelfLoan, SobreEvolucion } from './page'
import type { FinancialAccountDetail } from '@/app/actions/financialAccounts'

const TABS = [
  { k: 'sobres' as const, l: 'Sobres' },
  { k: 'evolucion' as const, l: 'Evolución' },
  { k: 'prestamos' as const, l: 'Autopréstamos' },
]

export function LiquidezTabs({
  rootEnvelopes, leafEnvelopes, accounts, stablecoinExtra, sobresEvolucion, loans,
}: {
  rootEnvelopes: Envelope[]
  leafEnvelopes: (Envelope | SubEnvelope)[]
  accounts: FinancialAccountDetail[]
  stablecoinExtra: number
  sobresEvolucion: SobreEvolucion[]
  loans: SelfLoan[]
}) {
  const [tab, setTab] = useState<typeof TABS[number]['k']>('sobres')
  const now = new Date()
  const monthLabel = now.toLocaleDateString('es-CR', { month: 'long', year: 'numeric' }).toUpperCase()

  return (
    <div className="space-y-5">
      <div>
        <p className="text-[9px] font-black text-[#a3e635]/60 tracking-[0.22em] uppercase mb-1">
          Fire Oracle · {monthLabel}
        </p>
        <p className="text-3xl font-black text-white tracking-tight leading-none">Liquidez</p>
      </div>

      <div className="flex items-center gap-1 bg-white/[0.02] rounded-xl p-1 border border-white/[0.04] overflow-x-auto">
        {TABS.map(t => (
          <button key={t.k} onClick={() => setTab(t.k)}
            className={`px-3 py-1.5 rounded-lg text-[10px] font-black whitespace-nowrap transition-all ${
              tab === t.k ? 'bg-white/[0.10] text-zinc-200' : 'text-zinc-500 hover:text-zinc-300'
            }`}>
            {t.l}
          </button>
        ))}
      </div>

      {tab === 'sobres' && (
        <EnvelopeSection envelopes={rootEnvelopes} leafEnvelopes={leafEnvelopes} accounts={accounts} stablecoinExtra={stablecoinExtra} />
      )}
      {tab === 'evolucion' && <SobresEvolucionSection sobres={sobresEvolucion} />}
      {tab === 'prestamos' && <SelfLoansSection loans={loans} envelopes={leafEnvelopes as Envelope[]} />}
    </div>
  )
}
