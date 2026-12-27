'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { submitRatings, addRatingFormItem, type RatingFormItem, type RatingFormEnvelope } from '@/app/actions/homeImprovementRatings'

function fmtCRC(n: number) {
  return `₡${Math.round(n).toLocaleString('es-CR')}`
}
function fmtUSD(n: number) {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
function fmtMoney(amount: number, currencyCode: string) {
  return currencyCode === 'USD' ? fmtUSD(amount) : fmtCRC(amount)
}

export function RatingForm({ token, items, envelopes }: { token: string; items: RatingFormItem[]; envelopes: RatingFormEnvelope[] }) {
  const router = useRouter()
  const [values, setValues] = useState<Record<string, { urgency: number; impact: number }>>(
    () => Object.fromEntries(items.map(i => [i.id, i.myRating ?? { urgency: 3, impact: 3 }])),
  )
  const [isPending, startTransition] = useTransition()
  const [done, setDone] = useState(false)

  const [newTitle, setNewTitle] = useState('')
  const [newNotes, setNewNotes] = useState('')
  const [isAdding, startAddTransition] = useTransition()
  const [addError, setAddError] = useState<string | null>(null)

  // Items added after mount (via the form below + router.refresh()) arrive
  // in `items` without a matching `values` entry yet — fall back to the
  // item's own default instead of indexing a missing key.
  function getValue(item: RatingFormItem) {
    return values[item.id] ?? item.myRating ?? { urgency: 3, impact: 3 }
  }

  function setValue(itemId: string, field: 'urgency' | 'impact', value: number) {
    setValues(prev => ({ ...prev, [itemId]: { ...(prev[itemId] ?? { urgency: 3, impact: 3 }), [field]: value } }))
    setDone(false)
  }

  function submit() {
    startTransition(async () => {
      await submitRatings(token, items.map(i => ({ item_id: i.id, ...getValue(i) })))
      setDone(true)
    })
  }

  function addItem() {
    if (!newTitle.trim()) { setAddError('Poné un título'); return }
    setAddError(null)
    startAddTransition(async () => {
      const res = await addRatingFormItem(token, newTitle, newNotes.trim() || null)
      if (res.error) { setAddError(res.error); return }
      setNewTitle(''); setNewNotes('')
      router.refresh()
    })
  }

  // Grouped by sobre (rubro) so the current available budget shows right
  // next to the items it would fund — items with no sobre yet fall into
  // their own bucket at the end, with no budget line to show.
  const groups: { id: string | null; name: string; balance: number | null; items: RatingFormItem[] }[] = [
    ...envelopes.map(env => ({ id: env.id as string | null, name: env.name, balance: env.balance, items: items.filter(i => i.envelope_id === env.id) })),
    { id: null, name: 'Sin rubro asignado', balance: null, items: items.filter(i => !i.envelope_id) },
  ].filter(g => g.items.length > 0)

  return (
    <div className="space-y-4">
      {items.length === 0 ? (
        <p className="text-zinc-500 text-sm">No hay ítems pendientes para calificar ahora mismo.</p>
      ) : (
        groups.map(group => (
          <div key={group.id ?? 'none'} className="space-y-2">
            <div className="flex items-center justify-between px-0.5">
              <p className="text-[10px] font-black text-zinc-400 uppercase tracking-wider">💰 {group.name}</p>
              {group.balance != null && (
                <p className="text-[11px] font-bold text-sky-400 tabular-nums">presupuesto actual: {fmtCRC(group.balance)}</p>
              )}
            </div>
            {group.items.map(item => (
              <div key={item.id} className="rounded-xl bg-white/[0.03] border border-white/[0.08] p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[12px] text-zinc-100 font-semibold flex-1">{item.title}</p>
                  {item.estimated_amount != null && (
                    <span className="text-[10px] text-sky-400/80 font-bold tabular-nums shrink-0">{fmtMoney(item.estimated_amount, item.currency_code)}</span>
                  )}
                </div>
                {item.notes && <p className="text-[10px] text-zinc-500">{item.notes}</p>}
                <div className="flex gap-3">
                  <label className="flex-1 space-y-1">
                    <span className="text-[9px] text-zinc-500 uppercase tracking-wider">Urgencia</span>
                    <select value={getValue(item).urgency} onChange={e => setValue(item.id, 'urgency', parseInt(e.target.value))}
                      className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white">
                      {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                  <label className="flex-1 space-y-1">
                    <span className="text-[9px] text-zinc-500 uppercase tracking-wider">Importancia</span>
                    <select value={getValue(item).impact} onChange={e => setValue(item.id, 'impact', parseInt(e.target.value))}
                      className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white">
                      {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                </div>
              </div>
            ))}
          </div>
        ))
      )}

      {items.length > 0 && (
        <button onClick={submit} disabled={isPending}
          className="w-full py-2.5 rounded-xl bg-sky-400/15 text-sky-400 text-[12px] font-black disabled:opacity-50">
          {isPending ? 'Guardando...' : done ? '✓ Guardado — podés seguir editando' : 'Guardar mis calificaciones'}
        </button>
      )}

      <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] p-3 space-y-1.5">
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">¿Falta algo en la lista?</p>
        <input value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder="¿Qué hay que mejorar?"
          className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white placeholder-zinc-600 focus:outline-none focus:border-sky-400/40" />
        <input value={newNotes} onChange={e => setNewNotes(e.target.value)} placeholder="Notas (opcional, ayuda a estimar el costo)"
          className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white placeholder-zinc-600 focus:outline-none focus:border-sky-400/40" />
        {addError && <p className="text-[9px] text-rose-400">{addError}</p>}
        <button onClick={addItem} disabled={isAdding}
          className="w-full py-1.5 rounded-lg bg-white/[0.04] text-zinc-400 text-[10px] font-black hover:bg-white/[0.06] hover:text-sky-400/70 transition-colors disabled:opacity-50">
          {isAdding ? 'Agregando...' : '+ Agregar ítem'}
        </button>
      </div>
    </div>
  )
}
