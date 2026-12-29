'use client'

import { useState, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ChevronLeft, ChevronRight, Pencil } from 'lucide-react'
import { upsertBudget } from '@/app/actions/budgets'
import { Section, type SectionAccent } from '@/components/ui/Section'
import { Sparkline } from '@/components/Sparkline'

export type AnnualBudgetMonth = { month: number; planned: number; actual: number }
export type AnnualBudgetRow = {
  category: string
  budgetType: 'expense' | 'savings' | 'income'
  sortOrder: number
  envelopeId: string | null
  autoTxCategoryCode: string | null
  autoTxAccountId: string | null
  months: AnnualBudgetMonth[]
}
export type AnnualBudget = { year: number; rows: AnnualBudgetRow[] }

const MONTH_LABELS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']
// One hue per section, reused both as the Section header accent and as the
// heatmap's single sequential ramp (via opacity) — never mixed with another
// section's hue, so intensity never reads as a different category.
const SECTIONS: { key: AnnualBudgetRow['budgetType']; label: string; accent: SectionAccent; heatHex: string }[] = [
  { key: 'expense', label: 'Gastos', accent: 'rose', heatHex: '#fb7185' },
  { key: 'savings', label: 'Ahorros / Inversión', accent: 'blue', heatHex: '#60a5fa' },
  { key: 'income', label: 'Ingresos esperados', accent: 'lime', heatHex: '#a3e635' },
]

function fmt(n: number) {
  if (Math.abs(n) >= 1_000_000) return `₡${(n / 1_000_000).toFixed(1)}M`
  if (Math.abs(n) >= 1_000)     return `₡${Math.round(n / 1_000)}K`
  return `₡${Math.round(n)}`
}

