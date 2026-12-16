'use client'

import { useState, useEffect, useTransition } from 'react'
import { Pencil, Trash2, Loader2, Plus, X, RefreshCw } from 'lucide-react'
import { Section } from '@/components/ui/Section'
import type { Envelope, SubEnvelope } from './page'
import {
  addMovement, distributeInterest, transferBetweenEnvelopes, consolidateEnvelopes,
  getEnvelopeMovements, deleteEnvelopeMovement, updateEnvelopeMovement,
} from './actions'
import type { MovType, EnvelopeMovement } from './actions'
import { createEnvelope, createSubEnvelope, deleteSubEnvelope, updateEnvelope } from '@/app/actions/envelopes'
import { addFinancialAccount, updateFinancialAccount, deleteFinancialAccount } from '@/app/actions/financialAccounts'
import type { FinancialAccountDetail } from '@/app/actions/financialAccounts'
import { timeWeightedAvgBalance, isInterestCredit } from '@/lib/envelopeBalances'

function fmtCRC(n: number) {
  return `₡${Math.round(n).toLocaleString('es-CR')}`
}

function fmtDate(d: string) {
  return new Date(d + 'T12:00:00').toLocaleDateString('es-CR', { day: '2-digit', month: 'short' })
}

const MOV_TYPES: { v: MovType; l: string }[] = [
  { v: 'deposito',     l: 'Depósito' },
  { v: 'retiro',       l: 'Retiro' },
  { v: 'interes',      l: 'Interés' },
  { v: 'traslado_in',  l: 'Traslado ↓' },
  { v: 'traslado_out', l: 'Traslado ↑' },
]

const TYPE_STYLE: Record<MovType, string> = {
  deposito:     'bg-[#a3e635]/10 text-[#a3e635]',
  retiro:       'bg-rose-500/10 text-rose-400',
  interes:      'bg-amber-500/10 text-amber-400',
  traslado_in:  'bg-sky-500/10 text-sky-400',
  traslado_out: 'bg-orange-500/10 text-orange-400',
}

const TYPE_LABEL: Record<MovType, string> = {
  deposito: 'Dep', retiro: 'Ret', interes: 'Int',
  traslado_in: 'Trásl ↓', traslado_out: 'Trásl ↑',
}

// ─── EnvelopeName ──────────────────────────────────────────────────────────────
// Inline rename, shared by root/sub/grandchild rows. These rows are themselves
// <button> toggles, so every click here must stopPropagation or it also fires
// the row's expand/collapse.

function EnvelopeName({ id, name, className }: { id: string; name: string; className: string }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue]     = useState(name)
  const [isPending, start]    = useTransition()

  function save() {
    const trimmed = value.trim()
    if (!trimmed || trimmed === name) { setEditing(false); setValue(name); return }
    start(async () => {
      const res = await updateEnvelope(id, { name: trimmed })
      if (res?.error) { setValue(name); }
      setEditing(false)
    })
  }

  if (editing) {
    return (
      <input
        autoFocus
        value={value}
        disabled={isPending}
        onChange={e => setValue(e.target.value)}
        onClick={e => e.stopPropagation()}
        onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Enter') save()
          if (e.key === 'Escape') { setValue(name); setEditing(false) }
        }}
        onBlur={save}
        className={`${className} bg-white/[0.08] border border-[#a3e635]/30 rounded px-1 outline-none min-w-0`}
      />
    )
  }

  return (
    <span className={`${className} group/name flex items-center gap-1 min-w-0`}>
      <span className="truncate">{name}</span>
      <button
        onClick={e => { e.stopPropagation(); setValue(name); setEditing(true) }}
        className="opacity-0 group-hover/name:opacity-100 text-zinc-600 hover:text-zinc-300 transition-opacity shrink-0"
        title="Renombrar"
      >
        <Pencil size={10} />
      </button>
    </span>
  )
}

// ─── AhorroCheck ───────────────────────────────────────────────────────────────
// Inline checkbox marking whether this envelope's deposits count as "ahorro"
// in /progreso's Ahorro/Inversión flow — classified here, right where
// envelopes already get created and managed, instead of a separate list
// that's easy to forget about when a new envelope shows up.

function AhorroCheck({ id, checked }: { id: string; checked: boolean }) {
  const [value, setValue]   = useState(checked)
  const [isPending, start]  = useTransition()

  function toggle(e: React.MouseEvent | React.KeyboardEvent) {
    e.stopPropagation()
    const next = !value
    setValue(next)
    start(async () => {
      const res = await updateEnvelope(id, { counts_as_ahorro: next })
      if (res?.error) setValue(!next)
    })
  }

  return (
    <span
      role="checkbox"
      aria-checked={value}
      tabIndex={0}
      onClick={toggle}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') toggle(e) }}
      title={value ? 'Cuenta como ahorro en Progreso' : 'No cuenta como ahorro en Progreso'}
      className={`shrink-0 w-4 h-4 rounded border flex items-center justify-center text-[9px] font-black transition-all ${
        isPending ? 'opacity-50' : ''
      } ${
        value
          ? 'bg-[#a3e635] border-[#a3e635] text-black'
          : 'border-zinc-700 text-transparent hover:border-zinc-500'
      }`}
    >
      ✓
    </span>
  )
}

// ─── InterestCheck ─────────────────────────────────────────────────────────────
// Same idea as AhorroCheck, for receives_interest — visible right in the main
// list (amber, matching the "interés" color used everywhere else on this
// page) instead of only inside the "+ Interés" modal, which is easy to miss
// since it only shows up while you're actively distributing a credit.

function InterestCheck({ id, checked }: { id: string; checked: boolean }) {
  const [value, setValue]   = useState(checked)
  const [isPending, start]  = useTransition()

  function toggle(e: React.MouseEvent | React.KeyboardEvent) {
    e.stopPropagation()
    const next = !value
    setValue(next)
    start(async () => {
      const res = await updateEnvelope(id, { receives_interest: next })
      if (res?.error) setValue(!next)
    })
  }

  return (
    <span
      role="checkbox"
      aria-checked={value}
      tabIndex={0}
      onClick={toggle}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') toggle(e) }}
      title={value ? 'Aplica para distribución de intereses' : 'No aplica para distribución de intereses'}
      className={`shrink-0 w-4 h-4 rounded border flex items-center justify-center text-[9px] font-black transition-all ${
        isPending ? 'opacity-50' : ''
      } ${
        value
          ? 'bg-amber-500 border-amber-500 text-black'
          : 'border-zinc-700 text-transparent hover:border-zinc-500'
      }`}
    >
      %
    </span>
  )
}

// ─── AddMovementPanel ──────────────────────────────────────────────────────────

