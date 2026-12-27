'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  addHomeImprovementItem, updateHomeImprovementItem, setHomeImprovementItemStatus, deleteHomeImprovementItem,
  estimateHomeImprovementCost,
  type HomeImprovementItem, type HomeImprovementStatus,
} from '@/app/actions/homeImprovements'
import type { Envelope } from './PresupuestoClient'

function fmtCRC(n: number) {
  return `₡${Math.round(n).toLocaleString('es-CR')}`
}
function fmtUSD(n: number) {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
function fmtMoney(amount: number, currencyCode: string) {
  return currencyCode === 'USD' ? fmtUSD(amount) : fmtCRC(amount)
}
function toCRC(amount: number, currencyCode: string, tcRate: number) {
  return currencyCode === 'USD' ? amount * tcRate : amount
}

const STATUS_LABEL: Record<HomeImprovementStatus, string> = {
  idea: 'Idea',
  priorizado: 'Priorizado',
  en_curso: 'En curso',
  hecho: 'Hecho',
}
const STATUS_ORDER: HomeImprovementStatus[] = ['idea', 'priorizado', 'en_curso', 'hecho']

// Simple, transparent default: urgencia + impacto (2-10). Ties go to the
// cheaper item first — same urgency+impact but less money gets more done
// per colón available in the sobre.
function score(item: HomeImprovementItem) {
  return item.urgency + item.impact
}

function ScoreBadge({ item }: { item: HomeImprovementItem }) {
  return (
    <span className="shrink-0 text-[9px] font-black tabular-nums px-1.5 py-0.5 rounded bg-sky-400/15 text-sky-400">
      {score(item)}
    </span>
  )
}

function ItemCard({
  item, envelopeName, leafEnvelopes, onChanged,
}: {
  item: HomeImprovementItem
  envelopeName: string | null
  leafEnvelopes: Envelope[]
  onChanged: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [isPending, startTransition] = useTransition()
  const [deleting, setDeleting] = useState(false)

  function move(to: HomeImprovementStatus) {
    startTransition(async () => { await setHomeImprovementItemStatus(item.id, to); onChanged() })
  }
  function remove() {
    if (!confirm(`¿Eliminar "${item.title}"?`)) return
    setDeleting(true)
    startTransition(async () => { await deleteHomeImprovementItem(item.id); onChanged() })
  }

  const idx = STATUS_ORDER.indexOf(item.status)

  if (editing) {
    return (
      <EditItemForm item={item} leafEnvelopes={leafEnvelopes} onDone={() => { setEditing(false); onChanged() }} onCancel={() => setEditing(false)} />
    )
  }

  return (
    <div className="rounded-lg bg-white/[0.03] border border-white/[0.06] p-2 space-y-1.5">
      <div className="flex items-start gap-1.5">
        <p className="text-[10px] text-zinc-200 flex-1 min-w-0">{item.title}</p>
        <ScoreBadge item={item} />
      </div>
      {item.notes && <p className="text-[9px] text-zinc-600">{item.notes}</p>}
      <div className="flex items-center gap-1.5 flex-wrap">
        {item.estimated_amount != null && (
          <span className="text-[9px] text-zinc-400 tabular-nums">{fmtMoney(item.estimated_amount, item.currency_code)}</span>
        )}
        <span className="text-[8px] text-zinc-600">U{item.urgency}·I{item.impact}</span>
        {envelopeName && <span className="text-[8px] text-sky-400/70 truncate">💰 {envelopeName}</span>}
      </div>
      <div className="flex items-center justify-between pt-0.5">
        <div className="flex items-center gap-1">
          <button onClick={() => move(STATUS_ORDER[idx - 1])} disabled={isPending || idx === 0}
            className="text-zinc-600 hover:text-sky-400/70 disabled:opacity-20 disabled:hover:text-zinc-600 leading-none text-[9px] px-0.5">◀</button>
          <button onClick={() => move(STATUS_ORDER[idx + 1])} disabled={isPending || idx === STATUS_ORDER.length - 1}
            className="text-zinc-600 hover:text-sky-400/70 disabled:opacity-20 disabled:hover:text-zinc-600 leading-none text-[9px] px-0.5">▶</button>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setEditing(true)} className="text-[9px] font-black text-zinc-600 uppercase hover:text-sky-400/70 transition-colors">Editar</button>
          <button onClick={remove} disabled={isPending || deleting} className="text-[9px] font-black text-zinc-700 uppercase hover:text-rose-400 transition-colors disabled:opacity-40">Borrar</button>
        </div>
      </div>
    </div>
  )
}

function ItemForm({
  initial, leafEnvelopes, onSubmit, onCancel, submitLabel,
}: {
  initial: Partial<HomeImprovementItem>
  leafEnvelopes: Envelope[]
  onSubmit: (fields: {
    title: string; notes: string | null; estimated_amount: number | null; currency_code: 'CRC' | 'USD'
    urgency: number; impact: number; envelope_id: string | null
  }) => Promise<{ error: string | null }>
  onCancel?: () => void
  submitLabel: string
}) {
  const [title, setTitle] = useState(initial.title ?? '')
  const [notes, setNotes] = useState(initial.notes ?? '')
  const [amount, setAmount] = useState(initial.estimated_amount != null ? String(initial.estimated_amount) : '')
  const [currency, setCurrency] = useState<'CRC' | 'USD'>(initial.currency_code ?? 'CRC')
  const [urgency, setUrgency] = useState(initial.urgency ?? 3)
  const [impact, setImpact] = useState(initial.impact ?? 3)
  const [envelopeId, setEnvelopeId] = useState(initial.envelope_id ?? '')
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [estimating, startEstimateTransition] = useTransition()
  const [estimateReason, setEstimateReason] = useState<string | null>(null)

  const inp = 'bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1 text-[10px] text-white placeholder-zinc-600 focus:outline-none focus:border-sky-400/40'

  function reestimate() {
    if (!title.trim()) { setError('Poné un título primero'); return }
    setError(null)
    startEstimateTransition(async () => {
      const res = await estimateHomeImprovementCost(title, notes.trim() || null)
      if (res.amount != null) { setAmount(String(res.amount)); setCurrency('CRC') }
      setEstimateReason(res.reasoning)
    })
  }

  function submit() {
    if (!title.trim()) { setError('Poné un título'); return }
    setError(null)
    startTransition(async () => {
      const res = await onSubmit({
        title,
        notes: notes.trim() || null,
        estimated_amount: amount ? parseFloat(amount.replace(/,/g, '')) : null,
        currency_code: currency,
        urgency,
        impact,
        envelope_id: envelopeId || null,
      })
      if (res.error) { setError(res.error); return }
      if (!initial.id) { setTitle(''); setNotes(''); setAmount(''); setUrgency(3); setImpact(3); setEnvelopeId('') }
    })
  }

  return (
    <div className="space-y-1.5 p-2 bg-white/[0.03] rounded-lg border border-white/[0.08]">
      <input value={title} onChange={e => setTitle(e.target.value)} placeholder="¿Qué hay que mejorar?" className={`${inp} w-full`} />
      <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Notas (opcional)" className={`${inp} w-full`} />
      <div className="flex gap-1.5">
        <input value={amount} onChange={e => { setAmount(e.target.value); setEstimateReason(null) }} placeholder="Costo estimado" className={`${inp} flex-1`} />
        <select value={currency} onChange={e => setCurrency(e.target.value as 'CRC' | 'USD')} className={inp}>
          <option value="CRC">₡</option>
          <option value="USD">$</option>
        </select>
        <button type="button" onClick={reestimate} disabled={estimating}
          title="Estimar costo con IA a partir del título y la descripción"
          className="px-2 rounded bg-white/[0.06] text-zinc-400 text-[9px] font-bold hover:text-sky-400 disabled:opacity-50 whitespace-nowrap">
          {estimating ? '...' : '✨ IA'}
        </button>
      </div>
      {estimateReason && <p className="text-[9px] text-zinc-600 italic">{estimateReason}</p>}
      <div className="flex gap-1.5">
        <label className="flex-1 flex items-center gap-1">
          <span className="text-[8px] text-zinc-600 uppercase shrink-0">Urgencia</span>
          <select value={urgency} onChange={e => setUrgency(parseInt(e.target.value))} className={`${inp} flex-1`}>
            {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label className="flex-1 flex items-center gap-1">
          <span className="text-[8px] text-zinc-600 uppercase shrink-0">Impacto</span>
          <select value={impact} onChange={e => setImpact(parseInt(e.target.value))} className={`${inp} flex-1`}>
            {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      <select value={envelopeId} onChange={e => setEnvelopeId(e.target.value)} className={`${inp} w-full`}>
        <option value="">💭 Sin sobre asignado</option>
        {leafEnvelopes.map(e => (
          <option key={e.id} value={e.id}>{e.name}{e.custodio ? ` (${e.custodio})` : ''}</option>
        ))}
      </select>
      {error && <p className="text-[9px] text-rose-400">{error}</p>}
      <div className="flex gap-2">
        <button onClick={submit} disabled={isPending}
          className="flex-1 py-1 rounded bg-sky-400/15 text-sky-400 text-[10px] font-black disabled:opacity-50">
          {isPending ? '...' : submitLabel}
        </button>
        {onCancel && (
          <button onClick={onCancel} className="px-3 py-1 rounded bg-white/[0.06] text-zinc-400 text-[10px]">Cancelar</button>
        )}
      </div>
    </div>
  )
}

function EditItemForm({ item, leafEnvelopes, onDone, onCancel }: {
  item: HomeImprovementItem; leafEnvelopes: Envelope[]; onDone: () => void; onCancel: () => void
}) {
  return (
    <ItemForm
      initial={item}
      leafEnvelopes={leafEnvelopes}
      submitLabel="Guardar"
      onCancel={onCancel}
      onSubmit={async fields => {
        const res = await updateHomeImprovementItem({ id: item.id, ...fields })
        if (!res.error) onDone()
        return res
      }}
    />
  )
}

function AddItemForm({ leafEnvelopes, onAdded }: { leafEnvelopes: Envelope[]; onAdded: () => void }) {
  return (
    <ItemForm
      initial={{}}
      leafEnvelopes={leafEnvelopes}
      submitLabel="Agregar"
      onSubmit={async fields => {
        const res = await addHomeImprovementItem(fields)
        if (!res.error) onAdded()
        return res
      }}
    />
  )
}

// "Con lo que hay hoy en el sobre X, alcanza para: ..." — walks the backlog
// highest-score-first and keeps adding items while the envelope's balance
// can still cover the running total, so it answers "which ones, in what
// order" rather than just "how much is left".
function SuggestionPanel({
  items, envelopes, envelopeBalanceMap, tcRate,
}: {
  items: HomeImprovementItem[]
  envelopes: Envelope[]
  envelopeBalanceMap: Record<string, number>
  tcRate: number
}) {
  const envelopeIdsInUse = useMemo(
    () => [...new Set(items.filter(i => i.envelope_id && i.status !== 'hecho').map(i => i.envelope_id!))],
    [items],
  )
  if (envelopeIdsInUse.length === 0) return null

  const envelopeName = new Map(envelopes.map(e => [e.id, e.name]))

  return (
    <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] p-3 space-y-2.5">
      <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Sugerencia según saldo disponible</p>
      {envelopeIdsInUse.map(envId => {
        const balance = envelopeBalanceMap[envId] ?? 0
        const candidates = items
          .filter(i => i.envelope_id === envId && (i.status === 'idea' || i.status === 'priorizado'))
          .sort((a, b) => score(b) - score(a) || toCRC(a.estimated_amount ?? 0, a.currency_code, tcRate) - toCRC(b.estimated_amount ?? 0, b.currency_code, tcRate))

        let running = 0
        const affordable: HomeImprovementItem[] = []
        for (const c of candidates) {
          const costCRC = toCRC(c.estimated_amount ?? 0, c.currency_code, tcRate)
          if (running + costCRC > balance) continue
          running += costCRC
          affordable.push(c)
        }

        return (
          <div key={envId} className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-zinc-300 font-bold">{envelopeName.get(envId) ?? 'Sobre'}</span>
              <span className="text-[10px] text-sky-400 font-bold tabular-nums">{fmtCRC(balance)}</span>
            </div>
            {affordable.length === 0 ? (
              <p className="text-[9px] text-zinc-600">todavía no alcanza para ningún ítem pendiente de este sobre</p>
            ) : (
              <p className="text-[9px] text-zinc-500">
                alcanza para: {affordable.map(a => a.title).join(', ')}
                <span className="text-zinc-600"> (≈{fmtCRC(running)})</span>
              </p>
            )}
          </div>
        )
      })}
    </div>
  )
}

function KanbanColumn({
  status, items, envelopeName, leafEnvelopes, onChanged,
}: {
  status: HomeImprovementStatus
  items: HomeImprovementItem[]
  envelopeName: (id: string | null) => string | null
  leafEnvelopes: Envelope[]
  onChanged: () => void
}) {
  return (
    <div className="space-y-1.5 min-w-0">
      <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">
        {STATUS_LABEL[status]} <span className="text-zinc-700 normal-case tracking-normal">({items.length})</span>
      </p>
      <div className="space-y-1.5">
        {items.length === 0 ? (
          <p className="text-[9px] text-zinc-700 italic py-1">vacío</p>
        ) : (
          items.map(item => (
            <ItemCard key={item.id} item={item} envelopeName={envelopeName(item.envelope_id)} leafEnvelopes={leafEnvelopes} onChanged={onChanged} />
          ))
        )}
      </div>
    </div>
  )
}

export function MejorasCasaSection({
  items, envelopes, envelopeBalanceMap, tcRate,
}: {
  items: HomeImprovementItem[]
  envelopes: Envelope[]
  envelopeBalanceMap: Record<string, number>
  tcRate: number
}) {
  const router = useRouter()
  const [collapsed, setCollapsed] = useState(false)
  const [showAdd, setShowAdd] = useState(false)

  const leafEnvelopes = useMemo(
    () => envelopes.filter(e => !envelopes.some(child => child.parent_envelope_id === e.id)),
    [envelopes],
  )
  const envelopeNameById = useMemo(() => new Map(envelopes.map(e => [e.id, e.name])), [envelopes])
  const envelopeName = (id: string | null) => (id ? envelopeNameById.get(id) ?? null : null)

  const byStatus: Record<HomeImprovementStatus, HomeImprovementItem[]> = {
    idea: [], priorizado: [], en_curso: [], hecho: [],
  }
  for (const item of items) byStatus[item.status].push(item)
  byStatus.idea.sort((a, b) => score(b) - score(a))
  byStatus.priorizado.sort((a, b) => score(b) - score(a))
  byStatus.en_curso.sort((a, b) => a.created_at.localeCompare(b.created_at))
  byStatus.hecho.sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? ''))

  const activeCount = byStatus.idea.length + byStatus.priorizado.length + byStatus.en_curso.length

  return (
    <div className="bg-sky-400/[0.04] rounded-2xl border border-sky-400/[0.12] overflow-hidden">
      <button onClick={() => setCollapsed(v => !v)} className="w-full flex items-center justify-between px-5 py-4 text-left">
        <div>
          <p className="text-[9px] font-black text-sky-400/60 uppercase tracking-[0.18em]">🏠 Mejoras de casa</p>
          <p className="text-xl font-black text-white mt-0.5">
            {activeCount}
            <span className="text-xs font-normal text-zinc-500 ml-2">pendientes de hacer</span>
          </p>
        </div>
        <span className="text-zinc-600 text-xs">{collapsed ? '▾' : '▴'}</span>
      </button>

      {!collapsed && (
        <div className="px-5 pb-5 space-y-4">
          <SuggestionPanel items={items} envelopes={envelopes} envelopeBalanceMap={envelopeBalanceMap} tcRate={tcRate} />

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {STATUS_ORDER.map(status => (
              <KanbanColumn
                key={status}
                status={status}
                items={byStatus[status]}
                envelopeName={envelopeName}
                leafEnvelopes={leafEnvelopes}
                onChanged={router.refresh}
              />
            ))}
          </div>

          <div>
            {showAdd ? (
              <AddItemForm leafEnvelopes={leafEnvelopes} onAdded={() => { setShowAdd(false); router.refresh() }} />
            ) : (
              <button onClick={() => setShowAdd(true)}
                className="w-full py-1.5 rounded-lg bg-white/[0.04] text-zinc-500 text-[10px] font-black hover:bg-white/[0.06] hover:text-sky-400/70 transition-colors">
                + Agregar ítem
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
