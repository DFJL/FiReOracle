'use client'

import { useState, useTransition } from 'react'
import type { SellPlan, SellPlanRung, RungTriggerType } from './buckets'
import {
  createSellPlan, deleteSellPlan, addRung, updateRung, deleteRung,
  markRungExecuted, unmarkRungExecuted,
} from '@/app/actions/cryptoSellPlans'
import { fmtUnitPriceUSD } from './PortfolioView'

type Props = {
  accountId: string
  symbol: string
  quantity: number
  avgCostUsd: number | null
  currentUnitPrice: number | null
  plan: SellPlan | null
}

function triggerLabel(r: Pick<SellPlanRung, 'trigger_type' | 'trigger_value'>): string {
  if (r.trigger_type === 'cost_recovery') return 'Recuperar costo'
  if (r.trigger_type === 'pct_gain') return `+${r.trigger_value}% ganancia`
  return `precio $${r.trigger_value}`
}

// Whether the rung's trigger has already crossed, given live price/gain —
// purely informational (never auto-executes; the user still trades by hand
// and marks it done).
function isTriggered(r: SellPlanRung, gainPct: number | null, currentUnitPrice: number | null, avgCostUsd: number | null): boolean {
  if (r.executed) return false
  if (r.trigger_type === 'pct_gain') return gainPct != null && r.trigger_value != null && gainPct >= r.trigger_value
  if (r.trigger_type === 'price') return currentUnitPrice != null && r.trigger_value != null && currentUnitPrice >= r.trigger_value
  if (r.trigger_type === 'cost_recovery') return gainPct != null && gainPct >= 0 && avgCostUsd != null && avgCostUsd > 0
  return false
}

const inputCls = 'bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-[#a3e635]/40'

