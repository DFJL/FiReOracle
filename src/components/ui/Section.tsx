'use client'

import { useEffect, useId, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

export type SectionAccent = 'neutral' | 'lime' | 'amber' | 'blue' | 'rose'

const ACCENTS: Record<SectionAccent, { border: string; bg: string; label: string }> = {
  neutral: { border: 'border-white/[0.06]', bg: 'bg-white/[0.03]', label: 'text-zinc-500' },
  lime: { border: 'border-[#a3e635]/[0.10]', bg: 'bg-[#a3e635]/[0.04]', label: 'text-[#a3e635]/80' },
  amber: { border: 'border-amber-400/[0.12]', bg: 'bg-amber-400/[0.04]', label: 'text-amber-400/80' },
  blue: { border: 'border-blue-400/[0.12]', bg: 'bg-blue-400/[0.04]', label: 'text-blue-400/80' },
  rose: { border: 'border-rose-400/[0.12]', bg: 'bg-rose-400/[0.04]', label: 'text-rose-400/80' },
}

const STORAGE_PREFIX = 'fo-section-open:'

type SectionProps = {
  title: string
  subtitle?: string
  /** Stable, unique key for remembering open/closed state across visits (e.g. "inversiones.bucket-cards"). */
  sectionId: string
  defaultOpen?: boolean
  /** Set false for a section that should never collapse (keeps the same shell/header look, no chevron). */
  collapsible?: boolean
  accent?: SectionAccent
  /** Extra controls rendered in the header, left of the chevron (e.g. a "Recalcular" button). Clicks inside don't toggle the section. */
  headerRight?: ReactNode
  className?: string
  bodyClassName?: string
  children: ReactNode
}

// Shared collapsible card shell — see FireOracle's section-consistency audit:
// every page used to hand-rolled its own border/bg/padding/chevron, each
// slightly different, and most didn't remember open/closed across visits.
// This fixes the shell once; defaultOpen is what server-rendered HTML shows
// before hydration, so a wrong guess just means the section un-collapses
// for a frame — never a hydration-mismatch warning.
export function Section({
  title,
  subtitle,
  sectionId,
  defaultOpen = true,
  collapsible = true,
  accent = 'neutral',
  headerRight,
  className = '',
  bodyClassName = '',
  children,
}: SectionProps) {
  const [open, setOpen] = useState(defaultOpen)
  const reactId = useId()
  const bodyId = `section-body-${reactId}`

  useEffect(() => {
    if (!collapsible) return
    try {
      const stored = localStorage.getItem(STORAGE_PREFIX + sectionId)
      // One-time sync from localStorage (an external system) on mount, so
      // the server-rendered defaultOpen never mismatches the client's first
      // paint — reading it in the initializer instead would re-run during
      // hydration and risk exactly that mismatch.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (stored === '0') setOpen(false)
      else if (stored === '1') setOpen(true)
    } catch { /* blocked/cleared storage — keep defaultOpen */ }
  }, [sectionId, collapsible])

  const toggle = () => {
    if (!collapsible) return
    setOpen(prev => {
      const next = !prev
      try { localStorage.setItem(STORAGE_PREFIX + sectionId, next ? '1' : '0') } catch { /* ignore */ }
      return next
    })
  }

  const a = ACCENTS[accent]

  return (
    <div className={`rounded-2xl border ${a.border} ${a.bg} overflow-hidden ${className}`}>
      <div
        role={collapsible ? 'button' : undefined}
        tabIndex={collapsible ? 0 : undefined}
        aria-expanded={collapsible ? open : undefined}
        aria-controls={collapsible ? bodyId : undefined}
        onClick={collapsible ? toggle : undefined}
        onKeyDown={collapsible ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() } } : undefined}
        className={`w-full flex items-center justify-between gap-3 px-4 py-3 text-left ${collapsible ? 'cursor-pointer hover:bg-white/[0.02] transition-colors' : ''}`}
      >
        <div className="min-w-0">
          <p className={`text-[9px] font-black uppercase tracking-[0.14em] truncate ${a.label}`}>{title}</p>
          {subtitle && <p className="text-[9px] text-zinc-600 mt-0.5">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
          {headerRight}
          {collapsible && (
            <ChevronDown size={14} className={`text-zinc-600 transition-transform ${open ? 'rotate-180' : ''}`} />
          )}
        </div>
      </div>
      {(open || !collapsible) && (
        <div id={bodyId} className={`px-4 pb-4 ${bodyClassName}`}>
          {children}
        </div>
      )}
    </div>
  )
}
