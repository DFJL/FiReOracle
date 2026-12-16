'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  confirmInboxItem, discardInboxItem, insertManualInboxItem, restoreInboxItem,
  confirmInboxItemAsTransfer, assignStatementAccount, reprocessStatementEmail,
  reExtractInboxItem, batchConfirmHighConfidence, batchDiscardByAge, suggestCategory,
} from '@/app/actions/inbox'
import type { InboxItem, ExtractedFields } from '@/app/actions/inbox'
import { processStatementPaste, confirmStatementRows, discardStatementDraft, type ReviewRow } from '@/app/actions/investmentStatements'
import Link from 'next/link'
import { isCreditCardEmail, extractSenderDomain } from '@/lib/inbox-utils'
import { Section } from '@/components/ui/Section'
import {
  CheckCircle, XCircle, Mail, Clock, ChevronDown, ChevronUp, Inbox,
  ClipboardPaste, Loader2, RefreshCw, Plus, Trash2,
  Sparkles, RotateCcw, ArrowRight, Upload, FileText, X,
} from 'lucide-react'

type Category = {
  code: string
  name: string
  category_type: string
  group_gasto: string | null
  is_passive_income: boolean
}

// Same labeling TransactionEntryFAB uses — shows custodio/parent context so
// two envelopes with the same name at different nesting levels (e.g. two
// "Mariam" sobres) stay distinguishable once every level is listed, not just leaves.
function envelopeLabel(env: Envelope, all: Envelope[]) {
  const custodio = env.custodio ?? ''
  if (!env.parent_envelope_id) return custodio ? `${custodio} › ${env.name}` : env.name
  const parent = all.find(e => e.id === env.parent_envelope_id)
  if (!parent) return custodio ? `${custodio} › ${env.name}` : env.name
  return custodio ? `${custodio} › ${parent.name} › ${env.name}` : `${parent.name} › ${env.name}`
}

type ConnectedAccount = {
  id: string
  email: string
  provider: string
  connected_at: string | null
  last_synced_at: string | null
}

type Envelope = {
  id: string
  name: string
  color: string | null
  parent_envelope_id: string | null
  custodio?: string | null
}

type Loan = {
  id: string
  name: string
  lender: string | null
  currency_code: string | null
  current_balance: number | null
}

type CreditCardAccount = { id: string; name: string; custodio: string | null; last4: string | null }

type Props = {
  items: InboxItem[]
  categories: Category[]
  connectedAccounts: ConnectedAccount[]
  envelopes: Envelope[]
  loans: Loan[]
  creditCardAccounts: CreditCardAccount[]
  gmailStatus: string | null
}

const MOVEMENT_LABELS: Record<string, string> = {
  expense:         'Gasto',
  income:          'Ingreso',
  cash_withdrawal: 'Retiro',
}

const CONFIDENCE_COLOR: Record<string, string> = {
  high:   'text-[#a3e635]',
  medium: 'text-amber-400',
  low:    'text-rose-400',
}

function fmtAmt(amount: number, currency: string) {
  const sym = currency === 'USD' ? '$' : '₡'
  return `${sym}${Math.round(amount).toLocaleString('es-CR')}`
}

