'use client'

import { useState, useTransition } from 'react'
import { submitRatings, type RatingFormItem } from '@/app/actions/homeImprovementRatings'

export function RatingForm({ token, items }: { token: string; items: RatingFormItem[] }) {
  const [values, setValues] = useState<Record<string, { urgency: number; impact: number }>>(
    () => Object.fromEntries(items.map(i => [i.id, i.myRating ?? { urgency: 3, impact: 3 }])),
  )
  const [isPending, startTransition] = useTransition()
  const [done, setDone] = useState(false)

  function setValue(itemId: string, field: 'urgency' | 'impact', value: number) {
    setValues(prev => ({ ...prev, [itemId]: { ...prev[itemId], [field]: value } }))
    setDone(false)
  }

  function submit() {
    startTransition(async () => {
      await submitRatings(token, items.map(i => ({ item_id: i.id, ...values[i.id] })))
      setDone(true)
    })
  }

  if (items.length === 0) {
    return <p className="text-zinc-500 text-sm">No hay ítems pendientes para calificar ahora mismo.</p>
  }

  return (
    <div className="space-y-3">
      {items.map(item => (
        <div key={item.id} className="rounded-xl bg-white/[0.03] border border-white/[0.08] p-3 space-y-2">
          <p className="text-[12px] text-zinc-100 font-semibold">{item.title}</p>
          {item.notes && <p className="text-[10px] text-zinc-500">{item.notes}</p>}
          <div className="flex gap-3">
            <label className="flex-1 space-y-1">
              <span className="text-[9px] text-zinc-500 uppercase tracking-wider">Urgencia</span>
              <select value={values[item.id].urgency} onChange={e => setValue(item.id, 'urgency', parseInt(e.target.value))}
                className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white">
                {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <label className="flex-1 space-y-1">
              <span className="text-[9px] text-zinc-500 uppercase tracking-wider">Importancia</span>
              <select value={values[item.id].impact} onChange={e => setValue(item.id, 'impact', parseInt(e.target.value))}
                className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white">
                {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
        </div>
      ))}
      <button onClick={submit} disabled={isPending}
        className="w-full py-2.5 rounded-xl bg-sky-400/15 text-sky-400 text-[12px] font-black disabled:opacity-50">
        {isPending ? 'Guardando...' : done ? '✓ Guardado — podés seguir editando' : 'Guardar mis calificaciones'}
      </button>
    </div>
  )
}
