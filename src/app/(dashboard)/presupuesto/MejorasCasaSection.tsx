'use client'

import { useMemo, useState, useTransition, type DragEvent } from 'react'
import { useRouter } from 'next/navigation'
import {
  addHomeImprovementItem, updateHomeImprovementItem, setHomeImprovementItemStatus, deleteHomeImprovementItem,
  estimateHomeImprovementCost, updateNotesAndReestimate, updateHomeImprovementItemsEnvelope,
  type HomeImprovementItem, type HomeImprovementStatus,
} from '@/app/actions/homeImprovements'
import {
  createRatingToken, deleteRatingToken,
  type RatingToken, type RatingRow,
} from '@/app/actions/homeImprovementRatings'
import type { Envelope } from './PresupuestoClient'
import { openTxEntry } from '@/lib/txEntryBridge'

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

// Marking an item "hecho" no longer writes the ledger transaction itself —
// it opens the global entry FAB pre-filled instead, so the real spend goes
// through the full manual-entry flow (category, duplicate detection,
// envelope debit, loan linking, AI mode) and linkHomeImprovementLedgerTx
// wires the result back once it's saved from there.
function openLedgerEntryForItem(item: HomeImprovementItem, tcRate: number) {
  openTxEntry({
    date: new Date().toISOString().slice(0, 10),
    concept: item.title,
    currency: item.currency_code,
    amount: item.currency_code === 'CRC' && item.estimated_amount != null ? String(Math.round(item.estimated_amount)) : undefined,
    amountUSD: item.currency_code === 'USD' && item.estimated_amount != null ? String(item.estimated_amount) : undefined,
    fxRate: item.currency_code === 'USD' ? String(tcRate) : undefined,
    debitEnvelopeId: item.envelope_id ?? undefined,
    linkHomeImprovementItemId: item.id,
  })
}

const STATUS_LABEL: Record<HomeImprovementStatus, string> = {
  idea: 'Idea',
  priorizado: 'Priorizado',
  en_curso: 'En curso',
  hecho: 'Hecho',
}
const STATUS_ORDER: HomeImprovementStatus[] = ['idea', 'priorizado', 'en_curso', 'hecho']

// Groups a (possibly already-sorted) item list by sobre, preserving each
// item's relative order within its group — so sorting by rank first and
// grouping after still shows the highest-priority item on top per sobre.
function groupByEnvelope(items: HomeImprovementItem[], envelopeName: (id: string | null) => string | null) {
  const ids = [...new Set(items.map(i => i.envelope_id))]
  return ids.map(id => ({
    id,
    name: id ? envelopeName(id) ?? 'Sobre' : 'Sin sobre asignado',
    items: items.filter(i => i.envelope_id === id),
  }))
}

// Each vote is one person's urgencia+impacto (2-10): the item's own fields
// count as the account owner's vote, and every row in `ratings` for this
// item (e.g. Sita's, submitted through /calificar/[token]) adds another.
// The base score is the plain average across all of them, so an extra
// rater just blends in instead of requiring the formula to be rebalanced.
// On top of that, items where everyone who rated agrees closely get a small
// consensus bonus — two people independently landing on the same urgency
// says more than either one scoring high alone, since it isn't just one
// person's pet priority. With only one vote there's nothing to agree on,
// so no bonus applies.
const AGREEMENT_BONUS_MAX = 1.5
function score(item: HomeImprovementItem, ratings: RatingRow[]) {
  const votes = [item.urgency + item.impact, ...ratings.filter(r => r.item_id === item.id).map(r => r.urgency + r.impact)]
  const base = votes.reduce((a, b) => a + b, 0) / votes.length
  if (votes.length < 2) return base
  const spread = Math.max(...votes) - Math.min(...votes) // 0 (all agree) to 8 (one said 2, another said 10)
  const agreement = 1 - spread / 8
  return base + agreement * AGREEMENT_BONUS_MAX
}