function relativeTime(iso: string | null): string {
  if (!iso) return ''
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 2) return 'hace un momento'
  if (mins < 60) return `hace ${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `hace ${hrs}h`
  const days = Math.floor(hrs / 24)
  return `hace ${days}d`
}

// ── EnvelopePicker ───────────────────────────────────────────────────────────
// When an account has exactly one matching sobre, there's nothing to choose —
// show it as a settled chip (still correctable via "cambiar") instead of a
// dropdown that makes the user pick from a list of one. Once editing (or the
// match is ambiguous/missing), the dropdown always lists every sobre, with the
// one(s) matching the detected bank marked ★ and sorted first — a wrong or
// absent match must never block picking a different one.
function EnvelopePicker({
  label, custodio, all, recommended, value, onChange, renderLabel = e => e.name,
}: {
  label: string
  custodio: string | null
  all: Envelope[]
  recommended: Envelope[]
  value: string
  onChange: (id: string) => void
  renderLabel?: (e: Envelope) => string
}) {
  const [editing, setEditing] = useState(recommended.length !== 1)
  const sublabel = custodio ? ` (${custodio})` : ''

  if (all.length === 0) {
    return (
      <div>
        <label className="text-[8px] font-black text-zinc-500 uppercase tracking-wider">{label}{sublabel}</label>
        <p className="mt-1 text-[10px] text-amber-400/80">Sin sobres registrados</p>
      </div>
    )
  }

  if (recommended.length === 1 && !editing) {
    return (
      <div>
        <label className="text-[8px] font-black text-zinc-500 uppercase tracking-wider">{label}{sublabel}</label>
        <div className="mt-1 flex items-center justify-between gap-2 bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5">
          <span className="text-[11px] text-white truncate">{renderLabel(recommended[0])}</span>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="text-[9px] text-zinc-500 hover:text-zinc-300 underline underline-offset-2 shrink-0"
          >
            cambiar
          </button>
        </div>
      </div>
    )
  }

  const recommendedIds = new Set(recommended.map(e => e.id))
  const rest = all.filter(e => !recommendedIds.has(e.id))

  return (
    <div>
      <label className="text-[8px] font-black text-zinc-500 uppercase tracking-wider">{label}{sublabel}</label>
      {recommended.length === 0 && custodio && (
        <p className="text-[9px] text-amber-400/70 mt-0.5">Sin sobre en {custodio} — elegí uno abajo</p>
      )}
      <select value={value} onChange={e => onChange(e.target.value)}
        className="mt-1 w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white focus:outline-none focus:border-sky-400/40">
        <option value="">— elegir —</option>
        {recommended.map(e => <option key={e.id} value={e.id}>★ {renderLabel(e)}</option>)}
        {rest.map(e => <option key={e.id} value={e.id}>{renderLabel(e)}</option>)}
      </select>
    </div>
  )
}

// ── TransferSuggestion ───────────────────────────────────────────────────────
// Shown when both account_ref and counterparty_ref matched a registered
// account — likely money moving between the user's own accounts, not real
// income/expense. Registers it as a sobre-to-sobre transfer (same mechanism
// /liquidez uses) instead of a transactions row, and marks the inbox item
// confirmed. Sobre pickers auto-settle on the only envelope an account has —
// the user corrects or disambiguates only when there's actually a choice.
function TransferSuggestion({
  item, envelopes,
}: {
  item: InboxItem
  envelopes: Envelope[]
}) {
  const ext = item.extracted
  const isTransfer = !!ext?.is_internal_transfer && !!ext.matched_account && !!ext.matched_counterparty
  // account_ref is the origin when outgoing, the destination when incoming.
  const outgoing = ext?.movement_type !== 'income'
  const fromAccount = isTransfer ? (outgoing ? ext!.matched_account! : ext!.matched_counterparty!) : null
  const toAccount   = isTransfer ? (outgoing ? ext!.matched_counterparty! : ext!.matched_account!) : null
  const fromOptions = fromAccount ? envelopes.filter(e => e.custodio === fromAccount.custodio) : []
  const toOptions   = toAccount ? envelopes.filter(e => e.custodio === toAccount.custodio) : []

  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [err, setErr] = useState<string | null>(null)
  const [fromEnvelopeId, setFromEnvelopeId] = useState(() => fromOptions.length === 1 ? fromOptions[0].id : '')
  const [toEnvelopeId, setToEnvelopeId]     = useState(() => toOptions.length === 1 ? toOptions[0].id : '')

  if (!ext || !fromAccount || !toAccount) return null

  const { date, amount, concept, currency } = ext
  const senderDomain = extractSenderDomain(item.raw_sender)

  function submit() {
    if (!fromEnvelopeId || !toEnvelopeId) { setErr('Elegí sobre origen y destino'); return }
    setErr(null)
    startTransition(async () => {
      const res = await confirmInboxItemAsTransfer(item.id, {
        fromEnvelopeId, toEnvelopeId, date, amount, notes: concept,
      })
      if (res.error) { setErr(res.error); return }
      router.refresh()
    })
  }

  return (
    <div className="bg-sky-400/5 border border-sky-400/20 rounded-lg px-3 py-2.5 space-y-2.5">
      <p className="text-[10px] text-sky-300/90 leading-relaxed">
        <span className="font-bold">Transferencia interna detectada</span> — no es gasto ni ingreso real;
        registralo como traslado de sobre en vez de confirmarlo abajo.
      </p>

      {/* Visual flow: origin account → amount → destination account */}
      <div className="flex items-center gap-2 bg-white/[0.03] rounded-lg px-2.5 py-2">
        <div className="flex-1 min-w-0">
          <p className="text-[8px] text-zinc-500 uppercase tracking-wider">Origen</p>
          <p className="text-[11px] font-semibold text-white truncate">{fromAccount.name}</p>
          <p className="text-[9px] text-zinc-500 truncate">{fromAccount.custodio ?? 'sin banco'}</p>
        </div>
        <div className="flex flex-col items-center shrink-0 px-1">
          <ArrowRight size={14} className="text-sky-400" />
          <p className="text-[10px] font-bold text-sky-300 whitespace-nowrap">{fmtAmt(amount, currency)}</p>
        </div>
        <div className="flex-1 min-w-0 text-right">
          <p className="text-[8px] text-zinc-500 uppercase tracking-wider">Destino</p>
          <p className="text-[11px] font-semibold text-white truncate">{toAccount.name}</p>
          <p className="text-[9px] text-zinc-500 truncate">{toAccount.custodio ?? 'sin banco'}</p>
        </div>
      </div>
      {senderDomain && (
        <p className="text-[9px] text-zinc-600">correo de {senderDomain} · {new Date(date).toLocaleDateString('es-CR', { day: '2-digit', month: 'short' })}</p>
      )}

      <div className="grid grid-cols-2 gap-2">
        <EnvelopePicker label="Sobre origen" custodio={fromAccount.custodio} all={envelopes} recommended={fromOptions} value={fromEnvelopeId} onChange={setFromEnvelopeId} />
        <EnvelopePicker label="Sobre destino" custodio={toAccount.custodio} all={envelopes} recommended={toOptions} value={toEnvelopeId} onChange={setToEnvelopeId} />
      </div>

      {err && <p className="text-[10px] text-rose-400">{err}</p>}
      <button
        onClick={submit}
        disabled={pending || !fromEnvelopeId || !toEnvelopeId}
        className="px-3 py-1.5 rounded-lg bg-sky-400/15 text-sky-300 text-[11px] font-black hover:bg-sky-400/25 transition-colors disabled:opacity-40"
      >
        {pending ? '...' : 'Registrar traslado'}
      </button>
    </div>
  )
}

// ── PossibleTransferToggle ───────────────────────────────────────────────────
// Only one side of a SINPE between the user's own accounts always has to
// show up here — the other bank may just never send a notification email
// (confirmed case: BNCR sends none). That means account_ref matches one of
// the user's own accounts but counterparty_ref is null, so is_internal_transfer
// never fires even though it might genuinely be one. We can't tell real
// third-party money from the user's own money apart on our own — so instead
// of guessing, this defaults to the normal income/expense flow below and
// offers an explicit opt-in: mark it as a transfer, pick which of your own
// other sobres it moved to/from, and the matched side is pre-filled the same
// way EnvelopePicker settles a single option elsewhere.
function PossibleTransferToggle({
  item, envelopes,
}: {
  item: InboxItem
  envelopes: Envelope[]
}) {
  const ext = item.extracted
  const matched = ext?.matched_account ?? null
  const isExpense = ext?.movement_type === 'expense'
  const matchedOptions = matched ? envelopes.filter(e => e.custodio === matched.custodio) : []

  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [err, setErr] = useState<string | null>(null)
  const [mode, setMode] = useState<'real' | 'transfer'>('real')
  const [matchedEnvelopeId, setMatchedEnvelopeId] = useState(() => matchedOptions.length === 1 ? matchedOptions[0].id : '')
  const [otherEnvelopeId, setOtherEnvelopeId] = useState('')

  if (!ext || !matched || ext.is_internal_transfer) return null
  if (ext.movement_type !== 'income' && ext.movement_type !== 'expense') return null

  const { date, amount, concept, currency } = ext

  function submit() {
    if (!matchedEnvelopeId || !otherEnvelopeId) { setErr('Elegí los dos sobres'); return }
    setErr(null)
    const fromEnvelopeId = isExpense ? matchedEnvelopeId : otherEnvelopeId
    const toEnvelopeId   = isExpense ? otherEnvelopeId   : matchedEnvelopeId
    startTransition(async () => {
      const res = await confirmInboxItemAsTransfer(item.id, { fromEnvelopeId, toEnvelopeId, date, amount, notes: concept })
      if (res.error) { setErr(res.error); return }
      router.refresh()
    })
  }

  return (
    <div className="bg-white/[0.03] border border-white/[0.08] rounded-lg px-3 py-2.5 space-y-2">
      <p className="text-[10px] text-zinc-400 leading-relaxed">
        <span className="font-bold text-zinc-300">{matched.name}</span>{matched.custodio ? ` (${matched.custodio})` : ''}
        {' '}{isExpense ? 'pagó' : 'recibió'} {fmtAmt(amount, currency)} por SINPE — el otro banco no mandó correo,
        así que no podemos confirmar solos si es {isExpense ? 'un pago a un tercero' : 'un ingreso de un tercero'} o si fuiste vos mismo
        moviendo plata entre tus propias cuentas.
      </p>
      <div className="flex gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => setMode('real')}
          className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors ${
            mode === 'real' ? 'bg-[#a3e635]/15 text-[#a3e635]' : 'bg-white/[0.04] text-zinc-500 hover:text-zinc-300'
          }`}
        >
          {isExpense ? 'Pago a un tercero' : 'Ingreso de un tercero'}
        </button>
        <button
          type="button"
          onClick={() => setMode('transfer')}
          className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors ${
            mode === 'transfer' ? 'bg-sky-400/15 text-sky-300' : 'bg-white/[0.04] text-zinc-500 hover:text-zinc-300'
          }`}
        >
          Lo moví yo (traslado entre mis cuentas)
        </button>
      </div>

      {mode === 'transfer' && (
        <div className="space-y-2 pt-1">
          <div className="grid grid-cols-2 gap-2">
            <EnvelopePicker
              label={isExpense ? 'Sobre origen' : 'Sobre destino'}
              custodio={matched.custodio}
              all={envelopes}
              recommended={matchedOptions}
              value={matchedEnvelopeId}
              onChange={setMatchedEnvelopeId}
              renderLabel={e => envelopeLabel(e, envelopes)}
            />
            <div>
              <label className="text-[8px] font-black text-zinc-500 uppercase tracking-wider">
                {isExpense ? 'Sobre destino (tu otra cuenta)' : 'Sobre origen (tu otra cuenta)'}
              </label>
              <select
                value={otherEnvelopeId}
                onChange={e => setOtherEnvelopeId(e.target.value)}
                className="mt-1 w-full bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white focus:outline-none focus:border-sky-400/40"
              >
                <option value="">— elegir —</option>
                {envelopes.map(e => <option key={e.id} value={e.id}>{envelopeLabel(e, envelopes)}</option>)}
              </select>
            </div>
          </div>
          {err && <p className="text-[10px] text-rose-400">{err}</p>}
          <button
            onClick={submit}
            disabled={pending || !matchedEnvelopeId || !otherEnvelopeId}
            className="px-3 py-1.5 rounded-lg bg-sky-400/15 text-sky-300 text-[11px] font-black hover:bg-sky-400/25 transition-colors disabled:opacity-40"
          >
            {pending ? '...' : 'Registrar traslado'}
          </button>
        </div>
      )}
    </div>
  )
}

// ── StatementBanner ──────────────────────────────────────────────────────────

// A statement email never becomes a single transactions row the way the
// rest of this inbox does — it's many line items, and /tarjetas's own
// import panel already handles batch review, drafts, and resume. This
// banner's only job is: route to the right card, or let the user pick one
// when the sender's bank has more than one card registered.
function StatementBanner({ item, creditCardAccounts }: { item: InboxItem; creditCardAccounts: CreditCardAccount[] }) {
  const router = useRouter()
  const ext = item.extracted
  const [accountId, setAccountId] = useState(ext?.matched_account_id ?? '')
  const [isPending, startTransition] = useTransition()
  const [reprocessError, setReprocessError] = useState<string | null>(null)

  function assign() {
    if (!accountId) return
    startTransition(async () => {
      await assignStatementAccount(item.id, accountId)
      router.refresh()
    })
  }

  function reprocess() {
    setReprocessError(null)
    startTransition(async () => {
      const res = await reprocessStatementEmail(item.id)
      if (res.error) setReprocessError(res.error)
      router.refresh()
    })
  }

  function discard() {
    startTransition(async () => {
      await discardInboxItem(item.id)
      router.refresh()
    })
  }

  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.08] p-4 space-y-2">
      <div className="flex items-start gap-3">
        <Mail size={14} className="mt-0.5 shrink-0 text-amber-400" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-semibold text-zinc-200 truncate">{item.raw_subject ?? '(sin asunto)'}</p>
          {item.raw_sender && (
            <p className="text-[10px] text-zinc-500 truncate mt-0.5">De: {item.raw_sender}</p>
          )}
          <p className="text-[10px] text-amber-400/90 mt-0.5">📋 Estado de cuenta detectado</p>
        </div>
      </div>

      {ext?.matched_account_name ? (
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-zinc-400">
              Tarjeta: <span className="font-semibold text-zinc-200">{ext.matched_account_name}</span>
              {!!ext.parsed_rows_count && (
                <span className="text-[#a3e635]"> · {ext.parsed_rows_count} cargos listos para revisar</span>
              )}
            </p>
            {ext.parsed_rows_count ? (
              <Link href="/tarjetas" className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black whitespace-nowrap">
                Revisar en Tarjetas <ArrowRight size={11} />
              </Link>
            ) : (
              <button onClick={reprocess} disabled={isPending}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50 whitespace-nowrap">
                {isPending ? 'Leyendo...' : 'Parsear cargos ahora'}
              </button>
            )}
          </div>
          {reprocessError && <p className="text-[10px] text-rose-400">{reprocessError}</p>}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <select value={accountId} onChange={e => setAccountId(e.target.value)}
            className="bg-white/[0.06] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-zinc-300">
            <option value="">¿De qué tarjeta es?</option>
            {creditCardAccounts.map(a => (
              <option key={a.id} value={a.id}>{a.name}{a.last4 ? ` ****${a.last4}` : ''}</option>
            ))}
          </select>
          <button onClick={assign} disabled={isPending || !accountId}
            className="px-3 py-1.5 rounded-lg bg-[#a3e635]/15 text-[#a3e635] text-[10px] font-black disabled:opacity-50">
            {isPending ? '...' : 'Confirmar'}
          </button>
        </div>
      )}
      <button onClick={discard} disabled={isPending} className="text-[9px] text-zinc-600 hover:text-rose-400">
        No es un estado de cuenta — descartar
      </button>
    </div>
  )
}

// ── ItemCard ─────────────────────────────────────────────────────────────────

function ItemCard({
  item,
  categories,
  envelopes,
  loans,
  creditCardAccounts,
}: {
  item: InboxItem
  categories: Category[]
  envelopes: Envelope[]
  loans: Loan[]
  creditCardAccounts: CreditCardAccount[]
}) {
  if (item.extracted?.is_statement) {
    return <StatementBanner item={item} creditCardAccounts={creditCardAccounts} />
  }
  return <ItemCardBody item={item} categories={categories} envelopes={envelopes} loans={loans} />
}

function ItemCardBody({
  item,
  categories,
  envelopes,
  loans,
}: {
  item: InboxItem
  categories: Category[]
  envelopes: Envelope[]
  loans: Loan[]
}) {
  const router = useRouter()
  const ext = item.extracted
  // The destination/source account is often known (matched_account) even
  // when it's not a full internal transfer — money can only physically sit
  // in an envelope at the same bank, so the sobre choice is effectively
  // already made for the user whenever that bank has exactly one.
  const matchedAccount = ext?.matched_account ?? null
  const matchedEnvelopes = matchedAccount ? envelopes.filter(e => e.custodio === matchedAccount.custodio) : []

  const [pending, startTransition] = useTransition()
  const [expanded, setExpanded] = useState(item.status === 'pending')
  const [err, setErr] = useState<string | null>(null)
  const [dupeForce, setDupeForce] = useState(false)
  const [envelopeId, setEnvelopeId] = useState<string>(() => matchedEnvelopes.length === 1 ? matchedEnvelopes[0].id : '')
  const [loanId, setLoanId] = useState<string>('')
  const [suggesting, setSuggesting] = useState(false)
  const [suggestion, setSuggestion] = useState<string | null>(null)
  const [reExtracting, setReExtracting] = useState(false)
  const [fxRate, setFxRate] = useState('')

  const [fields, setFields] = useState<ExtractedFields>(
    ext ?? {
      amount:        0,
      currency:      'CRC',
      vendor:        '',
      concept:       '',
      date:          new Date().toISOString().slice(0, 10),
      movement_type: 'expense',
      confidence:    'low',
    },
  )

  const isOld = item.email_date
    ? Date.now() - new Date(item.email_date).getTime() > 30 * 86400000
    : false

  const isCreditCard = ext?.is_credit_card ?? isCreditCardEmail(item.raw_subject, item.raw_snippet)

  function handleCategoryChange(code: string) {
    const cat = categories.find(c => c.code === code)
    setSuggestion(null)
    setFields(f => ({
      ...f,
      category_code:     code || undefined,
      expense_group:     cat?.group_gasto && cat.group_gasto !== 'na' ? cat.group_gasto : f.expense_group,
      is_passive_income: cat?.is_passive_income ?? f.is_passive_income,
    }))
  }

  async function handleSuggestCategory() {
    if (!fields.vendor) return
    setSuggesting(true)
    const code = await suggestCategory(fields.vendor)
    setSuggesting(false)
    if (code) {
      setSuggestion(code)
      handleCategoryChange(code)
    } else {
      setSuggestion('')
    }
  }

  async function handleReExtract() {
    setReExtracting(true)
    setErr(null)
    const res = await reExtractInboxItem(item.id)
    setReExtracting(false)
    if (res.error) setErr(res.error)
    else router.refresh()
  }

  function handleConfirm(force = false) {
    setErr(null)
    if (fields.currency === 'USD' && !parseFloat(fxRate)) {
      setErr('Falta el tipo de cambio')
      return
    }
    const isUSD = fields.currency === 'USD'
    const rate = parseFloat(fxRate) || 0
    const amountCRC = isUSD ? fields.amount * rate : fields.amount
    startTransition(async () => {
      const res = await confirmInboxItem(item.id, {
        date:              fields.date,
        vendor:            fields.vendor,
        concept:           fields.concept,
        amount:            amountCRC,
        currency_code:     fields.currency,
        amount_usd:        isUSD ? fields.amount : undefined,
        exchange_rate_used: isUSD ? rate : undefined,
        movement_type:     fields.movement_type,
        category_code:     fields.category_code,
        expense_group:     fields.expense_group,
        is_passive_income: fields.is_passive_income,
        envelope_id:       envelopeId || undefined,
        loan_id:           loanId || undefined,
      }, { force })
      if (res.error) {
        if (res.error.startsWith('Posible duplicado')) setDupeForce(true)
        setErr(res.error)
      }
    })
  }

  function handleDiscard() {
    setErr(null)
    startTransition(async () => {
      const res = await discardInboxItem(item.id)
      if (res.error) setErr(res.error)
    })
  }

  function handleRestore() {
    setErr(null)
    startTransition(async () => {
      const res = await restoreInboxItem(item.id)
      if (res.error) setErr(res.error)
      else router.refresh()
    })
  }

  const isProcessed = item.status !== 'pending'
  const relevantCats = categories.filter(c =>
    c.category_type === (fields.movement_type === 'income' ? 'income' : 'expense')
  )

  return (
    <div className={`bg-white/[0.03] rounded-xl border transition-colors ${
      isProcessed ? 'border-white/[0.04] opacity-60' : 'border-white/[0.08]'
    }`}>
      {/* Header row */}
      <button
        className="w-full flex items-start gap-3 p-4 text-left"
        onClick={() => setExpanded(e => !e)}
      >
        <Mail size={14} className="mt-0.5 shrink-0 text-zinc-500" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-xs font-semibold text-zinc-200 truncate">
              {item.raw_subject ?? '(sin asunto)'}
            </p>
            {isCreditCard && (
              <span
                title="Tarjeta de crédito — el efectivo saldrá cuando canceles el estado de cuenta"
                className="text-[9px] font-bold text-amber-400 bg-amber-400/10 border border-amber-400/20 px-1.5 py-0.5 rounded-full"
              >
                TC
              </span>
            )}
            {item.status === 'confirmed' && (
              <span className="text-[9px] font-bold text-[#a3e635] bg-[#a3e635]/10 px-1.5 py-0.5 rounded-full">✓ confirmado</span>
            )}
            {item.transfer_registered && (
              <span className="text-[9px] font-bold text-sky-300 bg-sky-400/10 px-1.5 py-0.5 rounded-full">✓ traslado registrado</span>
            )}
            {item.status === 'discarded' && item.duplicate_of_tx_id && (
              <span
                title={item.duplicate_of_tx ? `Ya existe: ${item.duplicate_of_tx.vendor ?? '?'} · ₡${Math.round(item.duplicate_of_tx.amount).toLocaleString('es-CR')} del ${item.duplicate_of_tx.date}` : undefined}
                className="text-[9px] font-bold text-amber-400/80 bg-amber-400/10 px-1.5 py-0.5 rounded-full"
              >
                duplicado — ya estaba registrado
              </span>
            )}
            {item.status === 'discarded' && !item.duplicate_of_tx_id && (
              <span className="text-[9px] font-bold text-zinc-500 bg-white/[0.04] px-1.5 py-0.5 rounded-full">descartado</span>
            )}
            {isOld && item.status === 'pending' && (
              <span className="text-[9px] font-bold text-amber-500 bg-amber-500/10 px-1.5 py-0.5 rounded-full">Antiguo +30d</span>
            )}
          </div>
          {ext && item.status === 'pending' && (
            <p className="text-[10px] text-zinc-500 mt-0.5">
              {fmtAmt(ext.amount, ext.currency)} · {ext.vendor}
              {' '}·{' '}
              <span className={`font-semibold ${CONFIDENCE_COLOR[ext.confidence] ?? 'text-zinc-400'}`}>
                {ext.confidence}
              </span>
            </p>
          )}
          {item.email_date && (
            <p className="text-[9px] text-zinc-600 mt-0.5 flex items-center gap-1">
              <Clock size={9} />
              {new Date(item.email_date).toLocaleDateString('es-CR', { day: '2-digit', month: 'short', year: 'numeric' })}
            </p>
          )}
        </div>
        {expanded ? <ChevronUp size={14} className="text-zinc-600 shrink-0" /> : <ChevronDown size={14} className="text-zinc-600 shrink-0" />}
      </button>

      {expanded && (
        <div className="border-t border-white/[0.06] p-4 space-y-4">
          {/* Email snippet */}
          {item.raw_snippet && (
            <p className="text-[10px] text-zinc-600 italic bg-white/[0.02] rounded-lg p-2">
              {item.raw_snippet}
            </p>
          )}

          {/* Matched-account context — which real account this notification
              refers to, and which bank sent it. Internal transfers get the
              fuller flow view below instead. A credit-card charge is also
              skipped here — it's essentially never the user moving money
              between their own accounts, so PossibleTransferToggle would
              just be noise; a plain line is enough. Anything else where only
              one side of a possible SINPE is known gets the interactive
              toggle, since we genuinely can't tell real income/expense from
              the user's own money apart on our own.
              Gated on transfer_registered (not status) — registering the
              transfer is independent of confirming/discarding the item as a
              real transaction below, so this hides once the transfer itself
              is done regardless of whether the bottom form was ever used. */}
          {!ext?.is_internal_transfer && ext?.matched_account && !isCreditCard && !item.transfer_registered &&
          item.status !== 'discarded' && (ext.movement_type === 'income' || ext.movement_type === 'expense') ? (
            <PossibleTransferToggle item={item} envelopes={envelopes} />
          ) : !ext?.is_internal_transfer && ext?.matched_account && (
            <p className="text-[9px] text-zinc-600">
              Cuenta detectada: <span className="text-zinc-400">{ext.matched_account.name}</span>
              {ext.matched_account.custodio ? ` (${ext.matched_account.custodio})` : ''}
              {(() => {
                const domain = extractSenderDomain(item.raw_sender)
                return domain ? ` · correo de ${domain}` : ''
              })()}
            </p>
          )}

          {/* Credit card notice */}
          {isCreditCard && item.status === 'pending' && (
            <div className="flex items-start gap-2 bg-amber-400/5 border border-amber-400/20 rounded-lg px-3 py-2">
              <span className="text-amber-400 text-[10px] font-bold shrink-0 mt-0.5">TC</span>
              <p className="text-[10px] text-amber-400/80 leading-relaxed">
                Tarjeta de crédito — confirmá el gasto ahora para registrarlo en la fecha de compra.
                El efectivo saldrá de tu cuenta cuando canceles el estado de cuenta — ese cargo registralo
                con la categoría &ldquo;Pago estado de cuenta TC&rdquo; (no como un gasto nuevo, ya lo contaste acá).
              </p>
            </div>
          )}

          {/* Internal transfer suggestion — independent of the item's
              status, same reasoning as PossibleTransferToggle above. */}
          {item.status !== 'discarded' && !item.transfer_registered && <TransferSuggestion item={item} envelopes={envelopes} />}

          {/* Editable fields */}
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 grid grid-cols-3 gap-3">
              <div>
                <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Tipo</label>
                <select
                  value={fields.movement_type}
                  onChange={e => setFields(f => ({ ...f, movement_type: e.target.value as ExtractedFields['movement_type'] }))}
                  disabled={isProcessed}
                  className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
                >
                  {Object.entries(MOVEMENT_LABELS).map(([v, l]) => (
                    <option key={v} value={v} className="bg-[#111]">{l}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Moneda</label>
                <select
                  value={fields.currency}
                  onChange={e => setFields(f => ({ ...f, currency: e.target.value as 'CRC' | 'USD' }))}
                  disabled={isProcessed}
                  className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
                >
                  <option value="CRC" className="bg-[#111]">₡ CRC</option>
                  <option value="USD" className="bg-[#111]">$ USD</option>
                </select>
              </div>

              <div>
                <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">
                  Monto{fields.currency === 'USD' ? ' (USD)' : ''}
                </label>
                <input
                  type="number"
                  value={fields.amount}
                  onChange={e => setFields(f => ({ ...f, amount: parseFloat(e.target.value) || 0 }))}
                  disabled={isProcessed}
                  className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
                />
              </div>

              {fields.currency === 'USD' && (
                <div className="col-span-3 grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Tipo de cambio</label>
                    <input
                      type="number"
                      step="any"
                      value={fxRate}
                      onChange={e => setFxRate(e.target.value)}
                      disabled={isProcessed}
                      placeholder="530"
                      className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
                    />
                  </div>
                  <div className="flex flex-col justify-end">
                    <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Equivale a</p>
                    <p className="mt-1 text-xs text-zinc-400 py-1.5">
                      {fxRate ? `₡${(fields.amount * (parseFloat(fxRate) || 0)).toLocaleString('es-CR', { maximumFractionDigits: 0 })}` : '—'}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Fecha</label>
              <input
                type="date"
                value={fields.date}
                onChange={e => setFields(f => ({ ...f, date: e.target.value }))}
                disabled={isProcessed}
                className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
              />
            </div>

            <div>
              <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Comercio / Pagador</label>
              <input
                type="text"
                value={fields.vendor}
                onChange={e => setFields(f => ({ ...f, vendor: e.target.value }))}
                disabled={isProcessed}
                className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
                placeholder="Nombre del comercio"
              />
            </div>

            <div className="col-span-2">
              <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Concepto</label>
              <input
                type="text"
                value={fields.concept}
                onChange={e => setFields(f => ({ ...f, concept: e.target.value }))}
                disabled={isProcessed}
                className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
                placeholder="Descripción breve"
              />
            </div>

            {/* Category + auto-suggest */}
            <div className="col-span-2">
              <div className="flex items-center justify-between mb-1">
                <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Categoría</label>
                {!isProcessed && fields.vendor && (
                  <button
                    onClick={handleSuggestCategory}
                    disabled={suggesting}
                    className="flex items-center gap-1 text-[9px] text-zinc-500 hover:text-[#a3e635] transition-colors disabled:opacity-40"
                  >
                    {suggesting ? <Loader2 size={9} className="animate-spin" /> : <Sparkles size={9} />}
                    Sugerir
                  </button>
                )}
              </div>
              <select
                value={fields.category_code ?? ''}
                onChange={e => handleCategoryChange(e.target.value)}
                disabled={isProcessed}
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
              >
                <option value="" className="bg-[#111]">(sin categoría)</option>
                {relevantCats.map(c => (
                  <option key={c.code} value={c.code} className="bg-[#111]">{c.name}</option>
                ))}
              </select>
              {suggestion === '' && (
                <p className="text-[9px] text-zinc-600 mt-0.5">Sin historial para este comercio</p>
              )}
            </div>

            {/* Envelope — the sobre(s) at the bank this notification matched
                to are the recommended default (money can physically only be
                there), listed first and marked, but every active envelope at
                every nesting level stays pickable: the match can be wrong, or
                the user may want a different sobre on purpose. */}
            {envelopes.length > 0 && (() => {
              const matchedIds = new Set(matchedEnvelopes.map(e => e.id))
              const rest = envelopes.filter(e => !matchedIds.has(e.id))
              return (
                <div className="col-span-2">
                  <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">
                    Sobre / Bolsillo{matchedEnvelopes.length > 0 && matchedAccount?.custodio ? ` (recomendado: ${matchedAccount.custodio})` : ''}
                  </label>
                  <select
                    value={envelopeId}
                    onChange={e => setEnvelopeId(e.target.value)}
                    disabled={isProcessed}
                    className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
                  >
                    <option value="" className="bg-[#111]">(ninguno)</option>
                    {matchedEnvelopes.map(env => (
                      <option key={env.id} value={env.id} className="bg-[#111]">★ {envelopeLabel(env, envelopes)}</option>
                    ))}
                    {rest.map(env => (
                      <option key={env.id} value={env.id} className="bg-[#111]">{envelopeLabel(env, envelopes)}</option>
                    ))}
                  </select>
                </div>
              )
            })()}

            {/* Loan selector — only for expenses */}
            {loans.length > 0 && fields.movement_type === 'expense' && (
              <div className="col-span-2">
                <label className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">
                  Préstamo <span className="text-zinc-700 normal-case tracking-normal font-normal">(opcional)</span>
                </label>
                <select
                  value={loanId}
                  onChange={e => setLoanId(e.target.value)}
                  disabled={isProcessed}
                  className="mt-1 w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-[#a3e635]/40 disabled:opacity-50"
                >
                  <option value="" className="bg-[#111]">— ninguno —</option>
                  {loans.map(l => {
                    const sym = l.currency_code === 'USD' ? '$' : '₡'
                    const bal = l.current_balance != null
                      ? `${sym}${Number(l.current_balance).toLocaleString('es-CR', { maximumFractionDigits: 0 })}`
                      : ''
                    return (
                      <option key={l.id} value={l.id} className="bg-[#111]">
                        {l.name}{l.lender ? ` · ${l.lender}` : ''}{bal ? ` · ${bal}` : ''}
                      </option>
                    )
                  })}
                </select>
              </div>
            )}
          </div>

          {err && (
            <div className="rounded-lg px-3 py-2 bg-rose-500/10 space-y-2">
              <p className="text-xs text-rose-400">{err}</p>
              {dupeForce && (
                <button
                  onClick={() => handleConfirm(true)}
                  disabled={pending}
                  className="text-[11px] font-black text-amber-400 underline underline-offset-2 hover:text-amber-300 transition-colors disabled:opacity-40"
                >
                  Guardar de todas formas
                </button>
              )}
            </div>
          )}

          {/* Actions */}
          {!isProcessed && (
            <div className="flex gap-2 pt-1 flex-wrap">
              <button
                onClick={() => handleConfirm(false)}
                disabled={pending || !fields.vendor || !fields.amount || (fields.currency === 'USD' && !parseFloat(fxRate))}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#a3e635] text-black text-xs font-black hover:bg-[#b4f040] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <CheckCircle size={13} />
                Confirmar
              </button>
              <button
                onClick={handleDiscard}
                disabled={pending}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white/[0.04] text-zinc-400 text-xs font-semibold hover:bg-white/[0.08] hover:text-zinc-200 transition-colors disabled:opacity-40"
              >
                <XCircle size={13} />
                Descartar
              </button>
              <button
                onClick={handleReExtract}
                disabled={reExtracting || pending}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/[0.04] text-zinc-500 text-xs font-semibold hover:bg-white/[0.08] hover:text-zinc-300 transition-colors disabled:opacity-40 ml-auto"
                title="Re-analizar con IA"
              >
                {reExtracting ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                Re-extraer
              </button>
            </div>
          )}

          {item.status === 'discarded' && item.duplicate_of_tx_id && (
            <div className="flex items-center gap-2 pt-1">
              <p className="text-[10px] text-zinc-600 flex-1">
                Se descartó solo porque coincide con una tx ya registrada
                {item.duplicate_of_tx ? ` (${item.duplicate_of_tx.vendor ?? '?'} · ₡${Math.round(item.duplicate_of_tx.amount).toLocaleString('es-CR')} del ${item.duplicate_of_tx.date})` : ''}.
                Si no es la misma, restaurala.
              </p>
              <button
                onClick={handleRestore}
                disabled={pending}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.04] text-zinc-400 text-[11px] font-semibold hover:bg-white/[0.08] hover:text-zinc-200 transition-colors disabled:opacity-40 shrink-0"
              >
                <RotateCcw size={12} />
                Restaurar
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── EmailAccountsPanel ────────────────────────────────────────────────────────

function EmailAccountsPanel({ accounts: initialAccounts }: { accounts: ConnectedAccount[] }) {
  const router = useRouter()
  const [accounts,  setAccounts]  = useState<ConnectedAccount[]>(initialAccounts)
  const [syncing,   setSyncing]   = useState<string | null>(null)
  const [syncingAll, setSyncingAll] = useState(false)
  const [removing,  setRemoving]  = useState<string | null>(null)
  const [msgs,      setMsgs]      = useState<Record<string, { ok: boolean; text: string }>>({})

  async function doSyncOnce(acc: ConnectedAccount): Promise<{ hadNew: boolean; remaining: number; ok: boolean }> {
    try {
      const endpoint = acc.provider === 'yahoo' ? '/api/yahoo/sync' : '/api/gmail/sync'
      const body     = acc.provider === 'yahoo' ? JSON.stringify({ accountId: acc.id }) : undefined
      const res      = await fetch(endpoint, {
        method:  'POST',
        headers: acc.provider === 'yahoo' ? { 'Content-Type': 'application/json' } : {},
        body,
      })
      const data = await res.json() as { found?: number; inserted?: number; remaining?: number; error?: string }

      if (!res.ok || data.error) {
        const isToken = data.error?.toLowerCase().includes('token') || res.status === 401
        setMsgs(m => ({ ...m, [acc.id]: { ok: false, text: data.error ?? 'Error' + (isToken ? ' — reconectá la cuenta' : '') } }))
        return { hadNew: false, remaining: 0, ok: false }
      }

      const { found = 0, inserted = 0, remaining = 0 } = data
      setMsgs(m => ({
        ...m,
        [acc.id]: {
          ok:   true,
          text: remaining > 0
            ? `${inserted} nuevo${inserted !== 1 ? 's' : ''} de ${found} — quedan ${remaining}, siguiendo...`
            : inserted > 0
              ? `${inserted} nuevo${inserted !== 1 ? 's' : ''} de ${found}`
              : `${found} revisado${found !== 1 ? 's' : ''}, sin novedades`,
        },
      }))
      setAccounts(a => a.map(a2 => a2.id === acc.id ? { ...a2, last_synced_at: new Date().toISOString() } : a2))
      return { hadNew: inserted > 0, remaining, ok: true }
    } catch (e) {
      setMsgs(m => ({ ...m, [acc.id]: { ok: false, text: String(e) } }))
      return { hadNew: false, remaining: 0, ok: false }
    }
  }

  // A big backlog (e.g. after months without syncing) is capped per request
  // server-side to stay inside the function's execution timeout — chain
  // calls here until there's nothing left, instead of making the user click
  // "Sincronizar" over and over. Capped at 20 rounds (~600 emails) as a
  // safety net against looping forever on a server-side bug.
  //
  // `remaining` only counts new ids beyond the current 30-message batch —
  // it says nothing about whether THIS batch actually got saved. If every
  // message in a batch fails to insert (the AI call erroring, a transient
  // DB issue), that same batch is still "new" next round and gets sent to
  // the AI again, round after round, for zero progress — the exact loop
  // that burned ~6M tokens in one day. Stop as soon as a round makes no
  // progress instead of trusting remaining > 0 alone.
  async function doSync(acc: ConnectedAccount): Promise<boolean> {
    setSyncing(acc.id)
    setMsgs(m => ({ ...m, [acc.id]: { ok: true, text: 'Sincronizando...' } }))
    try {
      let hadNew = false
      let prevRemaining = Infinity
      for (let round = 0; round < 20; round++) {
        const r = await doSyncOnce(acc)
        hadNew = hadNew || r.hadNew
        if (!r.ok || r.remaining === 0) break
        if (r.remaining >= prevRemaining && !r.hadNew) {
          setMsgs(m => ({ ...m, [acc.id]: { ok: false, text: `Se detuvo: ${r.remaining} correos no se pudieron procesar (revisá la cuenta o probá de nuevo más tarde)` } }))
          break
        }
        prevRemaining = r.remaining
      }
      return hadNew
    } finally {
      setSyncing(null)
    }
  }

  async function handleSync(acc: ConnectedAccount) {
    const hadNew = await doSync(acc)
    if (hadNew) router.refresh()
  }

  async function handleSyncAll() {
    setSyncingAll(true)
    let anyNew = false
    for (const acc of accounts) {
      const hadNew = await doSync(acc)
      if (hadNew) anyNew = true
    }
    setSyncingAll(false)
    if (anyNew) router.refresh()
  }

  async function handleRemove(id: string) {
    setRemoving(id)
    try {
      await fetch('/api/gmail/disconnect', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ id }),
      })
      setAccounts(a => a.filter(acc => acc.id !== id))
    } finally {
      setRemoving(null)
    }
  }

  return (
    <div className="bg-white/[0.03] rounded-xl border border-white/[0.06] p-3 space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <Mail size={13} className="text-zinc-500 shrink-0" />
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] flex-1">Cuentas conectadas</p>
        {accounts.length > 1 && (
          <button
            onClick={handleSyncAll}
            disabled={syncingAll || !!syncing}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.06] text-zinc-300 text-[10px] font-bold hover:bg-white/[0.10] transition-colors disabled:opacity-40"
          >
            {syncingAll ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />}
            Sync todas
          </button>
        )}
        <a
          href="/api/auth/gmail"
          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#a3e635] text-black text-[10px] font-black hover:bg-[#b4f040] transition-colors"
        >
          <Plus size={11} />
          Gmail
        </a>
        <a
          href="/api/auth/yahoo"
          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#6001d2] text-white text-[10px] font-black hover:bg-[#7510e8] transition-colors"
        >
          <Plus size={11} />
          Yahoo
        </a>
      </div>

      {accounts.length === 0 ? (
        <p className="text-[10px] text-zinc-600 px-1">
          Sin cuentas conectadas — conectá Gmail o Yahoo para importar correos bancarios.
        </p>
      ) : (
        <div className="space-y-1.5">
          {accounts.map(acc => (
            <div key={acc.id} className="flex items-center gap-2 px-2 py-1.5 rounded-lg bg-white/[0.03]">
              <div className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 text-[8px] font-black ${
                acc.provider === 'yahoo' ? 'bg-[#6001d2]/30 text-purple-300' : 'bg-[#a3e635]/20 text-[#a3e635]'
              }`}>
                {acc.provider === 'yahoo' ? 'Y!' : 'G'}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-zinc-300 truncate">{acc.email}</p>
                {msgs[acc.id] ? (
                  <p className={`text-[9px] ${msgs[acc.id].ok ? 'text-[#a3e635]' : 'text-rose-400'}`}>
                    {msgs[acc.id].text}
                  </p>
                ) : acc.last_synced_at ? (
                  <p className="text-[9px] text-zinc-600">{relativeTime(acc.last_synced_at)}</p>
                ) : null}
              </div>
              <button
                onClick={() => handleSync(acc)}
                disabled={syncing === acc.id || syncingAll}
                className="p-1 rounded hover:bg-white/[0.06] text-zinc-500 hover:text-zinc-200 transition-colors disabled:opacity-40"
                title="Sync"
              >
                {syncing === acc.id
                  ? <Loader2 size={11} className="animate-spin" />
                  : <RefreshCw size={11} />}
              </button>
              <button
                onClick={() => handleRemove(acc.id)}
                disabled={removing === acc.id}
                className="p-1 rounded hover:bg-white/[0.06] text-zinc-600 hover:text-rose-400 transition-colors disabled:opacity-40"
                title="Desconectar"
              >
                {removing === acc.id
                  ? <Loader2 size={11} className="animate-spin" />
                  : <Trash2 size={11} />}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── PastePanel ────────────────────────────────────────────────────────────────