function hexToRgba(hex: string, alpha: number) {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

// Heat is normalized PER ROW (own category's max, not the whole grid) —
// a ₡50K rubro and a ₡2M rubro each get their own light→dark range, same
// principle the Sparkline already uses so every row's shape reads on its
// own terms instead of flattening next to a much bigger line.
function heatBg(actual: number, rowMax: number, heatHex: string) {
  if (rowMax <= 0 || actual <= 0) return undefined
  const intensity = Math.min(1, actual / rowMax)
  return hexToRgba(heatHex, intensity * 0.38)
}

// Inverted for income — a healthy income line runs AT OR ABOVE plan, not under it.
function actualCls(planned: number, actual: number, budgetType: AnnualBudgetRow['budgetType']) {
  if (planned <= 0) return 'text-zinc-400'
  const pct = actual / planned
  if (budgetType === 'income') return pct >= 0.9 ? 'text-[#a3e635]' : pct >= 0.6 ? 'text-amber-400' : 'text-rose-400'
  if (pct >= 1)   return 'text-rose-400'
  if (pct >= 0.8) return 'text-amber-400'
  return 'text-zinc-300'
}

type EditingCell = { category: string; budgetType: string; month: number }

export function PresupuestoAnualGrid({ annualBudget }: { annualBudget: AnnualBudget }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [isPending, startTransition] = useTransition()
  const [editing, setEditing] = useState<EditingCell | null>(null)
  const [editVal, setEditVal] = useState('')

  const { year, rows } = annualBudget

  function navigateYear(delta: number) {
    const params = new URLSearchParams(searchParams.toString())
    params.set('gy', String(year + delta))
    router.push(`/presupuesto?${params.toString()}`)
  }

  function yearTotal(row: AnnualBudgetRow, key: 'planned' | 'actual') {
    return row.months.reduce((s, m) => s + m[key], 0)
  }

  function startEdit(row: AnnualBudgetRow, month: number) {
    const cell = row.months.find(m => m.month === month)
    setEditing({ category: row.category, budgetType: row.budgetType, month })
    setEditVal(cell ? String(Math.round(cell.planned)) : '')
  }

  function saveEdit(row: AnnualBudgetRow, month: number) {
    const total = parseFloat(editVal) || 0
    const half = total / 2
    const effectiveFrom = `${year}-${String(month).padStart(2, '0')}-01`
    startTransition(async () => {
      await upsertBudget(
        row.category, half, half, row.budgetType,
        row.envelopeId, row.autoTxCategoryCode, row.autoTxAccountId,
        effectiveFrom,
      )
      setEditing(null)
      router.refresh()
    })
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-[11px] text-zinc-500 max-w-md">
          Gasto real por mes — el color de fondo marca los meses más fuertes de cada rubro, la tendencia resume su forma en el año. Hacé clic en el plan de una celda para cambiarlo desde ese mes en adelante — el real se sigue editando por quincena en la vista Mensual.
        </p>
        <div className="flex items-center gap-1 shrink-0">
          <button onClick={() => navigateYear(-1)}
            className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white transition-colors">
            <ChevronLeft size={16} />
          </button>
          <span className="text-sm font-semibold text-white min-w-[50px] text-center">{year}</span>
          <button onClick={() => navigateYear(1)}
            className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white transition-colors">
            <ChevronRight size={16} />
          </button>
        </div>
      </div>

      {SECTIONS.map(({ key, label, accent, heatHex }) => {
        const sectionRows = rows.filter(r => r.budgetType === key)
        if (sectionRows.length === 0) return null
        return (
          <Section
            key={key}
            title={label}
            subtitle={`${sectionRows.length} rubro${sectionRows.length !== 1 ? 's' : ''}`}
            sectionId={`presupuesto.anual.${key}`}
            defaultOpen={false}
            accent={accent}
            bodyClassName="!px-0 !pb-0"
          >
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="text-zinc-500">
                    <th className="sticky left-0 bg-[#0d120d] px-3 py-2 text-left font-black uppercase tracking-wider whitespace-nowrap z-10">Rubro</th>
                    {MONTH_LABELS.map(l => <th key={l} className="px-2 py-2 text-right font-black uppercase tracking-wider whitespace-nowrap">{l}</th>)}
                    <th className="px-3 py-2 text-right font-black uppercase tracking-wider whitespace-nowrap">Año</th>
                    <th className="px-3 py-2 text-right font-black uppercase tracking-wider whitespace-nowrap">Tendencia</th>
                  </tr>
                </thead>
                <tbody>
                  {sectionRows.map(row => {
                    const rowMax = Math.max(...row.months.map(m => m.actual), 0)
                    const trend = row.months.map(m => m.actual)
                    return (
                      <tr key={row.category} className="border-t border-white/[0.06] hover:bg-white/[0.02] group">
                        <td className="sticky left-0 bg-[#0d120d] group-hover:bg-white/[0.02] px-3 py-1.5 text-zinc-300 font-medium whitespace-nowrap">
                          {row.category}
                        </td>
                        {row.months.map(m => {
                          const isEditing = editing?.category === row.category && editing.budgetType === row.budgetType && editing.month === m.month
                          return (
                            <td key={m.month} className="px-2 py-1.5 text-right align-top"
                              style={{ backgroundColor: heatBg(m.actual, rowMax, heatHex) }}>
                              {isEditing ? (
                                <input
                                  autoFocus type="number" value={editVal}
                                  onChange={e => setEditVal(e.target.value)}
                                  onBlur={() => saveEdit(row, m.month)}
                                  onKeyDown={e => { if (e.key === 'Enter') saveEdit(row, m.month); if (e.key === 'Escape') setEditing(null) }}
                                  className="w-16 bg-white/[0.08] border border-[#a3e635]/40 rounded px-1 py-0.5 text-right text-white text-[11px] tabular-nums focus:outline-none"
                                />
                              ) : (
                                <div className="flex flex-col items-end">
                                  <button
                                    onClick={() => startEdit(row, m.month)}
                                    disabled={isPending}
                                    className="text-[9px] text-zinc-600 hover:text-[#a3e635] tabular-nums flex items-center gap-0.5 group/plan"
                                  >
                                    {fmt(m.planned)}
                                    <Pencil size={8} className="opacity-0 group-hover/plan:opacity-100" />
                                  </button>
                                  <span className={`font-bold tabular-nums ${actualCls(m.planned, m.actual, row.budgetType)}`}>
                                    {fmt(m.actual)}
                                  </span>
                                </div>
                              )}
                            </td>
                          )
                        })}
                        <td className="px-3 py-1.5 text-right align-top">
                          <div className="flex flex-col items-end">
                            <span className="text-[9px] text-zinc-600 tabular-nums">{fmt(yearTotal(row, 'planned'))}</span>
                            <span className="font-black tabular-nums text-white">{fmt(yearTotal(row, 'actual'))}</span>
                          </div>
                        </td>
                        <td className="px-3 py-1.5 align-top">
                          <div className="flex justify-end">
                            <Sparkline
                              data={trend}
                              color={heatHex}
                              label={row.category}
                              title={`Real por mes en ${year}: ${fmt(Math.min(...trend))} – ${fmt(Math.max(...trend))}`}
                              width={56}
                              height={20}
                            />
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Section>
        )
      })}
    </div>
  )
}
