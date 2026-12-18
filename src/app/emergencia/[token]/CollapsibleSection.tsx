'use client'

import { useState, type ReactNode } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'

const ACCENT: Record<string, string> = {
  emerald: 'text-emerald-400',
  sky: 'text-sky-400',
  amber: 'text-amber-400',
  rose: 'text-rose-400',
  lime: 'text-[#a3e635]',
  zinc: 'text-zinc-500',
}

export function CollapsibleSection({
  title, icon: Icon, accent = 'zinc', defaultOpen = true, children,
}: {
  title: string
  icon: LucideIcon
  accent?: keyof typeof ACCENT
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)

  return (
    <section>
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between gap-2 py-1 -my-1"
      >
        <div className="flex items-center gap-2">
          <div className={`shrink-0 rounded-lg bg-white/[0.05] p-1.5 ${ACCENT[accent]}`}>
            <Icon size={13} />
          </div>
          <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600">{title}</h2>
        </div>
        <ChevronDown size={14} className={`text-zinc-600 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="mt-2">{children}</div>}
    </section>
  )
}