type StatementDraft = {
  draftId: string
  vendor: string
  periodStart: string | null
  periodEnd: string | null
  rows: ReviewRow[]
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result as string
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

function PastePanel() {
  const router = useRouter()
  const [text, setText]         = useState('')
  const [file, setFile]         = useState<File | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [loading, setLoading]   = useState(false)
  const [msg, setMsg]           = useState<{ ok: boolean; text: string } | null>(null)
  const [statement, setStatement] = useState<StatementDraft | null>(null)

  function pickFile(f: File | undefined | null) {
    if (!f) return
    if (!f.type.startsWith('image/') && f.type !== 'application/pdf') {
      setMsg({ ok: false, text: 'Solo se aceptan PDF o imágenes' })
      return
    }
    setFile(f)
    setMsg(null)
  }

  async function handleSingleTransaction() {
    const res = await fetch('/api/inbox/extract', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ subject: '', snippet: text, body: text }),
    })
    const data = await res.json() as { skip?: boolean; reason?: string } & Partial<ExtractedFields & { confidence: string }>

    if (data.skip) {
      setMsg({ ok: false, text: `No se reconoció como transacción: ${data.reason ?? ''}` })
      return
    }

    const extracted: ExtractedFields = {
      amount:        Number(data.amount ?? 0),
      currency:      (data.currency ?? 'CRC') as 'CRC' | 'USD',
      vendor:        String(data.vendor ?? ''),
      concept:       String(data.concept ?? ''),
      date:          String(data.date ?? new Date().toISOString().slice(0, 10)),
      movement_type: (data.movement_type ?? 'expense') as ExtractedFields['movement_type'],
      category_code: data.category_code,
      confidence:    (data.confidence ?? 'medium') as ExtractedFields['confidence'],
    }

    const { error } = await insertManualInboxItem('Correo pegado', text.slice(0, 300), extracted)
    if (error) {
      setMsg({ ok: false, text: error })
    } else {
      setMsg({ ok: true, text: `Transacción extraída: ${extracted.vendor} · ${extracted.amount} ${extracted.currency}` })
      setText('')
      router.refresh()
    }
  }

  async function handleSubmit() {
    if (!text.trim() && !file) return
    setLoading(true)
    setMsg(null)
    setStatement(null)

    try {
      const input = file
        ? file.type === 'application/pdf'
          ? { pdfBase64: await fileToBase64(file) }
          : { imageBase64: await fileToBase64(file), imageMediaType: file.type }
        : { text }

      const result = await processStatementPaste(input)

      if (result.kind === 'error') {
        setMsg({ ok: false, text: result.error })
      } else if (result.kind === 'statement') {
        setStatement(result)
        setMsg(null)
      } else if (file) {
        setMsg({ ok: false, text: 'No se reconoció como estado de cuenta de inversión — si es una sola transacción, pegá el texto en su lugar.' })
      } else {
        await handleSingleTransaction()
      }
    } catch (e) {
      setMsg({ ok: false, text: String(e) })
    } finally {
      setLoading(false)
    }
  }

  function reset() {
    setText('')
    setFile(null)
    setStatement(null)
    setMsg(null)
  }

  return (
    <Section title="Pegar correo o estado de cuenta" subtitle="texto, PDF o imagen" sectionId="movimientos.paste-panel" defaultOpen={false}>
      <div className="space-y-3">
          {statement ? (
            <StatementReview draft={statement} onDone={() => { reset(); router.refresh() }} onBack={reset} />
          ) : (
            <>
              <textarea
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder="Pegá el texto del correo o del estado de cuenta aquí..."
                rows={5}
                disabled={!!file}
                className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 py-2 text-xs text-zinc-200 placeholder:text-zinc-700 focus:outline-none focus:border-[#a3e635]/40 resize-none font-mono disabled:opacity-40"
              />

              <label
                onDragOver={e => { e.preventDefault(); setDragOver(true) }}
                onDragLeave={() => setDragOver(false)}
                onDrop={e => { e.preventDefault(); setDragOver(false); pickFile(e.dataTransfer.files?.[0]) }}
                className={`flex items-center gap-2 px-3 py-3 rounded-lg border border-dashed text-[10px] cursor-pointer transition-colors ${
                  dragOver ? 'border-[#a3e635]/50 bg-[#a3e635]/5 text-[#a3e635]' : 'border-white/[0.10] text-zinc-600 hover:border-white/[0.18]'
                }`}
              >
                <input type="file" accept="application/pdf,image/*" className="hidden"
                  onChange={e => pickFile(e.target.files?.[0])} />
                {file ? (
                  <>
                    <FileText size={14} className="shrink-0" />
                    <span className="truncate flex-1">{file.name}</span>
                    <span onClick={e => { e.preventDefault(); setFile(null) }} className="shrink-0 hover:text-zinc-300">
                      <X size={13} />
                    </span>
                  </>
                ) : (
                  <>
                    <Upload size={14} className="shrink-0" />
                    Arrastrá un PDF o imagen de un estado de cuenta, o hacé clic para elegirlo
                  </>
                )}
              </label>

              {msg && (
                <p className={`text-xs px-3 py-2 rounded-lg ${msg.ok ? 'text-[#a3e635] bg-[#a3e635]/10' : 'text-rose-400 bg-rose-500/10'}`}>
                  {msg.text}
                </p>
              )}
              <button
                onClick={handleSubmit}
                disabled={loading || (!text.trim() && !file)}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#a3e635] text-black text-xs font-black hover:bg-[#b4f040] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {loading ? <Loader2 size={13} className="animate-spin" /> : <ClipboardPaste size={13} />}
                {file ? 'Analizar estado de cuenta' : 'Extraer transacción'}
              </button>
            </>
          )}
      </div>
    </Section>
  )
}