export function SellPlanPanel({ accountId, symbol, quantity, avgCostUsd, currentUnitPrice, plan: initialPlan }: Props) {
  const [plan, setPlan] = useState(initialPlan)
  const [expanded, setExpanded] = useState(false)
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [addingOpen, setAddingOpen] = useState(false)
  const [newType, setNewType] = useState<RungTriggerType>('pct_gain')
  const [newValue, setNewValue] = useState('')
  const [newPct, setNewPct] = useState('')
  const [editingRungId, setEditingRungId] = useState<string | null>(null)
  const [executingRungId, setExecutingRungId] = useState<string | null>(null)
  const [execQty, setExecQty] = useState('')
  const [execPrice, setExecPrice] = useState('')
  const [execDate, setExecDate] = useState(() => new Date().toISOString().slice(0, 10))

  const gainPct = avgCostUsd != null && avgCostUsd > 0 && currentUnitPrice != null
    ? ((currentUnitPrice - avgCostUsd) / avgCostUsd) * 100
    : null

  function handleCreate() {
    setError(null)
    start(async () => {
      const res = await createSellPlan(accountId, symbol)
      if (res.error || !res.id) { setError(res.error ?? 'Error'); return }
      setPlan({ id: res.id, account_id: accountId, symbol, notes: null, rungs: [] })
      setExpanded(true)
    })
  }

  function handleDeletePlan() {
    if (!plan) return
    setError(null)
    start(async () => {
      const res = await deleteSellPlan(plan.id)
      if (res.error) { setError(res.error); return }
      setPlan(null)
      setExpanded(false)
    })
  }

  function resetAddForm() {
    setAddingOpen(false)
    setNewType('pct_gain')
    setNewValue('')
    setNewPct('')
  }

  function handleAddRung() {
    if (!plan) return
    setError(null)
    const trigger_value = newType === 'cost_recovery' ? null : Number(newValue)
    const sell_pct = newType === 'cost_recovery' ? null : Number(newPct)
    start(async () => {
      const res = await addRung({ plan_id: plan.id, trigger_type: newType, trigger_value, sell_pct })
      if (res.error || !res.id) { setError(res.error ?? 'Error'); return }
      setPlan(p => p ? {
        ...p,
        rungs: [...p.rungs, {
          id: res.id!, sort_order: p.rungs.length, trigger_type: newType, trigger_value, sell_pct,
          executed: false, executed_at: null, executed_qty: null, executed_price: null, notes: null,
        }],
      } : p)
      resetAddForm()
    })
  }

  function handleUpdateRung(rungId: string, patch: { trigger_type: RungTriggerType; trigger_value: number | null; sell_pct: number | null }) {
    setError(null)
    start(async () => {
      const res = await updateRung({ id: rungId, ...patch })
      if (res.error) { setError(res.error); return }
      setPlan(p => p ? { ...p, rungs: p.rungs.map(r => r.id === rungId ? { ...r, ...patch } : r) } : p)
      setEditingRungId(null)
    })
  }

  function handleDeleteRung(rungId: string) {
    setError(null)
    start(async () => {
      const res = await deleteRung(rungId)
      if (res.error) { setError(res.error); return }
      setPlan(p => p ? { ...p, rungs: p.rungs.filter(r => r.id !== rungId) } : p)
    })
  }

  function openExecuteForm(r: SellPlanRung) {
    setExecutingRungId(r.id)
    setExecQty(r.sell_pct != null ? String(+(quantity * r.sell_pct / 100).toFixed(6)) : '')
    setExecPrice(currentUnitPrice != null ? String(currentUnitPrice) : '')
    setExecDate(new Date().toISOString().slice(0, 10))
  }

  function handleMarkExecuted(rungId: string) {
    setError(null)
    const executed_qty = Number(execQty)
    const executed_price = Number(execPrice)
    start(async () => {
      const res = await markRungExecuted(rungId, { executed_qty, executed_price, executed_at: execDate })
      if (res.error) { setError(res.error); return }
      setPlan(p => p ? { ...p, rungs: p.rungs.map(r => r.id === rungId ? { ...r, executed: true, executed_qty, executed_price, executed_at: execDate } : r) } : p)
      setExecutingRungId(null)
    })
  }

  function handleUnmark(rungId: string) {
    setError(null)
    start(async () => {
      const res = await unmarkRungExecuted(rungId)
      if (res.error) { setError(res.error); return }
      setPlan(p => p ? { ...p, rungs: p.rungs.map(r => r.id === rungId ? { ...r, executed: false, executed_qty: null, executed_price: null, executed_at: null } : r) } : p)
    })
  }

  if (!plan) {
    return (
      <div className="pl-[76px] mt-1">
        <button onClick={handleCreate} disabled={pending}
          className="text-[9px] text-zinc-600 hover:text-[#a3e635] transition-colors disabled:opacity-40">
          + plan de venta
        </button>
        {error && <p className="text-[9px] text-rose-400 mt-0.5">{error}</p>}
      </div>
    )
  }

  const sortedRungs = [...plan.rungs].sort((a, b) => a.sort_order - b.sort_order)

  return (
    <div className="pl-[76px] mt-1">
      <button onClick={() => setExpanded(e => !e)}
        className="text-[9px] text-zinc-600 hover:text-zinc-300 transition-colors">
        {expanded ? '▾' : '▸'} plan de venta {plan.rungs.length > 0 && `(${plan.rungs.length})`}
      </button>

      {expanded && (
        <div className="mt-1.5 space-y-1 border-l border-white/[0.06] pl-2.5">
          {sortedRungs.map(r => {
            const triggered = isTriggered(r, gainPct, currentUnitPrice, avgCostUsd)
            const isEditing = editingRungId === r.id
            const isExecuting = executingRungId === r.id
            return (
              <div key={r.id} className={`rounded-lg px-2 py-1.5 ${triggered ? 'bg-[#a3e635]/10 border border-[#a3e635]/20' : 'bg-white/[0.02]'}`}>
                {isEditing ? (
                  <RungEditForm
                    rung={r}
                    onCancel={() => setEditingRungId(null)}
                    onSave={patch => handleUpdateRung(r.id, patch)}
                    pending={pending}
                  />
                ) : isExecuting ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input type="number" step="any" placeholder="cantidad" value={execQty} onChange={e => setExecQty(e.target.value)} className={`${inputCls} w-20`} />
                    <input type="number" step="any" placeholder="precio $" value={execPrice} onChange={e => setExecPrice(e.target.value)} className={`${inputCls} w-20`} />
                    <input type="date" value={execDate} onChange={e => setExecDate(e.target.value)} className={`${inputCls} w-32`} />
                    <button onClick={() => handleMarkExecuted(r.id)} disabled={pending}
                      className="text-[9px] font-bold text-[#a3e635] px-1.5 disabled:opacity-40">guardar</button>
                    <button onClick={() => setExecutingRungId(null)} className="text-[9px] text-zinc-600 px-1">cancelar</button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-zinc-300 font-medium">{triggerLabel(r)}</span>
                    <span className="text-[9px] text-zinc-600">
                      {r.sell_pct != null ? `vender ${r.sell_pct}%` : 'vender lo necesario para cubrir el costo'}
                    </span>
                    {triggered && <span className="text-[8px] font-black text-[#a3e635] uppercase tracking-wide">alcanzado</span>}
                    <div className="ml-auto flex items-center gap-1.5 shrink-0">
                      {r.executed ? (
                        <>
                          <span className="text-[9px] text-zinc-600 tabular-nums">
                            {r.executed_at} · {r.executed_qty} u. @ {r.executed_price != null ? fmtUnitPriceUSD(r.executed_price) : ''}
                          </span>
                          <button onClick={() => handleUnmark(r.id)} disabled={pending} className="text-[9px] text-zinc-600 hover:text-rose-400 disabled:opacity-40">revertir</button>
                        </>
                      ) : (
                        <>
                          <button onClick={() => openExecuteForm(r)} disabled={pending} className="text-[9px] text-[#a3e635]/80 hover:text-[#a3e635] disabled:opacity-40">ejecutado</button>
                          <button onClick={() => setEditingRungId(r.id)} disabled={pending} className="text-[9px] text-zinc-600 hover:text-zinc-300 disabled:opacity-40">editar</button>
                          <button onClick={() => handleDeleteRung(r.id)} disabled={pending} className="text-[9px] text-zinc-700 hover:text-rose-400 disabled:opacity-40">×</button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}

          {addingOpen ? (
            <div className="flex flex-wrap items-center gap-1.5 py-1">
              <select value={newType} onChange={e => setNewType(e.target.value as RungTriggerType)} className={inputCls}>
                <option value="pct_gain">% ganancia</option>
                <option value="price">precio objetivo</option>
                <option value="cost_recovery">recuperar costo</option>
              </select>
              {newType !== 'cost_recovery' && (
                <>
                  <input type="number" step="any" placeholder={newType === 'pct_gain' ? '% ej. 25' : 'precio $'} value={newValue} onChange={e => setNewValue(e.target.value)} className={`${inputCls} w-20`} />
                  <input type="number" step="any" placeholder="% a vender" value={newPct} onChange={e => setNewPct(e.target.value)} className={`${inputCls} w-20`} />
                </>
              )}
              <button onClick={handleAddRung} disabled={pending} className="text-[9px] font-bold text-[#a3e635] px-1.5 disabled:opacity-40">agregar</button>
              <button onClick={resetAddForm} className="text-[9px] text-zinc-600 px-1">cancelar</button>
            </div>
          ) : (
            <div className="flex items-center gap-3 pt-0.5">
              <button onClick={() => setAddingOpen(true)} className="text-[9px] text-zinc-600 hover:text-[#a3e635] transition-colors">+ peldaño</button>
              <button onClick={handleDeletePlan} disabled={pending} className="text-[9px] text-zinc-700 hover:text-rose-400 transition-colors disabled:opacity-40">eliminar plan</button>
            </div>
          )}

          {error && <p className="text-[9px] text-rose-400">{error}</p>}
        </div>
      )}
    </div>
  )
}

function RungEditForm({ rung, onCancel, onSave, pending }: {
  rung: SellPlanRung
  onCancel: () => void
  onSave: (patch: { trigger_type: RungTriggerType; trigger_value: number | null; sell_pct: number | null }) => void
  pending: boolean
}) {
  const [type, setType] = useState<RungTriggerType>(rung.trigger_type)
  const [value, setValue] = useState(rung.trigger_value != null ? String(rung.trigger_value) : '')
  const [pct, setPct] = useState(rung.sell_pct != null ? String(rung.sell_pct) : '')

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select value={type} onChange={e => setType(e.target.value as RungTriggerType)} className={inputCls}>
        <option value="pct_gain">% ganancia</option>
        <option value="price">precio objetivo</option>
        <option value="cost_recovery">recuperar costo</option>
      </select>
      {type !== 'cost_recovery' && (
        <>
          <input type="number" step="any" value={value} onChange={e => setValue(e.target.value)} className={`${inputCls} w-20`} />
          <input type="number" step="any" value={pct} onChange={e => setPct(e.target.value)} className={`${inputCls} w-20`} />
        </>
      )}
      <button
        onClick={() => onSave({ trigger_type: type, trigger_value: type === 'cost_recovery' ? null : Number(value), sell_pct: type === 'cost_recovery' ? null : Number(pct) })}
        disabled={pending}
        className="text-[9px] font-bold text-[#a3e635] px-1.5 disabled:opacity-40">guardar</button>
      <button onClick={onCancel} className="text-[9px] text-zinc-600 px-1">cancelar</button>
    </div>
  )
}
