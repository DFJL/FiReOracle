'use client'

import { useState, useTransition, useRef, useEffect, Fragment } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronDown, ChevronUp, Trash2, Sparkles } from 'lucide-react'
import { Section } from '@/components/ui/Section'
import {
  addCreditCardCharge, addCreditCardChargesBulk, deleteCreditCardCharge, payCreditCardChargesBatch, payCreditCardChargesSmart,
  getImportDraft, saveImportDraft, deleteImportDraft, updateChargeClassification, updateChargeClassificationBatch, updateChargeExchangeRate,
  updateCardStatementCutoffDay,
  payCreditCardChargeWithNewLoan, payCreditCardChargeWithExistingLoan,
  type AddCreditCardChargeInput, type AddCreditCardChargeResult, type ImportDraftRow,
} from '@/app/actions/creditCards'
import { updateTransactionEnvelopeLink, type DuplicateHit } from '@/app/actions/transactions'
import { aguinaldoYearFor } from '@/lib/aguinaldoYear'
import { computeStatementLabel } from '@/lib/statementLabel'
import type { CardOverview, LeafEnvelope, CategoryOption, CardCharge, AguinaldoAllocationOption, SelfLoanOption } from './page'

function fmtCRC(n: number) {
  return new Intl.NumberFormat('es-CR', { style: 'currency', currency: 'CRC', maximumFractionDigits: 2 }).format(n)
}
function fmtUSD(n: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
}
function today() {
  return new Date().toISOString().slice(0, 10)
}

// ── Pago inteligente ─────────────────────────────────────────────────────────
// Given a budget (always ₡, same currency a sobre withdrawal always is —
// even for a USD-billed charge, since amount is already its CRC equivalent),
// picks the smallest charges first: that greedy order is the one that
// maximizes how many charges end up fully paid for a given budget (taking
// the k smallest is always ≤ any other k-charge combination, so if any
// k-combo fits, the k smallest do too). Whatever's left over after that goes
// toward partially paying the next charge that doesn't fit whole — skipping
// any charge tied to an aguinaldo bitácora line, since splitting one of
// those would also have to split its budget entry, which this keeps out of
// scope entirely by just not landing the partial payment there.
type SmartAllocationCharge = { id: string; amount: number; aguinaldoLinked: boolean }
type SmartAllocationResult = {
  fullyPaidIds: string[]
  partial: { id: string; payAmount: number; remainingAmount: number } | null
  unusedBudget: number
}

function computeSmartAllocation(charges: SmartAllocationCharge[], budget: number): SmartAllocationResult {
  const sorted = [...charges].sort((a, b) => a.amount - b.amount)
  let remaining = Math.round(budget * 100) / 100
  const fullyPaidIds: string[] = []
  const tooBig: SmartAllocationCharge[] = []
  for (const c of sorted) {
    if (c.amount <= remaining + 0.005) {
      fullyPaidIds.push(c.id)
      remaining = Math.round((remaining - c.amount) * 100) / 100
    } else {
      tooBig.push(c)
    }
  }
  let partial: SmartAllocationResult['partial'] = null
  if (remaining > 0.005) {
    const target = tooBig.find(c => !c.aguinaldoLinked)
    if (target) {
      partial = { id: target.id, payAmount: remaining, remainingAmount: Math.round((target.amount - remaining) * 100) / 100 }
      remaining = 0
    }
  }
  return { fullyPaidIds, partial, unusedBudget: Math.round(remaining * 100) / 100 }
}

