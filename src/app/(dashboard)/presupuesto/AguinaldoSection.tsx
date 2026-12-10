'use client'

import { useState, useTransition } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import {
  addAguinaldoAllocation, updateAguinaldoAllocation, deleteAguinaldoAllocation, moveAguinaldoAllocation,
  addGrossSalaryEntry, updateGrossSalaryEntry, deleteGrossSalaryEntry,
  addAguinaldoAllocationItem, deleteAguinaldoAllocationItem, toggleAguinaldoAllocationItemExecuted,
  setAllAguinaldoAllocationItemsExecuted,
} from '@/app/actions/aguinaldo'
import type { AguinaldoAllocation, AguinaldoGrossSalaryEntry, AguinaldoAllocationItem } from '@/app/actions/aguinaldo'
import type { Envelope, TxCategory } from './PresupuestoClient'

function fmtCRC(n: number) {
  return `₡${Math.round(n).toLocaleString('es-CR')}`
}

// Same hues this app already uses for these exact buckets elsewhere (see
// resumen/IncomeFunnel.tsx's COLOR_AHORRO) — one color language for
// "ahorro" everywhere, not a new one invented per chart. Gold reads as
// "aguinaldo" (🎄) and passes CVD/contrast against it on the dark surface
// (validated: ΔE 8.5 CVD / 20.7 normal-vision, both >= target).
const COLOR_AGUINALDO = '#d28e05'
const COLOR_AHORRO_POT = '#199e70'

function fmtUSD(n: number) {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

// A line's amount/real_amount are stored in its own currency_code — this
// converts to CRC (at the day's tipo de cambio) so lines in different
// currencies can be summed/weighted together.
function toCRC(amount: number, currencyCode: string, tcRate: number) {
  return currencyCode === 'USD' ? amount * tcRate : amount
}

// A line's budgeted amount is normally just its manually-set `amount` — but
// once a bitácora exists, anything logged there (paid or still-planned) is a
// real, known cost the manual figure might predate, so the comparison
// budget is whichever is bigger. This only ever widens the budget (never the
// stored value itself), so "pct"/"faltante"/totals reflect the true
// commitment without silently overwriting what the user typed.
function effectiveBudgetCRC(
  amount: number, currencyCode: string, items: AguinaldoAllocationItem[], tcRate: number,
) {
  const manual = toCRC(amount, currencyCode, tcRate)
  if (items.length === 0) return manual
  const bitacoraTotal = items.reduce((s, i) => s + toCRC(i.amount, i.currency_code, tcRate), 0)
  return Math.max(manual, bitacoraTotal)
}

// Shows a line's own amount, plus its CRC-equivalent when it's in USD (since
// everything else on screen — totals, coverage, progress bars — is in CRC).
function fmtMoney(amount: number, currencyCode: string, tcRate: number) {
  if (currencyCode === 'USD') return `${fmtUSD(amount)} (≈${fmtCRC(amount * tcRate)})`
  return fmtCRC(amount)
}

// Same "is this line done" rule the row's checkbox uses — shared so
// computeCoverage can treat an executed line's funding consistently, instead
// of recomputing an equivalent check with slightly different wiring.
function isFullyExecuted(alloc: AguinaldoAllocation, items: AguinaldoAllocationItem[], tcRate: number): boolean {
  const amountCRC = effectiveBudgetCRC(alloc.amount, alloc.currency_code, items, tcRate)
  const real = alloc.real_amount ?? 0
  const realCRC = items.length > 0 ? real : toCRC(real, alloc.currency_code, tcRate)
  const allItemsExecuted = items.length > 0 && items.every(i => i.executed)
  return items.length > 0 ? allItemsExecuted : (amountCRC > 0 && realCRC >= amountCRC - 0.5)
}

// A line linked to a sobre that already holds savings counts that money as
// available toward its budgeted amount — NOT as "real/ejecutado" (that stays
// a manual figure, tracking what's actually been spent). When the same sobre
// is linked to several lines, its balance is split across them weighted by
// each line's own budgeted amount (converted to CRC first, so a USD line
// doesn't under/overclaim relative to CRC siblings), so the money isn't
// claimed in full by every line that points to it.
//
// Once a line is fully executed, though, it already drew the sobre down to
// pay itself — using its *current* (now-drained) balance here would make the
// pot look smaller the instant a planned sobre-funded payment goes through,
// even though nothing was lost, it was spent exactly as budgeted. So an
// executed line keeps crediting its own budgeted amount as "covered" (the
// money it was always going to use), and only the lines still pending split
// whatever's actually left in the sobre.
function computeCoverage(
  allocations: AguinaldoAllocation[],
  envelopeBalanceMap: Record<string, number>,
  itemsByAllocation: Record<string, AguinaldoAllocationItem[]>,
  tcRate: number,
): Record<string, number> {
  const byEnvelope: Record<string, AguinaldoAllocation[]> = {}
  for (const a of allocations) {
    if (!a.envelope_id) continue
    ;(byEnvelope[a.envelope_id] ??= []).push(a)
  }
  const coverage: Record<string, number> = {}
  for (const lines of Object.values(byEnvelope)) {
    const envId = lines[0].envelope_id as string
    const balance = envelopeBalanceMap[envId] ?? 0

    const pendingLines: AguinaldoAllocation[] = []
    for (const l of lines) {
      const items = itemsByAllocation[l.id] ?? []
      if (isFullyExecuted(l, items, tcRate)) {
        coverage[l.id] = effectiveBudgetCRC(l.amount, l.currency_code, items, tcRate)
      } else {
        pendingLines.push(l)
      }
    }

    const totalWeight = pendingLines.reduce((s, l) => s + toCRC(l.amount, l.currency_code, tcRate), 0)
    if (totalWeight <= 0) continue
    for (const l of pendingLines) coverage[l.id] = balance * (toCRC(l.amount, l.currency_code, tcRate) / totalWeight)
  }
  return coverage
}

function fmtDate(iso: string) {
  return new Date(iso + 'T12:00:00').toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: 'numeric' })
}

