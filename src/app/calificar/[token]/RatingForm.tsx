'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { submitRatings, addRatingFormItem, updateRatingFormItemNotes, type RatingFormItem, type RatingFormEnvelope } from '@/app/actions/homeImprovementRatings'

function fmtCRC(n: number) {
  return `₡${Math.round(n).toLocaleString('es-CR')}`
}
function fmtUSD(n: number) {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
function fmtMoney(amount: number, currencyCode: string) {
  return currencyCode === 'USD' ? fmtUSD(amount) : fmtCRC(amount)
}

type Values = Record<string, { urgency: number; impact: number }>

function draftKey(token: string) {
  return `mejoras-casa-rating-draft-${token}`
}

function loadDraft(token: string): Values {
  if (typeof window === 'undefined') return {}
  try {
    return JSON.parse(window.localStorage.getItem(draftKey(token)) ?? '{}') as Values
  } catch {
    return {}
  }
}

function saveDraft(token: string, values: Values) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(draftKey(token), JSON.stringify(values))
  } catch {
    // localStorage can be full/disabled — the draft is a convenience, not critical
  }
}

export function RatingForm({ token, items, envelopes }: { token: string; items: RatingFormItem[]; envelopes: RatingFormEnvelope[] }) {
  const router = useRouter()
  // A draft saved in this browser (from an edit that hasn't been confirmed
  // saved yet) wins over the server's last-saved value — otherwise a failed
  // submit (e.g. after the app redeployed mid-session, invalidating the
  // page's server action references) would silently drop her unsaved work
  // on the next render.
  const [values, setValues] = useState<Values>(() => {
    const draft = loadDraft(token)
    return Object.fromEntries(items.map(i => [i.id, draft[i.id] ?? i.myRating ?? { urgency: 3, impact: 3 }]))
  })
  const [isPending, startTransition] = useTransition()
  const [done, setDone] = useState(false)
  const [submitError, setSubmitError] = useState(false)

  const [newTitle, setNewTitle] = useState('')
  const [newNotes, setNewNotes] = useState('')
  const [isAdding, startAddTransition] = useTransition()
  const [addError, setAddError] = useState<string | null>(null)

  // Per-item description, editable right here so a rater can add detail
  // (e.g. "ya tengo X, falta Y") and get a better AI cost guess without
  // needing the authenticated app.
  const [notesDrafts, setNotesDrafts] = useState<Record<string, string>>(
    () => Object.fromEntries(items.map(i => [i.id, i.notes ?? ''])),
  )
  const [savingNotesId, setSavingNotesId] = useState<string | null>(null)
  const [notesError, setNotesError] = useState<string | null>(null)

  // Items added after mount (via the form below + router.refresh()) arrive
  // in `items` without a matching `values` entry yet — fall back to the
  // item's own default instead of indexing a missing key.
  function getValue(item: RatingFormItem) {
    return values[item.id] ?? item.myRating ?? { urgency: 3, impact: 3 }
  }

  function getNotesDraft(item: RatingFormItem) {
    return notesDrafts[item.id] ?? item.notes ?? ''
  }

  async function saveNotes(item: RatingFormItem) {
    setNotesError(null)
    setSavingNotesId(item.id)
    try {
      const res = await updateRatingFormItemNotes(token, item.id, getNotesDraft(item).trim() || null)
      if (res.error) { setNotesError(res.error); return }
      router.refresh()
    } catch {
      setNotesError('No se pudo actualizar — probá recargar la página')
    } finally {
      setSavingNotesId(null)
    }
  }

  function setValue(itemId: string, field: 'urgency' | 'impact', value: number) {
    setValues(prev => {
      const next = { ...prev, [itemId]: { ...(prev[itemId] ?? { urgency: 3, impact: 3 }), [field]: value } }
      saveDraft(token, next)
      return next
    })
    setDone(false)
    setSubmitError(false)
  }

  function submit() {
    startTransition(async () => {
      try {
        const res = await submitRatings(token, items.map(i => ({ item_id: i.id, ...getValue(i) })))
        if (res.error) { setSubmitError(true); return }
        saveDraft(token, {}) // confirmed saved server-side — the local draft can go
        setSubmitError(false)
        setDone(true)
      } catch {
        // Most commonly: the app redeployed while this page was open, so the
        // browser's JS no longer matches the server. The draft above is
        // untouched, so reloading and resubmitting recovers everything.
        setSubmitError(true)
      }
    })
  }

  function addItem() {
    if (!newTitle.trim()) { setAddError('Poné un título'); return }
    setAddError(null)
    startAddTransition(async () => {
      try {
        const res = await addRatingFormItem(token, newTitle, newNotes.trim() || null)
        if (res.error) { setAddError(res.error); return }
        setNewTitle(''); setNewNotes('')
        router.refresh()
      } catch {
        setAddError('No se pudo agregar — probá recargar la página')
      }
    })
  }

  // Grouped by sobre (rubro) so the current available budget shows right
  // next to the items it would fund — items with no sobre yet fall into
  // their own bucket at the end, with no budget line to show. Within each
  // group, anything she hasn't rated yet (e.g. a new item added since her
  // last visit) floats to the top and gets highlighted, so she doesn't have
  // to scroll the whole list to find what's actually new.
  const isUnrated = (item: RatingFormItem) => item.myRating == null
  const groups: { id: string | null; name: string; balance: number | null; items: RatingFormItem[] }[] = [
    ...envelopes.map(env => ({ id: env.id as string | null, name: env.name, balance: env.balance, items: items.filter(i => i.envelope_id === env.id) })),
    { id: null, name: 'Sin rubro asignado', balance: null, items: items.filter(i => !i.envelope_id) },
  ]
    .map(g => ({ ...g, items: [...g.items].sort((a, b) => Number(isUnrated(b)) - Number(isUnrated(a))) }))
    .filter(g => g.items.length > 0)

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
              <div key={item.id} className={`rounded-xl p-3 space-y-2 border ${isUnrated(item) ? 'bg-amber-400/[0.06] border-amber-400/30' : 'bg-white/[0.03] border-white/[0.08]'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 space-y-0.5">
                    {isUnrated(item) && <p className="text-[9px] font-black text-amber-400 uppercase tracking-wider">🆕 Sin calificar</p>}
                    <p className="text-[12px] text-zinc-100 font-semibold">{item.title}</p>
                  </div>
                  {item.estimated_amount != null && (
                    <span className="text-[10px] text-sky-400/80 font-bold tabular-nums shrink-0">{fmtMoney(item.estimated_amount, item.currency_code)}</span>
                  )}
                </div>
                <textarea
                  value={getNotesDraft(item)}
                  onChange={e => setNotesDrafts(prev => ({ ...prev, [item.id]: e.target.value }))}
                  placeholder="Agregá detalle (qué hace falta, medidas, etc.) para mejorar el estimado de costo"
                  rows={2}
                  className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[10px] text-zinc-300 placeholder-zinc-600 focus:outline-none focus:border-sky-400/40 resize-none"
                />
                {getNotesDraft(item) !== (item.notes ?? '') && (
                  <button onClick={() => saveNotes(item)} disabled={savingNotesId === item.id}
                    className="text-[9px] font-black text-sky-400/70 hover:text-sky-400 disabled:opacity-50">
                    {savingNotesId === item.id ? 'Actualizando estimado...' : '✨ Guardar y re-estimar costo'}
                  </button>
                )}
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

      {notesError && <p className="text-[9px] text-rose-400">{notesError}</p>}

      {items.length > 0 && (
        <div className="space-y-2">
          <button onClick={submit} disabled={isPending}
            className="w-full py-2.5 rounded-xl bg-sky-400/15 text-sky-400 text-[12px] font-black disabled:opacity-50">
            {isPending ? 'Guardando...' : done ? '✓ Guardado — podés seguir editando' : 'Guardar mis calificaciones'}
          </button>
          {submitError && (
            <div className="rounded-lg bg-rose-400/10 border border-rose-400/20 p-2.5 space-y-1.5">
              <p className="text-[10px] text-rose-300">
                No se pudo guardar — probablemente la página se actualizó mientras calificabas. Tus respuestas están a salvo en este navegador: recargá y volvé a tocar &quot;Guardar&quot;.
              </p>
              <button onClick={() => window.location.reload()}
                className="w-full py-1.5 rounded-lg bg-rose-400/15 text-rose-300 text-[10px] font-black">
                Recargar página
              </button>
            </div>
          )}
        </div>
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
