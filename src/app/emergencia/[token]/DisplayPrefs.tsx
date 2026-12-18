'use client'

// Local to /emergencia — separate from the main app's useCurrency() since a
// family member here has no session and no localStorage in common with it.
// Also carries the "ocultar montos" privacy toggle (e.g. looking at this on
// a phone in public), which the main app doesn't have.

import { createContext, useContext, useState, type ReactNode } from 'react'
import { Eye, EyeOff } from 'lucide-react'

export type Currency = 'CRC' | 'USD'

type DisplayPrefsValue = {
  currency: Currency
  hidden: boolean
  rate: number
  toggleCurrency: () => void
  toggleHidden: () => void
}

const DisplayPrefsContext = createContext<DisplayPrefsValue | null>(null)
const CURRENCY_KEY = 'emergencia:currency'
const HIDDEN_KEY = 'emergencia:hidden'

export function DisplayPrefsProvider({ rate, children }: { rate: number; children: ReactNode }) {
  const [currency, setCurrency] = useState<Currency>(() => {
    if (typeof window === 'undefined') return 'CRC'
    try { return localStorage.getItem(CURRENCY_KEY) === 'USD' ? 'USD' : 'CRC' } catch { return 'CRC' }
  })
  const [hidden, setHidden] = useState(() => {
    if (typeof window === 'undefined') return false
    try { return localStorage.getItem(HIDDEN_KEY) === '1' } catch { return false }
  })

  function toggleCurrency() {
    setCurrency(c => {
      const next: Currency = c === 'CRC' ? 'USD' : 'CRC'
      try { localStorage.setItem(CURRENCY_KEY, next) } catch { /* per-viewer convenience only */ }
      return next
    })
  }
  function toggleHidden() {
    setHidden(h => {
      const next = !h
      try { localStorage.setItem(HIDDEN_KEY, next ? '1' : '0') } catch { /* per-viewer convenience only */ }
      return next
    })
  }

  return (
    <DisplayPrefsContext.Provider value={{ currency, hidden, rate, toggleCurrency, toggleHidden }}>
      {children}
    </DisplayPrefsContext.Provider>
  )
}

export function useDisplayPrefs(): DisplayPrefsValue {
  const ctx = useContext(DisplayPrefsContext)
  if (!ctx) throw new Error('useDisplayPrefs must be used within DisplayPrefsProvider')
  return ctx
}

/** A money value, in `native` currency (defaults to CRC), shown in whichever currency/visibility the viewer picked. */
export function Amt({ value, native = 'CRC' as Currency, className }: { value: number; native?: Currency; className?: string }) {
  const { currency, hidden, rate } = useDisplayPrefs()
  if (hidden) return <span className={`tracking-widest ${className ?? ''}`}>••••••</span>

  const crc = native === 'CRC' ? value : value * rate
  const val = currency === 'CRC' ? crc : crc / rate
  const sym = currency === 'CRC' ? '₡' : '$'
  const abs = Math.abs(val)
  const text = abs >= 1_000_000
    ? `${sym}${(val / 1_000_000).toFixed(2)}M`
    : `${sym}${Math.round(val).toLocaleString('es-CR')}`
  return <span className={className}>{text}</span>
}

export function DisplayToggleBar() {
  const { currency, hidden, toggleCurrency, toggleHidden } = useDisplayPrefs()
  return (
    <div className="flex items-center gap-1.5">
      <button
        onClick={toggleCurrency}
        className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] border border-white/[0.08] text-xs font-bold hover:bg-white/[0.1] transition-colors"
        title="Cambiar colones/dólares"
      >
        {currency === 'CRC' ? '₡' : '$'}
      </button>
      <button
        onClick={toggleHidden}
        className="p-1.5 rounded-lg bg-white/[0.06] border border-white/[0.08] hover:bg-white/[0.1] transition-colors"
        title={hidden ? 'Mostrar montos' : 'Ocultar montos'}
      >
        {hidden ? <EyeOff size={14} className="text-zinc-400" /> : <Eye size={14} className="text-zinc-400" />}
      </button>
    </div>
  )
}

export function BucketBarChart({ data }: { data: { label: string; value: number }[] }) {
  const max = Math.max(...data.map(d => d.value), 1)
  return (
    <div className="rounded-xl bg-[#0d120d] border border-[#a3e635]/[0.10] p-3 space-y-2 mb-2">
      {data.map(({ label, value }) => {
        const pct = (value / max) * 100
        return (
          <div key={label} className="flex items-center gap-2">
            <span className="text-[10px] text-zinc-400 w-24 shrink-0 truncate text-right">{label}</span>
            <div className="flex-1 h-5 bg-white/[0.04] rounded-md overflow-hidden relative">
              <div className="h-full bg-[#a3e635]/60 rounded-md" style={{ width: `${pct}%` }} />
              <span className="absolute right-2 top-0 h-full flex items-center text-[9px] text-zinc-400 tabular-nums">
                <Amt value={value} />
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}