// Real/Budget completion — inverted from the regular budget page's color
// scale on purpose: here 100% means "ya se ejecutó lo planeado" (good), not
// "se pasó del límite" (bad).
function pctColor(pct: number) {
  if (pct >= 100) return 'text-emerald-400'
  if (pct >= 50)  return 'text-amber-400/80'
  if (pct > 0)    return 'text-rose-400/70'
  return 'text-zinc-700'
}

// ── Bitácora: items already bought/committed against a rubro, logged as
// they happen — the allocation's "real" is kept as their sum (see
// syncAllocationRealAmount server-side), so this is the thing to use
// instead of retyping a running total by hand. ───────────────────────────────

function BitacoraItemRow({
  item, allocationId, tcRate,
}: {
  item: AguinaldoAllocationItem
  allocationId: string
  tcRate: number
}) {
  const [isPending, start] = useTransition()
  function remove() {
    start(async () => { await deleteAguinaldoAllocationItem(item.id, allocationId) })
  }
  function toggle() {
    start(async () => { await toggleAguinaldoAllocationItemExecuted(item.id, allocationId, !item.executed) })
  }
  return (
    <div className="flex items-center gap-2 py-1 border-b border-white/[0.03] last:border-0">
      <button
        onClick={toggle}
        disabled={isPending}
        title={item.executed ? 'Desmarcar como pagado (volverlo a plan)' : 'Marcar como pagado'}
        className={`shrink-0 w-3.5 h-3.5 rounded border flex items-center justify-center text-[8px] leading-none transition-colors ${
          item.executed ? 'bg-emerald-400 border-emerald-400 text-black' : 'border-zinc-600 text-transparent hover:border-amber-400/60'
        }`}
      >
        ✓
      </button>
      <span className="text-[9px] text-zinc-600 w-16 shrink-0 tabular-nums">{fmtDate(item.item_date)}</span>
      <p className={`text-[10px] truncate flex-1 min-w-0 ${item.executed ? 'text-zinc-400' : 'text-zinc-600 italic'}`}>{item.description}</p>
      <span className={`text-[10px] tabular-nums shrink-0 ${item.executed ? 'text-zinc-300' : 'text-zinc-600'}`}>{fmtMoney(item.amount, item.currency_code, tcRate)}</span>
      <button onClick={remove} disabled={isPending}
        className="text-[9px] font-black text-zinc-700 uppercase hover:text-rose-400 transition-colors disabled:opacity-40 shrink-0">
        ✕
      </button>
    </div>
  )
}

// Each item can carry its own currency, independent of the line's — a
// CRC-budgeted line can still log one purchase paid in USD — so the
// bitácora's own totals are always shown normalized to CRC (see
// syncAllocationRealAmount server-side, which does the same for real_amount).
function Bitacora({
  allocationId, items, lineCurrency, tcRate,
}: {
  allocationId: string
  items: AguinaldoAllocationItem[]
  lineCurrency: 'CRC' | 'USD'
  tcRate: number
}) {
  const [open, setOpen] = useState(false)
  const [desc, setDesc] = useState('')
  const [amount, setAmount] = useState('')
  const [itemCurrency, setItemCurrency] = useState<'CRC' | 'USD'>(lineCurrency)
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [paid, setPaid] = useState(true)
  const [error, setError] = useState('')
  const [isPending, start] = useTransition()

  const totalExecuted = items.filter(i => i.executed).reduce((s, i) => s + toCRC(i.amount, i.currency_code, tcRate), 0)
  const totalAll = items.reduce((s, i) => s + toCRC(i.amount, i.currency_code, tcRate), 0)

  function submit() {
    const amt = parseFloat(amount.replace(/,/g, ''))
    if (!desc.trim())      { setError('Descripción requerida'); return }
    if (!amt || amt <= 0)  { setError('Monto inválido'); return }
    setError('')
    start(async () => {
      const res = await addAguinaldoAllocationItem(allocationId, date, desc.trim(), amt, paid, itemCurrency)
      if (res?.error) { setError(res.error); return }
      setDesc(''); setAmount('')
    })
  }

  const inp = 'bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1 text-[10px] text-white placeholder-zinc-600 focus:outline-none focus:border-amber-400/40'

  return (
    <div className="pl-1">
      <button onClick={() => setOpen(v => !v)} className="text-[9px] text-zinc-600 hover:text-amber-400/70 transition-colors">
        {open ? '▾' : '▸'} bitácora {items.length > 0 && (
          <span className="tabular-nums">
            ({items.length} · {fmtCRC(totalExecuted)}{totalAll !== totalExecuted ? ` pagado / ${fmtCRC(totalAll)} total` : ''})
          </span>
        )}
      </button>
      {open && (
        <div className="mt-1 pl-2 border-l border-white/[0.06] space-y-1">
          {items.length === 0 ? (
            <p className="text-[9px] text-zinc-700 py-0.5">Sin ítems todavía — registrá cada compra/compromiso a medida que pasa.</p>
          ) : (
            items.map(i => <BitacoraItemRow key={i.id} item={i} allocationId={allocationId} tcRate={tcRate} />)
          )}
          <div className="flex gap-1 pt-1 items-center">
            <input type="date" value={date} onChange={e => setDate(e.target.value)} className={`w-24 ${inp}`} />
            <input type="text" value={desc} onChange={e => setDesc(e.target.value)} placeholder="ej. Árbol de navidad"
              className={`flex-1 ${inp}`} />
            <input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" className={`w-20 ${inp}`} />
            <select value={itemCurrency} onChange={e => setItemCurrency(e.target.value as 'CRC' | 'USD')}
              className={`w-14 ${inp}`} title="Moneda de este ítem">
              <option value="CRC">₡</option>
              <option value="USD">$</option>
            </select>
            <label className="flex items-center gap-1 text-[8px] text-zinc-600 shrink-0 cursor-pointer" title="Si no lo marcás, queda como plan sin contar como gastado">
              <input type="checkbox" checked={paid} onChange={e => setPaid(e.target.checked)} className="accent-amber-400" />
              pagado
            </label>
            <button onClick={submit} disabled={isPending}
              className="px-2 py-1 rounded-md bg-amber-400/15 text-amber-400 text-[9px] font-black hover:bg-amber-400/25 transition-colors disabled:opacity-50 shrink-0">
              {isPending ? '...' : '+'}
            </button>
          </div>
          {itemCurrency === 'USD' && (
            <p className="text-[9px] text-zinc-600">≈ {fmtCRC((parseFloat(amount.replace(/,/g, '')) || 0) * tcRate)} al tipo de cambio de hoy</p>
          )}
          {error && <p className="text-[9px] text-rose-400">{error}</p>}
        </div>
      )}
    </div>
  )
}