// Fixes a single charge's categoría / sobre sugerido / aguinaldo after the
// fact — an AI-assisted import can mislabel a row, and re-running the whole
// statement import just to fix one line would be worse than a quick edit.
function ChargeClassificationEditor({
  charge, categories, aguinaldoOptions, leafEnvelopes, cutoffDay, onSaved, onCancel,
}: {
  charge: CardCharge
  categories: CategoryOption[]
  aguinaldoOptions: AguinaldoAllocationOption[]
  leafEnvelopes: LeafEnvelope[]
  cutoffDay: number | null
  onSaved: () => void
  onCancel: () => void
}) {
  const [categoryCode, setCategoryCode] = useState(charge.category_code ?? '')
  const [envelopeId, setEnvelopeId] = useState(charge.suggested_envelope_id ?? '')
  const [aguinaldoId, setAguinaldoId] = useState(charge.aguinaldo_allocation_id ?? '')
  const [statementLabel, setStatementLabel] = useState(charge.statement_label ?? '')
  const [fxRate, setFxRate] = useState(charge.exchange_rate_used != null ? String(charge.exchange_rate_used) : '')
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const rowYear = aguinaldoYearFor(charge.date)
  const yearOptions = aguinaldoOptions.filter(a => a.year === rowYear)
  const inp = 'w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-200'
  // updateChargeExchangeRate keeps a paid charge's envelope withdrawal in
  // sync with the corrected rate too, so this isn't restricted to pending.
  const canEditFx = charge.currency_code === 'USD'

  function save() {
    setError(null)
    const newRate = parseFloat(fxRate.replace(/,/g, ''))
    if (canEditFx && (!newRate || newRate <= 0)) { setError('Tipo de cambio inválido'); return }
    startTransition(async () => {
      const res = await updateChargeClassification({
        id: charge.id,
        category_code: categoryCode,
        suggested_envelope_id: envelopeId,
        aguinaldo_allocation_id: aguinaldoId || null,
        statement_label: statementLabel,
      })
      if (res.error) { setError(res.error); return }
      if (canEditFx && newRate !== charge.exchange_rate_used) {
        const fxRes = await updateChargeExchangeRate([charge.id], newRate)
        if (fxRes.error) { setError(fxRes.error); return }
      }
      onSaved()
    })
  }

  return (
    <div className="space-y-1.5 p-2 bg-white/[0.03] rounded-lg border border-white/[0.08]">
      <select value={categoryCode} onChange={e => setCategoryCode(e.target.value)} className={inp}>
        <option value="">Categoría…</option>
        {categories.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
      </select>
      <select value={envelopeId} onChange={e => setEnvelopeId(e.target.value)} className={inp}>
        <option value="">💭 Sobre sugerido (opcional)</option>
        {leafEnvelopes.map(e => (
          <option key={e.id} value={e.id}>{e.displayName}{e.custodio ? ` (${e.custodio})` : ''}</option>
        ))}
      </select>
      {(yearOptions.length > 0 || charge.aguinaldo_allocation_id) && (
        <select value={aguinaldoId} onChange={e => setAguinaldoId(e.target.value)} className={inp}>
          <option value="">🎁 Sin aguinaldo</option>
          {yearOptions.map(a => <option key={a.id} value={a.id}>🎁 {a.year} · {a.label}</option>)}
        </select>
      )}
      <div className="flex gap-1.5">
        <input value={statementLabel} onChange={e => setStatementLabel(e.target.value)} placeholder="Corte (ej. Enero 2027)" className={`${inp} flex-1`} />
        {cutoffDay != null && (
          <button type="button" onClick={() => setStatementLabel(computeStatementLabel(charge.date, cutoffDay))}
            title={`Sugerir según fecha y corte del día ${cutoffDay}`}
            className="px-2 rounded bg-white/[0.06] text-zinc-400 text-[9px] font-bold hover:text-[#a3e635] whitespace-nowrap">
            Sugerir
          </button>
        )}
      </div>
      {canEditFx && (
        <div>
          <p className="text-[8px] text-zinc-600 uppercase mb-0.5">Tipo de cambio</p>
          <input type="number" step="any" value={fxRate} onChange={e => setFxRate(e.target.value)} placeholder="530" className={inp} />
        </div>
      )}
      {error && <p className="text-[9px] text-rose-400">{error}</p>}
      <div className="flex gap-2">
        <button onClick={save} disabled={isPending}
          className="flex-1 py-1 rounded bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50">
          {isPending ? '...' : 'Guardar'}
        </button>
        <button onClick={onCancel} className="px-3 py-1 rounded bg-white/[0.06] text-zinc-400 text-[10px]">
          Cancelar
        </button>
      </div>
    </div>
  )
}

function AddChargeForm({
  accountId, categories, aguinaldoOptions, leafEnvelopes, onAdded,
}: {
  accountId: string
  categories: CategoryOption[]
  aguinaldoOptions: AguinaldoAllocationOption[]
  leafEnvelopes: LeafEnvelope[]
  onAdded: () => void
}) {
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState(today())
  const [vendor, setVendor] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState<'CRC' | 'USD'>('CRC')
  const [fxRate, setFxRate] = useState('')
  const [categoryCode, setCategoryCode] = useState('')
  const [aguinaldoId, setAguinaldoId] = useState('')
  const [suggestedEnvelopeId, setSuggestedEnvelopeId] = useState('')
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [duplicates, setDuplicates] = useState<DuplicateHit[] | null>(null)

  function reset() {
    setVendor(''); setAmount(''); setFxRate(''); setCategoryCode(''); setAguinaldoId(''); setSuggestedEnvelopeId(''); setDate(today()); setDuplicates(null)
  }

  function doSave(force: boolean) {
    const amt = parseFloat(amount)
    startTransition(async () => {
      const res = await addCreditCardCharge({
        account_id: accountId,
        date, vendor: vendor.trim(), amount: amt, currency_code: currency,
        exchange_rate: currency === 'USD' ? parseFloat(fxRate) : undefined,
        category_code: categoryCode || undefined,
        aguinaldo_allocation_id: aguinaldoId || undefined,
        suggested_envelope_id: suggestedEnvelopeId || undefined,
        force,
      })
      if (res.error) { setError(res.error); return }
      if (res.duplicates?.length) { setDuplicates(res.duplicates); return }
      reset(); setOpen(false); onAdded()
    })
  }

  function submit() {
    const amt = parseFloat(amount)
    if (!vendor.trim()) { setError('Falta el comercio'); return }
    if (!amt || amt <= 0) { setError('Monto inválido'); return }
    if (currency === 'USD' && !parseFloat(fxRate)) { setError('Falta el tipo de cambio'); return }
    setError(null)
    setDuplicates(null)
    doSave(false)
  }

  const inp = 'bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-zinc-200'

  // Only this charge's own aguinaldo cycle (Dec-cutoff-aware) is selectable —
  // never "whatever year happens to be current" — so a charge dated across
  // the Dec 1 boundary can't land in the wrong year's bitácora.
  const chargeAguinaldoYear = aguinaldoYearFor(date)
  const yearOptions = aguinaldoOptions.filter(a => a.year === chargeAguinaldoYear)

  if (!open) {
    return (
      <button onClick={() => setOpen(true)}
        className="w-full py-2 rounded-xl border border-dashed border-white/[0.12] text-zinc-500 text-[11px] font-bold hover:text-[#a3e635] hover:border-[#a3e635]/30 transition-colors">
        + Agregar cargo
      </button>
    )
  }

  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-3 space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <input type="date" value={date} onChange={e => { setDate(e.target.value); setAguinaldoId('') }} className={inp} />
        <select value={currency} onChange={e => setCurrency(e.target.value as 'CRC' | 'USD')} className={inp}>
          <option value="CRC">₡ Colones</option>
          <option value="USD">$ Dólares</option>
        </select>
      </div>
      <input type="text" placeholder="Comercio / vendor" value={vendor} onChange={e => setVendor(e.target.value)} className={`w-full ${inp}`} />
      <div className="grid grid-cols-2 gap-2">
        <input type="number" step="any" placeholder={currency === 'USD' ? 'Monto $' : 'Monto ₡'} value={amount} onChange={e => setAmount(e.target.value)} className={inp} />
        {currency === 'USD' && (
          <input type="number" step="any" placeholder="Tipo de cambio" value={fxRate} onChange={e => setFxRate(e.target.value)} className={inp} />
        )}
      </div>
      <select value={categoryCode} onChange={e => setCategoryCode(e.target.value)} className={`w-full ${inp}`}>
        <option value="">Categoría…</option>
        {categories.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
      </select>
      {yearOptions.length > 0 && (
        <select value={aguinaldoId} onChange={e => setAguinaldoId(e.target.value)} className={`w-full ${inp}`}>
          <option value="">🎁 Sin aguinaldo (gasto normal)</option>
          {yearOptions.map(a => <option key={a.id} value={a.id}>🎁 {a.year} · {a.group_name} · {a.label}</option>)}
        </select>
      )}
      <select value={suggestedEnvelopeId} onChange={e => setSuggestedEnvelopeId(e.target.value)} className={`w-full ${inp}`}>
        <option value="">💭 Sobre sugerido (opcional, no retira nada aún)</option>
        {leafEnvelopes.map(e => (
          <option key={e.id} value={e.id}>{e.displayName}{e.custodio ? ` (${e.custodio})` : ''}</option>
        ))}
      </select>
      {error && <p className="text-[9px] text-rose-400">{error}</p>}

      {duplicates && duplicates.length > 0 && (
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-2 space-y-1.5">
          <p className="text-[9px] font-black text-amber-400">
            Ya existe algo parecido en el ledger — ¿seguro que no está duplicado?
          </p>
          {duplicates.map(d => (
            <p key={d.id} className="text-[9px] text-zinc-500">
              {d.date} · {d.vendor || d.concept} · {d.amount}
            </p>
          ))}
          <div className="flex gap-2 pt-1">
            <button onClick={() => doSave(true)} disabled={isPending}
              className="flex-1 py-1 rounded-lg bg-amber-500/15 text-amber-400 text-[10px] font-black disabled:opacity-50">
              {isPending ? '...' : 'Guardar de todas formas'}
            </button>
            <button onClick={() => setDuplicates(null)} className="px-3 py-1 rounded-lg bg-white/[0.06] text-zinc-400 text-[10px]">
              Cancelar
            </button>
          </div>
        </div>
      )}

      <div className="flex gap-2">
        <button onClick={submit} disabled={isPending}
          className="flex-1 py-1.5 rounded-lg bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50">
          {isPending ? '...' : 'Guardar (queda pendiente)'}
        </button>
        <button onClick={() => { setOpen(false); reset() }} className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-zinc-400 text-[10px]">
          Cancelar
        </button>
      </div>
    </div>
  )
}

type ImportRow = {
  date: string
  vendor: string
  concept: string
  amount: number
  currency: 'CRC' | 'USD'
  category_code: string
  aguinaldo_id: string
  // Non-empty overrides aguinaldo_id — splits this one charge across several
  // aguinaldo categories (e.g. a shirt for yourself + one gifted to someone
  // else), each getting its own bitácora line on confirm, all linked to the
  // same transaction.
  aguinaldo_splits: { allocation_id: string; amount: number; description?: string }[]
  suggested_envelope_id: string
  excluded: boolean
  is_credit: boolean
  // Free-text grouping label (e.g. "Corte 10-ene") — purely a review-panel
  // organizer so rows from different statements can sit in the same draft
  // without getting mixed up; never sent to addCreditCardCharge.
  statement_label: string
}

function timeAgo(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  if (mins < 1) return 'hace un momento'
  if (mins < 60) return `hace ${mins} min`
  const hrs = Math.round(mins / 60)
  if (hrs < 24) return `hace ${hrs} h`
  return `hace ${Math.round(hrs / 24)} d`
}

// Reuses the same Claude-powered extraction endpoint the general FAB uses
// ('batch' mode) — scoped here to one card, with its own review table before
// anything hits the ledger. Abonos/créditos come back tagged but excluded by
// default, since those need manual judgment (reembolsos, pass-throughs, etc.)
// rather than being booked as a card charge.
function ImportStatementPanel({
  accountId, categories, aguinaldoOptions, leafEnvelopes, onImported,
}: {
  accountId: string
  categories: CategoryOption[]
  aguinaldoOptions: AguinaldoAllocationOption[]
  leafEnvelopes: LeafEnvelope[]
  onImported: () => void
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [file, setFile] = useState<{ data: string; type: string; name: string } | null>(null)
  const [parsing, setParsing] = useState(false)
  const [parseError, setParseError] = useState<string | null>(null)
  const [rows, setRows] = useState<ImportRow[] | null>(null)
  const [fxRate, setFxRate] = useState('')
  const [saving, setSaving] = useState(false)
  const [results, setResults] = useState<{ index: number; result: AddCreditCardChargeResult }[] | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [, startTransition] = useTransition()

  // Draft (server-persisted, one per card) so in-progress review/classification
  // survives a refresh, a re-analyze, or coming back later to finish the rest.
  // Also where a statement detected by the Gmail sync lands already parsed
  // (source: 'gmail_statement') — checked on mount rather than only once the
  // user opens this panel, so that draft (and the panel itself) surface on
  // their own instead of waiting for a click.
  // A guard flag, not render state — a ref keeps the dedupe check out of
  // setState-in-effect territory, which a plain useState here would trip.
  const draftCheckedRef = useRef(false)
  const [draftBanner, setDraftBanner] = useState<{ rows: ImportRow[]; updatedAt: string; source: string } | null>(null)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const draftSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const skipNextAutosave = useRef(false)

  function checkDraft(autoOpenIfAutomatic = false) {
    if (draftCheckedRef.current) return
    draftCheckedRef.current = true
    getImportDraft(accountId).then(draft => {
      if (draft && draft.rows.length > 0) {
        setDraftBanner({ rows: draft.rows as ImportRow[], updatedAt: draft.updated_at, source: draft.source })
        if (autoOpenIfAutomatic && draft.source === 'gmail_statement') setOpen(true)
      }
    })
  }

  useEffect(() => { checkDraft(true) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  function resumeDraft() {
    if (!draftBanner) return
    skipNextAutosave.current = true
    setRows(draftBanner.rows)
    setDraftBanner(null)
  }

  function discardDraft() {
    setDraftBanner(null)
    startTransition(async () => { await deleteImportDraft(accountId) })
  }

  function scheduleAutosave(nextRows: ImportRow[] | null) {
    if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current)
    if (!nextRows) return
    setSaveState('saving')
    draftSaveTimer.current = setTimeout(() => {
      saveImportDraft(accountId, nextRows as unknown as ImportDraftRow[]).then(() => setSaveState('saved'))
    }, 800)
  }

  function updateRows(updater: (rs: ImportRow[] | null) => ImportRow[] | null) {
    setRows(rs => {
      const next = updater(rs)
      if (skipNextAutosave.current) { skipNextAutosave.current = false } else { scheduleAutosave(next) }
      return next
    })
  }

  // Explicit "Guardar avance" button — flushes immediately instead of
  // waiting for the debounce, so the user has a visible, clickable save
  // action rather than relying only on the silent background autosave.
  function saveNow() {
    if (draftSaveTimer.current) clearTimeout(draftSaveTimer.current)
    if (!rows) return
    setSaveState('saving')
    saveImportDraft(accountId, rows as unknown as ImportDraftRow[]).then(() => setSaveState('saved'))
  }

  function handleFile(f: File | undefined | null) {
    if (!f) return
    if (f.size > 8 * 1024 * 1024) { setParseError('Archivo demasiado grande (máx 8 MB)'); return }
    const reader = new FileReader()
    reader.onload = e => {
      const result = e.target?.result as string
      const base64 = result.split(',')[1]
      setFile({ data: base64, type: f.type, name: f.name })
      setParseError(null)
    }
    reader.readAsDataURL(f)
  }

  async function processWithAI() {
    if (!text.trim() && !file) { setParseError('Pegá el texto del estado o subí un PDF/imagen.'); return }
    setParsing(true); setParseError(null); setResults(null)
    try {
      const res = await fetch('/api/ai-entry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // ONE user message — the API builds a single Anthropic turn per
          // array entry, and two "user" entries in a row violates the
          // strict user/assistant alternation the Messages API requires.
          messages: [{
            role: 'user',
            content: `${text.trim() || 'Analizá este estado de cuenta de tarjeta de crédito.'}\n\nExtraé TODAS las líneas de cargo/compra como transacciones independientes (type: "gasto"). Si hay líneas de abono/crédito/devolución, marcalas con type: "ingreso" en vez de descartarlas.`,
          }],
          fileData: file?.data,
          fileType: file?.type,
          // page.tsx only fetches category_type='expense' rows for this page,
          // so it's safe to hardcode here rather than widen CategoryOption.
          categories: categories.map(c => ({
            code: c.code, name: c.name, category_type: 'expense',
            is_passive_income: false, is_survival_expense: false, is_settlement: false,
          })),
          envelopes: [],
        }),
      })
      if (!res.ok) { setParseError(`Error ${res.status}`); setParsing(false); return }
      const data = await res.json() as {
        status: string
        transactions?: Record<string, unknown>[]
        statement_month?: string
        message?: string
      }
      if (data.status === 'batch' && Array.isArray(data.transactions)) {
        const detectedLabel = typeof data.statement_month === 'string' ? data.statement_month : ''
        const parsed: ImportRow[] = data.transactions
          .map((t): ImportRow => ({
            date: typeof t.date === 'string' ? t.date : today(),
            vendor: typeof t.vendor === 'string' ? t.vendor : '',
            concept: typeof t.concept === 'string' ? t.concept : '',
            amount: typeof t.amount === 'number' ? t.amount : 0,
            currency: t.currency === 'USD' ? 'USD' : 'CRC',
            category_code: typeof t.category_code === 'string' ? t.category_code : '',
            aguinaldo_id: '',
            aguinaldo_splits: [],
            suggested_envelope_id: '',
            is_credit: t.type === 'ingreso',
            excluded: t.type === 'ingreso',
            statement_label: detectedLabel,
          }))
          .filter(r => r.amount > 0)
        if (parsed.length === 0) { setParseError('No se detectaron líneas. Probá con más texto o revisá el archivo.'); setParsing(false); return }
        updateRows(() => parsed)
      } else {
        setParseError(data.message ?? 'No se detectaron varias transacciones — probá con más texto o revisá el archivo.')
      }
    } catch {
      setParseError('Error de red.')
    }
    setParsing(false)
  }

  function updateRow(i: number, patch: Partial<ImportRow>) {
    updateRows(rs => rs ? rs.map((r, idx) => idx === i ? { ...r, ...patch } : r) : rs)
  }

  function removeRow(i: number) {
    updateRows(rs => rs ? rs.filter((_, idx) => idx !== i) : rs)
  }

  // Splitting a charge across aguinaldo categories: starts from the row's
  // single aguinaldo pick (if any) plus one blank line, each defaulting to
  // half the charge — adjusted by hand from there. Clearing it goes back to
  // the single-select UI with nothing picked, rather than guessing.
  function startSplit(i: number) {
    updateRows(rs => {
      if (!rs) return rs
      const r = rs[i]
      if (!r) return rs
      const half = Math.round(r.amount / 2)
      return rs.map((row, idx) => idx === i ? {
        ...row,
        aguinaldo_id: '',
        aguinaldo_splits: [
          { allocation_id: row.aguinaldo_id, amount: half },
          { allocation_id: '', amount: row.amount - half },
        ],
      } : row)
    })
  }

  function cancelSplit(i: number) {
    updateRow(i, { aguinaldo_splits: [] })
  }

  function updateSplitLine(i: number, splitIdx: number, patch: Partial<{ allocation_id: string; amount: number; description?: string }>) {
    updateRows(rs => rs ? rs.map((r, idx) => idx === i
      ? { ...r, aguinaldo_splits: r.aguinaldo_splits.map((sp, si) => si === splitIdx ? { ...sp, ...patch } : sp) }
      : r) : rs)
  }

  function addSplitLine(i: number) {
    updateRows(rs => rs ? rs.map((r, idx) => idx === i
      ? { ...r, aguinaldo_splits: [...r.aguinaldo_splits, { allocation_id: '', amount: 0 }] }
      : r) : rs)
  }

  function removeSplitLine(i: number, splitIdx: number) {
    updateRows(rs => rs ? rs.map((r, idx) => idx === i
      ? { ...r, aguinaldo_splits: r.aguinaldo_splits.filter((_, si) => si !== splitIdx) }
      : r) : rs)
  }

  function discardAll() {
    if (!confirm('¿Descartar todas las líneas de este borrador? No se va a importar nada.')) return
    startTransition(async () => { await deleteImportDraft(accountId) })
    setOpen(false)
    reset()
  }

  const includedRows = (rows ?? []).filter(r => !r.excluded)
  const needsFx = includedRows.some(r => r.currency === 'USD')

  function doImport(force: boolean) {
    if (!rows) return
    setSaving(true)
    startTransition(async () => {
      const charges: AddCreditCardChargeInput[] = includedRows.map(r => ({
        account_id: accountId,
        date: r.date,
        vendor: r.vendor || r.concept,
        concept: r.concept || r.vendor,
        amount: r.amount,
        currency_code: r.currency,
        exchange_rate: r.currency === 'USD' ? parseFloat(fxRate) : undefined,
        category_code: r.category_code || undefined,
        aguinaldo_allocation_id: r.aguinaldo_id || undefined,
        aguinaldo_splits: r.aguinaldo_splits.length > 0 ? r.aguinaldo_splits : undefined,
        suggested_envelope_id: r.suggested_envelope_id || undefined,
        statement_label: r.statement_label || undefined,
        force,
      }))
      const res = await addCreditCardChargesBulk(charges)
      setResults(res)
      setSaving(false)
      if (res.every(r => !r.result.error && !r.result.duplicates?.length)) {
        await deleteImportDraft(accountId)
        onImported()
      }
    })
  }

  function forceRow(index: number) {
    const row = includedRows[index]
    if (!row) return
    startTransition(async () => {
      const result = await addCreditCardCharge({
        account_id: accountId, date: row.date, vendor: row.vendor || row.concept, concept: row.concept || row.vendor,
        amount: row.amount, currency_code: row.currency,
        exchange_rate: row.currency === 'USD' ? parseFloat(fxRate) : undefined,
        category_code: row.category_code || undefined, aguinaldo_allocation_id: row.aguinaldo_id || undefined,
        aguinaldo_splits: row.aguinaldo_splits.length > 0 ? row.aguinaldo_splits : undefined,
        suggested_envelope_id: row.suggested_envelope_id || undefined,
        statement_label: row.statement_label || undefined,
        force: true,
      })
      setResults(rs => rs ? rs.map(r => r.index === index ? { index, result } : r) : rs)
      onImported()
    })
  }

  function reset() {
    setText(''); setFile(null); setRows(null); setResults(null); setFxRate(''); setParseError(null)
    setDraftBanner(null); draftCheckedRef.current = false
  }

  const inp = 'bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-zinc-200'

  if (!open) {
    return (
      <button onClick={() => { setOpen(true); checkDraft() }}
        className="w-full py-2 rounded-xl border border-dashed border-white/[0.12] text-zinc-500 text-[11px] font-bold hover:text-[#a3e635] hover:border-[#a3e635]/30 transition-colors flex items-center justify-center gap-1.5">
        <Sparkles size={12} /> Importar estado de cuenta
      </button>
    )
  }

  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-3 space-y-2">
      {!rows && draftBanner && (
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-2 space-y-1.5">
          <p className="text-[10px] font-black text-amber-400">
            {draftBanner.source === 'gmail_statement'
              ? `✨ Se detectó un estado de cuenta en tu correo · ${draftBanner.rows.length} cargos listos para revisar`
              : `Tenés un borrador sin terminar · ${draftBanner.rows.length} líneas · guardado ${timeAgo(draftBanner.updatedAt)}`}
          </p>
          <div className="flex gap-2">
            <button onClick={resumeDraft} className="flex-1 py-1 rounded-lg bg-amber-500/15 text-amber-400 text-[10px] font-black">
              {draftBanner.source === 'gmail_statement' ? 'Revisar y aprobar' : 'Continuar'}
            </button>
            <button onClick={discardDraft} className="px-3 py-1 rounded-lg bg-white/[0.06] text-zinc-400 text-[10px]">
              Descartar
            </button>
          </div>
        </div>
      )}

      {!rows && !draftBanner && (
        <>
          <textarea value={text} onChange={e => setText(e.target.value)} rows={4}
            placeholder="Pegá el texto del estado de cuenta (o subí el PDF/imagen abajo)…"
            className={`w-full resize-none ${inp}`} />
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200 text-[10px] font-bold transition-colors">
              Subir PDF / imagen
            </button>
            <input ref={fileInputRef} type="file" accept="image/*,.pdf,application/pdf" className="hidden"
              onChange={e => handleFile(e.target.files?.[0])} />
            {file && <span className="text-[10px] text-zinc-400 truncate max-w-[160px]">{file.name}</span>}
          </div>
          {parseError && <p className="text-[9px] text-rose-400">{parseError}</p>}
          <div className="flex gap-2">
            <button onClick={processWithAI} disabled={parsing}
              className="flex-1 py-1.5 rounded-lg bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50">
              {parsing ? 'Analizando…' : 'Analizar con IA'}
            </button>
            <button onClick={() => { setOpen(false); reset() }} className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-zinc-400 text-[10px]">
              Cancelar
            </button>
          </div>
        </>
      )}

      {rows && !results && (
        <>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] font-black text-amber-400">
              {rows.length} líneas detectadas · {includedRows.length} se van a importar — revisá antes de guardar.
            </p>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[8px] text-zinc-600">
                {saveState === 'saving' ? 'Guardando…' : saveState === 'saved' ? '💾 Avance guardado' : ''}
              </span>
              <button type="button" onClick={saveNow}
                className="px-2 py-1 rounded-lg bg-white/[0.06] text-zinc-400 text-[9px] font-black hover:text-zinc-200 transition-colors">
                Guardar avance
              </button>
            </div>
          </div>
          {needsFx && (
            <input type="number" step="any" placeholder="Tipo de cambio USD→CRC (aplica a todas las líneas en $)"
              value={fxRate} onChange={e => setFxRate(e.target.value)} className={`w-full ${inp}`} />
          )}
          <div className="space-y-2.5 max-h-[50vh] overflow-y-auto pr-0.5">
            {(() => {
              // Groups rows by statement_label purely for review — a free-text
              // tag so lines staged from different cortes/estados de cuenta
              // can share one draft without getting mixed up visually. Keyed
              // by the group's first row index (stable while typing) rather
              // than by the label itself, which changes on every keystroke.
              const groupOrder: string[] = []
              const groupIndices = new Map<string, number[]>()
              rows.forEach((r, i) => {
                const label = r.statement_label || 'Sin agrupar'
                if (!groupIndices.has(label)) { groupIndices.set(label, []); groupOrder.push(label) }
                groupIndices.get(label)!.push(i)
              })
              function renameGroup(oldLabel: string, newLabel: string) {
                const indices = groupIndices.get(oldLabel) ?? []
                updateRows(rs => rs ? rs.map((r, idx) => indices.includes(idx) ? { ...r, statement_label: newLabel } : r) : rs)
              }
              return groupOrder.map(label => {
                const indices = groupIndices.get(label)!
                return (
                  <div key={indices[0]} className="space-y-1.5">
                    <input
                      type="text"
                      defaultValue={label === 'Sin agrupar' ? '' : label}
                      placeholder="Sin agrupar — escribí un estado de cuenta (ej. Corte 10-ene) para todas estas líneas"
                      onBlur={e => { const v = e.target.value.trim(); if (v !== (label === 'Sin agrupar' ? '' : label)) renameGroup(label, v) }}
                      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                      className="w-full bg-transparent border-b border-white/[0.08] px-1 py-1 text-[9px] font-black text-zinc-500 uppercase tracking-wider focus:outline-none focus:border-[#a3e635]/40 focus:text-zinc-300"
                    />
                    {indices.map(i => {
                      const r = rows[i]
                      return (
                        <div key={i} className={`rounded-lg border p-2 space-y-1 ${r.excluded ? 'border-white/[0.04] opacity-40' : 'border-white/[0.08] bg-white/[0.02]'}`}>
                          <div className="flex items-center gap-1.5">
                            <input type="checkbox" checked={!r.excluded} onChange={e => updateRow(i, { excluded: !e.target.checked })} />
                            <input type="date" value={r.date} onChange={e => updateRow(i, { date: e.target.value, aguinaldo_id: '' })}
                              className="w-[108px] shrink-0 bg-white/[0.04] border border-white/[0.08] rounded px-1.5 py-1 text-[10px] text-zinc-200" />
                            <input type="text" value={r.vendor} onChange={e => updateRow(i, { vendor: e.target.value })}
                              placeholder="Comercio" className="flex-1 min-w-0 bg-white/[0.04] border border-white/[0.08] rounded px-1.5 py-1 text-[10px] text-zinc-200" />
                            <input type="number" step="any" value={r.amount || ''} onChange={e => updateRow(i, { amount: parseFloat(e.target.value) || 0 })}
                              className="w-20 shrink-0 bg-white/[0.04] border border-white/[0.08] rounded px-1.5 py-1 text-[10px] text-zinc-200" />
                            <span className="text-[9px] text-zinc-600 w-3 shrink-0">{r.currency === 'USD' ? '$' : '₡'}</span>
                            <button type="button" onClick={() => removeRow(i)} title="Eliminar esta línea del borrador"
                              className="shrink-0 text-zinc-600 hover:text-rose-400">
                              <Trash2 size={11} />
                            </button>
                          </div>
                          <div className="flex gap-1.5">
                            <select value={r.category_code} onChange={e => updateRow(i, { category_code: e.target.value })}
                              className="flex-1 bg-white/[0.04] border border-white/[0.08] rounded px-1.5 py-1 text-[10px] text-zinc-200">
                              <option value="">Categoría…</option>
                              {categories.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
                            </select>
                            {(() => {
                              const rowYear = aguinaldoYearFor(r.date)
                              const rowOptions = aguinaldoOptions.filter(a => a.year === rowYear)
                              if (rowOptions.length === 0 || r.aguinaldo_splits.length > 0) return null
                              return (
                                <>
                                  <select value={r.aguinaldo_id} onChange={e => updateRow(i, { aguinaldo_id: e.target.value })}
                                    className="flex-1 bg-white/[0.04] border border-white/[0.08] rounded px-1.5 py-1 text-[10px] text-zinc-200">
                                    <option value="">Sin aguinaldo</option>
                                    {rowOptions.map(a => <option key={a.id} value={a.id}>🎁 {a.year} · {a.label}</option>)}
                                  </select>
                                  <button type="button" onClick={() => startSplit(i)} title="Partir este cargo entre varias categorías de aguinaldo"
                                    className="shrink-0 px-2 rounded bg-white/[0.04] text-zinc-500 hover:text-[#a3e635] text-[9px] font-black">
                                    Partir
                                  </button>
                                </>
                              )
                            })()}
                          </div>
                          {r.aguinaldo_splits.length > 0 && (() => {
                            const rowYear = aguinaldoYearFor(r.date)
                            const rowOptions = aguinaldoOptions.filter(a => a.year === rowYear)
                            const splitTotal = r.aguinaldo_splits.reduce((s, sp) => s + (sp.amount || 0), 0)
                            const remaining = r.amount - splitTotal
                            return (
                              <div className="space-y-1 rounded-lg border border-[#a3e635]/20 bg-[#a3e635]/[0.03] p-1.5">
                                <div className="flex items-center justify-between">
                                  <p className="text-[8px] font-black text-[#a3e635] uppercase tracking-wider">Cargo partido en aguinaldo</p>
                                  <button type="button" onClick={() => cancelSplit(i)} className="text-[8px] text-zinc-600 hover:text-rose-400">
                                    Quitar partición
                                  </button>
                                </div>
                                {r.aguinaldo_splits.map((sp, si) => (
                                  <div key={si} className="flex items-center gap-1">
                                    <select value={sp.allocation_id} onChange={e => updateSplitLine(i, si, { allocation_id: e.target.value })}
                                      className="flex-1 bg-white/[0.04] border border-white/[0.08] rounded px-1.5 py-1 text-[10px] text-zinc-200">
                                      <option value="">Elegí categoría…</option>
                                      {rowOptions.map(a => <option key={a.id} value={a.id}>🎁 {a.label}</option>)}
                                    </select>
                                    <input type="number" step="any" value={sp.amount || ''}
                                      onChange={e => updateSplitLine(i, si, { amount: parseFloat(e.target.value) || 0 })}
                                      className="w-20 shrink-0 bg-white/[0.04] border border-white/[0.08] rounded px-1.5 py-1 text-[10px] text-zinc-200" />
                                    <button type="button" onClick={() => removeSplitLine(i, si)} className="shrink-0 text-zinc-600 hover:text-rose-400">
                                      <Trash2 size={11} />
                                    </button>
                                  </div>
                                ))}
                                <div className="flex items-center justify-between">
                                  <button type="button" onClick={() => addSplitLine(i)} className="text-[9px] font-black text-zinc-500 hover:text-[#a3e635]">
                                    + línea
                                  </button>
                                  <span className={`text-[9px] font-bold tabular-nums ${Math.abs(remaining) < 1 ? 'text-zinc-600' : 'text-amber-400'}`}>
                                    {Math.abs(remaining) < 1 ? '✓ cuadra' : `falta asignar ${remaining.toLocaleString('es-CR')}`}
                                  </span>
                                </div>
                              </div>
                            )
                          })()}
                          <select value={r.suggested_envelope_id} onChange={e => updateRow(i, { suggested_envelope_id: e.target.value })}
                            className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-1.5 py-1 text-[10px] text-zinc-200">
                            <option value="">💭 Sobre sugerido (opcional)</option>
                            {leafEnvelopes.map(e => (
                              <option key={e.id} value={e.id}>{e.displayName}{e.custodio ? ` (${e.custodio})` : ''}</option>
                            ))}
                          </select>
                          {r.is_credit && (
                            <p className="text-[8px] text-amber-400">Detectado como abono/crédito — excluido por defecto, revisalo manualmente.</p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              })
            })()}
          </div>
          {parseError && <p className="text-[9px] text-rose-400">{parseError}</p>}
          <div className="flex gap-2">
            <button onClick={() => doImport(false)} disabled={saving || includedRows.length === 0 || (needsFx && !parseFloat(fxRate))}
              className="flex-1 py-1.5 rounded-lg bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50">
              {saving ? 'Guardando…' : `Importar ${includedRows.length} cargos`}
            </button>
            <button onClick={() => { setRows(null); setResults(null) }} className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-zinc-400 text-[10px]">
              Volver
            </button>
            <button onClick={discardAll} className="px-3 py-1.5 rounded-lg bg-white/[0.06] text-rose-400/80 hover:text-rose-400 text-[10px] font-black">
              Descartar todo
            </button>
          </div>
        </>
      )}

      {results && (
        <>
          <div className="space-y-1 max-h-[40vh] overflow-y-auto pr-0.5">
            {results.map(({ index, result }) => {
              const row = includedRows[index]
              return (
                <div key={index} className="flex items-center justify-between gap-2 text-[10px] px-2 py-1.5 rounded-lg bg-white/[0.02]">
                  <span className="text-zinc-400 truncate">{row?.vendor || row?.concept}</span>
                  {result.error && <span className="text-rose-400 shrink-0">{result.error}</span>}
                  {!result.error && result.duplicates?.length ? (
                    <button onClick={() => forceRow(index)} className="text-amber-400 font-black shrink-0">⚠ posible duplicado · Forzar</button>
                  ) : null}
                  {!result.error && !result.duplicates?.length && <span className="text-[#a3e635] font-black shrink-0">✓ guardado</span>}
                </div>
              )
            })}
          </div>
          <button onClick={() => { setOpen(false); reset(); onImported() }}
            className="w-full py-1.5 rounded-lg bg-white/[0.06] text-zinc-400 text-[10px] font-black">
            Listo
          </button>
        </>
      )}
    </div>
  )
}

type PendingGroup = {
  key: string
  envelopeId: string | null
  envelopeName: string | null
  statementLabel: string | null
  currency: 'CRC' | 'USD'
  charges: CardCharge[]
}

// One group = one sobre + one currency, so a mixed-currency suggestion never
// forces a batch payment to mix CRC and USD debits. Checking just one row
// before hitting "Pagar" is the individual case — same idea as /presupuesto's
// plan de transferencias, where batch and individual share one mechanism.
// Pays a pending charge like usual (same balance check, same retiro) but tags
// that retiro as a self-loan draw instead of a plain sobre expense — so the
// money owed stays tracked as a debt in /liquidez's Autopréstamos section
// rather than a sunk cost against whichever sobre funded it.
function LoanPayForm({
  charge, leafEnvelopes, selfLoanOptions, defaultEnvelopeId, onDone, onCancel,
}: {
  charge: CardCharge
  leafEnvelopes: LeafEnvelope[]
  selfLoanOptions: SelfLoanOption[]
  defaultEnvelopeId: string
  onDone: () => void
  onCancel: () => void
}) {
  const [mode, setMode] = useState<'new' | 'existing'>(selfLoanOptions.length > 0 ? 'existing' : 'new')
  const [envelopeId, setEnvelopeId] = useState(defaultEnvelopeId)
  const [description, setDescription] = useState(charge.vendor ?? charge.concept ?? '')
  const [loanId, setLoanId] = useState(selfLoanOptions[0]?.id ?? '')
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function submit() {
    if (!envelopeId) { setError('Elegí el sobre de origen'); return }
    if (mode === 'new' && !description.trim()) { setError('Descripción requerida'); return }
    if (mode === 'existing' && !loanId) { setError('Elegí un autopréstamo'); return }
    setError(null)
    startTransition(async () => {
      const res = mode === 'new'
        ? await payCreditCardChargeWithNewLoan(charge.id, envelopeId, charge.date, charge.amount, charge.concept, charge.vendor, description.trim())
        : await payCreditCardChargeWithExistingLoan(charge.id, envelopeId, charge.date, charge.amount, charge.concept, charge.vendor, loanId)
      if (res.error) { setError(res.error); return }
      onDone()
    })
  }

  const inp = 'w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-200'

  return (
    <div className="space-y-1.5 p-2 bg-white/[0.03] rounded-lg border border-white/[0.08]">
      <div className="flex items-center gap-1 rounded-lg bg-white/[0.04] p-0.5 w-fit">
        <button type="button" onClick={() => setMode('new')}
          className={`px-2 py-0.5 rounded text-[9px] font-black uppercase tracking-wider transition-colors ${mode === 'new' ? 'bg-[#a3e635]/15 text-[#a3e635]' : 'text-zinc-500'}`}>
          Nuevo
        </button>
        {selfLoanOptions.length > 0 && (
          <button type="button" onClick={() => setMode('existing')}
            className={`px-2 py-0.5 rounded text-[9px] font-black uppercase tracking-wider transition-colors ${mode === 'existing' ? 'bg-[#a3e635]/15 text-[#a3e635]' : 'text-zinc-500'}`}>
            Existente
          </button>
        )}
      </div>
      <select value={envelopeId} onChange={e => setEnvelopeId(e.target.value)} className={inp}>
        <option value="">Sobre de origen…</option>
        {leafEnvelopes.map(e => (
          <option key={e.id} value={e.id}>{e.displayName}{e.custodio ? ` (${e.custodio})` : ''}</option>
        ))}
      </select>
      {mode === 'new' ? (
        <input type="text" value={description} onChange={e => setDescription(e.target.value)} placeholder="Descripción del autopréstamo" className={inp} />
      ) : (
        <select value={loanId} onChange={e => setLoanId(e.target.value)} className={inp}>
          <option value="">— autopréstamo —</option>
          {selfLoanOptions.map(l => (
            <option key={l.id} value={l.id}>{l.description} · saldo {fmtCRC(l.balance)}</option>
          ))}
        </select>
      )}
      {error && <p className="text-[9px] text-rose-400">{error}</p>}
      <div className="flex gap-2">
        <button onClick={submit} disabled={isPending}
          className="flex-1 py-1 rounded bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50">
          {isPending ? '...' : 'Pagar con préstamo'}
        </button>
        <button onClick={onCancel} className="px-3 py-1 rounded bg-white/[0.06] text-zinc-400 text-[10px]">
          Cancelar
        </button>
      </div>
    </div>
  )
}

function SobrePayGroup({
  group, leafEnvelopes, categories, aguinaldoOptions, selfLoanOptions, cutoffDay, onChanged,
}: {
  group: PendingGroup
  leafEnvelopes: LeafEnvelope[]
  categories: CategoryOption[]
  aguinaldoOptions: AguinaldoAllocationOption[]
  selfLoanOptions: SelfLoanOption[]
  cutoffDay: number | null
  onChanged: () => void
}) {
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [payEnvelopeId, setPayEnvelopeId] = useState(group.envelopeId ?? '')
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [loanPayId, setLoanPayId] = useState<string | null>(null)
  const [groupFxRate, setGroupFxRate] = useState('')
  const [fxPending, startFxTransition] = useTransition()
  const [fxError, setFxError] = useState<string | null>(null)
  const [smartOpen, setSmartOpen] = useState(false)
  const [smartBudget, setSmartBudget] = useState('')
  const [smartPending, startSmartTransition] = useTransition()
  const [smartError, setSmartError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(true)
  const [batchCategoryCode, setBatchCategoryCode] = useState('')
  const [batchEnvelopeId, setBatchEnvelopeId] = useState('')
  const [batchStatementLabel, setBatchStatementLabel] = useState('')
  const [batchPending, startBatchTransition] = useTransition()
  const [batchError, setBatchError] = useState<string | null>(null)
  const allCheckRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (allCheckRef.current) {
      allCheckRef.current.indeterminate = checked.size > 0 && checked.size < group.charges.length
    }
  }, [checked.size, group.charges.length])

  function remove(c: CardCharge) {
    if (!confirm(`¿Eliminar "${c.vendor ?? c.concept}"?`)) return
    setDeletingId(c.id)
    startTransition(async () => {
      await deleteCreditCardCharge(c.id)
      setDeletingId(null)
      onChanged()
    })
  }

  function toggle(id: string) {
    setChecked(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function toggleAll() {
    setChecked(checked.size === group.charges.length ? new Set() : new Set(group.charges.map(c => c.id)))
  }

  function applyGroupFx() {
    const rate = parseFloat(groupFxRate.replace(/,/g, ''))
    if (!rate || rate <= 0) { setFxError('Tipo de cambio inválido'); return }
    setFxError(null)
    startFxTransition(async () => {
      const res = await updateChargeExchangeRate(group.charges.map(c => c.id), rate)
      if (res.error) { setFxError(res.error); return }
      setFxError(res.updated === 0 ? 'No se actualizó ningún cargo' : null)
      setGroupFxRate('')
      onChanged()
    })
  }

  const fmtAmt = group.currency === 'USD' ? fmtUSD : fmtCRC
  const displayAmt = (c: CardCharge) => group.currency === 'USD' ? (c.amount_usd ?? 0) : c.amount
  const groupTotal = group.charges.reduce((s, c) => s + displayAmt(c), 0)
  const checkedCharges = group.charges.filter(c => checked.has(c.id))

  function payBatch() {
    if (!payEnvelopeId) { setError('Elegí un sobre'); return }
    if (checkedCharges.length === 0) { setError('Seleccioná al menos un cargo'); return }
    setError(null)
    startTransition(async () => {
      const items = checkedCharges.map(c => ({
        id: c.id, envelope_id: payEnvelopeId, date: c.date, amount: c.amount, concept: c.concept, vendor: c.vendor,
      }))
      const res = await payCreditCardChargesBatch(items)
      const failed = res.filter(r => r.error)
      setError(failed.length > 0 ? `${failed.length} de ${items.length} fallaron (saldo insuficiente?)` : null)
      setChecked(new Set())
      onChanged()
    })
  }

  // Assigns the same categoría and/or sobre sugerido to every checked charge
  // at once — only the fields actually picked get applied, so leaving one
  // blank never clears it on the selected charges.
  function applyBatchEdit() {
    if (checkedCharges.length === 0) { setBatchError('Seleccioná al menos un cargo'); return }
    if (!batchCategoryCode && !batchEnvelopeId && !batchStatementLabel) { setBatchError('Elegí categoría, sobre y/o corte'); return }
    setBatchError(null)
    startBatchTransition(async () => {
      const res = await updateChargeClassificationBatch({
        ids: checkedCharges.map(c => c.id),
        category_code: batchCategoryCode || undefined,
        suggested_envelope_id: batchEnvelopeId || undefined,
        statement_label: batchStatementLabel || undefined,
      })
      if (res.error) { setBatchError(res.error); return }
      setBatchCategoryCode(''); setBatchEnvelopeId(''); setBatchStatementLabel('')
      onChanged()
    })
  }

  // Runs over every charge in this group regardless of checkbox state — the
  // whole point is the algorithm decides which ones, not the user.
  const smartBudgetNum = parseFloat(smartBudget.replace(/,/g, '')) || 0
  const smartPlan = smartBudgetNum > 0
    ? computeSmartAllocation(group.charges.map(c => ({ id: c.id, amount: c.amount, aguinaldoLinked: !!c.aguinaldo_allocation_id })), smartBudgetNum)
    : null
  const smartPartialCharge = smartPlan?.partial ? group.charges.find(c => c.id === smartPlan.partial!.id) ?? null : null

  function confirmSmart() {
    if (!payEnvelopeId) { setSmartError('Elegí un sobre de origen'); return }
    if (!smartPlan || (smartPlan.fullyPaidIds.length === 0 && !smartPlan.partial)) { setSmartError('No hay nada que pagar con ese monto'); return }
    setSmartError(null)
    startSmartTransition(async () => {
      const fullItems = smartPlan.fullyPaidIds.map(id => {
        const c = group.charges.find(ch => ch.id === id)!
        return { id: c.id, date: c.date, amount: c.amount, concept: c.concept, vendor: c.vendor }
      })
      const partialItem = smartPlan.partial && smartPartialCharge ? {
        id: smartPartialCharge.id, date: smartPartialCharge.date, concept: smartPartialCharge.concept, vendor: smartPartialCharge.vendor,
        totalAmount: smartPartialCharge.amount, totalAmountUsd: smartPartialCharge.amount_usd, currencyCode: smartPartialCharge.currency_code,
        suggestedEnvelopeId: smartPartialCharge.suggested_envelope_id, payAmount: smartPlan.partial.payAmount,
      } : null
      const res = await payCreditCardChargesSmart(payEnvelopeId, fullItems, partialItem)
      if (res.error) { setSmartError(res.error); return }
      setSmartBudget(''); setSmartOpen(false)
      onChanged()
    })
  }

  return (
    <>
      <tr className="bg-white/[0.03] border-t border-white/[0.06]">
        <td className="px-3 py-1.5 w-7">
          <input ref={allCheckRef} type="checkbox"
            checked={checked.size > 0 && checked.size === group.charges.length}
            onChange={toggleAll} className="accent-[#a3e635] w-3 h-3 cursor-pointer" />
        </td>
        <td colSpan={2} className="px-2 py-1.5">
          <button onClick={() => setExpanded(e => !e)} className="flex items-center gap-1 text-left">
            {expanded ? <ChevronUp size={10} className="text-zinc-500 shrink-0" /> : <ChevronDown size={10} className="text-zinc-500 shrink-0" />}
            <span className="text-[10px] font-bold text-zinc-300">{group.envelopeName ?? '💭 Sin sobre sugerido'}</span>
            <span className="text-[9px] text-zinc-600 ml-1.5">
              {group.currency === 'USD' ? '$ Dólares' : '₡ Colones'} · {group.charges.length} cargo{group.charges.length !== 1 ? 's' : ''}
            </span>
          </button>
        </td>
        <td className="px-3 py-1.5 text-right text-[10px] font-bold text-amber-400 whitespace-nowrap">{fmtAmt(groupTotal)}</td>
      </tr>
      <tr className="border-t border-white/[0.04]">
        <td colSpan={4} className="px-3 py-2">
          <button onClick={() => setSmartOpen(o => !o)} className="text-[9px] text-zinc-500 hover:text-[#a3e635] font-bold">
            {smartOpen ? '▾' : '▸'} 🧠 Pago inteligente (distribuir un monto parcial entre los {group.charges.length} cargos)
          </button>
          {smartOpen && (
            <div className="mt-2 space-y-2 bg-white/[0.03] rounded-lg p-2.5 border border-white/[0.06]">
              <p className="text-[9px] text-zinc-500">
                Metele cuánto ₡ tenés para destinar hoy a este grupo (usa el sobre de origen de abajo) — paga completos los cargos más chicos que entren, y abona el resto parcialmente al siguiente. Ese queda pendiente por el saldo restante para la próxima vez.
              </p>
              <div className="flex items-center gap-2">
                <span className="text-[9px] text-zinc-600">₡</span>
                <input type="number" value={smartBudget} onChange={e => setSmartBudget(e.target.value)} placeholder="95000"
                  className="w-28 bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-300 focus:outline-none focus:border-[#a3e635]/40" />
              </div>
              {smartPlan && (
                <div className="text-[9.5px] text-zinc-400 space-y-0.5">
                  <p>
                    ✅ {smartPlan.fullyPaidIds.length} cargo{smartPlan.fullyPaidIds.length !== 1 ? 's' : ''} completo{smartPlan.fullyPaidIds.length !== 1 ? 's' : ''} ·{' '}
                    {fmtCRC(smartPlan.fullyPaidIds.reduce((s, id) => s + (group.charges.find(c => c.id === id)?.amount ?? 0), 0))}
                  </p>
                  {smartPartialCharge && smartPlan.partial && (
                    <p className="text-amber-400">
                      🟡 {smartPartialCharge.vendor || smartPartialCharge.concept || 'cargo'} queda abonado {fmtCRC(smartPlan.partial.payAmount)} de {fmtCRC(smartPartialCharge.amount)} — pendiente {fmtCRC(smartPlan.partial.remainingAmount)}
                    </p>
                  )}
                  {!smartPlan.partial && smartPlan.unusedBudget > 0.5 && (
                    <p className="text-zinc-500">Sobran {fmtCRC(smartPlan.unusedBudget)} sin usar — ya no quedan más cargos (sin aguinaldo) para abonar en este grupo.</p>
                  )}
                </div>
              )}
              <div className="flex items-center gap-2">
                <select value={payEnvelopeId} onChange={e => setPayEnvelopeId(e.target.value)}
                  className="bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-300 focus:outline-none focus:border-[#a3e635]/40">
                  <option value="">Sobre de origen…</option>
                  {leafEnvelopes.map(e => (
                    <option key={e.id} value={e.id}>{e.displayName}{e.custodio ? ` (${e.custodio})` : ''}</option>
                  ))}
                </select>
                <button onClick={confirmSmart} disabled={smartPending || !smartPlan || (smartPlan.fullyPaidIds.length === 0 && !smartPlan.partial)}
                  className="px-3 py-1 rounded bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50">
                  {smartPending ? '...' : 'Confirmar'}
                </button>
                {smartError && <span className="text-[9px] text-rose-400">{smartError}</span>}
              </div>
            </div>
          )}
        </td>
      </tr>
      {!expanded ? null : (
      <>
      {group.currency === 'USD' && (
        <tr className="bg-white/[0.015]">
          <td colSpan={4} className="px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[9px] text-zinc-600">Tipo de cambio para los {group.charges.length} cargos:</span>
              <input type="number" step="any" value={groupFxRate} onChange={e => setGroupFxRate(e.target.value)}
                placeholder="530" className="w-20 bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-300 focus:outline-none focus:border-[#a3e635]/40" />
              <button onClick={applyGroupFx} disabled={fxPending || !groupFxRate}
                className="px-2.5 py-1 rounded bg-[#a3e635]/15 text-[#a3e635] text-[9px] font-black disabled:opacity-50 transition-colors">
                {fxPending ? '...' : 'Aplicar a todo el grupo'}
              </button>
              {fxError && <span className="text-[9px] text-rose-400">{fxError}</span>}
            </div>
          </td>
        </tr>
      )}
      {group.charges.map(c => (
        <Fragment key={c.id}>
          <tr className={`border-t border-white/[0.03] transition-opacity ${checked.has(c.id) ? '' : 'opacity-50'}`}>
            <td className="px-3 py-1 w-7">
              <input type="checkbox" checked={checked.has(c.id)} onChange={() => toggle(c.id)} className="accent-[#a3e635] w-3 h-3 cursor-pointer" />
            </td>
            <td className="px-2 py-1 text-[9px] text-zinc-500 whitespace-nowrap">{c.date}</td>
            <td className="px-2 py-1 text-[10px] text-zinc-300">
              <span className="truncate block max-w-[180px]">{c.vendor || c.concept || '—'}</span>
              <span className="text-[8px] text-zinc-600">
                {c.category_code ?? 'sin categoría'}{c.aguinaldo_label && <span className="text-[#a3e635]/70"> · 🎁 {c.aguinaldo_label}</span>}
              </span>
            </td>
            <td className="px-3 py-1 text-right tabular-nums text-[10px] text-zinc-200 whitespace-nowrap">
              {fmtAmt(displayAmt(c))}
              <div className="flex items-center justify-end gap-1.5 mt-0.5">
                <button onClick={() => setEditingId(id => id === c.id ? null : c.id)} title="Editar clasificación"
                  className="text-[8px] text-zinc-600 hover:text-zinc-300">
                  ✏️
                </button>
                <button onClick={() => setLoanPayId(id => id === c.id ? null : c.id)} title="Pagar con autopréstamo"
                  className="text-[8px] text-zinc-600 hover:text-zinc-300">
                  🏦
                </button>
                <button onClick={() => remove(c)} disabled={isPending && deletingId === c.id} title="Eliminar cargo"
                  className="text-[8px] text-zinc-600 hover:text-rose-400 disabled:opacity-50">
                  <Trash2 size={10} />
                </button>
              </div>
            </td>
          </tr>
          {editingId === c.id && (
            <tr className="border-t border-white/[0.03]">
              <td colSpan={4} className="px-3 py-2">
                <ChargeClassificationEditor
                  charge={c} categories={categories} aguinaldoOptions={aguinaldoOptions} leafEnvelopes={leafEnvelopes} cutoffDay={cutoffDay}
                  onSaved={() => { setEditingId(null); onChanged() }}
                  onCancel={() => setEditingId(null)}
                />
              </td>
            </tr>
          )}
          {loanPayId === c.id && (
            <tr className="border-t border-white/[0.03]">
              <td colSpan={4} className="px-3 py-2">
                <LoanPayForm
                  charge={c} leafEnvelopes={leafEnvelopes} selfLoanOptions={selfLoanOptions} defaultEnvelopeId={payEnvelopeId}
                  onDone={() => { setLoanPayId(null); onChanged() }}
                  onCancel={() => setLoanPayId(null)}
                />
              </td>
            </tr>
          )}
        </Fragment>
      ))}
      {checked.size > 0 && (
        <tr className="border-t border-white/[0.04] bg-white/[0.015]">
          <td colSpan={4} className="px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[9px] text-zinc-600">✏️ Editar {checked.size} seleccionado{checked.size !== 1 ? 's' : ''}:</span>
              <select value={batchCategoryCode} onChange={e => setBatchCategoryCode(e.target.value)}
                className="bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-300 focus:outline-none focus:border-[#a3e635]/40">
                <option value="">Categoría…</option>
                {categories.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
              <select value={batchEnvelopeId} onChange={e => setBatchEnvelopeId(e.target.value)}
                className="bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-300 focus:outline-none focus:border-[#a3e635]/40">
                <option value="">💭 Sobre sugerido…</option>
                {leafEnvelopes.map(e => (
                  <option key={e.id} value={e.id}>{e.displayName}{e.custodio ? ` (${e.custodio})` : ''}</option>
                ))}
              </select>
              <input value={batchStatementLabel} onChange={e => setBatchStatementLabel(e.target.value)} placeholder="Corte…"
                className="w-28 bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-300 focus:outline-none focus:border-[#a3e635]/40" />
              {cutoffDay != null && (
                <button type="button"
                  onClick={() => {
                    const earliest = checkedCharges.map(c => c.date).sort()[0]
                    if (earliest) setBatchStatementLabel(computeStatementLabel(earliest, cutoffDay))
                  }}
                  title={`Sugerir según fecha y corte del día ${cutoffDay}`}
                  className="px-2 py-1 rounded bg-white/[0.06] text-zinc-400 text-[9px] font-bold hover:text-[#a3e635] whitespace-nowrap">
                  Sugerir
                </button>
              )}
              <button onClick={applyBatchEdit} disabled={batchPending || (!batchCategoryCode && !batchEnvelopeId && !batchStatementLabel)}
                className="px-3 py-1 rounded bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50 transition-colors">
                {batchPending ? '...' : 'Aplicar'}
              </button>
              {batchError && <span className="text-[9px] text-rose-400">{batchError}</span>}
            </div>
          </td>
        </tr>
      )}
      <tr className="border-t border-white/[0.04] bg-white/[0.01]">
        <td colSpan={4} className="px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <select value={payEnvelopeId} onChange={e => setPayEnvelopeId(e.target.value)}
              className="bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-300 focus:outline-none focus:border-[#a3e635]/40">
              <option value="">Sobre de origen…</option>
              {leafEnvelopes.map(e => (
                <option key={e.id} value={e.id}>{e.displayName}{e.custodio ? ` (${e.custodio})` : ''}</option>
              ))}
            </select>
            <button onClick={payBatch} disabled={isPending || checked.size === 0}
              className="px-3 py-1 rounded bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50 transition-colors">
              {isPending ? '...' : `Pagar (${checked.size})`}
            </button>
            {error && <span className="text-[9px] text-rose-400">{error}</span>}
          </div>
        </td>
      </tr>
      </>
      )}
    </>
  )
}

// Two grouping levels: statement_label (the corte a charge belongs to —
// null is everything not run through the statement-review flow, which in
// practice is always the older/already-cut corte, since a charge only gets
// labeled with the NEXT corte's name once it's past the previous cutoff)
// comes first, then sobre+moneda within it. Without the outer level, the
// same sobre fragmented into one flat group per corte it had charges in —
// e.g. "Liquido BAC" showing up twice, unrelated to each other.
// A charge with no explicit statement_label falls back to a date+cutoffDay
// suggestion (when the card has one configured) instead of a single catch-all
// "sin corte" bucket — so e.g. a BCT card cutting on the 10th still splits
// its unlabeled December and January charges into their own groups.
type StatementBucket = { label: string | null; suggested: boolean; charges: CardCharge[] }

function bucketByStatement(charges: CardCharge[], cutoffDay: number | null): StatementBucket[] {
  const byKey = new Map<string, StatementBucket>()
  for (const c of charges) {
    let label = c.statement_label ?? null
    let suggested = false
    if (!label && cutoffDay != null) {
      label = computeStatementLabel(c.date, cutoffDay)
      suggested = true
    }
    const key = label ?? '__sin_corte__'
    let b = byKey.get(key)
    if (!b) { b = { label, suggested, charges: [] }; byKey.set(key, b) }
    b.charges.push(c)
  }
  return [...byKey.values()].sort((a, b) => {
    if (a.label === b.label) return 0
    if (a.label === null) return -1
    if (b.label === null) return 1
    return a.label.localeCompare(b.label)
  })
}

// Two grouping levels: statement_label (the corte a charge belongs to) comes
// first, then sobre+moneda within it. Without the outer level, the same
// sobre fragmented into one flat group per corte it had charges in — e.g.
// "Liquido BAC" showing up twice, unrelated to each other.
function PendingChargesTable({
  pending, leafEnvelopes, categories, aguinaldoOptions, selfLoanOptions, cutoffDay, onChanged,
}: {
  pending: CardCharge[]
  leafEnvelopes: LeafEnvelope[]
  categories: CategoryOption[]
  aguinaldoOptions: AguinaldoAllocationOption[]
  selfLoanOptions: SelfLoanOption[]
  cutoffDay: number | null
  onChanged: () => void
}) {
  const buckets = bucketByStatement(pending, cutoffDay)

  return (
    <div className="space-y-3">
      {buckets.map(bucket => {
        const groups: PendingGroup[] = []
        const byKey = new Map<string, PendingGroup>()
        for (const c of bucket.charges) {
          const currency: 'CRC' | 'USD' = c.currency_code === 'USD' ? 'USD' : 'CRC'
          const key = `${c.suggested_envelope_id ?? 'none'}_${currency}`
          let g = byKey.get(key)
          if (!g) {
            g = { key, envelopeId: c.suggested_envelope_id, envelopeName: c.suggested_envelope_name, statementLabel: bucket.label, currency, charges: [] }
            byKey.set(key, g)
            groups.push(g)
          }
          g.charges.push(c)
        }
        groups.sort((a, b) => (a.envelopeName ?? '￿').localeCompare(b.envelopeName ?? '￿') || a.currency.localeCompare(b.currency))

        return (
          <div key={bucket.label ?? '__sin_corte__'} className="rounded-xl border border-white/[0.06] overflow-x-auto">
            <div className="px-3 py-1.5 bg-white/[0.05] border-b border-white/[0.06] flex items-center gap-2">
              <span className="text-[10px] font-black text-zinc-200 uppercase tracking-wide">{bucket.label ?? 'Sin corte asignado'}</span>
              {bucket.suggested && <span className="text-[8px] text-zinc-600 normal-case font-normal">(sugerido por fecha)</span>}
              <span className="text-[9px] text-zinc-600">{bucket.charges.length} cargo{bucket.charges.length !== 1 ? 's' : ''}</span>
            </div>
            <table className="w-full">
              <tbody>
                {groups.map(g => (
                  <SobrePayGroup key={g.key} group={g} leafEnvelopes={leafEnvelopes} categories={categories} aguinaldoOptions={aguinaldoOptions} selfLoanOptions={selfLoanOptions} cutoffDay={cutoffDay} onChanged={onChanged} />
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </div>
  )
}

type PaidGroup = {
  key: string
  envelopeName: string | null
  currency: 'CRC' | 'USD'
  charges: CardCharge[]
}

// Mirrors SobrePayGroup's grouped/tabular layout — same "many items, one
// sobre+moneda bucket" shape, just read-only (already paid) with a per-row
// "deshacer" instead of a batch pay action.
function SobrePaidGroup({
  group, leafEnvelopes, categories, aguinaldoOptions, cutoffDay, onChanged,
}: {
  group: PaidGroup
  leafEnvelopes: LeafEnvelope[]
  categories: CategoryOption[]
  aguinaldoOptions: AguinaldoAllocationOption[]
  cutoffDay: number | null
  onChanged: () => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [undoingId, setUndoingId] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const [groupFxRate, setGroupFxRate] = useState('')
  const [fxPending, startFxTransition] = useTransition()
  const [fxError, setFxError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(true)

  const fmtAmt = group.currency === 'USD' ? fmtUSD : fmtCRC
  const displayAmt = (c: CardCharge) => group.currency === 'USD' ? (c.amount_usd ?? 0) : c.amount
  const groupTotal = group.charges.reduce((s, c) => s + displayAmt(c), 0)

  function undo(c: CardCharge) {
    setUndoingId(c.id)
    startTransition(async () => {
      await updateTransactionEnvelopeLink(c.id, null, c.date, c.amount, c.concept, c.vendor)
      setUndoingId(null)
      onChanged()
    })
  }

  function applyGroupFx() {
    const rate = parseFloat(groupFxRate.replace(/,/g, ''))
    if (!rate || rate <= 0) { setFxError('Tipo de cambio inválido'); return }
    setFxError(null)
    startFxTransition(async () => {
      const res = await updateChargeExchangeRate(group.charges.map(c => c.id), rate)
      if (res.error) { setFxError(res.error); return }
      setFxError(res.updated === 0 ? 'No se actualizó ningún cargo' : null)
      setGroupFxRate('')
      onChanged()
    })
  }

  return (
    <>
      <tr className="bg-white/[0.03] border-t border-white/[0.06]">
        <td colSpan={3} className="px-3 py-1.5">
          <button onClick={() => setExpanded(e => !e)} className="flex items-center gap-1 text-left">
            {expanded ? <ChevronUp size={10} className="text-zinc-500 shrink-0" /> : <ChevronDown size={10} className="text-zinc-500 shrink-0" />}
            <span className="text-[10px] font-bold text-zinc-300">{group.envelopeName ?? '—'}</span>
            <span className="text-[9px] text-zinc-600 ml-1.5">
              {group.currency === 'USD' ? '$ Dólares' : '₡ Colones'} · {group.charges.length} cargo{group.charges.length !== 1 ? 's' : ''}
            </span>
          </button>
        </td>
        <td className="px-3 py-1.5 text-right text-[10px] font-bold text-[#a3e635] whitespace-nowrap">{fmtAmt(groupTotal)}</td>
      </tr>
      {!expanded ? null : (
      <>
      {group.currency === 'USD' && (
        <tr className="bg-white/[0.015]">
          <td colSpan={4} className="px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[9px] text-zinc-600">Tipo de cambio para los {group.charges.length} cargos:</span>
              <input type="number" step="any" value={groupFxRate} onChange={e => setGroupFxRate(e.target.value)}
                placeholder="530" className="w-20 bg-white/[0.06] border border-white/[0.08] rounded px-2 py-1 text-[10px] text-zinc-300 focus:outline-none focus:border-[#a3e635]/40" />
              <button onClick={applyGroupFx} disabled={fxPending || !groupFxRate}
                className="px-2.5 py-1 rounded bg-[#a3e635]/15 text-[#a3e635] text-[9px] font-black disabled:opacity-50 transition-colors">
                {fxPending ? '...' : 'Aplicar a todo el grupo'}
              </button>
              {fxError && <span className="text-[9px] text-rose-400">{fxError}</span>}
            </div>
          </td>
        </tr>
      )}
      {group.charges.map(c => (
        <Fragment key={c.id}>
          <tr className="border-t border-white/[0.03]">
            <td className="px-2 py-1 text-[9px] text-zinc-500 whitespace-nowrap">{c.date}</td>
            <td colSpan={2} className="px-2 py-1 text-[10px] text-zinc-300">
              <span className="truncate block max-w-[200px]">{c.vendor || c.concept || '—'}</span>
              <span className="text-[8px] text-zinc-600">
                {c.category_code ?? 'sin categoría'}{c.aguinaldo_label && <span className="text-[#a3e635]/70"> · 🎁 {c.aguinaldo_label}</span>}
              </span>
            </td>
            <td className="px-3 py-1 text-right tabular-nums text-[10px] text-zinc-200 whitespace-nowrap">
              {fmtAmt(displayAmt(c))}
              <div className="flex items-center justify-end gap-1.5 mt-0.5">
                <button onClick={() => setEditingId(id => id === c.id ? null : c.id)} title="Editar clasificación"
                  className="text-[8px] text-zinc-600 hover:text-zinc-300">
                  ✏️
                </button>
                <button onClick={() => undo(c)} disabled={isPending && undoingId === c.id} title="Deshacer pago"
                  className="text-[8px] text-zinc-600 hover:text-amber-400 disabled:opacity-50">
                  {isPending && undoingId === c.id ? '...' : '↩'}
                </button>
              </div>
            </td>
          </tr>
          {editingId === c.id && (
            <tr className="border-t border-white/[0.03]">
              <td colSpan={4} className="px-3 py-2">
                <ChargeClassificationEditor
                  charge={c} categories={categories} aguinaldoOptions={aguinaldoOptions} leafEnvelopes={leafEnvelopes} cutoffDay={cutoffDay}
                  onSaved={() => { setEditingId(null); onChanged() }}
                  onCancel={() => setEditingId(null)}
                />
              </td>
            </tr>
          )}
        </Fragment>
      ))}
      </>
      )}
    </>
  )
}

function PaidChargesTable({
  paid, leafEnvelopes, categories, aguinaldoOptions, cutoffDay, onChanged,
}: {
  paid: CardCharge[]
  leafEnvelopes: LeafEnvelope[]
  categories: CategoryOption[]
  aguinaldoOptions: AguinaldoAllocationOption[]
  cutoffDay: number | null
  onChanged: () => void
}) {
  const buckets = bucketByStatement(paid, cutoffDay)

  return (
    <div className="space-y-3">
      {buckets.map(bucket => {
        const groups: PaidGroup[] = []
        const byKey = new Map<string, PaidGroup>()
        for (const c of bucket.charges) {
          const currency: 'CRC' | 'USD' = c.currency_code === 'USD' ? 'USD' : 'CRC'
          const key = `${c.paid_envelope_id ?? 'none'}_${currency}`
          let g = byKey.get(key)
          if (!g) {
            g = { key, envelopeName: c.paid_envelope_name, currency, charges: [] }
            byKey.set(key, g)
            groups.push(g)
          }
          g.charges.push(c)
        }
        for (const g of groups) g.charges.sort((a, b) => b.date.localeCompare(a.date))
        groups.sort((a, b) => (a.envelopeName ?? '￿').localeCompare(b.envelopeName ?? '￿') || a.currency.localeCompare(b.currency))

        return (
          <div key={bucket.label ?? '__sin_corte__'} className="rounded-xl border border-white/[0.06] overflow-x-auto">
            <div className="px-3 py-1.5 bg-white/[0.05] border-b border-white/[0.06] flex items-center gap-2">
              <span className="text-[10px] font-black text-zinc-200 uppercase tracking-wide">{bucket.label ?? 'Sin corte asignado'}</span>
              {bucket.suggested && <span className="text-[8px] text-zinc-600 normal-case font-normal">(sugerido por fecha)</span>}
              <span className="text-[9px] text-zinc-600">{bucket.charges.length} cargo{bucket.charges.length !== 1 ? 's' : ''}</span>
            </div>
            <table className="w-full">
              <tbody>
                {groups.map(g => (
                  <SobrePaidGroup key={g.key} group={g} leafEnvelopes={leafEnvelopes} categories={categories} aguinaldoOptions={aguinaldoOptions} cutoffDay={cutoffDay} onChanged={onChanged} />
                ))}
              </tbody>
            </table>
          </div>
        )
      })}
    </div>
  )
}

// Lets each card set which day of the month its corte closes on, so pending/
// paid charges can be bucketed by corte even before anyone's hand-labeled
// them (computeStatementLabel). Saves on blur — one field, no separate button.
function CutoffDayEditor({ accountId, value }: { accountId: string; value: number | null }) {
  const router = useRouter()
  const [day, setDay] = useState(value != null ? String(value) : '')
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function save() {
    const parsed = day === '' ? null : parseInt(day, 10)
    if (day !== '' && (!parsed || parsed < 1 || parsed > 28)) { setError('1-28'); return }
    if (parsed === (value ?? null)) return
    setError(null)
    startTransition(async () => {
      const res = await updateCardStatementCutoffDay(accountId, parsed)
      if (res.error) { setError(res.error); return }
      router.refresh()
    })
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="text-[9px] text-zinc-600">Corte día del mes:</span>
      <input type="number" min={1} max={28} value={day} onChange={e => setDay(e.target.value)} onBlur={save}
        placeholder="—"
        className="w-10 bg-white/[0.06] border border-white/[0.08] rounded px-1.5 py-0.5 text-[10px] text-zinc-300 text-center focus:outline-none focus:border-[#a3e635]/40" />
      {isPending && <span className="text-[8px] text-zinc-600">...</span>}
      {error && <span className="text-[8px] text-rose-400">{error}</span>}
    </span>
  )
}

function CardSection({ card, leafEnvelopes, categories, aguinaldoOptions, selfLoanOptions }: { card: CardOverview; leafEnvelopes: LeafEnvelope[]; categories: CategoryOption[]; aguinaldoOptions: AguinaldoAllocationOption[]; selfLoanOptions: SelfLoanOption[] }) {
  const router = useRouter()
  const pending = card.charges.filter(c => c.status === 'pending')
  const paid = card.charges.filter(c => c.status === 'paid')

  return (
    <Section
      title={card.name}
      subtitle={`${card.custodio ?? ''}${card.last4 ? ` · ****${card.last4}` : ''}`}
      sectionId={`tarjetas.card-${card.id}`}
      headerRight={
        <div className="text-right">
          <p className="text-[9px] font-bold text-amber-400/80 uppercase tracking-wider">Pendiente</p>
          <p className="text-sm font-black text-amber-400 tabular-nums">
            {card.pendingCRC > 0 && fmtCRC(card.pendingCRC)}
            {card.pendingCRC > 0 && card.pendingUSD > 0 && ' + '}
            {card.pendingUSD > 0 && fmtUSD(card.pendingUSD)}
            {card.pendingCRC === 0 && card.pendingUSD === 0 && '—'}
          </p>
        </div>
      }
      bodyClassName="space-y-3"
    >
      <CutoffDayEditor accountId={card.id} value={card.statementCutoffDay} />
      <AddChargeForm accountId={card.id} categories={categories} aguinaldoOptions={aguinaldoOptions} leafEnvelopes={leafEnvelopes} onAdded={router.refresh} />
      <ImportStatementPanel accountId={card.id} categories={categories} aguinaldoOptions={aguinaldoOptions} leafEnvelopes={leafEnvelopes} onImported={router.refresh} />

      {pending.length > 0 && (
        <Section title={`Pendientes de pagar (${pending.length})`} sectionId={`tarjetas.card-${card.id}-pending`}>
          <PendingChargesTable pending={pending} leafEnvelopes={leafEnvelopes} categories={categories} aguinaldoOptions={aguinaldoOptions} selfLoanOptions={selfLoanOptions} cutoffDay={card.statementCutoffDay} onChanged={router.refresh} />
        </Section>
      )}

      {paid.length > 0 && (
        // Pagados starts collapsed since it only grows over time and rarely
        // needs a second look — same behavior as before the Section migration.
        <Section title={`Ya pagados (${paid.length})`} sectionId={`tarjetas.card-${card.id}-paid`} defaultOpen={false}>
          <PaidChargesTable paid={paid} leafEnvelopes={leafEnvelopes} categories={categories} aguinaldoOptions={aguinaldoOptions} cutoffDay={card.statementCutoffDay} onChanged={router.refresh} />
        </Section>
      )}

      {card.charges.length === 0 && (
        <p className="text-[10px] text-zinc-600 text-center py-2">Sin cargos registrados todavía.</p>
      )}
    </Section>
  )
}

export function TarjetasView({ cards, leafEnvelopes, categories, aguinaldoOptions, selfLoanOptions }: { cards: CardOverview[]; leafEnvelopes: LeafEnvelope[]; categories: CategoryOption[]; aguinaldoOptions: AguinaldoAllocationOption[]; selfLoanOptions: SelfLoanOption[] }) {
  return (
    <div className="p-4 md:p-8 max-w-3xl mx-auto space-y-5">
      <div>
        <p className="text-[9px] font-black text-[#a3e635]/60 tracking-[0.22em] uppercase mb-1">Fire Oracle</p>
        <p className="text-3xl font-black text-white tracking-tight leading-none">Tarjetas de Crédito</p>
        <p className="text-[10px] text-zinc-600 mt-1">
          Cada cargo queda pendiente hasta que elegís de qué sobre sale — ahí se registra el retiro en el ledger.
        </p>
      </div>

      {cards.length === 0 && (
        <p className="text-[11px] text-zinc-500 text-center py-8">
          No tenés ninguna tarjeta de crédito registrada. Agregá una cuenta tipo &ldquo;Tarjeta de crédito&rdquo; desde /liquidez.
        </p>
      )}

      {cards.map(card => (
        <CardSection key={card.id} card={card} leafEnvelopes={leafEnvelopes} categories={categories} aguinaldoOptions={aguinaldoOptions} selfLoanOptions={selfLoanOptions} />
      ))}
    </div>
  )
}