// The actual ranking key: rating score discounted by how many months away
// this item is from being affordable at its sobre's current savings rate.
// A cheap item that's already (or almost) within reach climbs ahead of a
// pricier one that scored higher but would take many more months — it's
// real momentum, not just stated priority. No sobre, or a sobre with no
// active savings budget to measure a timeline against, means no discount
// (boost=1): there's nothing to penalize it against yet.
function priorityIndex(
  item: HomeImprovementItem,
  ratings: RatingRow[],
  envelopeBalanceMap: Record<string, number>,
  envelopeMonthlyBudgetMap: Record<string, number>,
  tcRate: number,
): number {
  const s = score(item, ratings)
  if (!item.envelope_id) return s

  const costCRC = toCRC(item.estimated_amount ?? 0, item.currency_code, tcRate)
  const balance = envelopeBalanceMap[item.envelope_id] ?? 0
  if (costCRC <= balance) return s

  const monthlyBudget = envelopeMonthlyBudgetMap[item.envelope_id] ?? 0
  if (monthlyBudget <= 0) return s

  const monthsToGo = (costCRC - balance) / monthlyBudget
  return s / (1 + monthsToGo)
}

function ScoreBadge({ item, ratings }: { item: HomeImprovementItem; ratings: RatingRow[] }) {
  const s = score(item, ratings)
  const votes = [item.urgency + item.impact, ...ratings.filter(r => r.item_id === item.id).map(r => r.urgency + r.impact)]
  const highAgreement = votes.length >= 2 && Math.max(...votes) - Math.min(...votes) <= 1
  return (
    <span className="shrink-0 flex items-center gap-1">
      {highAgreement && <span title="Todos los que calificaron coinciden de cerca">🤝</span>}
      <span className="text-[9px] font-black tabular-nums px-1.5 py-0.5 rounded bg-sky-400/15 text-sky-400">
        {Number.isInteger(s) ? s : s.toFixed(1)}
      </span>
    </span>
  )
}