// A stacked bar + legend showing what the pot you're budgeting against is
// actually made of — the aguinaldo itself vs. savings already sitting in
// linked sobres — so "disponible" stops being a single opaque number and
// reads as two distinct sources at a glance (same segmented-bar + swatch-
// legend pattern as resumen/IncomeFunnel.tsx's SegmentedFunnelStep).
function DisponibleCompositionBar({
  totalAmount, totalCovered,
}: {
  totalAmount: number
  totalCovered: number
}) {
  const total = totalAmount + totalCovered
  if (total <= 0.5) return null
  const segments = [
    { key: 'aguinaldo', label: 'Aguinaldo', amount: totalAmount, color: COLOR_AGUINALDO },
    { key: 'ahorro', label: 'Ahorro en sobres', amount: totalCovered, color: COLOR_AHORRO_POT },
  ].filter(s => s.amount > 0.5)

  return (
    <div className="mt-2 max-w-xs">
      <div className="h-2 rounded-full bg-black/25 overflow-hidden flex gap-[1px]">
        {segments.map(s => {
          const pct = (s.amount / total) * 100
          return (
            <div key={s.key} style={{ flex: s.amount, background: s.color }}
              title={`${s.label}: ${fmtCRC(s.amount)} (${pct.toFixed(0)}%)`} />
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1">
        {segments.map(s => (
          <span key={s.key} className="inline-flex items-center gap-1 text-[9px] text-zinc-500">
            <span className="w-1.5 h-1.5 rounded-sm shrink-0" style={{ background: s.color }} />
            {s.label} <span className="text-zinc-600 tabular-nums">{fmtCRC(s.amount)}</span>
          </span>
        ))}
        <span className="text-[9px] text-zinc-600">= disponible <span className="tabular-nums">{fmtCRC(total)}</span></span>
      </div>
    </div>
  )
}

// ── Allocation row ──────────────────────────────────────────────────────────

function AllocationRow({
  alloc, year, envelopes, txCategories, envelopeBalanceMap, coverage, items, isFirst, isLast, tcRate,
}: {
  alloc: AguinaldoAllocation
  year: number
  envelopes: Envelope[]
  txCategories: TxCategory[]
  envelopeBalanceMap: Record<string, number>
  coverage: number
  items: AguinaldoAllocationItem[]
  isFirst: boolean
  isLast: boolean
  tcRate: number
}) {
  const [editing, setEditing]       = useState(false)
  const [label, setLabel]           = useState(alloc.label)
  const [amount, setAmount]         = useState(String(Math.round(alloc.amount)))
  const [realAmount, setRealAmount] = useState(alloc.real_amount != null ? String(Math.round(alloc.real_amount)) : '')
  const [groupName, setGroupName]   = useState(alloc.group_name ?? '')
  const [envelopeId, setEnvelopeId] = useState(alloc.envelope_id ?? '')
  const [categoryCode, setCategoryCode] = useState(alloc.category_code ?? '')
  const [currencyCode, setCurrencyCode] = useState<'CRC' | 'USD'>(alloc.currency_code)
  const [error, setError]           = useState('')
  const [isPending, start]          = useTransition()
  const [, startMove]               = useTransition()

  const envelopeName = alloc.envelope_id ? envelopes.find(e => e.id === alloc.envelope_id)?.name : null
  const linkedBalance = envelopeId ? envelopeBalanceMap[envelopeId] : undefined
  const real = alloc.real_amount ?? 0
  // Items can mix currencies, so once a line has any, real_amount is kept
  // normalized to CRC server-side (see syncAllocationRealAmount) instead of
  // in the line's own currency_code — compare/display it as CRC in that
  // case, and convert the line's own budget to CRC too so the two line up.
  const amountCRC = effectiveBudgetCRC(alloc.amount, alloc.currency_code, items, tcRate)
  const realCRC = items.length > 0 ? real : toCRC(real, alloc.currency_code, tcRate)
  const pct = amountCRC > 0 ? (realCRC / amountCRC) * 100 : 0
  // "faltante"/coverage are already in CRC (see computeCoverage).
  const faltante = Math.max(0, amountCRC - coverage)
  // "Ejecutado" here means the whole line is done/rebajado del aguinaldo —
  // a quick on/off separate from editing the bitácora item-by-item. For a
  // line with no bitácora items it just writes real_amount directly; for one
  // tracked item-by-item it marks/unmarks every item at once instead (since
  // syncAllocationRealAmount derives real_amount from them and would
  // overwrite a direct write on the next item change anyway).
  const allItemsExecuted  = items.length > 0 && items.every(i => i.executed)
  const someItemsExecuted = items.some(i => i.executed)
  const fullyExecuted = isFullyExecuted(alloc, items, tcRate)

  function move(direction: 'up' | 'down') {
    startMove(async () => { await moveAguinaldoAllocation(alloc.id, year, direction) })
  }

  function toggleExecuted() {
    start(async () => {
      const res = items.length > 0
        ? await setAllAguinaldoAllocationItemsExecuted(alloc.id, !allItemsExecuted)
        : await updateAguinaldoAllocation(alloc.id, { real_amount: fullyExecuted ? null : alloc.amount })
      if (res?.error) setError(res.error)
    })
  }

  function save() {
    const amt = parseFloat(amount.replace(/,/g, ''))
    const realVal = realAmount.trim() === '' ? null : parseFloat(realAmount.replace(/,/g, ''))
    if (!label.trim())    { setError('Nombre requerido'); return }
    if (!amt || amt <= 0) { setError('Monto inválido'); return }
    setError('')
    start(async () => {
      const res = await updateAguinaldoAllocation(alloc.id, {
        label: label.trim(),
        amount: amt,
        real_amount: realVal,
        envelope_id: envelopeId || null,
        group_name: groupName.trim() || null,
        category_code: categoryCode || null,
        currency_code: currencyCode,
      })
      if (res?.error) { setError(res.error); return }
      setEditing(false)
    })
  }

  function remove() {
    if (!window.confirm(`¿Eliminar "${alloc.label}"?`)) return
    start(async () => {
      const res = await deleteAguinaldoAllocation(alloc.id)
      if (res?.error) setError(res.error)
    })
  }

  const inp = 'w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-amber-400/40'

  if (editing) {
    return (
      <div className="py-2 border-b border-white/[0.04] last:border-0 space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <input type="text" value={label} onChange={e => setLabel(e.target.value)} placeholder="Nombre" className={inp} />
          <input type="text" value={groupName} onChange={e => setGroupName(e.target.value)} placeholder="Grupo (ej. regalos)" className={inp} />
        </div>
        <div className="grid grid-cols-[1fr_1fr_auto] gap-1.5">
          <div>
            <p className="text-[8px] text-zinc-600 uppercase mb-0.5">Budget</p>
            <input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" className={inp} />
          </div>
          <div>
            <p className="text-[8px] text-zinc-600 uppercase mb-0.5">Real</p>
            <input type="number" value={realAmount} onChange={e => setRealAmount(e.target.value)} placeholder="0" className={inp}
              disabled={items.length > 0} />
          </div>
          <div>
            <p className="text-[8px] text-zinc-600 uppercase mb-0.5">Moneda</p>
            <select value={currencyCode} onChange={e => setCurrencyCode(e.target.value as 'CRC' | 'USD')} className={inp}>
              <option value="CRC">₡ CRC</option>
              <option value="USD">$ USD</option>
            </select>
          </div>
        </div>
        {currencyCode === 'USD' && (
          <p className="text-[9px] text-zinc-600">≈ {fmtCRC((parseFloat(amount.replace(/,/g, '')) || 0) * tcRate)} al tipo de cambio de hoy</p>
        )}
        {items.length > 0 && (
          <p className="text-[9px] text-zinc-600">
            Real se calcula solo de la bitácora ({items.length} ítem{items.length === 1 ? '' : 's'}) — editala abajo en vez de escribir el total a mano.
          </p>
        )}
        <div className="grid grid-cols-2 gap-1.5">
          <select value={envelopeId} onChange={e => setEnvelopeId(e.target.value)} className={inp}>
            <option value="">— sin sobre —</option>
            {envelopes.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <select value={categoryCode} onChange={e => setCategoryCode(e.target.value)} className={inp}>
            <option value="">— sin categoría —</option>
            {txCategories.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </div>
        {envelopeId && (
          <p className="text-[9px] text-zinc-600">
            El sobre tiene ₡{Math.round(linkedBalance ?? 0).toLocaleString('es-CR')} ahorrados — eso cuenta como disponible para esta línea, no como ejecutado.
          </p>
        )}
        {error && <p className="text-[10px] text-rose-400">{error}</p>}
        <div className="flex gap-1.5">
          <button onClick={save} disabled={isPending}
            className="px-2.5 py-1 rounded-md bg-amber-400 text-black text-[10px] font-black disabled:opacity-50">
            {isPending ? '...' : 'Guardar'}
          </button>
          <button onClick={() => setEditing(false)}
            className="px-2.5 py-1 rounded-md bg-white/[0.06] text-zinc-400 text-[10px]">
            Cancelar
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="py-1.5 border-b border-white/[0.04] last:border-0 space-y-1">
      <div className="flex items-center gap-1.5">
        <div className="flex flex-col shrink-0 -my-1">
          <button onClick={() => move('up')} disabled={isFirst}
            className="text-zinc-700 hover:text-amber-400/70 disabled:opacity-20 disabled:hover:text-zinc-700 leading-none text-[9px] px-0.5">▲</button>
          <button onClick={() => move('down')} disabled={isLast}
            className="text-zinc-700 hover:text-amber-400/70 disabled:opacity-20 disabled:hover:text-zinc-700 leading-none text-[9px] px-0.5">▼</button>
        </div>
        <button
          onClick={toggleExecuted}
          disabled={isPending}
          title={items.length > 0
            ? (allItemsExecuted ? 'Desmarcar todos los ítems de la bitácora' : 'Marcar todos los ítems de la bitácora como pagados')
            : (fullyExecuted ? 'Desmarcar como ejecutado' : 'Marcar como ejecutado (ya se pagó/rebajó del aguinaldo)')}
          className={`shrink-0 w-4 h-4 rounded border flex items-center justify-center text-[9px] leading-none transition-colors ${
            fullyExecuted
              ? 'bg-emerald-400 border-emerald-400 text-black'
              : items.length > 0 && someItemsExecuted
                ? 'bg-amber-400/50 border-amber-400/60 text-black'
                : 'border-zinc-600 text-transparent hover:border-amber-400/60'
          }`}
        >
          {fullyExecuted ? '✓' : items.length > 0 && someItemsExecuted ? '–' : '✓'}
        </button>
        <div className="min-w-0 flex-1">
          <p className={`text-xs truncate ${fullyExecuted ? 'line-through text-zinc-500' : 'text-zinc-200'}`}>{alloc.label}</p>
          {envelopeName && (
            <p className="text-[9px] text-zinc-600 truncate">
              → {envelopeName} · disponible {fmtCRC(coverage)}
              {faltante > 0.5 ? <span className="text-amber-400/70"> (faltan {fmtCRC(faltante)})</span> : ' ✓'}
            </p>
          )}
          {amountCRC > toCRC(alloc.amount, alloc.currency_code, tcRate) + 0.5 && (
            <p className="text-[9px] text-amber-400/60 truncate">
              bitácora excede presupuesto ({fmtMoney(alloc.amount, alloc.currency_code, tcRate)}) en {fmtCRC(amountCRC - toCRC(alloc.amount, alloc.currency_code, tcRate))}
            </p>
          )}
        </div>
        <div className="text-right shrink-0 w-28">
          <p className="text-[10px] tabular-nums text-zinc-400">{items.length > 0 ? fmtCRC(amountCRC) : fmtMoney(alloc.amount, alloc.currency_code, tcRate)}</p>
          <p className="text-[10px] tabular-nums text-zinc-500">{items.length > 0 ? fmtCRC(real) : fmtMoney(real, alloc.currency_code, tcRate)}</p>
        </div>
        <span className={`text-[10px] font-bold tabular-nums w-10 text-right shrink-0 ${pctColor(pct)}`}>
          {pct.toFixed(0)}%
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <button onClick={() => setEditing(true)} className="text-[9px] font-black text-zinc-600 uppercase hover:text-amber-400/70 transition-colors">
            Editar
          </button>
          <button onClick={remove} disabled={isPending} className="text-[9px] font-black text-zinc-700 uppercase hover:text-rose-400 transition-colors disabled:opacity-40">
            Borrar
          </button>
        </div>
      </div>
      <Bitacora allocationId={alloc.id} items={items} lineCurrency={alloc.currency_code} tcRate={tcRate} />
    </div>
  )
}

function AddAllocationForm({
  year, envelopes, existingGroups, nextSortOrder, tcRate,
}: {
  year: number
  envelopes: Envelope[]
  existingGroups: string[]
  nextSortOrder: number
  tcRate: number
}) {
  const [label, setLabel]   = useState('')
  const [groupName, setGroupName] = useState('')
  const [amount, setAmount] = useState('')
  const [currencyCode, setCurrencyCode] = useState<'CRC' | 'USD'>('CRC')
  const [envelopeId, setEnvelopeId] = useState('')
  const [error, setError]   = useState('')
  const [isPending, start]  = useTransition()

  function submit() {
    const amt = parseFloat(amount.replace(/,/g, ''))
    if (!label.trim())   { setError('Nombre requerido'); return }
    if (!amt || amt <= 0) { setError('Monto inválido'); return }
    setError('')
    start(async () => {
      const res = await addAguinaldoAllocation(year, label.trim(), amt, envelopeId || null, groupName.trim() || null, nextSortOrder, currencyCode)
      if (res?.error) { setError(res.error); return }
      setLabel(''); setAmount(''); setEnvelopeId(''); setCurrencyCode('CRC')
    })
  }

  const inp = 'bg-white/[0.06] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-amber-400/40'

  return (
    <div className="pt-2 space-y-1.5">
      <div className="flex gap-1.5">
        <input type="text" value={label} onChange={e => setLabel(e.target.value)}
          placeholder="ej. Regalos Emma, cena, deuda tarjeta..." className={`flex-1 ${inp}`} />
        <input type="number" value={amount} onChange={e => setAmount(e.target.value)}
          placeholder="0" className={`w-24 ${inp}`} />
        <select value={currencyCode} onChange={e => setCurrencyCode(e.target.value as 'CRC' | 'USD')} className={`w-20 ${inp}`}>
          <option value="CRC">₡ CRC</option>
          <option value="USD">$ USD</option>
        </select>
      </div>
      <div className="flex gap-1.5">
        <input type="text" list="aguinaldo-groups" value={groupName} onChange={e => setGroupName(e.target.value)}
          placeholder="Grupo (ej. regalos, deudas, ahorros)" className={`flex-1 ${inp}`} />
        <datalist id="aguinaldo-groups">
          {existingGroups.map(g => <option key={g} value={g} />)}
        </datalist>
        <select value={envelopeId} onChange={e => setEnvelopeId(e.target.value)} className={inp}>
          <option value="">— sin sobre —</option>
          {envelopes.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
        <button onClick={submit} disabled={isPending}
          className="px-3 py-1.5 rounded-lg bg-amber-400/15 text-amber-400 text-[10px] font-black hover:bg-amber-400/25 transition-colors disabled:opacity-50 shrink-0">
          {isPending ? '...' : '+ Agregar'}
        </button>
      </div>
      {currencyCode === 'USD' && (
        <p className="text-[9px] text-zinc-600">≈ {fmtCRC((parseFloat(amount.replace(/,/g, '')) || 0) * tcRate)} al tipo de cambio de hoy</p>
      )}
      {error && <p className="text-[10px] text-rose-400">{error}</p>}
    </div>
  )
}

// ── Gross salary ledger ──────────────────────────────────────────────────────

function GrossEntryRow({ entry }: { entry: AguinaldoGrossSalaryEntry }) {
  const [editing, setEditing]   = useState(false)
  const [payDate, setPayDate]   = useState(entry.pay_date)
  const [amount, setAmount]     = useState(String(Math.round(entry.gross_amount)))
  const [notes, setNotes]       = useState(entry.notes ?? '')
  const [error, setError]       = useState('')
  const [isPending, start]      = useTransition()

  function save() {
    const amt = parseFloat(amount.replace(/,/g, ''))
    if (!payDate)          { setError('Fecha requerida'); return }
    if (!amt || amt <= 0)  { setError('Monto inválido'); return }
    setError('')
    start(async () => {
      const res = await updateGrossSalaryEntry(entry.id, { pay_date: payDate, gross_amount: amt, notes: notes.trim() || null })
      if (res?.error) { setError(res.error); return }
      setEditing(false)
    })
  }

  function remove() {
    if (!window.confirm(`¿Eliminar la quincena del ${fmtDate(entry.pay_date)}?`)) return
    start(async () => {
      const res = await deleteGrossSalaryEntry(entry.id)
      if (res?.error) setError(res.error)
    })
  }

  const inp = 'bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1 text-[11px] text-white placeholder-zinc-600 focus:outline-none focus:border-amber-400/40'

  if (editing) {
    return (
      <div className="py-1.5 border-b border-white/[0.04] last:border-0 space-y-1">
        <div className="flex gap-1.5">
          <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} className={inp} />
          <input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0" className={`flex-1 ${inp}`} />
        </div>
        <input type="text" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Notas (opcional)" className={`w-full ${inp}`} />
        {error && <p className="text-[10px] text-rose-400">{error}</p>}
        <div className="flex gap-1.5">
          <button onClick={save} disabled={isPending} className="px-2 py-1 rounded-md bg-amber-400 text-black text-[10px] font-black disabled:opacity-50">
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
    <div className="flex items-center gap-2 py-1 border-b border-white/[0.04] last:border-0">
      <span className="text-[10px] text-zinc-500 w-20 shrink-0 tabular-nums">{fmtDate(entry.pay_date)}</span>
      <div className="min-w-0 flex-1">
        {entry.notes && <p className="text-[9px] text-zinc-600 truncate">{entry.notes}</p>}
      </div>
      <span className="text-[11px] tabular-nums text-amber-400/80 shrink-0">{fmtCRC(entry.gross_amount)}</span>
      <div className="flex items-center gap-1.5 shrink-0">
        <button onClick={() => setEditing(true)} className="text-[9px] font-black text-zinc-600 uppercase hover:text-amber-400/70 transition-colors">
          Editar
        </button>
        <button onClick={remove} disabled={isPending} className="text-[9px] font-black text-zinc-700 uppercase hover:text-rose-400 transition-colors disabled:opacity-40">
          Borrar
        </button>
      </div>
      {error && <p className="text-[10px] text-rose-400">{error}</p>}
    </div>
  )
}

function AddGrossEntryForm() {
  const [payDate, setPayDate] = useState('')
  const [amount, setAmount]   = useState('')
  const [notes, setNotes]     = useState('')
  const [error, setError]     = useState('')
  const [isPending, start]    = useTransition()

  function submit() {
    const amt = parseFloat(amount.replace(/,/g, ''))
    if (!payDate)          { setError('Fecha requerida'); return }
    if (!amt || amt <= 0)  { setError('Monto inválido'); return }
    setError('')
    start(async () => {
      const res = await addGrossSalaryEntry(payDate, amt, notes.trim() || null)
      if (res?.error) { setError(res.error); return }
      setPayDate(''); setAmount(''); setNotes('')
    })
  }

  const inp = 'bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1 text-[11px] text-white placeholder-zinc-600 focus:outline-none focus:border-amber-400/40'

  return (
    <div className="pt-2 space-y-1">
      <div className="flex gap-1.5">
        <input type="date" value={payDate} onChange={e => setPayDate(e.target.value)} className={inp} />
        <input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder="bruto quincena" className={`flex-1 ${inp}`} />
      </div>
      <div className="flex gap-1.5">
        <input type="text" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Notas (opcional)" className={`flex-1 ${inp}`} />
        <button onClick={submit} disabled={isPending}
          className="px-3 py-1 rounded-lg bg-amber-400/15 text-amber-400 text-[10px] font-black hover:bg-amber-400/25 transition-colors disabled:opacity-50 shrink-0">
          {isPending ? '...' : '+ Quincena'}
        </button>
      </div>
      {error && <p className="text-[10px] text-rose-400">{error}</p>}
    </div>
  )
}

// ── Section ───────────────────────────────────────────────────────────────────

export function AguinaldoSection({
  year, periodStart, periodEnd, estimatedAmount, estimateSource, monthsCovered,
  projectedAmount, receivedAmount, allocations, allocationItems, grossSalaryEntries, envelopes, txCategories,
  envelopeBalanceMap, availableYears, hasExplicitYear, tcRate,
}: {
  year: number
  periodStart: string
  periodEnd: string
  estimatedAmount: number
  estimateSource: 'gross' | 'net'
  monthsCovered: number
  projectedAmount: number | null
  receivedAmount: number
  allocations: AguinaldoAllocation[]
  allocationItems: AguinaldoAllocationItem[]
  grossSalaryEntries: AguinaldoGrossSalaryEntry[]
  envelopes: Envelope[]
  txCategories: TxCategory[]
  envelopeBalanceMap: Record<string, number>
  availableYears: number[]
  hasExplicitYear: boolean
  tcRate: number
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [collapsed, setCollapsed]       = useState(false)
  const [showLedger, setShowLedger]     = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())

  function goToYear(y: number) {
    const params = new URLSearchParams(searchParams.toString())
    params.set('ay', String(y))
    router.push(`/presupuesto?${params.toString()}`)
  }
  const isActual = receivedAmount > 0
  // Projecting unpaid-yet months at the current known rate is more realistic
  // for planning than the strict sum ÷ 12 (which treats unpaid months as
  // zero) — use it for the headline/allocation total when available, but
  // still show the strict figure alongside for transparency.
  const usingProjection = !isActual && projectedAmount != null
  const totalAmount = isActual ? receivedAmount : usingProjection ? projectedAmount! : estimatedAmount

  const itemsByAllocation: Record<string, AguinaldoAllocationItem[]> = {}
  for (const i of allocationItems) (itemsByAllocation[i.allocation_id] ??= []).push(i)

  // A line's budget widens to match its bitácora (paid or still-planned) when
  // that exceeds what was manually typed — see effectiveBudgetCRC.
  const totalBudget = allocations.reduce((s, a) => s + effectiveBudgetCRC(a.amount, a.currency_code, itemsByAllocation[a.id] ?? [], tcRate), 0)
  const totalReal   = allocations.reduce((s, a) => s + toCRC(a.real_amount ?? 0, a.currency_code, tcRate), 0)

  // Savings already sitting in linked sobres count as available toward
  // their lines' budgeted amount, on top of the incoming aguinaldo itself —
  // "disponible" is the real total pot the lines below draw against, so
  // the Presupuestado bar measures against it (otherwise linking a sobre
  // that already covers part of a línea would never move "excede por" /
  // "sin presupuestar" at all).
  const coverageMap = computeCoverage(allocations, envelopeBalanceMap, itemsByAllocation, tcRate)
  const totalCovered = allocations.reduce((s, a) => s + (coverageMap[a.id] ?? 0), 0)
  const totalDisponible = totalAmount + totalCovered

  // "Presupuestado" = planned/committed, NOT spent — a budget row with no
  // real_amount yet contributes 0 to totalReal regardless of how much of
  // the pot its budget line claims. "Ejecutado" is measured against what was
  // actually budgeted (not the whole pot), so it answers "¿cuánto de lo
  // planeado ya se pagó?" rather than "¿cuánto del aguinaldo ya se gastó?".
  const pctBudgeted  = totalDisponible > 0 ? Math.min((totalBudget / totalDisponible) * 100, 100) : 0
  const pctSpent      = totalBudget > 0 ? Math.min((totalReal / totalBudget) * 100, 100) : 0
  const unbudgeted    = totalDisponible - totalBudget
  const unexecuted    = totalBudget - totalReal

  // Grouped rendering — ungrouped lines (group_name null) show under a
  // generic "Otros" bucket last, grouped ones keep first-seen order.
  const groupOrder: string[] = []
  const byGroup: Record<string, AguinaldoAllocation[]> = {}
  for (const a of allocations) {
    const g = a.group_name ?? 'Otros'
    if (!byGroup[g]) { byGroup[g] = []; groupOrder.push(g) }
    byGroup[g].push(a)
  }
  if (byGroup['Otros']) {
    groupOrder.splice(groupOrder.indexOf('Otros'), 1)
    groupOrder.push('Otros')
  }
  const existingGroups = groupOrder.filter(g => g !== 'Otros')

  // Per-group totals, shared by the top "Resumen por grupo" panel and the
  // inline group header further down — computed once so both never drift.
  const groupTotals: Record<string, { budget: number; real: number }> = {}
  for (const g of groupOrder) {
    const gAllocs = byGroup[g]
    groupTotals[g] = {
      budget: gAllocs.reduce((s, a) => s + effectiveBudgetCRC(a.amount, a.currency_code, itemsByAllocation[a.id] ?? [], tcRate), 0),
      real: gAllocs.reduce((s, a) => s + toCRC(a.real_amount ?? 0, a.currency_code, tcRate), 0),
    }
  }

  function toggleGroup(g: string) {
    setCollapsedGroups(prev => {
      const next = new Set(prev)
      if (next.has(g)) next.delete(g); else next.add(g)
      return next
    })
  }

  // Hide the whole block only on the default (no explicit year chosen)
  // view when there's truly nothing to show — once the user has navigated
  // to a specific year via the switcher (e.g. to start a new version),
  // keep rendering so the empty state + add form are reachable.
  if (!hasExplicitYear && totalAmount <= 0 && allocations.length === 0 && grossSalaryEntries.length === 0) return null

  return (
    <div className="bg-amber-400/[0.04] rounded-2xl border border-amber-400/[0.12] overflow-hidden">
      <button onClick={() => setCollapsed(v => !v)} className="w-full flex items-center justify-between px-5 py-4 text-left">
        <div>
          <div className="flex items-center gap-1">
            <p className="text-[9px] font-black text-amber-400/60 uppercase tracking-[0.18em]">🎄 Aguinaldo {year}</p>
            <div className="flex items-center gap-0.5 ml-1" onClick={e => e.stopPropagation()}>
              <button onClick={() => goToYear(year - 1)} className="text-zinc-600 hover:text-amber-400/70 transition-colors">
                <ChevronLeft size={11} />
              </button>
              <select
                value={year}
                onChange={e => goToYear(parseInt(e.target.value))}
                className="bg-transparent text-[9px] text-zinc-500 hover:text-amber-400/70 focus:outline-none cursor-pointer"
              >
                {availableYears.map(y => <option key={y} value={y} className="bg-zinc-900">{y}</option>)}
              </select>
              <button onClick={() => goToYear(year + 1)} className="text-zinc-600 hover:text-amber-400/70 transition-colors">
                <ChevronRight size={11} />
              </button>
            </div>
          </div>
          <p className="text-xl font-black text-white mt-0.5">
            {fmtCRC(totalAmount)}
            <span className="text-xs font-normal text-zinc-500 ml-2">
              {isActual ? 'depositado' : usingProjection ? 'proyectado' : estimateSource === 'gross' ? 'estimado (bruto registrado)' : 'estimado (aprox. desde neto)'}
            </span>
          </p>
          {usingProjection && (
            <p className="text-[9px] text-zinc-600 mt-0.5">estricto (solo lo registrado ÷ 12): {fmtCRC(estimatedAmount)}</p>
          )}
          {totalCovered > 0.5 && (
            <DisponibleCompositionBar totalAmount={totalAmount} totalCovered={totalCovered} />
          )}
        </div>
        <span className="text-zinc-600 text-xs">{collapsed ? '▾' : '▴'}</span>
      </button>

      {!collapsed && (
        <div className="px-5 pb-5 space-y-4">
          <p className="text-[9px] text-zinc-600">
            {isActual
              ? `Ya depositado en diciembre ${year}.`
              : usingProjection
                ? estimateSource === 'gross'
                  ? `Bruto registrado ÷ 12, completando las quincenas que faltan del periodo (${fmtDate(periodStart)} a ${fmtDate(periodEnd)}) con la tarifa más reciente conocida — cubre ${monthsCovered} de 12 meses con datos reales, el resto es proyección.`
                  : `Depósitos netos de SALARY + BONO ÷ 12, completando las quincenas que faltan del periodo (${fmtDate(periodStart)} a ${fmtDate(periodEnd)}) conforme van llegando — cubre ${monthsCovered} de 12 meses con datos reales. Aproximado porque es neto (no descuenta CCSS/renta); registrá tu salario bruto por quincena abajo para un cálculo exacto.`
                : estimateSource === 'gross'
                  ? `Calculado por ley: bruto registrado ÷ 12${monthsCovered < 12 ? ` — cubre ${monthsCovered} de 12 meses del periodo (${fmtDate(periodStart)} a ${fmtDate(periodEnd)}), así que por ahora queda por debajo del real` : ''}.`
                  : `Aproximado desde depósitos netos de SALARY + BONO (${fmtDate(periodStart)} a ${fmtDate(periodEnd)}) ÷ 12 — queda por debajo del real porque no descuenta CCSS/renta. Registrá tu salario bruto por quincena abajo para un cálculo exacto.`}
          </p>

          {/* Gross salary ledger */}
          <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] p-3">
            <button onClick={() => setShowLedger(v => !v)} className="w-full flex items-center justify-between">
              <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">
                Salario bruto registrado <span className="text-zinc-700 normal-case tracking-normal">({grossSalaryEntries.length} quincenas)</span>
              </p>
              <span className="text-zinc-600 text-[10px]">{showLedger ? '▾' : '▸'}</span>
            </button>
            {showLedger && (
              <div className="mt-2">
                {grossSalaryEntries.length === 0 ? (
                  <p className="text-[10px] text-zinc-600 py-1">Sin quincenas registradas — agregá el bruto de tus payslips para un cálculo exacto.</p>
                ) : (
                  grossSalaryEntries.map(e => <GrossEntryRow key={e.id} entry={e} />)
                )}
                <AddGrossEntryForm />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Presupuestado <span className="text-zinc-700 normal-case tracking-normal">(planeado)</span></p>
              </div>
              <p className="text-[10px] text-zinc-500 tabular-nums mb-1">{fmtCRC(totalBudget)} / {fmtCRC(totalDisponible)}</p>
              <div className="h-1.5 rounded-full bg-white/[0.04] overflow-hidden">
                <div className={`h-full rounded-full ${unbudgeted < -0.5 ? 'bg-rose-500' : 'bg-amber-400'}`}
                  style={{ width: `${pctBudgeted}%`, opacity: 0.7 }} />
              </div>
              <p className="text-[9px] text-zinc-600 mt-1">
                {unbudgeted < -0.5
                  ? <span className="text-rose-400">excede por {fmtCRC(-unbudgeted)}</span>
                  : <>sin presupuestar: <span className="text-zinc-400 tabular-nums">{fmtCRC(unbudgeted)}</span></>}
              </p>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">Ejecutado <span className="text-zinc-700 normal-case tracking-normal">(gastado)</span></p>
              </div>
              <p className="text-[10px] text-zinc-500 tabular-nums mb-1">{fmtCRC(totalReal)} / {fmtCRC(totalBudget)}</p>
              <div className="h-1.5 rounded-full bg-white/[0.04] overflow-hidden">
                <div className={`h-full rounded-full ${unexecuted < -0.5 ? 'bg-rose-500' : 'bg-emerald-400'}`}
                  style={{ width: `${pctSpent}%`, opacity: 0.7 }} />
              </div>
              <p className="text-[9px] text-zinc-600 mt-1">
                {unexecuted < -0.5
                  ? <span className="text-rose-400">excede lo presupuestado por {fmtCRC(-unexecuted)}</span>
                  : <>sin ejecutar: <span className="text-zinc-400 tabular-nums">{fmtCRC(unexecuted)}</span></>}
              </p>
            </div>
          </div>

          {/* Resumen: sobrante/ahorro y % por grupo de gasto */}
          <div className="rounded-xl bg-white/[0.02] border border-white/[0.05] p-3 space-y-1.5">
            <p className="text-[9px] font-black text-zinc-500 uppercase tracking-wider mb-1">Resumen</p>
            <p className="text-[10px] text-zinc-400">
              {unbudgeted > 0.5
                ? <>sobrante / ahorro sin asignar: <span className="text-emerald-400 font-bold tabular-nums">{fmtCRC(unbudgeted)}</span></>
                : unbudgeted < -0.5
                  ? <span className="text-rose-400 font-bold">presupuesto excede lo disponible por {fmtCRC(-unbudgeted)}</span>
                  : 'todo el disponible está asignado'}
            </p>
            {groupOrder.length > 1 && (
              <div className="space-y-1 pt-1">
                {groupOrder.map(g => {
                  const { budget: gBudget, real: gReal } = groupTotals[g]
                  const pctOfTotal  = totalBudget > 0 ? (gBudget / totalBudget) * 100 : 0
                  const pctExecuted = gBudget > 0 ? (gReal / gBudget) * 100 : 0
                  return (
                    <div key={g} className="flex items-center gap-2">
                      <span className="text-[9px] text-zinc-400 flex-1 truncate">{g}</span>
                      <span className="text-[9px] text-zinc-600 tabular-nums w-9 text-right">{pctOfTotal.toFixed(0)}%</span>
                      <span className="text-[9px] tabular-nums w-20 text-right text-zinc-500">{fmtCRC(gBudget)}</span>
                      <span className={`text-[9px] font-bold tabular-nums w-10 text-right ${pctColor(pctExecuted)}`}>{pctExecuted.toFixed(0)}%</span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          <div>
            {allocations.length === 0 ? (
              <p className="text-[10px] text-zinc-600 py-2">Sin asignaciones todavía — agregá a qué va cada colón.</p>
            ) : (
              <div className="grid grid-cols-[1fr_auto_auto] gap-2 px-0 py-1 border-b border-white/[0.06]">
                <p className="text-[8px] font-black text-zinc-600 uppercase tracking-wider">
                  Línea <span className="text-zinc-700 normal-case tracking-normal">(✓ marca como ejecutado)</span>
                </p>
                <p className="text-[8px] font-black text-zinc-600 uppercase tracking-wider w-20 text-right">Budget / Real</p>
                <p className="text-[8px] font-black text-zinc-600 uppercase tracking-wider w-10 text-right">%</p>
              </div>
            )}
            {groupOrder.map(g => {
              const groupAllocs = byGroup[g]
              const { budget: gBudget, real: gReal } = groupTotals[g]
              const isCollapsed = collapsedGroups.has(g)
              return (
                <div key={g}>
                  {groupOrder.length > 1 && (
                    <button
                      onClick={() => toggleGroup(g)}
                      className="w-full flex items-center justify-between mt-2 mb-0.5 py-0.5"
                    >
                      <span className="text-[9px] font-black text-amber-400/60 uppercase tracking-wider flex items-center gap-1">
                        <span className="text-zinc-600">{isCollapsed ? '▸' : '▾'}</span> {g}
                      </span>
                      <span className="text-[9px] tabular-nums text-zinc-500">{fmtCRC(gBudget)} / {fmtCRC(gReal)}</span>
                    </button>
                  )}
                  {!isCollapsed && groupAllocs.map((a, i) => (
                    <AllocationRow
                      key={a.id} alloc={a} year={year} envelopes={envelopes} txCategories={txCategories}
                      envelopeBalanceMap={envelopeBalanceMap} coverage={coverageMap[a.id] ?? 0}
                      items={itemsByAllocation[a.id] ?? []}
                      isFirst={i === 0} isLast={i === groupAllocs.length - 1} tcRate={tcRate}
                    />
                  ))}
                </div>
              )
            })}
          </div>

          <AddAllocationForm
            year={year}
            envelopes={envelopes}
            existingGroups={existingGroups}
            nextSortOrder={allocations.length}
            tcRate={tcRate}
          />
        </div>
      )}
    </div>
  )
}