function AddMovementPanel({
  envelope,
  leafEnvelopes = [],
  onClose,
  onSaved,
}: {
  envelope: Envelope | SubEnvelope
  leafEnvelopes?: (Envelope | SubEnvelope)[]
  onClose: () => void
  onSaved?: () => void
}) {
  const [type, setType]           = useState<MovType>('deposito')
  const [amount, setAmount]       = useState('')
  const [date, setDate]           = useState(new Date().toISOString().slice(0, 10))
  const [notes, setNotes]         = useState('')
  const [counterpartId, setCpart] = useState('')
  const [error, setError]         = useState('')
  const [isPending, start]        = useTransition()

  const isTraslado    = type === 'traslado_out' || type === 'traslado_in'
  const otherEnvelopes = leafEnvelopes.filter(e => e.id !== envelope.id)

  function handleSetType(v: MovType) {
    setType(v)
    if (v !== 'traslado_out' && v !== 'traslado_in') setCpart('')
  }

  function submit() {
    const amt = parseFloat(amount.replace(/,/g, ''))
    if (!amt || amt <= 0) { setError('Monto inválido'); return }
    if (isTraslado && !counterpartId) { setError('Seleccioná el sobre contrapartida'); return }
    setError('')
    start(async () => {
      if (isTraslado && counterpartId) {
        const fromId = type === 'traslado_out' ? envelope.id : counterpartId
        const toId   = type === 'traslado_out' ? counterpartId : envelope.id
        const res = await transferBetweenEnvelopes(fromId, toId, { date, amount: amt, notes })
        if (res?.error) { setError(res.error); return }
      } else {
        const res = await addMovement(envelope.id, { date, amount: amt, type, notes })
        if (res?.error) { setError(res.error); return }
      }
      if (onSaved) onSaved()
      else onClose()
    })
  }

  return (
    <div className="mx-4 mb-2 mt-0.5 rounded-xl bg-white/[0.04] border border-white/[0.08] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex gap-1 flex-wrap">
          {MOV_TYPES.map(({ v, l }) => (
            <button key={v} onClick={() => handleSetType(v)}
              className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all ${
                type === v ? 'bg-[#a3e635] text-black' : 'bg-white/[0.06] text-zinc-400 hover:text-zinc-200'
              }`}>{l}</button>
          ))}
        </div>
        <button onClick={onClose} className="text-zinc-600 hover:text-zinc-400 ml-2">
          <X size={12} />
        </button>
      </div>
      {isTraslado && (
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">
            {type === 'traslado_out' ? 'Sobre destino' : 'Sobre origen'}
          </p>
          <select
            value={counterpartId}
            onChange={e => setCpart(e.target.value)}
            className="w-full bg-[#0d120d] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40">
            <option value="">— Seleccionar sobre —</option>
            {otherEnvelopes.map(e => (
              <option key={e.id} value={e.id}>
                {e.name} · {fmtCRC(e.balance + e.interest)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Monto ₡</p>
          <input type="number" value={amount} onChange={e => setAmount(e.target.value)}
            placeholder="0"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Fecha</p>
          <input type="date" value={date} onChange={e => setDate(e.target.value)}
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40" />
        </div>
      </div>
      <div>
        <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Notas (opcional)</p>
        <input type="text" value={notes} onChange={e => setNotes(e.target.value)}
          placeholder="..."
          className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
      </div>
      {error && <p className="text-xs text-rose-400">{error}</p>}
      <div className="flex gap-2">
        <button onClick={submit} disabled={isPending}
          className="px-4 py-2 rounded-lg bg-[#a3e635] text-black text-xs font-black disabled:opacity-50">
          {isPending ? '...' : 'Guardar'}
        </button>
        <button onClick={onClose}
          className="px-4 py-2 rounded-lg bg-white/[0.06] text-zinc-400 text-xs">
          Cancelar
        </button>
      </div>
    </div>
  )
}

// ─── EditMovementRow ───────────────────────────────────────────────────────────

function EditMovementRow({
  m,
  currentEnvelopeId,
  leafEnvelopes,
  onSave,
  onCancel,
}: {
  m: EnvelopeMovement
  currentEnvelopeId: string
  leafEnvelopes: (Envelope | SubEnvelope)[]
  onSave: (data: { date: string; amount: number; movement_type: MovType; notes: string | null; envelope_id: string }) => Promise<string | null>
  onCancel: () => void
}) {
  const [type,   setType]   = useState<MovType>(m.movement_type)
  const [amount, setAmount] = useState(Math.abs(m.amount).toString())
  const [date,   setDate]   = useState(m.date)
  const [notes,  setNotes]  = useState(m.notes ?? '')
  const [envelopeId, setEnvelopeId] = useState(currentEnvelopeId)
  const [saving, setSaving] = useState(false)
  const [err,    setErr]    = useState<string | null>(null)

  async function save() {
    const amt = parseFloat(amount)
    if (!amt || amt <= 0) { setErr('Monto inválido'); return }
    setSaving(true)
    const error = await onSave({ date, amount: amt, movement_type: type, notes: notes || null, envelope_id: envelopeId })
    if (error) { setErr(error); setSaving(false) }
  }

  return (
    <div className="px-4 py-3 bg-white/[0.05] border-y border-white/[0.06] space-y-2.5">
      <p className="text-[9px] font-black text-[#a3e635]/60 uppercase tracking-widest">Editar movimiento</p>
      <div className="flex gap-1 flex-wrap">
        {MOV_TYPES.map(({ v, l }) => (
          <button key={v} onClick={() => setType(v)}
            className={`px-2 py-0.5 rounded text-[9px] font-bold transition-all ${
              type === v ? 'bg-[#a3e635] text-black' : 'bg-white/[0.06] text-zinc-500 hover:text-zinc-300'
            }`}>{l}</button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div>
          <p className="text-[9px] text-zinc-600 mb-0.5">Monto</p>
          <input type="number" value={amount} onChange={e => setAmount(e.target.value)}
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-[#a3e635]/40" />
        </div>
        <div>
          <p className="text-[9px] text-zinc-600 mb-0.5">Fecha</p>
          <input type="date" value={date} onChange={e => setDate(e.target.value)}
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-[#a3e635]/40" />
        </div>
        <div>
          <p className="text-[9px] text-zinc-600 mb-0.5">Notas</p>
          <input type="text" value={notes} onChange={e => setNotes(e.target.value)} placeholder="—"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1.5 text-xs text-white placeholder-zinc-700 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
      </div>
      <div>
        <p className="text-[9px] text-zinc-600 mb-0.5">Sobre <span className="text-zinc-700 normal-case">(a dónde pertenece este movimiento)</span></p>
        <select value={envelopeId} onChange={e => setEnvelopeId(e.target.value)}
          className="w-full bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1.5 text-xs text-white focus:outline-none focus:border-[#a3e635]/40">
          {leafEnvelopes.map(e => (
            <option key={e.id} value={e.id}>{e.name} ({e.custodio})</option>
          ))}
        </select>
      </div>
      {err && <p className="text-[10px] text-rose-400">{err}</p>}
      <div className="flex gap-1.5">
        <button onClick={save} disabled={saving}
          className="flex items-center gap-1 px-3 py-1.5 rounded bg-[#a3e635] text-black text-[10px] font-black disabled:opacity-50">
          {saving ? <Loader2 size={9} className="animate-spin" /> : null}
          Guardar
        </button>
        <button onClick={onCancel} className="px-3 py-1.5 text-[10px] text-zinc-500 hover:text-zinc-300">
          Cancelar
        </button>
      </div>
    </div>
  )
}

// ─── EnvelopeHistoryPanel ──────────────────────────────────────────────────────

function EnvelopeHistoryPanel({
  envelope,
  leafEnvelopes,
  onClose,
}: {
  envelope: Envelope | SubEnvelope
  leafEnvelopes: (Envelope | SubEnvelope)[]
  onClose: () => void
}) {
  const [movements,      setMovements]      = useState<EnvelopeMovement[] | null>(null)
  const [loading,        setLoading]        = useState(true)
  const [showAdd,        setShowAdd]        = useState(false)
  const [editingId,      setEditingId]      = useState<string | null>(null)
  const [confirmDelId,   setConfirmDelId]   = useState<string | null>(null)
  const [deletingId,     setDeletingId]     = useState<string | null>(null)
  const [err,            setErr]            = useState<string | null>(null)

  async function load() {
    setLoading(true)
    const { data } = await getEnvelopeMovements(envelope.id)
    setMovements(data)
    setLoading(false)
  }

  useEffect(() => { load() }, [envelope.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function handleDelete(id: string) {
    if (confirmDelId !== id) { setConfirmDelId(id); return }
    setDeletingId(id)
    const res = await deleteEnvelopeMovement(id)
    if (res.error) { setErr(res.error); setDeletingId(null); setConfirmDelId(null); return }
    setMovements(ms => ms?.filter(x => x.id !== id) ?? null)
    setDeletingId(null)
    setConfirmDelId(null)
  }

  async function handleUpdate(
    id: string,
    data: { date: string; amount: number; movement_type: MovType; notes: string | null; envelope_id: string },
  ): Promise<string | null> {
    const res = await updateEnvelopeMovement(id, data)
    if (res.error) return res.error
    await load()
    setEditingId(null)
    return null
  }

  const isLeaf = !('children' in envelope && (envelope as Envelope).children?.length > 0)

  return (
    <div className="border-t border-white/[0.04]">
      {/* Header bar */}
      <div className="flex items-center justify-between px-4 py-2 bg-white/[0.02]">
        <div className="flex items-center gap-2">
          {isLeaf && (
            <button
              onClick={() => { setShowAdd(v => !v); setEditingId(null) }}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[9px] font-black transition-all ${
                showAdd
                  ? 'bg-[#a3e635] text-black'
                  : 'bg-[#a3e635]/10 text-[#a3e635] hover:bg-[#a3e635]/20'
              }`}
            >
              <Plus size={9} />
              Movimiento
            </button>
          )}
          <button
            onClick={load}
            className="p-1 rounded text-zinc-600 hover:text-zinc-400 transition-colors"
            title="Recargar historial"
          >
            <RefreshCw size={10} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <button onClick={onClose} className="text-zinc-600 hover:text-zinc-400 p-1">
          <X size={11} />
        </button>
      </div>

      {/* Add form */}
      {showAdd && (
        <AddMovementPanel
          envelope={envelope}
          leafEnvelopes={leafEnvelopes}
          onClose={() => setShowAdd(false)}
          onSaved={async () => { setShowAdd(false); await load() }}
        />
      )}

      {/* History list */}
      <div className="px-0">
        {err && (
          <p className="text-[10px] text-rose-400 px-4 py-2">{err}</p>
        )}
        {loading && !movements && (
          <div className="flex items-center justify-center py-6 gap-2 text-zinc-700">
            <Loader2 size={12} className="animate-spin" />
            <span className="text-[10px]">Cargando historial…</span>
          </div>
        )}
        {!loading && movements?.length === 0 && (
          <p className="text-[10px] text-zinc-700 px-4 py-4 text-center">Sin movimientos registrados.</p>
        )}
        {movements && movements.length > 0 && (
          <div>
            <div className="px-4 pt-2 pb-1 flex items-center justify-between gap-2">
              <p className="text-[8px] font-black text-zinc-700 uppercase tracking-[0.16em]">
                Historial · {movements.length} movimiento{movements.length !== 1 ? 's' : ''}
              </p>
              {(() => {
                const totalInterest = movements.filter(isInterestCredit).reduce((s, m) => s + m.amount, 0)
                return totalInterest > 0 ? (
                  <p className="text-[8px] font-black text-amber-500/70 uppercase tracking-[0.1em] shrink-0">
                    Int. acreditado: {fmtCRC(totalInterest)}
                  </p>
                ) : null
              })()}
            </div>
            {movements.map(m => (
              <div key={m.id}>
                {editingId === m.id ? (
                  <EditMovementRow
                    m={m}
                    currentEnvelopeId={envelope.id}
                    leafEnvelopes={leafEnvelopes}
                    onSave={(data) => handleUpdate(m.id, data)}
                    onCancel={() => setEditingId(null)}
                  />
                ) : (
                  <div className={`flex items-center gap-2 px-4 py-2 border-t border-white/[0.03] transition-colors ${
                    confirmDelId === m.id ? 'bg-rose-900/10' : 'hover:bg-white/[0.02]'
                  }`}>
                    <span className="text-[9px] text-zinc-600 tabular-nums shrink-0 w-11">
                      {fmtDate(m.date)}
                    </span>
                    <span className={`text-[8px] font-black px-1.5 py-0.5 rounded shrink-0 ${
                      isInterestCredit(m) ? TYPE_STYLE.interes : TYPE_STYLE[m.movement_type]
                    }`}
                      title={isInterestCredit(m) && m.movement_type === 'traslado_in' ? 'Interés acreditado proporcionalmente' : undefined}
                    >
                      {isInterestCredit(m) ? 'Int' : TYPE_LABEL[m.movement_type]}
                    </span>
                    <span className={`text-[11px] font-black tabular-nums shrink-0 ${
                      m.amount >= 0 ? 'text-[#a3e635]' : 'text-rose-400'
                    }`}>
                      {m.amount >= 0 ? '+' : ''}{fmtCRC(m.amount)}
                    </span>
                    <span className="flex-1 text-[9px] text-zinc-600 truncate min-w-0">
                      {m.notes ?? ''}
                    </span>
                    <button
                      onClick={() => { setEditingId(m.id); setConfirmDelId(null) }}
                      className="shrink-0 p-1 rounded text-zinc-700 hover:text-zinc-400 transition-colors"
                      title="Editar"
                    >
                      <Pencil size={10} />
                    </button>
                    <button
                      onClick={() => handleDelete(m.id)}
                      disabled={deletingId === m.id}
                      className={`shrink-0 p-1 rounded transition-colors disabled:opacity-40 ${
                        confirmDelId === m.id
                          ? 'text-rose-400 hover:text-rose-300 bg-rose-500/10'
                          : 'text-zinc-700 hover:text-rose-400'
                      }`}
                      title={confirmDelId === m.id ? 'Toca de nuevo para confirmar' : 'Eliminar'}
                    >
                      {deletingId === m.id
                        ? <Loader2 size={10} className="animate-spin" />
                        : <Trash2 size={10} />}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── InterestModal ─────────────────────────────────────────────────────────────
// Splits a real bank interest credit across a custodio's sobres, weighted by
// each one's time-weighted average balance over the accrual period (not just
// today's snapshot) — a sobre funded yesterday shouldn't get the same cut as
// one that's held the same amount all month — and only among sobres the user
// has opted in (persisted per-envelope, so "Corte de pelo" stays excluded
// without re-choosing it every time).

// isInterestCredit now lives in @/lib/envelopeBalances — shared with the
// balance computation in page.tsx so the "+X int." annotation and this
// modal's weighting agree on what counts as a real interest credit.

function InterestModal({
  custodio, envelopes, onClose,
}: { custodio: string; envelopes: (Envelope | SubEnvelope)[]; onClose: () => void }) {
  const today = new Date().toISOString().slice(0, 10)

  // A sobre named "Intereses..." is a real holding account the bank already
  // paid into — when one exists for this custodio, it's the source: debited
  // down as the other sobres are credited (conservation-respecting transfer,
  // not money created from nothing), and excluded from the recipient list.
  const sourceEnvelope = envelopes.find(e => /inter[eé]s/i.test(e.name)) ?? null
  const targetEnvelopes = envelopes.filter(e => e.id !== sourceEnvelope?.id)
  // Rounded once and reused everywhere (prefill, display, validation) so the
  // amount the user sees is always the exact one the check is run against —
  // comparing the displayed rounded figure against the raw decimal balance
  // could reject a total that matches what's on screen.
  const sourceAvailable = sourceEnvelope
    ? Math.round(sourceEnvelope.ownMovements.reduce((s, m) => s + m.amount, 0))
    : 0

  // Default period start: the day after the most recent interest credit any
  // of these sobres already received, or their earliest movement if none —
  // mirrors how a real bank statement reports an accrual period. Per-sobre
  // longevity (how much of this window each one actually existed for) is
  // handled separately below, from each sobre's own createdAt.
  //
  // A past distribution isn't always tagged movement_type 'interes': when a
  // custodio has a real source sobre, its credits are 'traslado_in' instead
  // (conservation-respecting — see distributeInterest), so they're tagged by
  // notes text instead. Matching on notes, not type, keeps both this default
  // AND the weighting below correct regardless of which path was used —
  // otherwise the window would never advance past the earliest movement, and
  // already-credited interest would start compounding into next period's base.
  const defaultFrom = (() => {
    let lastInterest: string | null = null
    let earliest: string | null = null
    for (const e of targetEnvelopes) {
      for (const m of e.ownMovements) {
        if (!earliest || m.date < earliest) earliest = m.date
        if (isInterestCredit(m) && (!lastInterest || m.date > lastInterest)) lastInterest = m.date
      }
    }
    if (lastInterest) {
      const d = new Date(lastInterest + 'T12:00:00')
      d.setDate(d.getDate() + 1)
      return d.toISOString().slice(0, 10)
    }
    return earliest ?? today
  })()

  const [total, setTotal]       = useState(sourceAvailable > 0 ? String(sourceAvailable) : '')
  const [dateFrom, setDateFrom] = useState(defaultFrom)
  const [dateTo, setDateTo]     = useState(today)
  const [included, setIncluded] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(targetEnvelopes.map(e => [e.id, e.receivesInterest]))
  )
  const [error, setError]  = useState('')
  const [isPending, start] = useTransition()

  function toggle(id: string) {
    setIncluded(prev => ({ ...prev, [id]: !prev[id] }))
  }

  const totalInterest = parseFloat(total) || 0

  // Per-sobre longevity, not per-cuenta: a sobre never gets weighted for days
  // before it actually existed, regardless of the window picked above —
  // createdAt is authoritative, movement history isn't (a data migration
  // reset several sobres' movements without changing when they were really
  // created).
  const weighted = targetEnvelopes.map(e => {
    const effectiveFrom = e.createdAt && e.createdAt > dateFrom ? e.createdAt : dateFrom
    const rawWeight = included[e.id] && effectiveFrom <= dateTo
      ? timeWeightedAvgBalance(e.ownMovements.filter(m => !isInterestCredit(m)), effectiveFrom, dateTo)
      : 0
    return { id: e.id, name: e.name, weight: Math.max(0, rawWeight), rawWeight }
  })
  const totalWeight = weighted.reduce((s, w) => s + w.weight, 0)
  const allocations = weighted.map(w => ({
    envelopeId: w.id,
    name: w.name,
    amount: totalWeight > 0 ? (w.weight / totalWeight) * totalInterest : 0,
    // Clamped to 0 above but still negative here — the sobre was in the
    // hole (e.g. a self-loan draw) for most of the period, not just empty.
    // Surfaced separately so it doesn't read the same as a sobre with no
    // money in it at all.
    wasNegative: w.rawWeight < -0.5,
  }))

  function submit() {
    if (!totalInterest || totalInterest <= 0) { setError('Monto inválido'); return }
    if (dateFrom > dateTo) { setError('El período es inválido'); return }
    if (sourceEnvelope && totalInterest > sourceAvailable) {
      setError(`El sobre de intereses solo tiene ₡${sourceAvailable.toLocaleString('es-CR')} disponible`)
      return
    }
    setError('')
    start(async () => {
      // Persist any inclusion changes made in this session before distributing.
      const flagChanges = targetEnvelopes.filter(e => included[e.id] !== e.receivesInterest)
      await Promise.all(flagChanges.map(e => updateEnvelope(e.id, { receives_interest: included[e.id] })))

      const res = await distributeInterest(allocations, dateTo, custodio, sourceEnvelope?.id)
      if (res?.error) { setError(res.error); return }
      onClose()
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="bg-[#0d120d] border border-[#a3e635]/[0.15] rounded-2xl p-6 w-full max-w-sm space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[9px] font-black text-[#a3e635]/50 uppercase tracking-[0.18em]">Acreditar interés</p>
            <p className="text-base font-black text-white mt-0.5">{custodio}</p>
          </div>
          <button onClick={onClose} className="text-zinc-600 hover:text-zinc-400 text-sm">✕</button>
        </div>

        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">
            Interés total ₡
            {sourceEnvelope && (
              <span className="text-zinc-700 normal-case tracking-normal ml-1">
                (desde &quot;{sourceEnvelope.name}&quot; · disponible ₡{sourceAvailable.toLocaleString('es-CR')})
              </span>
            )}
          </p>
          <input type="number" value={total} onChange={e => setTotal(e.target.value)}
            placeholder="0"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Período desde</p>
            <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
              className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40" />
          </div>
          <div>
            <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">hasta</p>
            <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
              className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40" />
          </div>
        </div>

        <div className="rounded-xl bg-white/[0.03] border border-white/[0.05] p-3 space-y-1.5 max-h-60 overflow-y-auto">
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider mb-2">
            Sobres a incluir <span className="text-zinc-700 normal-case tracking-normal">(ponderado por saldo × tiempo desde su creación)</span>
          </p>
          {allocations.map(a => (
            <label key={a.envelopeId} className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={included[a.envelopeId] ?? false}
                onChange={() => toggle(a.envelopeId)}
                className="accent-[#a3e635] w-3.5 h-3.5 shrink-0" />
              <span className="flex-1 text-[10px] text-zinc-400 truncate">{a.name}</span>
              <span
                className={`text-[10px] tabular-nums shrink-0 ${
                  included[a.envelopeId] ? (a.wasNegative && a.amount <= 0.01 ? 'text-orange-500/70' : 'text-[#a3e635]') : 'text-zinc-700'
                }`}
                title={included[a.envelopeId] && a.wasNegative && a.amount <= 0.01
                  ? 'Saldo promedio negativo en este período (p.ej. autopréstamo), no vacío — no entra en este reparto'
                  : undefined}
              >
                {included[a.envelopeId] && a.amount > 0.01
                  ? `+₡${a.amount.toLocaleString('es-CR', { maximumFractionDigits: 0 })}`
                  : included[a.envelopeId] && a.wasNegative
                    ? 'saldo neg.'
                    : '—'}
              </span>
            </label>
          ))}
        </div>

        {error && <p className="text-xs text-rose-400">{error}</p>}
        <div className="flex gap-2">
          <button onClick={submit} disabled={isPending}
            className="flex-1 py-2 rounded-lg bg-[#a3e635] text-black text-xs font-black disabled:opacity-50">
            {isPending ? '...' : 'Acreditar'}
          </button>
          <button onClick={onClose} className="px-4 py-2 rounded-lg bg-white/[0.06] text-zinc-400 text-xs">
            Cancelar
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── GrandchildRow ─────────────────────────────────────────────────────────────

function GrandchildRow({ gc }: {
  gc: { id: string; name: string; balance: number; interest: number }
}) {
  const [deleting, start] = useTransition()
  const [confirm, setConfirm] = useState(false)

  function handleDelete(e: React.MouseEvent) {
    e.stopPropagation()
    if (!confirm) { setConfirm(true); return }
    start(async () => { await deleteSubEnvelope(gc.id) })
  }

  return (
    <div className="flex items-center gap-2 py-0.5">
      <span className="w-1 h-1 rounded-full bg-zinc-700 shrink-0" />
      <EnvelopeName id={gc.id} name={gc.name} className="flex-1 text-[10px] text-zinc-600" />
      <span className="text-[10px] tabular-nums text-zinc-600 shrink-0">
        {fmtCRC(gc.balance + gc.interest)}
      </span>
      <button
        onClick={handleDelete}
        disabled={deleting}
        title={confirm ? 'Confirmar eliminación' : 'Eliminar'}
        className={`text-[10px] w-5 text-center shrink-0 transition-colors ${
          confirm ? 'text-rose-400 hover:text-rose-300' : 'text-zinc-700 hover:text-zinc-500'
        }`}>
        {deleting ? '…' : confirm ? '!' : '×'}
      </button>
    </div>
  )
}

// ─── SubEnvelopeRow ────────────────────────────────────────────────────────────

function SubEnvelopeRow({ sub, isOpen, onToggle, leafEnvelopes }: {
  sub: SubEnvelope; isOpen: boolean; onToggle: () => void
  leafEnvelopes: (Envelope | SubEnvelope)[]
}) {
  const [deleting, startDelete] = useTransition()
  const [confirmDel, setConfirmDel] = useState(false)

  function handleDelete(e: React.MouseEvent) {
    e.stopPropagation()
    if (!confirmDel) { setConfirmDel(true); return }
    startDelete(async () => { await deleteSubEnvelope(sub.id) })
  }

  return (
    <div>
      <button onClick={onToggle}
        className={`w-full flex items-center gap-3 pl-9 pr-4 py-2 text-left transition-colors ${
          isOpen ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]'
        }`}>
        <span className="w-1.5 h-1.5 rounded-full shrink-0 opacity-70" style={{ background: sub.color ?? '#888' }} />
        <AhorroCheck id={sub.id} checked={sub.counts_as_ahorro} />
        <InterestCheck id={sub.id} checked={sub.receivesInterest} />
        <EnvelopeName id={sub.id} name={sub.name} className="flex-1 text-[11px] text-zinc-400" />
        <div className="shrink-0 flex flex-col items-end gap-0.5">
          <span className={`text-[11px] font-black tabular-nums ${
            (sub.balance + sub.interest) > 0 ? 'text-zinc-300' : 'text-zinc-600'
          }`}>{fmtCRC(sub.balance + sub.interest)}</span>
          {sub.interestCredited > 0 && (
            <span className="text-[8px] tabular-nums text-amber-500/50">
              +{fmtCRC(sub.interestCredited)} int.
            </span>
          )}
        </div>
        <button
          onClick={handleDelete}
          disabled={deleting}
          title={confirmDel ? 'Toca de nuevo para confirmar' : 'Eliminar sub-sobre'}
          className={`text-[10px] w-5 text-center shrink-0 transition-colors ${
            confirmDel ? 'text-rose-400 hover:text-rose-300' : 'text-zinc-700 hover:text-zinc-500'
          }`}>
          {deleting ? '…' : confirmDel ? '!' : '×'}
        </button>
        <span className="text-zinc-700 text-[10px] w-3 text-center shrink-0 hover:text-zinc-500">
          {isOpen ? '−' : '+'}
        </span>
      </button>
      {isOpen && (
        <>
          <EnvelopeHistoryPanel envelope={sub} leafEnvelopes={leafEnvelopes} onClose={onToggle} />
          {sub.grandchildren.length > 0 && (
            <div className="pl-9 pr-4 pb-2 pt-1 space-y-0.5 bg-white/[0.02] border-t border-white/[0.03]">
              <p className="text-[8px] text-zinc-700 uppercase tracking-wider mb-1">Sub-sobres anidados</p>
              {sub.grandchildren.map(gc => <GrandchildRow key={gc.id} gc={gc} />)}
            </div>
          )}
        </>
      )}
    </div>
  )
}

// ─── ConsolidatePanel ──────────────────────────────────────────────────────────
// Picks several source sobres with one amount each, all flowing into a single
// destination sobre in one submit — the "sobres de ahorro, consolidar en 1"
// case the user kept having to do one transferBetweenEnvelopes call at a time
// for. Reuses the exact same conservation-respecting traslado_out/traslado_in
// pair per source (consolidateEnvelopes), just batched server-side.

function ConsolidatePanel({
  leafEnvelopes,
  defaultCustodio,
  onClose,
}: {
  leafEnvelopes: (Envelope | SubEnvelope)[]
  defaultCustodio: string | null
  onClose: () => void
}) {
  const [toId, setToId]       = useState('')
  const [date, setDate]       = useState(new Date().toISOString().slice(0, 10))
  const [notes, setNotes]     = useState('')
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [error, setError]     = useState('')
  const [isPending, start]    = useTransition()

  const sortedEnvelopes = [...leafEnvelopes].sort((a, b) => {
    if (a.custodio !== b.custodio) {
      if (defaultCustodio) {
        if (a.custodio === defaultCustodio) return -1
        if (b.custodio === defaultCustodio) return 1
      }
      return a.custodio.localeCompare(b.custodio)
    }
    return a.name.localeCompare(b.name)
  })

  function toggle(id: string) {
    setChecked(prev => ({ ...prev, [id]: !prev[id] }))
  }

  // Rounded once and reused everywhere (display, "Máx" prefill, validation) —
  // same reasoning as InterestModal's sourceAvailable: comparing the rounded
  // figure the user sees/types against the raw decimal balance can reject an
  // amount that matches exactly what's on screen (e.g. shows ₡6,901 but the
  // real balance is ₡6,900.6, so typing the displayed 6901 used to fail).
  function availOf(id: string) {
    const env = leafEnvelopes.find(e => e.id === id)
    return env ? Math.round(env.balance + env.interest) : 0
  }

  function setMax(id: string) {
    setChecked(prev => ({ ...prev, [id]: true }))
    setAmounts(a => ({ ...a, [id]: String(availOf(id)) }))
  }

  const toEnvelope = sortedEnvelopes.find(e => e.id === toId) ?? null
  const sourceIds = Object.entries(checked).filter(([id, v]) => v && id !== toId).map(([id]) => id)
  const parsedAmounts = sourceIds.map(id => parseFloat((amounts[id] ?? '').replace(/,/g, '')) || 0)
  const totalAmount = parsedAmounts.reduce((s, a) => s + a, 0)
  const selectedCount = parsedAmounts.filter(a => a > 0).length
  const summaryRows = sourceIds
    .map(id => ({ id, name: leafEnvelopes.find(e => e.id === id)?.name ?? '', amount: parseFloat((amounts[id] ?? '').replace(/,/g, '')) || 0 }))
    .filter(r => r.amount > 0)

  function submit() {
    if (!toId) { setError('Seleccioná el sobre destino'); return }
    const valid = sourceIds
      .map(id => ({ envelopeId: id, amount: parseFloat((amounts[id] ?? '').replace(/,/g, '')) || 0 }))
      .filter(s => s.amount > 0)
    if (valid.length === 0) { setError('Marcá al menos un sobre origen y ponele un monto'); return }
    for (const s of valid) {
      const avail = availOf(s.envelopeId)
      if (s.amount > avail) {
        const env = leafEnvelopes.find(e => e.id === s.envelopeId)
        setError(`"${env?.name}" solo tiene ${fmtCRC(avail)} disponible`)
        return
      }
    }
    setError('')
    start(async () => {
      const res = await consolidateEnvelopes(toId, valid, { date, notes: notes || undefined })
      if (res?.error) { setError(res.error); return }
      onClose()
    })
  }

  return (
    <div className="rounded-2xl bg-[#0d120d] border border-[#a3e635]/[0.15] p-4 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-[9px] font-black text-[#a3e635]/60 uppercase tracking-widest">
          Consolidar sobres
          {selectedCount > 0 && (
            <span className="text-zinc-600 normal-case tracking-normal ml-1.5">
              · {selectedCount} origen{selectedCount !== 1 ? 'es' : ''} · {fmtCRC(totalAmount)}
            </span>
          )}
        </p>
        <button onClick={onClose} className="text-zinc-600 hover:text-zinc-400"><X size={12} /></button>
      </div>

      <div>
        <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Sobre destino</p>
        <select value={toId} onChange={e => setToId(e.target.value)}
          className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40">
          <option value="">— Seleccionar sobre —</option>
          {sortedEnvelopes.map(e => (
            <option key={e.id} value={e.id}>{e.name} · {e.custodio} · {fmtCRC(e.balance + e.interest)}</option>
          ))}
        </select>
      </div>

      <div>
        <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1.5">
          Sobres origen <span className="text-zinc-700 normal-case tracking-normal">(marcá los que querés vaciar, con cuánto de cada uno)</span>
        </p>
        <div className="rounded-xl bg-white/[0.03] border border-white/[0.05] max-h-60 overflow-y-auto divide-y divide-white/[0.03]">
          {sortedEnvelopes.filter(e => e.id !== toId).map(e => {
            const isChecked = !!checked[e.id]
            const avail = availOf(e.id)
            return (
              <div key={e.id} className="flex items-center gap-2 px-3 py-2">
                <input type="checkbox" checked={isChecked} onChange={() => toggle(e.id)}
                  className="accent-[#a3e635] w-3.5 h-3.5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-[11px] text-zinc-300 truncate">{e.name}</p>
                  <p className="text-[9px] text-zinc-600">{e.custodio} · disponible {fmtCRC(avail)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setMax(e.id)}
                  disabled={avail <= 0}
                  className="shrink-0 text-[8px] font-black text-[#a3e635]/60 hover:text-[#a3e635] uppercase tracking-wider px-1.5 py-1 rounded border border-[#a3e635]/[0.15] hover:border-[#a3e635]/40 disabled:opacity-30 disabled:pointer-events-none transition-colors">
                  Máx
                </button>
                <input
                  type="number"
                  disabled={!isChecked}
                  value={amounts[e.id] ?? ''}
                  onChange={ev => setAmounts(a => ({ ...a, [e.id]: ev.target.value }))}
                  placeholder="0"
                  className="w-28 bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-white placeholder-zinc-600 text-right disabled:opacity-30 focus:outline-none focus:border-[#a3e635]/40"
                />
              </div>
            )
          })}
        </div>
      </div>

      {toEnvelope && summaryRows.length > 0 && (
        <div className="rounded-xl bg-[#a3e635]/[0.04] border border-[#a3e635]/[0.12] p-3 space-y-1">
          <p className="text-[9px] font-black text-[#a3e635]/70 uppercase tracking-wider">Resumen</p>
          {summaryRows.map(r => (
            <div key={r.id} className="flex items-center justify-between gap-2 text-[10px]">
              <span className="text-zinc-400 truncate">{r.name}</span>
              <span className="text-zinc-300 tabular-nums shrink-0">{fmtCRC(r.amount)}</span>
            </div>
          ))}
          <div className="flex items-center justify-between gap-2 text-[10px] pt-1 border-t border-white/[0.06] mt-1">
            <span className="text-zinc-500">→ {toEnvelope.name}</span>
            <span className="text-[#a3e635] font-black tabular-nums shrink-0">{fmtCRC(totalAmount)}</span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Fecha</p>
          <input type="date" value={date} onChange={e => setDate(e.target.value)}
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40" />
        </div>
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Notas (opcional)</p>
          <input type="text" value={notes} onChange={e => setNotes(e.target.value)}
            placeholder="..."
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
      </div>

      {error && <p className="text-xs text-rose-400">{error}</p>}
      <div className="flex gap-2">
        <button onClick={submit} disabled={isPending}
          className="px-4 py-2 rounded-lg bg-[#a3e635] text-black text-xs font-black disabled:opacity-50">
          {isPending ? '...' : 'Consolidar'}
        </button>
        <button onClick={onClose} className="px-4 py-2 rounded-lg bg-white/[0.06] text-zinc-400 text-xs">
          Cancelar
        </button>
      </div>
    </div>
  )
}

// ─── AddEnvelopePanel ──────────────────────────────────────────────────────────

const SUB_PRESET_COLORS = ['#a3e635','#60a5fa','#f472b6','#fb923c','#a78bfa','#34d399','#fbbf24','#f87171']

function AddEnvelopePanel({ custodios, onClose }: { custodios: string[]; onClose: () => void }) {
  const [name, setCustName]   = useState('')
  // '' forces a pick; 'new' reveals the free-text input below — this is the
  // only way to add a custodio string, so a typo (e.g. "BNCR" vs the
  // existing "Banco Nacional") silently creates a whole new "cuenta" group
  // instead of filing the sobre under the real one. Picking from the
  // existing list is the default path; "+ Nueva cuenta" is the exception.
  const [custodioMode, setCustMode] = useState<'' | 'new' | string>(custodios[0] ?? 'new')
  const [newCustodio, setNewCust]   = useState('')
  const [color, setColor]     = useState(SUB_PRESET_COLORS[0])
  const [rate, setRate]       = useState('')
  const [balance, setBalance] = useState('')
  const [error, setError]     = useState('')
  const [isPending, start]    = useTransition()

  const custodio = custodioMode === 'new' ? newCustodio.trim() : custodioMode

  function submit() {
    if (!name.trim())     { setError('Nombre requerido'); return }
    if (!custodio)        { setError('Custodio requerido'); return }
    setError('')
    start(async () => {
      const res = await createEnvelope({
        name, custodio, color,
        annual_rate: rate ? parseFloat(rate) : null,
        initial_balance: balance ? parseFloat(balance.replace(/,/g, '')) : null,
      })
      if (res?.error) { setError(res.error); return }
      onClose()
    })
  }

  return (
    <div className="rounded-2xl bg-[#0d120d] border border-[#a3e635]/[0.15] p-4 space-y-3">
      <p className="text-[9px] font-black text-[#a3e635]/60 uppercase tracking-widest">Nuevo sobre</p>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Nombre</p>
          <input value={name} onChange={e => setCustName(e.target.value)} placeholder="Fondo de emergencia"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Custodio / Banco</p>
          <select value={custodioMode} onChange={e => setCustMode(e.target.value)}
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-[#a3e635]/40">
            {custodios.map(c => <option key={c} value={c}>{c}</option>)}
            <option value="new">+ Nueva cuenta</option>
          </select>
          {custodioMode === 'new' && (
            <input value={newCustodio} onChange={e => setNewCust(e.target.value)} placeholder="Nombre exacto del banco/custodio"
              className="w-full mt-1.5 bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
          )}
        </div>
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Tasa anual % (opcional)</p>
          <input type="number" step="0.01" value={rate} onChange={e => setRate(e.target.value)} placeholder="4.5"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Saldo inicial ₡ (opcional)</p>
          <input type="number" value={balance} onChange={e => setBalance(e.target.value)} placeholder="0"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
      </div>
      <div>
        <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1.5">Color</p>
        <div className="flex gap-1.5 flex-wrap">
          {SUB_PRESET_COLORS.map(c => (
            <button key={c} type="button" onClick={() => setColor(c)}
              className={`w-5 h-5 rounded-full transition-all ${color === c ? 'ring-2 ring-white/60 ring-offset-1 ring-offset-[#080c08] scale-110' : 'opacity-60 hover:opacity-100'}`}
              style={{ background: c }} />
          ))}
        </div>
      </div>
      {error && <p className="text-xs text-rose-400">{error}</p>}
      <div className="flex gap-2">
        <button onClick={submit} disabled={isPending}
          className="px-4 py-2 rounded-lg bg-[#a3e635] text-black text-xs font-black disabled:opacity-50 transition-opacity">
          {isPending ? '...' : 'Crear sobre'}
        </button>
        <button onClick={onClose} className="px-4 py-2 rounded-lg bg-white/[0.06] text-zinc-400 text-xs hover:text-zinc-200 transition-colors">
          Cancelar
        </button>
      </div>
    </div>
  )
}

// ─── AddSubEnvelopePanel ───────────────────────────────────────────────────────

function AddSubEnvelopePanel({ parentId, onClose }: { parentId: string; onClose: () => void }) {
  const [name, setName]       = useState('')
  const [color, setColor]     = useState(SUB_PRESET_COLORS[0])
  const [rate, setRate]       = useState('')
  const [balance, setBalance] = useState('')
  const [error, setError]     = useState('')
  const [isPending, start]    = useTransition()

  function submit() {
    if (!name.trim()) { setError('Nombre requerido'); return }
    setError('')
    start(async () => {
      const res = await createSubEnvelope(parentId, {
        name, color,
        annual_rate: rate ? parseFloat(rate) : null,
        initial_balance: balance ? parseFloat(balance.replace(/,/g, '')) : null,
      })
      if (res?.error) { setError(res.error); return }
      onClose()
    })
  }

  return (
    <div className="mx-4 mb-3 mt-1 rounded-xl bg-white/[0.04] border border-[#a3e635]/[0.12] p-4 space-y-3">
      <p className="text-[9px] font-black text-[#a3e635]/60 uppercase tracking-widest">Nuevo sub-sobre</p>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Nombre</p>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="Fondo X"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Tasa anual % (opcional)</p>
          <input type="number" step="0.01" value={rate} onChange={e => setRate(e.target.value)} placeholder="4.5"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 items-start">
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1.5">Color</p>
          <div className="flex gap-1.5 flex-wrap">
            {SUB_PRESET_COLORS.map(c => (
              <button key={c} type="button" onClick={() => setColor(c)}
                className={`w-5 h-5 rounded-full transition-all ${color === c ? 'ring-2 ring-white/60 ring-offset-1 ring-offset-[#080c08] scale-110' : 'opacity-60 hover:opacity-100'}`}
                style={{ background: c }} />
            ))}
          </div>
        </div>
        <div>
          <p className="text-[9px] text-zinc-500 uppercase tracking-wider mb-1">Saldo inicial ₡ (opcional)</p>
          <input type="number" value={balance} onChange={e => setBalance(e.target.value)} placeholder="0"
            className="w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
        </div>
      </div>
      {error && <p className="text-xs text-rose-400">{error}</p>}
      <div className="flex gap-2">
        <button onClick={submit} disabled={isPending}
          className="px-4 py-2 rounded-lg bg-[#a3e635] text-black text-xs font-black disabled:opacity-50 transition-opacity">
          {isPending ? '...' : 'Crear sub-sobre'}
        </button>
        <button onClick={onClose} className="px-4 py-2 rounded-lg bg-white/[0.06] text-zinc-400 text-xs hover:text-zinc-200 transition-colors">
          Cancelar
        </button>
      </div>
    </div>
  )
}

// ─── AccountSettingsModal ────────────────────────────────────────────────────
// Bank-account identity (type + last4) per custodio — feeds the inbox's
// duplicate/credit-card/internal-transfer detection, which needs to know
// which real account a notification email refers to instead of guessing
// from wording alone.

const ACCOUNT_TYPES: { value: string; label: string }[] = [
  { value: 'checking',    label: 'Cuenta corriente / débito' },
  { value: 'savings',     label: 'Ahorro' },
  { value: 'credit_card', label: 'Tarjeta de crédito' },
  { value: 'cash',        label: 'Efectivo' },
  { value: 'investment',  label: 'Inversión' },
]

function AccountRow({ account }: { account: FinancialAccountDetail }) {
  const [editing, setEditing] = useState(false)
  const [name, setName]       = useState(account.name)
  const [type, setType]       = useState(account.account_type)
  const [last4, setLast4]     = useState(account.last4 ?? '')
  const [currency, setCurrency] = useState(account.currency_code)
  const [error, setError]     = useState('')
  const [isPending, start]    = useTransition()

  function save() {
    if (!name.trim()) { setError('Nombre requerido'); return }
    if (last4 && !/^\d{4}$/.test(last4)) { setError('Deben ser 4 dígitos'); return }
    setError('')
    start(async () => {
      const res = await updateFinancialAccount(account.id, {
        name: name.trim(), account_type: type, last4: last4 || null, currency_code: currency,
      })
      if (res?.error) { setError(res.error); return }
      setEditing(false)
    })
  }

  function remove() {
    if (!window.confirm(`¿Eliminar la cuenta "${account.name}"?`)) return
    start(async () => { await deleteFinancialAccount(account.id) })
  }

  const inp = 'bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1 text-[11px] text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40'

  if (editing) {
    return (
      <div className="py-1.5 border-b border-white/[0.04] last:border-0 space-y-1">
        <div className="flex gap-1.5">
          <input value={name} onChange={e => setName(e.target.value)} placeholder="Nombre" className={`flex-1 ${inp}`} />
          <input value={last4} onChange={e => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
            placeholder="últ. 4" className={`w-16 ${inp}`} />
        </div>
        <div className="flex gap-1.5">
          <select value={type} onChange={e => setType(e.target.value)} className={`flex-1 ${inp}`}>
            {ACCOUNT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
          <select value={currency} onChange={e => setCurrency(e.target.value)} className={`w-20 ${inp}`}>
            <option value="CRC">₡ CRC</option>
            <option value="USD">$ USD</option>
          </select>
        </div>
        {error && <p className="text-[10px] text-rose-400">{error}</p>}
        <div className="flex gap-1.5">
          <button onClick={save} disabled={isPending} className="px-2 py-1 rounded-md bg-[#a3e635] text-black text-[10px] font-black disabled:opacity-50">
            {isPending ? '...' : 'Guardar'}
          </button>
          <button onClick={() => setEditing(false)} className="px-2 py-1 rounded-md bg-white/[0.06] text-zinc-400 text-[10px]">
            Cancelar
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2 py-1.5 border-b border-white/[0.04] last:border-0">
      <div className="min-w-0 flex-1">
        <p className="text-xs text-zinc-200 truncate">{account.name}</p>
        <p className="text-[9px] text-zinc-600">
          {ACCOUNT_TYPES.find(t => t.value === account.account_type)?.label ?? account.account_type}
          {account.last4 && ` · ···${account.last4}`}
          {' · '}<span className={account.currency_code === 'USD' ? 'text-[#a3e635]/70' : ''}>{account.currency_code}</span>
        </p>
      </div>
      <button onClick={() => setEditing(true)} className="text-[9px] font-black text-zinc-600 uppercase hover:text-[#a3e635]/70 transition-colors">
        Editar
      </button>
      <button onClick={remove} disabled={isPending} className="text-[9px] font-black text-zinc-700 uppercase hover:text-rose-400 transition-colors disabled:opacity-40">
        Borrar
      </button>
    </div>
  )
}

function AccountSettingsModal({
  custodio, accounts, onClose,
}: { custodio: string; accounts: FinancialAccountDetail[]; onClose: () => void }) {
  const [name, setName]     = useState('')
  const [type, setType]     = useState('checking')
  const [last4, setLast4]   = useState('')
  const [currency, setCurrency] = useState('CRC')
  const [error, setError]   = useState('')
  const [isPending, start]  = useTransition()

  function submit() {
    if (!name.trim()) { setError('Nombre requerido'); return }
    if (last4 && !/^\d{4}$/.test(last4)) { setError('Deben ser 4 dígitos'); return }
    setError('')
    start(async () => {
      const res = await addFinancialAccount({
        name: name.trim(), bank_name: custodio, account_type: type,
        custodio, last4: last4 || null, currency_code: currency,
      })
      if (res?.error) { setError(res.error); return }
      setName(''); setLast4(''); setCurrency('CRC')
    })
  }

  const inp = 'bg-white/[0.06] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="bg-[#0d120d] border border-[#a3e635]/[0.15] rounded-2xl p-6 w-full max-w-sm space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[9px] font-black text-[#a3e635]/50 uppercase tracking-[0.18em]">Cuentas bancarias</p>
            <p className="text-base font-black text-white mt-0.5">{custodio}</p>
          </div>
          <button onClick={onClose} className="text-zinc-600 hover:text-zinc-400 text-sm">✕</button>
        </div>

        <p className="text-[9px] text-zinc-600 leading-relaxed">
          Los últimos 4 dígitos que el banco usa en sus correos — sirve para que la bandeja sepa con certeza
          si una transacción fue con esta tarjeta/cuenta en vez de adivinar por el texto del correo.
        </p>

        <div>
          {accounts.length === 0 ? (
            <p className="text-[10px] text-zinc-600 py-2">Sin cuentas registradas para este custodio todavía.</p>
          ) : (
            accounts.map(a => <AccountRow key={a.id} account={a} />)
          )}
        </div>

        <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
          <div className="flex gap-1.5">
            <input value={name} onChange={e => setName(e.target.value)} placeholder="ej. Débito, TC Visa..."
              className={`flex-1 ${inp}`} />
            <input value={last4} onChange={e => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="últ. 4" className={`w-20 ${inp}`} />
          </div>
          <div className="flex gap-1.5">
            <select value={type} onChange={e => setType(e.target.value)} className={`flex-1 ${inp}`}>
              {ACCOUNT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            <select value={currency} onChange={e => setCurrency(e.target.value)} className={`w-20 ${inp}`}>
              <option value="CRC">₡ CRC</option>
              <option value="USD">$ USD</option>
            </select>
          </div>
          {error && <p className="text-[10px] text-rose-400">{error}</p>}
          <button onClick={submit} disabled={isPending}
            className="w-full py-2 rounded-lg bg-[#a3e635]/15 text-[#a3e635] text-[11px] font-black hover:bg-[#a3e635]/25 transition-colors disabled:opacity-50">
            {isPending ? '...' : '+ Agregar cuenta'}
          </button>
        </div>

        <button onClick={onClose} className="w-full py-2 rounded-lg bg-white/[0.06] text-zinc-400 text-xs">
          Cerrar
        </button>
      </div>
    </div>
  )
}

// ─── EnvelopeSection (main export) ────────────────────────────────────────────

export function EnvelopeSection({
  envelopes,
  leafEnvelopes,
  accounts,
  stablecoinExtra,
}: {
  envelopes: Envelope[]
  leafEnvelopes: (Envelope | SubEnvelope)[]
  accounts: FinancialAccountDetail[]
  // Idle brokerage cash plus anything reclassified to the 'cash' category in
  // the /inversiones portfolio model (e.g. a stablecoin position) — same
  // "fiat + stablecoins" figure that model already computes as "Liquidez",
  // shown here on top of the fiat sobres total.
  stablecoinExtra: number
}) {
  const [openId, setOpenId]           = useState<string | null>(null)
  const [expandedId, setExpandedId]   = useState<string | null>(null)
  const [subAddParentId, setSubAdd]   = useState<string | null>(null)
  const [subAddLeafId, setSubAddLeaf] = useState<string | null>(null)
  const [interestCustodio, setInterest] = useState<string | null>(null)
  const [accountsCustodio, setAccountsCustodio] = useState<string | null>(null)
  const [showAddEnvelope, setShowAdd]   = useState(false)
  const [showConsolidate, setShowConsolidate] = useState(false)
  const [filterCustodio, setFilter]     = useState<string | null>(null)

  const custodios      = [...new Set(envelopes.map(e => e.custodio))]
  const fiatTotal      = envelopes.reduce((s, e) => s + e.balance, 0)
  const total          = fiatTotal + stablecoinExtra
  const nonZero        = envelopes.filter(e => e.balance > 0).length
  const visibleEnvelopes = filterCustodio
    ? envelopes.filter(e => e.custodio === filterCustodio)
    : envelopes

  function custTotal(cust: string) {
    return envelopes.filter(e => e.custodio === cust).reduce((s, e) => s + e.balance, 0)
  }

  const now        = new Date()
  const monthLabel = now.toLocaleDateString('es-CR', { month: 'long', year: 'numeric' }).toUpperCase()

  return (
    <div className="space-y-5">
      <div>
        <p className="text-[9px] font-black text-[#a3e635]/60 tracking-[0.22em] uppercase mb-1">
          Fire Oracle · {monthLabel}
        </p>
        <p className="text-3xl font-black text-white tracking-tight leading-none">Liquidez</p>
        {stablecoinExtra > 0.5 && (
          <p className="text-[10px] text-zinc-500 mt-1 tabular-nums">Total: {fmtCRC(total)}</p>
        )}
      </div>

      <div className={`grid gap-px bg-[#a3e635]/[0.06] rounded-2xl overflow-hidden border border-[#a3e635]/[0.08] ${stablecoinExtra > 0.5 ? 'grid-cols-3' : 'grid-cols-2'}`}>
        <div className="bg-[#0d120d] px-4 py-4 flex flex-col gap-1.5">
          <p className="text-2xl font-black tabular-nums leading-none text-[#a3e635]">{fmtCRC(fiatTotal)}</p>
          <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-[0.16em]">Sobres</p>
        </div>
        {stablecoinExtra > 0.5 && (
          <div className="bg-[#0d120d] px-4 py-4 flex flex-col gap-1.5">
            <p className="text-2xl font-black tabular-nums leading-none text-cyan-400">{fmtCRC(stablecoinExtra)}</p>
            <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-[0.16em]">Otros (no-sobres)</p>
            <p className="text-[9px] text-zinc-600 tabular-nums">Cash idle broker + cripto/cash</p>
          </div>
        )}
        <div className="bg-[#0d120d] px-4 py-4 flex flex-col gap-1.5">
          <p className="text-2xl font-black tabular-nums leading-none text-zinc-300">{envelopes.length}</p>
          <p className="text-[9px] font-bold text-zinc-500 uppercase tracking-[0.16em]">
            Sobres · {nonZero} activos
          </p>
        </div>
      </div>

      {/* Custodio strip */}
      <div className="flex gap-2 flex-wrap">
        {custodios.map(cust => {
          const ct     = custTotal(cust)
          const pct    = fiatTotal > 0 ? (ct / fiatTotal) * 100 : 0
          const active = filterCustodio === cust
          return (
            <button
              key={cust}
              onClick={() => setFilter(active ? null : cust)}
              className={`flex-1 min-w-[150px] flex items-center justify-between gap-2 px-4 py-3 rounded-xl text-left transition-all border ${
                active
                  ? 'bg-[#a3e635]/[0.08] border-[#a3e635]/40 ring-1 ring-[#a3e635]/20'
                  : 'bg-[#0d120d] border-[#a3e635]/[0.10] hover:border-[#a3e635]/25'
              }`}>
              <div>
                <p className={`text-xs font-black ${active ? 'text-[#a3e635]' : 'text-zinc-200'}`}>{cust}</p>
                <p className="text-[10px] tabular-nums text-zinc-500">{fmtCRC(ct)} · {pct.toFixed(1)}%</p>
              </div>
              <span className="flex items-center gap-1 shrink-0">
                <span
                  role="button"
                  tabIndex={0}
                  onClick={e => { e.stopPropagation(); setInterest(cust) }}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); setInterest(cust) } }}
                  className="px-2.5 py-1.5 rounded-lg bg-[#a3e635]/10 text-[#a3e635] text-[10px] font-black hover:bg-[#a3e635]/20 transition-all">
                  + Interés
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  title="Cuentas bancarias de este custodio"
                  onClick={e => { e.stopPropagation(); setAccountsCustodio(cust) }}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); setAccountsCustodio(cust) } }}
                  className="px-2 py-1.5 rounded-lg bg-white/[0.04] text-zinc-500 text-[10px] font-black hover:bg-white/[0.08] hover:text-zinc-300 transition-all">
                  ⚙
                </span>
              </span>
            </button>
          )
        })}
      </div>

      {/* Envelope table */}
      <Section
        title={`Sobres de ahorro${filterCustodio ? ` · ${filterCustodio}` : ''}`}
        subtitle={filterCustodio
          ? `${visibleEnvelopes.length} de ${envelopes.length} — toca el custodio para quitar filtro`
          : 'Toca un sobre para ver historial y registrar movimientos'}
        sectionId="liquidez.sobres"
        accent="lime"
        headerRight={
          <div className="flex gap-1.5">
            <button
              onClick={() => { setShowConsolidate(v => !v); setShowAdd(false) }}
              className="shrink-0 text-[9px] font-black text-[#a3e635]/60 hover:text-[#a3e635] transition-colors px-2.5 py-1.5 rounded-lg border border-[#a3e635]/[0.12] hover:border-[#a3e635]/30">
              ⇄ Consolidar
            </button>
            <button
              onClick={() => { setShowAdd(v => !v); setShowConsolidate(false) }}
              className="shrink-0 text-[9px] font-black text-[#a3e635]/60 hover:text-[#a3e635] transition-colors px-2.5 py-1.5 rounded-lg border border-[#a3e635]/[0.12] hover:border-[#a3e635]/30">
              + Sobre
            </button>
          </div>
        }
        bodyClassName="!px-0 !pb-0"
      >
        {showConsolidate && (
          <div className="p-4">
            <ConsolidatePanel
              leafEnvelopes={leafEnvelopes}
              defaultCustodio={filterCustodio}
              onClose={() => setShowConsolidate(false)}
            />
          </div>
        )}
        {visibleEnvelopes.map((env, i) => {
          const hasChildren = env.children.length > 0
          const isExpanded  = expandedId === env.id
          const isOpen      = openId === env.id

          return (
            <div key={env.id} className={i > 0 ? 'border-t border-white/[0.03]' : ''}>
              {/* Parent row */}
              <button
                onClick={() => {
                  if (hasChildren) setExpandedId(isExpanded ? null : env.id)
                  else setOpenId(isOpen ? null : env.id)
                }}
                className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                  isExpanded || isOpen ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]'
                }`}>
                {hasChildren ? (
                  <span className="text-[10px] text-zinc-600 w-2.5 text-center shrink-0 transition-transform"
                    style={{ display: 'inline-block', transform: isExpanded ? 'rotate(90deg)' : 'none' }}>
                    ▶
                  </span>
                ) : (
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: env.color ?? '#888' }} />
                )}
                {hasChildren && (
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: env.color ?? '#888' }} />
                )}
                {!hasChildren && <AhorroCheck id={env.id} checked={env.counts_as_ahorro} />}
                {!hasChildren && <InterestCheck id={env.id} checked={env.receivesInterest} />}
                <EnvelopeName id={env.id} name={env.name} className="flex-1 text-xs text-zinc-300" />
                <span className="text-[9px] font-bold text-zinc-600 px-1.5 py-0.5 rounded bg-white/[0.04] shrink-0">
                  {env.custodio}
                </span>
                <div className="shrink-0 flex flex-col items-end gap-0.5">
                  <span className={`text-xs font-black tabular-nums ${
                    env.balance > 0 ? 'text-zinc-100' : 'text-zinc-600'
                  }`}>{fmtCRC(env.balance)}</span>
                  {env.interestCredited > 0 && (
                    <span className="text-[8px] tabular-nums text-amber-500/50">
                      +{fmtCRC(env.interestCredited)} int.
                    </span>
                  )}
                </div>
                {!hasChildren && (
                  <span className="text-zinc-600 text-[10px] w-3 text-center shrink-0">
                    {isOpen ? '−' : '+'}
                  </span>
                )}
              </button>

              {/* Leaf envelope: show history panel */}
              {!hasChildren && isOpen && subAddLeafId !== env.id && (
                <>
                  <EnvelopeHistoryPanel
                    envelope={env}
                    leafEnvelopes={leafEnvelopes}
                    onClose={() => setOpenId(null)}
                  />
                  <div className="flex justify-end pl-9 pr-4 py-1.5 bg-white/[0.02] border-t border-white/[0.03]">
                    <button
                      onClick={() => { setSubAddLeaf(env.id); setOpenId(null) }}
                      className="text-[9px] font-black text-[#a3e635]/60 hover:text-[#a3e635] transition-colors">
                      + Sub-sobre
                    </button>
                  </div>
                </>
              )}
              {!hasChildren && subAddLeafId === env.id && (
                <AddSubEnvelopePanel
                  parentId={env.id}
                  onClose={() => setSubAddLeaf(null)}
                />
              )}

              {/* Parent envelope: expand to show children */}
              {hasChildren && isExpanded && (
                <div className="border-t border-white/[0.03]">
                  {env.children.map(sub => (
                    <div key={sub.id} className="border-t border-white/[0.02] first:border-t-0">
                      <SubEnvelopeRow
                        sub={sub}
                        isOpen={openId === sub.id}
                        onToggle={() => setOpenId(openId === sub.id ? null : sub.id)}
                        leafEnvelopes={leafEnvelopes}
                      />
                    </div>
                  ))}
                  {subAddParentId === env.id ? (
                    <div className="border-t border-white/[0.03]">
                      <AddSubEnvelopePanel
                        parentId={env.id}
                        onClose={() => setSubAdd(null)}
                      />
                    </div>
                  ) : (
                    <div className="flex items-center justify-between pl-9 pr-4 py-1.5 bg-white/[0.02] border-t border-white/[0.03]">
                      <span className="text-[9px] text-zinc-700 uppercase tracking-wider">Total</span>
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => { setSubAdd(env.id); setOpenId(null) }}
                          className="text-[9px] font-black text-[#a3e635]/60 hover:text-[#a3e635] transition-colors">
                          + Sub-sobre
                        </button>
                        <span className="text-[9px] font-black tabular-nums text-zinc-500">{fmtCRC(env.balance + env.interest)}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </Section>

      {showAddEnvelope && (
        <AddEnvelopePanel custodios={custodios} onClose={() => setShowAdd(false)} />
      )}

      {interestCustodio && (
        <InterestModal
          custodio={interestCustodio}
          envelopes={leafEnvelopes.filter(e => e.custodio === interestCustodio)}
          onClose={() => setInterest(null)}
        />
      )}

      {accountsCustodio && (
        <AccountSettingsModal
          custodio={accountsCustodio}
          accounts={accounts.filter(a => a.custodio === accountsCustodio)}
          onClose={() => setAccountsCustodio(null)}
        />
      )}
    </div>
  )
}