function ItemCard({
  item, envelopeName, leafEnvelopes, ratings, onChanged, checked, onToggleCheck, tcRate,
}: {
  item: HomeImprovementItem
  envelopeName: string | null
  leafEnvelopes: Envelope[]
  ratings: RatingRow[]
  onChanged: () => void
  checked: boolean
  onToggleCheck: () => void
  tcRate: number
}) {
  const [editing, setEditing] = useState(false)
  const [isPending, startTransition] = useTransition()
  const [deleting, setDeleting] = useState(false)

  function move(to: HomeImprovementStatus) {
    startTransition(async () => {
      await setHomeImprovementItemStatus(item.id, to)
      if (to === 'hecho') openLedgerEntryForItem(item, tcRate)
      onChanged()
    })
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
    <div
      draggable
      onDragStart={e => { e.dataTransfer.setData('text/plain', item.id); e.dataTransfer.effectAllowed = 'move' }}
      className="rounded-lg bg-white/[0.03] border border-white/[0.06] p-2 space-y-1.5 cursor-grab active:cursor-grabbing">
      <div className="flex items-start gap-1.5">
        <input type="checkbox" checked={checked} onChange={onToggleCheck}
          className="mt-0.5 shrink-0 accent-sky-400 w-3 h-3 cursor-pointer" />
        <p className="text-[10px] text-zinc-200 flex-1 min-w-0">{item.title}</p>
        <ScoreBadge item={item} ratings={ratings} />
      </div>
      {item.notes && <p className="text-[9px] text-zinc-600">{item.notes}</p>}
      <div className="flex items-center gap-1.5 flex-wrap">
        {item.estimated_amount != null && (
          <span className="text-[9px] text-zinc-400 tabular-nums">{fmtMoney(item.estimated_amount, item.currency_code)}</span>
        )}
        <span className="text-[8px] text-zinc-600">🗳️ Yo: U{item.urgency}·I{item.impact}</span>
        {ratings.filter(r => r.item_id === item.id).map(r => (
          <span key={r.rater_name} className="text-[8px] text-zinc-600">🗳️ {r.rater_name}: U{r.urgency}·I{r.impact}</span>
        ))}
        {envelopeName && <span className="text-[8px] text-sky-400/70 truncate">💰 {envelopeName}</span>}
        {item.ledger_tx_id && (
          <span className="text-[8px] text-amber-400/70" title="Vinculado a una transacción en el ledger">🧾 en ledger</span>
        )}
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
  items, envelopes, envelopeBalanceMap, availableBalanceMap, envelopeMonthlyBudgetMap, tcRate, ratings, onChanged,
}: {
  items: HomeImprovementItem[]
  envelopes: Envelope[]
  envelopeBalanceMap: Record<string, number>
  availableBalanceMap: Record<string, number>
  envelopeMonthlyBudgetMap: Record<string, number>
  tcRate: number
  ratings: RatingRow[]
  onChanged: () => void
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [applyPending, startApplyTransition] = useTransition()
  const [applyingEnvId, setApplyingEnvId] = useState<string | null>(null)

  function applyPlan(envId: string, toStart: HomeImprovementItem[], toPrioritize: HomeImprovementItem | null) {
    setApplyingEnvId(envId)
    startApplyTransition(async () => {
      for (const i of toStart) await setHomeImprovementItemStatus(i.id, 'en_curso')
      if (toPrioritize) await setHomeImprovementItemStatus(toPrioritize.id, 'priorizado')
      setApplyingEnvId(null)
      onChanged()
    })
  }

  const envelopeIdsInUse = useMemo(
    () => [...new Set(items.filter(i => i.envelope_id && i.status !== 'hecho').map(i => i.envelope_id!))],
    [items],
  )
  if (envelopeIdsInUse.length === 0) return null

  const envelopeName = new Map(envelopes.map(e => [e.id, e.name]))

  return (
    <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] p-3 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Recomendación según calificación + saldo</p>
        <button onClick={() => startTransition(() => router.refresh())} disabled={isPending}
          title="Vuelve a traer saldos, calificaciones y costos actuales y recalcula la recomendación"
          className="text-[9px] font-black text-sky-400/70 hover:text-sky-400 disabled:opacity-50 shrink-0">
          {isPending ? 'Analizando...' : '🔄 Re-analizar'}
        </button>
      </div>
      {envelopeIdsInUse.map(envId => {
        const rawBalance = envelopeBalanceMap[envId] ?? 0
        // Money already committed to en_curso items isn't free to plan
        // with again — otherwise "Aplicar plan" would keep stacking more
        // items on top every time it's clicked, as if that balance were
        // still fully available.
        const balance = availableBalanceMap[envId] ?? rawBalance
        const committed = rawBalance - balance
        const enCurso = items.filter(i => i.envelope_id === envId && i.status === 'en_curso')
        // Ranked by priorityIndex (rating discounted by months-to-afford at
        // this sobre's own savings rate), not raw score — ties go to the
        // cheaper item, since it does more with the same priority per colón.
        const candidates = items
          .filter(i => i.envelope_id === envId && (i.status === 'idea' || i.status === 'priorizado'))
          .sort((a, b) =>
            priorityIndex(b, ratings, availableBalanceMap, envelopeMonthlyBudgetMap, tcRate) - priorityIndex(a, ratings, availableBalanceMap, envelopeMonthlyBudgetMap, tcRate)
            || toCRC(a.estimated_amount ?? 0, a.currency_code, tcRate) - toCRC(b.estimated_amount ?? 0, b.currency_code, tcRate))

        let running = 0
        const affordable: HomeImprovementItem[] = []
        for (const c of candidates) {
          const costCRC = toCRC(c.estimated_amount ?? 0, c.currency_code, tcRate)
          if (running + costCRC > balance) continue
          running += costCRC
          affordable.push(c)
        }
        const top = candidates[0]
        const topCostCRC = top ? toCRC(top.estimated_amount ?? 0, top.currency_code, tcRate) : 0
        const monthlyBudget = envelopeMonthlyBudgetMap[envId] ?? 0
        const quincenaBudget = monthlyBudget / 2
        const missing = topCostCRC - balance
        // Quincenas, not months: money actually lands twice a month (payday
        // cadence), so that's the unit that matches when it'll really show up.
        const quincenasToGo = quincenaBudget > 0 && missing > 0 ? Math.ceil(missing / quincenaBudget) : null

        // Turns the recommendation into actual kanban moves: whatever fits
        // the balance today goes to en_curso, and whatever's next in line
        // (the one being saved up for) gets flagged priorizado so it shows
        // at the front of that column instead of staying a plain idea.
        const nextUp = candidates[affordable.length] ?? null
        const toStart = affordable.filter(i => i.status !== 'en_curso')
        const toPrioritize = nextUp && nextUp.status === 'idea' ? nextUp : null
        const hasPlan = toStart.length > 0 || toPrioritize != null

        const committedPct = rawBalance > 0 ? Math.min(100, Math.max(0, (committed / rawBalance) * 100)) : 0
        const overCommitted = balance < 0

        return (
          <div key={envId} className="space-y-1.5">
            <span className="text-[10px] text-zinc-300 font-bold block">{envelopeName.get(envId) ?? 'Sobre'}</span>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <p className="text-[7px] text-zinc-600 uppercase tracking-wider">Saldo total</p>
                <p className="text-[11px] text-zinc-300 font-bold tabular-nums">{fmtCRC(rawBalance)}</p>
              </div>
              <div>
                <p className="text-[7px] text-zinc-600 uppercase tracking-wider">Comprometido</p>
                <p className="text-[11px] text-amber-400 font-bold tabular-nums">{committed > 0 ? fmtCRC(committed) : '—'}</p>
              </div>
              <div>
                <p className="text-[7px] text-zinc-600 uppercase tracking-wider">Disponible</p>
                <p className={`text-[11px] font-bold tabular-nums ${overCommitted ? 'text-rose-400' : 'text-emerald-400'}`}>{fmtCRC(balance)}</p>
              </div>
            </div>

            {committed > 0 && (
              <div className="h-1 rounded-full bg-white/[0.06] overflow-hidden">
                <div className={`h-full ${overCommitted ? 'bg-rose-400/70' : 'bg-amber-400/70'}`} style={{ width: `${Math.max(committedPct, 6)}%` }} />
              </div>
            )}
            {overCommitted && (
              <p className="text-[8px] text-rose-400/90">⚠️ lo comprometido en curso ya supera el saldo del sobre</p>
            )}
            {enCurso.length > 0 && (
              <p className="text-[8px] text-amber-400/80">
                🔧 en ejecución: {enCurso.map(i => `"${i.title}"${i.estimated_amount != null ? ` (${fmtMoney(i.estimated_amount, i.currency_code)})` : ''}`).join(', ')}
              </p>
            )}

            {monthlyBudget > 0 && (
              <p className="text-[8px] text-zinc-600">presupuesto estimado: {fmtCRC(monthlyBudget)}/mes (≈{fmtCRC(quincenaBudget)}/quincena)</p>
            )}
            {!top ? (
              <p className="text-[9px] text-zinc-600">no hay ítems pendientes en este sobre</p>
            ) : affordable.length > 0 ? (
              <p className="text-[9px] text-emerald-400/90">
                ✅ Empezá con <span className="font-bold">&quot;{top.title}&quot;</span> ({fmtMoney(top.estimated_amount ?? 0, top.currency_code)})
                {affordable.length > 1 && (
                  <span className="text-zinc-500"> — también alcanza para: {affordable.slice(1).map(a => a.title).join(', ')} <span className="text-zinc-600">(≈{fmtCRC(running)})</span></span>
                )}
              </p>
            ) : (
              <p className="text-[9px] text-amber-400/90">
                ⏳ Acumulá para <span className="font-bold">&quot;{top.title}&quot;</span> — te faltan {fmtCRC(missing)}
                <span className="text-zinc-500"> (cuesta {fmtCRC(topCostCRC)}, tenés {fmtCRC(balance)})</span>
                {quincenasToGo != null && <span className="text-zinc-500"> · ~{quincenasToGo} {quincenasToGo === 1 ? 'quincena' : 'quincenas'} más al ritmo actual</span>}
              </p>
            )}
            {affordable.length > 0 && nextUp && (
              <p className="text-[9px] text-zinc-500">📌 próximo en la fila: &quot;{nextUp.title}&quot;</p>
            )}
            {hasPlan && (
              <button onClick={() => applyPlan(envId, toStart, toPrioritize)} disabled={applyPending}
                title="Mueve en el kanban lo que alcanza hoy a en curso, y marca priorizado lo que sigue"
                className="text-[9px] font-black text-emerald-400/80 hover:text-emerald-400 disabled:opacity-50">
                {applyPending && applyingEnvId === envId ? 'Aplicando...' : '🚀 Aplicar plan en el kanban'}
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

function KanbanColumn({
  status, items, allItems, envelopeName, leafEnvelopes, ratings, onChanged, checkedIds, onToggleCheck, tcRate,
}: {
  status: HomeImprovementStatus
  items: HomeImprovementItem[]
  allItems: HomeImprovementItem[]
  envelopeName: (id: string | null) => string | null
  leafEnvelopes: Envelope[]
  ratings: RatingRow[]
  onChanged: () => void
  checkedIds: Set<string>
  onToggleCheck: (id: string) => void
  tcRate: number
}) {
  const [isPending, startTransition] = useTransition()
  const [dragOver, setDragOver] = useState(false)

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragOver(false)
    const id = e.dataTransfer.getData('text/plain')
    if (!id) return
    const item = items.find(i => i.id === id)
    if (item) return // already in this column
    startTransition(async () => {
      await setHomeImprovementItemStatus(id, status)
      if (status === 'hecho') {
        const dragged = allItems.find(i => i.id === id)
        if (dragged) openLedgerEntryForItem(dragged, tcRate)
      }
      onChanged()
    })
  }

  return (
    <div
      onDragOver={e => { e.preventDefault(); setDragOver(true) }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      className={`space-y-1.5 min-w-0 rounded-lg transition-colors ${dragOver ? 'bg-sky-400/[0.06] ring-1 ring-sky-400/30' : ''}`}>
      <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">
        {STATUS_LABEL[status]} <span className="text-zinc-700 normal-case tracking-normal">({items.length})</span>
        {isPending && <span className="text-sky-400/70 normal-case tracking-normal"> moviendo...</span>}
      </p>
      <div className="space-y-2.5 min-h-[2rem]">
        {items.length === 0 ? (
          <p className="text-[9px] text-zinc-700 italic py-1">{dragOver ? 'soltá acá' : 'vacío'}</p>
        ) : (
          // Grouped by sobre first, then by whatever order the caller already
          // sorted within each status (priorityIndex for idea/priorizado,
          // date for en_curso/hecho) — grouping preserves that relative order.
          groupByEnvelope(items, envelopeName).map(group => (
            <div key={group.id ?? 'none'} className="space-y-1.5">
              <p className="text-[8px] font-black text-zinc-600 uppercase tracking-wider">💰 {group.name}</p>
              {group.items.map(item => (
                <ItemCard key={item.id} item={item} envelopeName={envelopeName(item.envelope_id)} leafEnvelopes={leafEnvelopes} ratings={ratings} onChanged={onChanged}
                  checked={checkedIds.has(item.id)} onToggleCheck={() => onToggleCheck(item.id)} tcRate={tcRate} />
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  )
}

// Sticky bar that appears once something is checked in the kanban — mirrors
// the "✏️ Editar N seleccionados" batch pattern from /tarjetas, scoped here
// to the one field worth reassigning in bulk: the sobre.
function BatchSobreBar({
  checkedIds, leafEnvelopes, onApplied, onClear,
}: {
  checkedIds: Set<string>
  leafEnvelopes: Envelope[]
  onApplied: () => void
  onClear: () => void
}) {
  const [envelopeId, setEnvelopeId] = useState('')
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  if (checkedIds.size === 0) return null

  function apply() {
    setError(null)
    startTransition(async () => {
      const res = await updateHomeImprovementItemsEnvelope([...checkedIds], envelopeId || null)
      if (res.error) { setError(res.error); return }
      setEnvelopeId('')
      onClear()
      onApplied()
    })
  }

  return (
    <div className="sticky top-2 z-10 flex items-center gap-2 flex-wrap rounded-lg bg-zinc-900 border border-sky-400/30 px-3 py-1.5 shadow-lg">
      <span className="text-[9px] text-zinc-400 shrink-0">✏️ {checkedIds.size} seleccionado{checkedIds.size !== 1 ? 's' : ''}: mover a sobre</span>
      <select value={envelopeId} onChange={e => setEnvelopeId(e.target.value)}
        className="bg-white/[0.06] border border-white/[0.08] rounded px-1.5 py-0.5 text-[10px] text-white">
        <option value="">💭 Sin sobre asignado</option>
        {leafEnvelopes.map(e => (
          <option key={e.id} value={e.id}>{e.name}{e.custodio ? ` (${e.custodio})` : ''}</option>
        ))}
      </select>
      <button onClick={apply} disabled={isPending}
        className="px-2 py-0.5 rounded bg-sky-400/15 text-sky-400 text-[9px] font-black disabled:opacity-50">
        {isPending ? '...' : 'Aplicar'}
      </button>
      <button onClick={onClear} className="px-2 py-0.5 rounded bg-white/[0.06] text-zinc-400 text-[9px]">Cancelar</button>
      {error && <span className="text-[9px] text-rose-400">{error}</span>}
    </div>
  )
}

// One row per item with inline urgencia/impacto selects — writes straight
// to the item (this is the owner's own vote), no "Editar" detour needed.
// Mirrors the grouped-by-sobre layout of the public /calificar form so
// both feel like the same feature.
function QuickRateRow({ item, onChanged }: { item: HomeImprovementItem; onChanged: () => void }) {
  const [isPending, startTransition] = useTransition()
  const [notesOpen, setNotesOpen] = useState(false)
  const [notesDraft, setNotesDraft] = useState(item.notes ?? '')
  const [savingNotes, setSavingNotes] = useState(false)

  function set(field: 'urgency' | 'impact', value: number) {
    startTransition(async () => {
      await updateHomeImprovementItem({ id: item.id, [field]: value })
      onChanged()
    })
  }

  async function saveNotes() {
    setSavingNotes(true)
    await updateNotesAndReestimate(item.id, notesDraft.trim() || null)
    setSavingNotes(false)
    onChanged()
  }

  return (
    <div className="py-1.5 space-y-1">
      <div className="flex items-center gap-2">
        <button onClick={() => setNotesOpen(v => !v)}
          className="flex-1 min-w-0 text-left text-[10px] text-zinc-300 truncate hover:text-sky-400/80"
          title="Agregar detalle para mejorar el estimado de IA">
          {item.title}
        </button>
        {item.estimated_amount != null && (
          <span className="text-[9px] text-zinc-500 tabular-nums shrink-0 hidden sm:inline">{fmtMoney(item.estimated_amount, item.currency_code)}</span>
        )}
        <select value={item.urgency} disabled={isPending} onChange={e => set('urgency', parseInt(e.target.value))}
          className="shrink-0 bg-white/[0.06] border border-white/[0.08] rounded px-1 py-0.5 text-[9px] text-white disabled:opacity-50">
          {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>U{n}</option>)}
        </select>
        <select value={item.impact} disabled={isPending} onChange={e => set('impact', parseInt(e.target.value))}
          className="shrink-0 bg-white/[0.06] border border-white/[0.08] rounded px-1 py-0.5 text-[9px] text-white disabled:opacity-50">
          {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>I{n}</option>)}
        </select>
      </div>
      {notesOpen && (
        <div className="space-y-1 pl-1">
          <textarea value={notesDraft} onChange={e => setNotesDraft(e.target.value)} rows={2}
            placeholder="Agregá detalle (qué hace falta, medidas, etc.) para mejorar el estimado de costo"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[10px] text-zinc-300 placeholder-zinc-600 focus:outline-none focus:border-sky-400/40 resize-none" />
          {notesDraft !== (item.notes ?? '') && (
            <button onClick={saveNotes} disabled={savingNotes}
              className="text-[9px] font-black text-sky-400/70 hover:text-sky-400 disabled:opacity-50">
              {savingNotes ? 'Actualizando estimado...' : '✨ Guardar y re-estimar costo'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function QuickRatePanel({
  items, envelopeName, onChanged,
}: {
  items: HomeImprovementItem[]
  envelopeName: (id: string | null) => string | null
  onChanged: () => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const active = items.filter(i => i.status !== 'hecho')

  const groupIds = [...new Set(active.map(i => i.envelope_id))]
  const groups = groupIds.map(id => ({ id, name: id ? envelopeName(id) ?? 'Sobre' : 'Sin sobre asignado', items: active.filter(i => i.envelope_id === id) }))

  if (active.length === 0) return null

  return (
    <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] p-3 space-y-2">
      <button onClick={() => setCollapsed(v => !v)} className="w-full flex items-center justify-between text-left">
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">⚡ Calificar rápido ({active.length})</p>
        <span className="text-zinc-600 text-[10px]">{collapsed ? '▾' : '▴'}</span>
      </button>
      {!collapsed && (
        <div className="space-y-3">
          {groups.map(group => (
            <div key={group.id ?? 'none'}>
              <p className="text-[8px] font-black text-zinc-600 uppercase tracking-wider mb-1">💰 {group.name}</p>
              <div className="divide-y divide-white/[0.04]">
                {group.items.map(item => <QuickRateRow key={item.id} item={item} onChanged={onChanged} />)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Shareable public links so someone outside the app (e.g. Sita) can rate
// each item's urgencia/impacto without logging in — the full URL is the
// credential, so it's shown here to copy and send, never logged anywhere else.
function RatingLinksPanel({ tokens, onChanged }: { tokens: RatingToken[]; onChanged: () => void }) {
  const [name, setName] = useState('')
  const [isPending, startTransition] = useTransition()
  const [copiedToken, setCopiedToken] = useState<string | null>(null)
  const [origin] = useState(() => (typeof window !== 'undefined' ? window.location.origin : ''))

  function create() {
    if (!name.trim()) return
    startTransition(async () => {
      const res = await createRatingToken(name)
      if (!res.error) { setName(''); onChanged() }
    })
  }
  function remove(token: string) {
    startTransition(async () => { await deleteRatingToken(token); onChanged() })
  }
  function copy(token: string) {
    navigator.clipboard.writeText(`${origin}/calificar/${token}`)
    setCopiedToken(token)
    setTimeout(() => setCopiedToken(null), 1500)
  }

  return (
    <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] p-3 space-y-2">
      <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Links para calificar</p>
      {tokens.length > 0 && (
        <div className="space-y-1">
          {tokens.map(t => (
            <div key={t.token} className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-zinc-300 font-bold shrink-0">{t.rater_name}</span>
              <button onClick={() => copy(t.token)}
                className="flex-1 min-w-0 truncate text-left text-sky-400/70 hover:text-sky-400 font-mono text-[9px]">
                {copiedToken === t.token ? '✓ copiado al portapapeles' : `${origin}/calificar/${t.token}`}
              </button>
              <button onClick={() => remove(t.token)} disabled={isPending}
                className="shrink-0 text-[9px] font-black text-zinc-700 uppercase hover:text-rose-400 transition-colors disabled:opacity-40">
                Borrar
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex gap-1.5">
        <input value={name} onChange={e => setName(e.target.value)} placeholder="Nombre (ej: Sita)"
          className="flex-1 bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1 text-[10px] text-white placeholder-zinc-600 focus:outline-none focus:border-sky-400/40" />
        <button onClick={create} disabled={isPending || !name.trim()}
          className="px-3 py-1 rounded bg-sky-400/15 text-sky-400 text-[10px] font-black disabled:opacity-50">
          + Link
        </button>
      </div>
    </div>
  )
}

export function MejorasCasaSection({
  items, envelopes, envelopeBalanceMap, envelopeMonthlyBudgetMap, tcRate, ratings, ratingTokens,
}: {
  items: HomeImprovementItem[]
  envelopes: Envelope[]
  envelopeBalanceMap: Record<string, number>
  envelopeMonthlyBudgetMap: Record<string, number>
  tcRate: number
  ratings: RatingRow[]
  ratingTokens: RatingToken[]
}) {
  const router = useRouter()
  const [collapsed, setCollapsed] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set())

  function toggleCheck(id: string) {
    setCheckedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const leafEnvelopes = useMemo(
    () => envelopes.filter(e => !envelopes.some(child => child.parent_envelope_id === e.id)),
    [envelopes],
  )
  const envelopeNameById = useMemo(() => new Map(envelopes.map(e => [e.id, e.name])), [envelopes])
  const envelopeName = (id: string | null) => (id ? envelopeNameById.get(id) ?? null : null)

  // Items already en_curso have committed part of their sobre's balance to
  // something specific — ranking and "which fits today" need the balance
  // left AFTER that, or they'd keep treating already-spoken-for money as
  // free, and re-applying the plan would just stack more items on top.
  const availableBalanceMap = useMemo(() => {
    const committed: Record<string, number> = {}
    for (const item of items) {
      if (item.status !== 'en_curso' || !item.envelope_id) continue
      committed[item.envelope_id] = (committed[item.envelope_id] ?? 0) + toCRC(item.estimated_amount ?? 0, item.currency_code, tcRate)
    }
    const m: Record<string, number> = {}
    for (const envId of Object.keys(envelopeBalanceMap)) m[envId] = envelopeBalanceMap[envId] - (committed[envId] ?? 0)
    return m
  }, [items, envelopeBalanceMap, tcRate])

  const byStatus: Record<HomeImprovementStatus, HomeImprovementItem[]> = {
    idea: [], priorizado: [], en_curso: [], hecho: [],
  }
  for (const item of items) byStatus[item.status].push(item)
  const rank = (item: HomeImprovementItem) => priorityIndex(item, ratings, availableBalanceMap, envelopeMonthlyBudgetMap, tcRate)
  byStatus.idea.sort((a, b) => rank(b) - rank(a))
  byStatus.priorizado.sort((a, b) => rank(b) - rank(a))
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
          <SuggestionPanel items={items} envelopes={envelopes} envelopeBalanceMap={envelopeBalanceMap} availableBalanceMap={availableBalanceMap} envelopeMonthlyBudgetMap={envelopeMonthlyBudgetMap} tcRate={tcRate} ratings={ratings} onChanged={router.refresh} />

          <QuickRatePanel items={items} envelopeName={envelopeName} onChanged={router.refresh} />

          <RatingLinksPanel tokens={ratingTokens} onChanged={router.refresh} />

          <BatchSobreBar checkedIds={checkedIds} leafEnvelopes={leafEnvelopes} onApplied={router.refresh} onClear={() => setCheckedIds(new Set())} />

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {STATUS_ORDER.map(status => (
              <KanbanColumn
                key={status}
                status={status}
                items={byStatus[status]}
                allItems={items}
                envelopeName={envelopeName}
                leafEnvelopes={leafEnvelopes}
                ratings={ratings}
                onChanged={router.refresh}
                checkedIds={checkedIds}
                onToggleCheck={toggleCheck}
                tcRate={tcRate}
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