// ── StatementReview ───────────────────────────────────────────────────────────
// Shown right after a multi-row investment statement is detected: every line
// from the document, matched ones greyed out (already registered), missing
// ones pre-selected so the common case is one click away.

function fmtCRCRow(n: number) {
  return new Intl.NumberFormat('es-CR', { style: 'currency', currency: 'CRC', maximumFractionDigits: 0 }).format(n)
}

const ROW_TYPE_LABEL: Record<ReviewRow['type'], string> = {
  rendimiento: 'Rendimiento',
  aporte:      'Aporte',
  retiro:      'Retiro',
  otro:        'Otro',
}

function StatementReview({ draft, onDone, onBack }: { draft: StatementDraft; onDone: () => void; onBack: () => void }) {
  const missingIndices = draft.rows.map((r, i) => [r, i] as const).filter(([r]) => !r.matched).map(([, i]) => i)
  const [selected, setSelected] = useState<Set<number>>(new Set(missingIndices))
  const [pending, startTransition] = useTransition()
  const [msg, setMsg] = useState<string | null>(null)

  function toggle(i: number) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i)
      else next.add(i)
      return next
    })
  }

  function handleConfirm() {
    startTransition(async () => {
      const { error, inserted } = await confirmStatementRows(draft.draftId, [...selected])
      if (error) {
        setMsg(error)
      } else {
        setMsg(`${inserted} movimiento${inserted === 1 ? '' : 's'} insertado${inserted === 1 ? '' : 's'}`)
        onDone()
      }
    })
  }

  function handleDiscard() {
    startTransition(async () => {
      await discardStatementDraft(draft.draftId)
      onDone()
    })
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold text-zinc-200">
          {draft.vendor}
          <span className="font-normal text-zinc-600 ml-1.5">
            {draft.periodStart && draft.periodEnd ? `${draft.periodStart} → ${draft.periodEnd}` : ''}
          </span>
        </p>
        <span className="text-[9px] font-black text-zinc-500 uppercase tracking-wider">
          {missingIndices.length} de {draft.rows.length} faltan
        </span>
      </div>

      <div className="space-y-1 max-h-72 overflow-y-auto pr-1">
        {draft.rows.map((row, i) => (
          <div key={i} className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[10px] ${
            row.matched ? 'bg-white/[0.015] opacity-50' : 'bg-white/[0.03]'
          }`}>
            {row.matched ? (
              <CheckCircle size={12} className="shrink-0 text-zinc-600" />
            ) : (
              <input type="checkbox" checked={selected.has(i)} onChange={() => toggle(i)}
                className="w-3 h-3 accent-[#a3e635] shrink-0" />
            )}
            <span className="text-zinc-600 w-16 shrink-0">{row.date}</span>
            <span className="text-zinc-500 w-20 shrink-0">{ROW_TYPE_LABEL[row.type]}</span>
            <span className="text-zinc-400 flex-1 truncate">{row.description}</span>
            <span className="text-zinc-300 font-bold tabular-nums shrink-0">{fmtCRCRow(row.amount)}</span>
          </div>
        ))}
      </div>

      {msg && <p className="text-xs px-3 py-2 rounded-lg text-rose-400 bg-rose-500/10">{msg}</p>}

      <div className="flex items-center gap-2">
        <button
          onClick={handleConfirm}
          disabled={pending || selected.size === 0}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#a3e635] text-black text-xs font-black hover:bg-[#b4f040] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {pending ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
          Insertar {selected.size} movimiento{selected.size === 1 ? '' : 's'}
        </button>
        <button onClick={onBack} disabled={pending} className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">
          Volver
        </button>
        <button onClick={handleDiscard} disabled={pending} className="text-xs text-zinc-600 hover:text-rose-400 transition-colors ml-auto">
          Descartar
        </button>
      </div>
    </div>
  )
}

// ── BatchDiscardPanel ────────────────────────────────────────────────────────

function BatchDiscardPanel({ onDone }: { onDone: () => void }) {
  const [days, setDays]       = useState<string>('30')
  const [pending, setPending] = useState(false)
  const [msg, setMsg]         = useState<{ ok: boolean; text: string } | null>(null)

  async function handleDiscard() {
    const maxAgeDays = days === 'all' ? null : parseInt(days)
    const label = days === 'all' ? 'TODOS los correos pendientes' : `los correos pendientes de más de ${days} días`
    if (!confirm(`¿Descartar ${label}? No se puede deshacer desde acá.`)) return

    setPending(true)
    setMsg(null)
    const res = await batchDiscardByAge(maxAgeDays)
    setPending(false)
    if (res.error) {
      setMsg({ ok: false, text: res.error })
    } else {
      setMsg({ ok: true, text: `${res.discarded} descartado${res.discarded !== 1 ? 's' : ''}` })
      if (res.discarded > 0) onDone()
    }
  }

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <select
        value={days}
        onChange={e => setDays(e.target.value)}
        disabled={pending}
        className="bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-2 text-xs text-zinc-300 focus:outline-none focus:border-white/20 disabled:opacity-40"
      >
        <option value="7"   className="bg-[#111]">+7 días</option>
        <option value="15"  className="bg-[#111]">+15 días</option>
        <option value="30"  className="bg-[#111]">+30 días</option>
        <option value="60"  className="bg-[#111]">+60 días</option>
        <option value="all" className="bg-[#111]">Todos los pendientes</option>
      </select>
      <button
        onClick={handleDiscard}
        disabled={pending}
        className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white/[0.04] border border-white/[0.08] text-zinc-400 text-xs font-bold hover:bg-rose-500/10 hover:text-rose-400 hover:border-rose-500/20 transition-colors disabled:opacity-40"
      >
        {pending ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
        Descartar
      </button>
      {msg && (
        <p className={`text-xs ${msg.ok ? 'text-[#a3e635]' : 'text-rose-400'}`}>{msg.text}</p>
      )}
    </div>
  )
}

// ── InboxClient (main) ────────────────────────────────────────────────────────

export function InboxClient({ items, categories, connectedAccounts, envelopes, loans, creditCardAccounts, gmailStatus }: Props) {
  const router = useRouter()
  const [tab, setTab] = useState<'pending' | 'processed'>('pending')
  const [batchPending, setBatchPending] = useState(false)
  const [batchMsg, setBatchMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // transfer_registered is independent of status (both can be optional and
  // coexist on one item), but once either action is taken there's nothing
  // left needing the user's attention, so it still counts as "processed"
  // for the tab split.
  const pending   = items.filter(i => i.status === 'pending' && !i.transfer_registered)
  const processed = items.filter(i => i.status !== 'pending' || i.transfer_registered)
  const shown     = tab === 'pending' ? pending : processed

  const highConfidenceCount = pending.filter(i => {
    const ext = i.extracted
    return ext?.confidence === 'high' && ext.amount > 0 && ext.vendor
  }).length

  async function handleBatchConfirm() {
    setBatchPending(true)
    setBatchMsg(null)
    const res = await batchConfirmHighConfidence()
    setBatchPending(false)
    if (res.error) {
      setBatchMsg({ ok: false, text: res.error })
    } else {
      setBatchMsg({
        ok:   true,
        text: `${res.confirmed} confirmado${res.confirmed !== 1 ? 's' : ''}${res.skipped > 0 ? `, ${res.skipped} omitido${res.skipped !== 1 ? 's' : ''}` : ''}`,
      })
      if (res.confirmed > 0) router.refresh()
    }
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div>
        <p className="text-[9px] font-black text-[#a3e635]/50 uppercase tracking-[0.18em]">Correos bancarios</p>
        <h1 className="text-xl font-black text-white">Bandeja de Entrada</h1>
      </div>

      {/* OAuth result banners */}
      {gmailStatus === 'connected' && (
        <p className="text-xs text-[#a3e635] bg-[#a3e635]/10 rounded-lg px-3 py-2">
          Cuenta conectada. Hacé clic en el ícono <RefreshCw size={10} className="inline" /> para sincronizar.
        </p>
      )}
      {gmailStatus === 'error' && (
        <p className="text-xs text-rose-400 bg-rose-500/10 rounded-lg px-3 py-2">
          No se pudo conectar la cuenta. Verificá que las credenciales de la app estén configuradas.
        </p>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 bg-white/[0.04] rounded-lg p-1 w-fit border border-white/[0.06]">
        {([
          { key: 'pending',   label: 'Pendientes', count: pending.length },
          { key: 'processed', label: 'Procesados',  count: processed.length },
        ] as const).map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-bold transition-colors ${
              tab === t.key ? 'bg-[#a3e635] text-black' : 'text-zinc-500 hover:text-zinc-300'
            }`}
          >
            {t.label}
            {t.count > 0 && (
              <span className={`text-[9px] rounded-full px-1.5 py-0.5 font-black ${
                tab === t.key ? 'bg-black/20 text-black' : 'bg-white/[0.06] text-zinc-400'
              }`}>{t.count}</span>
            )}
          </button>
        ))}
      </div>

      {/* Email accounts panel */}
      <EmailAccountsPanel accounts={connectedAccounts} />

      {/* Paste panel */}
      <PastePanel />

      {/* Batch actions */}
      {tab === 'pending' && pending.length > 0 && (
        <div className="space-y-2">
          {highConfidenceCount > 0 && (
            <div className="flex items-center gap-3">
              <button
                onClick={handleBatchConfirm}
                disabled={batchPending}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#a3e635]/10 border border-[#a3e635]/20 text-[#a3e635] text-xs font-bold hover:bg-[#a3e635]/20 transition-colors disabled:opacity-40"
              >
                {batchPending ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle size={13} />}
                Confirmar todos los de alta confianza ({highConfidenceCount})
              </button>
              {batchMsg && (
                <p className={`text-xs ${batchMsg.ok ? 'text-[#a3e635]' : 'text-rose-400'}`}>{batchMsg.text}</p>
              )}
            </div>
          )}
          <BatchDiscardPanel onDone={() => router.refresh()} />
        </div>
      )}

      {/* Empty state */}
      {shown.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 gap-4 text-center">
          <div className="w-14 h-14 rounded-full bg-white/[0.04] flex items-center justify-center">
            <Inbox size={24} className="text-zinc-600" />
          </div>
          {tab === 'pending' ? (
            <>
              <p className="text-sm font-semibold text-zinc-400">Sin correos pendientes</p>
              <p className="text-xs text-zinc-600 max-w-xs">
                Conectá Gmail arriba y hacé clic en &ldquo;Sync correos&rdquo;, o pegá el texto de un correo bancario.
              </p>
            </>
          ) : (
            <p className="text-sm font-semibold text-zinc-400">No hay correos procesados aún</p>
          )}
        </div>
      )}

      {/* Items */}
      <div className="space-y-3">
        {shown.map(item => (
          <ItemCard key={item.id} item={item} categories={categories} envelopes={envelopes} loans={loans} creditCardAccounts={creditCardAccounts} />
        ))}
      </div>
    </div>
  )
}
