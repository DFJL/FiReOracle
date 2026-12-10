'use client'

import Link from 'next/link'
import { Inbox, CreditCard } from 'lucide-react'

// Bandeja and Tarjetas are kept as two separate pages (each with its own
// data fetching) on purpose — a statement email detected in Bandeja routes
// into /tarjetas's existing draft/review flow instead of the two modules
// being merged into one long page. This tab bar is just quick side-by-side
// navigation between them, not a shared component tree.
export function ModuleTabs({ active }: { active: 'bandeja' | 'tarjetas' }) {
  const tabs = [
    { key: 'bandeja' as const, href: '/movimientos', label: 'Bandeja', icon: Inbox },
    { key: 'tarjetas' as const, href: '/tarjetas', label: 'Tarjetas', icon: CreditCard },
  ]

  return (
    <div className="flex gap-1 p-1 bg-white/[0.03] border border-white/[0.06] rounded-xl w-fit">
      {tabs.map(t => {
        const Icon = t.icon
        const isActive = t.key === active
        return (
          <Link key={t.key} href={t.href}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${
              isActive ? 'bg-[#a3e635]/15 text-[#a3e635]' : 'text-zinc-500 hover:text-zinc-300'
            }`}>
            <Icon size={13} />
            {t.label}
          </Link>
        )
      })}
    </div>
  )
}
