'use client'

import { useState, useTransition, useEffect, useRef } from 'react'
import { Plus, X, Sparkles, Camera, FileText, Loader2, ChevronDown } from 'lucide-react'
import { createTransaction, createReceiptTransactions, checkDuplicateTransaction, type TxEntryType, type DuplicateHit } from '@/app/actions/transactions'
import { linkTransactionToLoan } from '@/app/actions/loans'
import { linkHomeImprovementLedgerTx } from '@/app/actions/homeImprovements'
import { CONCEPT_CATALOG, lookupConcept } from '@/lib/concept-catalog'
import { OPEN_TX_ENTRY_EVENT, type TxEntryPrefill } from '@/lib/txEntryBridge'

// Persistent concept→category memory (localStorage).
// When the user manually picks a category for a concept not in the static
// catalog, we remember it so it auto-fills next time.
const MEM_KEY = 'fro_concept_cat_v1'
function readMem(): Record<string, string> {
  if (typeof window === 'undefined') return {}
  try { return JSON.parse(localStorage.getItem(MEM_KEY) ?? '{}') } catch { return {} }
}
function saveMem(concept: string, code: string) {
  if (typeof window === 'undefined' || !concept.trim() || !code) return
  const m = readMem(); m[concept.trim().toLowerCase()] = code
  localStorage.setItem(MEM_KEY, JSON.stringify(m))
}
function lookupMem(concept: string): string | undefined {
  return readMem()[concept.trim().toLowerCase()]
}
function resolveCategory(concept: string, txType: 'expense' | 'income'): string {
  const hit = lookupConcept(concept)
  if (hit && hit.type === txType) return hit.categoryCode
  return lookupMem(concept) ?? ''
}

type Envelope = { id: string; name: string; custodio: string; parent_envelope_id: string | null }
type InvestmentBucket = { id: string; name: string; currentBalance?: number; valorizacionConcept?: string }
type Category = {
  code: string; name: string; parent_code: string | null
  category_type: string; group_gasto: string | null
  is_passive_income: boolean; is_survival_expense: boolean; is_settlement: boolean
}

// ─── helpers ────────────────────────────────────────────────────────────────

function today() { return new Date().toISOString().slice(0, 10) }

function envelopeLabel(env: Envelope, all: Envelope[]) {
  if (!env.parent_envelope_id) return `${env.custodio} › ${env.name}`
  const parent = all.find(e => e.id === env.parent_envelope_id)
  return parent
    ? `${env.custodio} › ${parent.name} › ${env.name}`
    : `${env.custodio} › ${env.name}`
}

// Build grouped <optgroup> for category picker
function CategorySelect({
  categories, value, onChange, typeFilter, className,
}: {
  categories: Category[]; value: string; onChange: (v: string) => void
  typeFilter: 'expense' | 'income'; className: string
}) {
  const parents = categories.filter(c => !c.parent_code && c.category_type === typeFilter)
  const children = categories.filter(c => c.parent_code && c.category_type === typeFilter)
  // Also include parent-level items that have no children as standalone
  return (
    <select value={value} onChange={e => onChange(e.target.value)} className={className}>
      <option value="">Sin categoría</option>
      {parents.map(p => {
        const kids = children.filter(c => c.parent_code === p.code)
        return kids.length > 0 ? (
          <optgroup key={p.code} label={p.name}>
            <option value={p.code}>{p.name}</option>
            {kids.map(c => <option key={c.code} value={c.code}>{c.name}</option>)}
          </optgroup>
        ) : (
          <option key={p.code} value={p.code}>{p.name}</option>
        )
      })}
    </select>
  )
}

// ─── main component ──────────────────────────────────────────────────────────

const TYPE_OPTIONS: { value: TxEntryType; label: string; desc: string; color: string }[] = [
  { value: 'gasto',    label: 'Gasto',             desc: 'Solo en transacciones',                  color: 'text-rose-400' },
  { value: 'ingreso',  label: 'Ingreso',            desc: 'Solo en transacciones',                  color: 'text-[#a3e635]' },
  { value: 'ahorro',   label: 'Ahorro → Sobre',     desc: 'Transacción + movimiento de sobre',       color: 'text-blue-400' },
  { value: 'traslado', label: 'Traslado de sobres', desc: 'Solo movimientos internos, sin tx', color: 'text-amber-400' },
]

type Loan = { id: string; description: string; original_amount: number | string; amount_repaid: number | string; status: string }
type MortgageLoan = { id: string; name: string; lender: string | null; currency_code: string; current_balance: number | string; interest_rate: number | string }

export function TransactionEntryFAB({
  envelopes, categories, buckets, loans, mortgageLoans,
}: {
  envelopes: Envelope[]; categories: Category[]; buckets: InvestmentBucket[]
  loans: Loan[]; mortgageLoans: MortgageLoan[]
}) {
  const [open, setOpen]               = useState(false)
  const [type, setType]               = useState<TxEntryType>('gasto')
  const [showOpcionales, setShowOpcionales] = useState(false)
  // common
  const [date, setDate]               = useState(today())
  const [amount, setAmount]           = useState('')
  const [notes, setNotes]             = useState('')
  // currency
  const [currency, setCurrency]       = useState<'CRC' | 'USD'>('CRC')
  const [amountUSD, setAmountUSD]     = useState('')
  const [fxRate, setFxRate]           = useState('')
  // gasto / ingreso
  const [vendor, setVendor]           = useState('')
  const [concept, setConcept]         = useState('')
  const [categoryCode, setCategoryCode] = useState('')
  const [expenseGroup, setExpenseGroup] = useState('personal')
  // flags
  const [isPassive, setIsPassive]     = useState(false)
  const [passiveKind, setPassiveKind] = useState<'cobrado' | 'valorizacion'>('cobrado')
  // "Saldo actual" sub-mode for valorización: type the fund's total instead of
  // computing the delta yourself — only offered for buckets whose live balance
  // we know (currentBalance), so the implied gain/loss can be inferred.
  const [saldoMode, setSaldoMode]     = useState(false)
  const [saldoActual, setSaldoActual] = useState('')
  const [isSettlement, setIsSettlement] = useState(false)
  const [isSurvival, setIsSurvival]   = useState(false)
  // envelopes
  const [envelopeId, setEnvelopeId]               = useState('')
  const [fromEnvelopeId, setFromEnvelopeId]       = useState('')
  const [toEnvelopeId, setToEnvelopeId]           = useState('')
  // investment bucket for liquidation income
  const [investmentBucketId, setInvestmentBucketId] = useState('')
  const [showBucketWarning, setShowBucketWarning] = useState(false)
  const [bucketWarningAcked, setBucketWarningAcked] = useState(false)
  const bucketSelectRef = useRef<HTMLSelectElement>(null)
  // ahorro extras
  const [ahorroVendor, setAhorroVendor] = useState('')
  const [ahorroConcepto, setAhorroConcepto] = useState('')

  const [error, setError]             = useState<string | null>(null)
  const [isPending, startTransition]  = useTransition()

  // Set when this entry was opened pre-filled from another module (e.g.
  // "mejoras de casa" marking an item done) — the created tx gets linked
  // back onto that item once saved.
  const [hiLinkItemId, setHiLinkItemId] = useState<string | null>(null)

  // ── Side-effect fields (optional, gasto/ingreso only) ───────────────────────
  const [debitEnvelopeId, setDebitEnvelope]   = useState('')
  const [creditEnvelopeId, setCreditEnvelope] = useState('')
  const [loanMode, setLoanMode]             = useState<'' | 'new' | string>('')  // '' | 'new' | <loanId>
  const [newLoanDesc, setNewLoanDesc]       = useState('')
  const [mortgageLoanId, setMortgageLoanId] = useState('')
  const [loanBalAfter, setLoanBalAfter]     = useState('')
  const [loanPaymentType, setLoanPaymentType] = useState<'normal' | 'extra'>('normal')

  // ── Duplicate detection ──────────────────────────────────────────────────────
  const [dupHits, setDupHits]         = useState<DuplicateHit[]>([])
  const [dupDismissed, setDupDismissed] = useState(false)

  // ── AI mode ────────────────────────────────────────────────────────────────
  type AiFile = { data: string; type: string; name: string }
  type ConvMsg = { role: 'user' | 'assistant'; content: string }

  const [aiMode, setAiMode]           = useState(false)
  const [aiText, setAiText]           = useState('')
  const [aiFile, setAiFile]           = useState<AiFile | null>(null)
  const [aiMessages, setAiMessages]   = useState<ConvMsg[]>([])
  const [aiQuestion, setAiQuestion]   = useState<string | null>(null)
  const [aiAnswer, setAiAnswer]       = useState('')
  const [aiLoading, setAiLoading]     = useState(false)
  const [aiError, setAiError]         = useState<string | null>(null)
  const [aiPrefilled, setAiPrefilled] = useState(false)
  const imgInputRef                   = useRef<HTMLInputElement>(null)
  const galleryInputRef               = useRef<HTMLInputElement>(null)
  const pdfInputRef                   = useRef<HTMLInputElement>(null)

  // ── Receipt mode (multi-item) ────────────────────────────────────────────────
  // The AI decides on its own whether a photo/PDF is a single expense
  // (normal aiMode prefill) or a multi-item receipt — in which case it comes
  // back here instead, for review before creating one transaction per item.
  type ReceiptItem = { concept: string; amount: number; category_code: string }
  const [receiptMode, setReceiptMode]     = useState(false)
  const [receiptVendor, setReceiptVendor] = useState('')
  const [receiptEnvelopeId, setReceiptEnvelopeId] = useState('')
  const [receiptDate, setReceiptDate]     = useState(today())
  const [receiptItems, setReceiptItems]   = useState<ReceiptItem[]>([])
  const [receiptParsedTotal, setReceiptParsedTotal] = useState(0)
  const [receiptSaving, setReceiptSaving] = useState(false)
  const [receiptError, setReceiptError]   = useState<string | null>(null)

  function updateReceiptItem(i: number, patch: Partial<ReceiptItem>) {
    setReceiptItems(items => items.map((it, idx) => idx === i ? { ...it, ...patch } : it))
  }
  function removeReceiptItem(i: number) {
    setReceiptItems(items => items.filter((_, idx) => idx !== i))
  }
  function addReceiptItem() {
    setReceiptItems(items => [...items, { concept: '', amount: 0, category_code: '' }])
  }
  const receiptItemsTotal = receiptItems.reduce((s, it) => s + (it.amount || 0), 0)

  // ── Batch mode (several independent transactions in one text) ──────────────
  // Distinct from receipt mode: each line is its own gasto/ingreso/ahorro
  // with its own date/vendor/category — not items of one shared purchase.
  type BatchTxType = 'gasto' | 'ingreso' | 'ahorro'
  type BatchItem = {
    type: BatchTxType
    date: string
    amount: number
    currency: 'CRC' | 'USD'
    vendor: string
    concept: string
    category_code: string
    envelope_id: string
    is_passive_income: boolean
    is_settlement: boolean
    is_survival_expense: boolean
  }
  const [batchMode, setBatchMode]     = useState(false)
  const [batchItems, setBatchItems]   = useState<BatchItem[]>([])
  const [batchSaving, setBatchSaving] = useState(false)
  const [batchError, setBatchError]   = useState<string | null>(null)
  // Autopréstamo linking for the whole batch — '' none, 'new' create one (shared
  // across every gasto/ingreso line below), or an existing self_loan id.
  const [batchLoanMode, setBatchLoanMode]       = useState('')
  const [batchNewLoanDesc, setBatchNewLoanDesc] = useState('')

  function updateBatchItem(i: number, patch: Partial<BatchItem>) {
    setBatchItems(items => items.map((it, idx) => idx === i ? { ...it, ...patch } : it))
  }
  function removeBatchItem(i: number) {
    setBatchItems(items => items.filter((_, idx) => idx !== i))
  }
  function addBatchItem() {
    setBatchItems(items => [...items, {
      type: 'gasto', date: today(), amount: 0, currency: 'CRC',
      vendor: '', concept: '', category_code: '', envelope_id: '',
      is_passive_income: false, is_settlement: false, is_survival_expense: false,
    }])
  }

  function saveBatch() {
    setBatchError(null)
    if (batchItems.length === 0) { setBatchError('No hay transacciones para guardar'); return }
    const missingEnvelope = batchItems.find(it => it.type === 'ahorro' && !it.envelope_id)
    if (missingEnvelope) { setBatchError(`Falta el sobre para "${missingEnvelope.concept || missingEnvelope.vendor || 'ahorro'}"`); return }
    if (batchLoanMode === 'new' && !batchNewLoanDesc.trim()) { setBatchError('Falta el nombre del nuevo autopréstamo'); return }
    setBatchSaving(true)
    startTransition(async () => {
      // When linking the whole batch to a brand-new autopréstamo, only the
      // first gasto/ingreso line actually creates it (new_loan_description) —
      // every line after that reuses its id (loan_id), so 9 lines from one
      // card charge land on ONE self_loan instead of nine.
      let resolvedLoanId = batchLoanMode && batchLoanMode !== 'new' ? batchLoanMode : undefined
      for (const it of batchItems) {
        if (!it.amount || it.amount <= 0) continue
        const currencyFields = it.currency === 'USD'
          ? { currency_code: 'USD' as const, exchange_rate_used: parseFloat(fxRate) || undefined, amount_usd: it.amount }
          : { currency_code: 'CRC' as const }
        const loanFields = it.type !== 'ahorro' && batchLoanMode
          ? resolvedLoanId
            ? { loan_id: resolvedLoanId }
            : { new_loan_description: batchNewLoanDesc.trim() }
          : {}
        let result: { error: string | null; loan_id?: string } | undefined
        if (it.type === 'ahorro') {
          result = await createTransaction({
            type: 'ahorro', date: it.date, amount: it.amount, envelope_id: it.envelope_id,
            vendor: it.vendor || undefined, concept: it.concept || undefined,
          })
        } else if (it.type === 'ingreso') {
          result = await createTransaction({
            type: 'ingreso', date: it.date, amount: it.amount, vendor: it.vendor, concept: it.concept,
            category_code: it.category_code || undefined,
            is_passive_income: it.is_passive_income, is_settlement: it.is_settlement,
            credit_envelope_id: it.envelope_id || undefined,
            ...loanFields,
            ...currencyFields,
          })
        } else {
          const cat = categories.find(c => c.code === it.category_code)
          result = await createTransaction({
            type: 'gasto', date: it.date, amount: it.amount, vendor: it.vendor, concept: it.concept,
            expense_group: (cat?.group_gasto && cat.group_gasto !== 'na') ? cat.group_gasto : 'personal',
            category_code: it.category_code || undefined,
            is_settlement: it.is_settlement, is_survival_expense: it.is_survival_expense,
            debit_envelope_id: it.envelope_id || undefined,
            ...loanFields,
            ...currencyFields,
          })
        }
        if (result?.error) {
          setBatchError(`Error en "${it.concept || it.vendor || it.type}": ${result.error}`)
          setBatchSaving(false)
          return
        }
        if (!resolvedLoanId && result?.loan_id) resolvedLoanId = result.loan_id
      }
      setBatchSaving(false)
      close()
    })
  }

  function saveReceipt() {
    setReceiptError(null)
    if (receiptItems.length === 0) { setReceiptError('Agregá al menos un ítem'); return }
    setReceiptSaving(true)
    startTransition(async () => {
      const result = await createReceiptTransactions({
        date: receiptDate,
        vendor: receiptVendor,
        items: receiptItems.map(it => ({ concept: it.concept, amount: it.amount, category_code: it.category_code || undefined })),
        debit_envelope_id: receiptEnvelopeId || undefined,
      })
      setReceiptSaving(false)
      if (result?.error) { setReceiptError(result.error); return }
      close()
    })
  }

  // All active envelopes — shown in every dropdown so users can assign to any level
  const leafEnvelopes = envelopes

  // Auto-derive all classification flags from selected category
  useEffect(() => {
    if (!categoryCode) {
      setIsPassive(false); setIsSettlement(false); setIsSurvival(false)
      return
    }
    const cat = categories.find(c => c.code === categoryCode)
    if (!cat) return
    if (cat.group_gasto && cat.group_gasto !== 'na') setExpenseGroup(cat.group_gasto)
    setIsPassive(cat.is_passive_income)
    setIsSettlement(cat.is_settlement)
    setIsSurvival(cat.is_survival_expense)
  }, [categoryCode, categories])

  // Duplicate detection: debounce check when amount + vendor/concept are filled
  useEffect(() => {
    if (aiMode || dupDismissed) return
    if (type !== 'gasto' && type !== 'ingreso') { setDupHits([]); return }
    const amtNum = currency === 'USD'
      ? (parseFloat(amountUSD || '0') * parseFloat(fxRate || '0'))
      : parseFloat(amount || '0')
    if (!amtNum || amtNum <= 0 || (!vendor.trim() && !concept.trim())) { setDupHits([]); return }
    setDupDismissed(false)
    const timer = setTimeout(async () => {
      const hits = await checkDuplicateTransaction({
        date, amount: amtNum, vendor, concept,
        movement_type: type === 'gasto' ? 'expense' : 'income',
      })
      setDupHits(hits)
    }, 600)
    return () => clearTimeout(timer)
  }, [date, amount, amountUSD, fxRate, vendor, concept, type, currency])

  useEffect(() => {
    if (!open) return
    // iOS Safari ignores overflow:hidden on body for touch events.
    // position:fixed + stored scrollY is the only reliable cross-browser lock.
    const scrollY = window.scrollY
    document.body.style.position = 'fixed'
    document.body.style.top = `-${scrollY}px`
    document.body.style.left = '0'
    document.body.style.right = '0'
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.position = ''
      document.body.style.top = ''
      document.body.style.left = ''
      document.body.style.right = ''
      document.body.style.overflow = ''
      window.scrollTo(0, scrollY)
    }
  }, [open])

  function reset() {
    setType('gasto'); setDate(today()); setAmount(''); setNotes('')
    setCurrency('CRC'); setAmountUSD(''); setFxRate('')
    setVendor(''); setConcept(''); setCategoryCode(''); setExpenseGroup('personal')
    setIsPassive(false); setPassiveKind('cobrado'); setIsSettlement(false); setIsSurvival(false)
    setSaldoMode(false); setSaldoActual('')
    setEnvelopeId(''); setFromEnvelopeId(''); setToEnvelopeId('')
    setInvestmentBucketId('')
    setShowBucketWarning(false); setBucketWarningAcked(false)
    setAhorroVendor(''); setAhorroConcepto('')
    setDebitEnvelope(''); setLoanMode(''); setNewLoanDesc(''); setMortgageLoanId(''); setLoanBalAfter(''); setLoanPaymentType('normal')
    setError(null)
    setHiLinkItemId(null)
    // reset AI state
    setAiMode(false); setAiText(''); setAiFile(null); setAiMessages([])
    setAiQuestion(null); setAiAnswer(''); setAiLoading(false)
    setAiError(null); setAiPrefilled(false)
    setDupHits([]); setDupDismissed(false)
    setShowOpcionales(false)
    // reset receipt state
    setReceiptMode(false); setReceiptVendor(''); setReceiptDate(today())
    setReceiptItems([]); setReceiptParsedTotal(0); setReceiptError(null); setReceiptEnvelopeId('')
    // reset batch state
    setBatchMode(false); setBatchItems([]); setBatchError(null)
    setBatchLoanMode(''); setBatchNewLoanDesc('')
  }

  function close() { reset(); setOpen(false) }

  function handleFileSelect(file: File | undefined | null, kind: 'image' | 'pdf') {
    if (!file) return
    const maxBytes = 5 * 1024 * 1024 // 5 MB
    if (file.size > maxBytes) { setAiError('Archivo demasiado grande (máx 5 MB)'); return }
    const reader = new FileReader()
    reader.onload = e => {
      const result = e.target?.result as string
      const base64 = result.split(',')[1]
      setAiFile({ data: base64, type: file.type, name: file.name })
      setAiError(null)
    }
    reader.readAsDataURL(file)
  }

  async function analyzeWithAI() {
    const userText = aiQuestion ? aiAnswer.trim() : aiText.trim()
    if (!userText && !aiFile) { setAiError('Escribí algo o subí un archivo.'); return }
    setAiLoading(true); setAiError(null)

    const newMessages: { role: 'user' | 'assistant'; content: string }[] = [
      ...aiMessages,
      { role: 'user', content: userText || (aiFile ? `Analizá este ${aiFile.type.startsWith('image') ? 'recibo' : 'PDF'}.` : '') },
    ]

    try {
      const res = await fetch('/api/ai-entry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: newMessages,
          fileData: aiFile?.data,
          fileType: aiFile?.type,
          categories,
          envelopes,
          valorizacionBuckets: buckets
            .filter((b): b is InvestmentBucket & { currentBalance: number } => b.currentBalance !== undefined)
            .map(b => ({ id: b.id, name: b.name, currentBalance: b.currentBalance })),
        }),
      })

      if (!res.ok) {
        const txt = await res.text()
        setAiError(`Error ${res.status}: ${txt}`)
        setAiLoading(false)
        return
      }

      const data = await res.json() as {
        status: 'complete' | 'multi' | 'batch' | 'question' | 'error'
        fields?: Record<string, unknown>
        partial?: Record<string, unknown>
        question?: string
        message?: string
        vendor?: string
        date?: string
        total?: number
        items?: { concept?: string; amount?: number; category_code?: string }[]
        transactions?: Record<string, unknown>[]
      }

      if (data.status === 'batch' && Array.isArray(data.transactions)) {
        const items: BatchItem[] = data.transactions.map((t): BatchItem => {
          const txType: BatchTxType = t.type === 'ingreso' ? 'ingreso' : t.type === 'ahorro' ? 'ahorro' : 'gasto'
          const concept = typeof t.concept === 'string' ? t.concept : ''
          const aiCat = typeof t.category_code === 'string' ? t.category_code : ''
          const resolveType = txType === 'ingreso' ? 'income' : 'expense'
          return {
            type: txType,
            date: typeof t.date === 'string' ? t.date : today(),
            amount: typeof t.amount === 'number' ? t.amount : 0,
            currency: t.currency === 'USD' ? 'USD' : 'CRC',
            vendor: typeof t.vendor === 'string' ? t.vendor : '',
            concept,
            category_code: txType === 'ahorro' ? '' : (aiCat || (concept ? resolveCategory(concept, resolveType) : '')),
            envelope_id: typeof t.envelope_id === 'string' ? t.envelope_id : '',
            is_passive_income: typeof t.is_passive_income === 'boolean' ? t.is_passive_income : false,
            is_settlement: typeof t.is_settlement === 'boolean' ? t.is_settlement : false,
            is_survival_expense: typeof t.is_survival_expense === 'boolean' ? t.is_survival_expense : false,
          }
        }).filter(it => it.amount > 0)
        setBatchItems(items)
        setBatchMode(true)
        setAiMode(false)
        setAiMessages([])
        setAiQuestion(null)
      } else if (data.status === 'multi' && Array.isArray(data.items)) {
        setReceiptVendor(typeof data.vendor === 'string' ? data.vendor : '')
        setReceiptDate(typeof data.date === 'string' ? data.date : today())
        setReceiptParsedTotal(typeof data.total === 'number' ? data.total : 0)
        setReceiptItems(data.items
          .filter((it): it is { concept: string; amount: number; category_code?: string } =>
            typeof it.concept === 'string' && typeof it.amount === 'number')
          .map(it => ({
            concept: it.concept,
            amount: it.amount,
            category_code: it.category_code || resolveCategory(it.concept, 'expense'),
          })))
        setReceiptMode(true)
        setAiMode(false)
        setAiMessages([])
        setAiQuestion(null)
      } else if (data.status === 'complete' && data.fields) {
        const f = data.fields
        if (typeof f.type === 'string') setType(f.type as TxEntryType)
        if (typeof f.date === 'string') setDate(f.date)
        if (typeof f.amount === 'number') setAmount(String(f.amount))
        if (f.currency === 'USD') setCurrency('USD'); else setCurrency('CRC')
        if (typeof f.vendor === 'string') setVendor(f.vendor)
        if (typeof f.concept === 'string') setConcept(f.concept)
        {
          const aiCat = typeof f.category_code === 'string' ? f.category_code : ''
          const txT = f.type === 'ingreso' ? 'income' : 'expense'
          const resolved = aiCat || (typeof f.concept === 'string' ? resolveCategory(f.concept, txT) : '')
          if (resolved) setCategoryCode(resolved)
        }
        if (typeof f.is_passive_income === 'boolean') setIsPassive(f.is_passive_income)
        if (typeof f.is_settlement === 'boolean') setIsSettlement(f.is_settlement)
        if (typeof f.is_survival_expense === 'boolean') setIsSurvival(f.is_survival_expense)
        if (typeof f.envelope_id === 'string') setEnvelopeId(f.envelope_id)
        // "Dijo el saldo actual de un fondo" — route it through the same
        // saldo-actual mechanism the manual toggle uses, instead of treating
        // bucket_balance_amount as a plain transaction amount.
        if (typeof f.bucket_balance_id === 'string' && typeof f.bucket_balance_amount === 'number') {
          const bucket = buckets.find(b => b.id === f.bucket_balance_id)
          if (bucket?.currentBalance !== undefined) {
            setType('ingreso')
            setInvestmentBucketId(bucket.id)
            setIsPassive(true)
            setPassiveKind('valorizacion')
            setSaldoMode(true)
            setSaldoActual(String(f.bucket_balance_amount))
            if (!f.concept && bucket.valorizacionConcept) setConcept(bucket.valorizacionConcept)
          }
        }
        setAiPrefilled(true)
        setAiMode(false)
        setAiMessages([])
        setAiQuestion(null)
      } else if (data.status === 'question' && data.question) {
        // apply any partial fields quietly
        const p = data.partial ?? {}
        if (typeof p.type === 'string') setType(p.type as TxEntryType)
        if (typeof p.amount === 'number') setAmount(String(p.amount))
        if (typeof p.vendor === 'string') setVendor(p.vendor)
        setAiMessages([...newMessages, { role: 'assistant', content: data.question }])
        setAiQuestion(data.question)
        setAiAnswer('')
      } else {
        setAiError(data.message ?? 'No se pudo interpretar el input. Sé más específico o usá el formulario manual.')
      }
    } catch (err) {
      setAiError('Error de red. Intentá de nuevo.')
    }

    setAiLoading(false)
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  // Opened pre-filled by another module (e.g. "mejoras de casa" marking an
  // item done) — mirrors the AI-prefill path: fill fields, resolve a
  // category the same way AI mode does, then show the form for review.
  useEffect(() => {
    function onPrefill(e: Event) {
      const detail = (e as CustomEvent<TxEntryPrefill>).detail
      reset()
      setType('gasto')
      setDate(detail.date)
      setCurrency(detail.currency)
      if (detail.currency === 'USD') { setAmountUSD(detail.amountUSD ?? ''); setFxRate(detail.fxRate ?? '') }
      else setAmount(detail.amount ?? '')
      setConcept(detail.concept)
      if (detail.vendor) setVendor(detail.vendor)
      if (detail.debitEnvelopeId) setDebitEnvelope(detail.debitEnvelopeId)
      const resolved = resolveCategory(detail.concept, 'expense')
      if (resolved) setCategoryCode(resolved)
      if (detail.linkHomeImprovementItemId) setHiLinkItemId(detail.linkHomeImprovementItemId)
      setShowOpcionales(true)
      setOpen(true)
    }
    window.addEventListener(OPEN_TX_ENTRY_EVENT, onPrefill)
    return () => window.removeEventListener(OPEN_TX_ENTRY_EVENT, onPrefill)
  }, [])

  function needsBucketConfirmation() {
    return type === 'ingreso' && isSettlement && !investmentBucketId && !bucketWarningAcked
  }

  // Compute CRC amount when user enters USD amount + rate
  const crcFromUSD = amountUSD && fxRate
    ? (parseFloat(amountUSD) * parseFloat(fxRate)).toFixed(0)
    : ''

  const selectedBucket = buckets.find(b => b.id === investmentBucketId)
  const canUseSaldoMode = isPassive && passiveKind === 'valorizacion' && selectedBucket?.currentBalance !== undefined
  // Derived rather than mirrored into state: if the bucket/passiveKind
  // selection changes out from under an active saldo-mode entry (e.g. bucket
  // deselected), this just goes back to false on its own — nothing to reset.
  const saldoModeActive = saldoMode && canUseSaldoMode
  // Signed — a drop in value is a legitimate negative valorización (movement_type
  // stays null either way), not a separate "gasto" entry.
  const saldoDelta = saldoModeActive && saldoActual.trim()
    ? parseFloat(saldoActual) - (selectedBucket!.currentBalance as number)
    : null

  // Mirrors the same balance debit the /prestamos "Registrar pago" flow does —
  // selecting a préstamo bancario used to only tag the tx (loan_id), never
  // actually debiting loans.current_balance.
  async function linkLoanIfNeeded(txId: string | undefined, amtCRC: number) {
    if (!txId || !mortgageLoanId) return
    const loan = mortgageLoans.find(l => l.id === mortgageLoanId)
    if (!loan) return
    const loanAmount = loan.currency_code === 'USD' && currency === 'USD'
      ? parseFloat(amountUSD || '0')
      : amtCRC
    const balanceBefore = Number(loan.current_balance)
    const balanceAfter = loanBalAfter.trim()
      ? parseFloat(loanBalAfter)
      : Math.max(0, balanceBefore - loanAmount)
    await linkTransactionToLoan(txId, mortgageLoanId, {
      payment_date: date,
      payment_type: loanPaymentType,
      amount: loanAmount,
      balance_before: balanceBefore,
      balance_after: balanceAfter,
      rate_applied: Number(loan.interest_rate ?? 0),
      notes: notes || undefined,
    })
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)

    const amtCRC = saldoModeActive && saldoDelta !== null
      ? saldoDelta
      : (currency === 'USD' ? parseFloat(crcFromUSD || '0') : parseFloat(amount))
    if (saldoModeActive) {
      if (saldoDelta === null || Number.isNaN(saldoDelta) || saldoDelta === 0) { setError('Ingresá el saldo actual (tiene que ser distinto al registrado)'); return }
    } else if (!amtCRC || amtCRC <= 0) { setError('Monto inválido'); return }
    if (needsBucketConfirmation()) { setShowBucketWarning(true); return }

    startTransition(async () => {
      let result: { error: string | null; id?: string } | undefined

      if (type === 'gasto') {
        result = await createTransaction({
          type: 'gasto', date, amount: amtCRC,
          currency_code: currency,
          amount_usd: currency === 'USD' ? parseFloat(amountUSD) : undefined,
          exchange_rate_used: currency === 'USD' ? parseFloat(fxRate) : undefined,
          vendor, concept,
          expense_group: expenseGroup || 'na',
          category_code: categoryCode || undefined,
          is_settlement: isSettlement,
          is_survival_expense: isSurvival,
          notes: notes || undefined,
          debit_envelope_id: debitEnvelopeId || undefined,
          investment_bucket_id: investmentBucketId || undefined,
          loan_id: loanMode && loanMode !== 'new' ? loanMode : undefined,
          new_loan_description: loanMode === 'new' ? (newLoanDesc.trim() || concept.trim() || vendor.trim() || undefined) : undefined,
          mortgage_loan_id: mortgageLoanId || undefined,
        })
        if (!result.error) await linkLoanIfNeeded(result.id, amtCRC)
      } else if (type === 'ingreso') {
        result = await createTransaction({
          type: 'ingreso', date, amount: amtCRC,
          currency_code: currency,
          amount_usd: currency === 'USD' ? parseFloat(amountUSD) : undefined,
          exchange_rate_used: currency === 'USD' ? parseFloat(fxRate) : undefined,
          vendor, concept,
          category_code: categoryCode || undefined,
          is_passive_income: isPassive,
          is_valorizacion: isPassive && passiveKind === 'valorizacion',
          is_settlement: isSettlement,
          investment_bucket_id: investmentBucketId || undefined,
          notes: notes || undefined,
          credit_envelope_id: creditEnvelopeId || undefined,
          loan_id: loanMode && loanMode !== 'new' ? loanMode : undefined,
          new_loan_description: loanMode === 'new' ? (newLoanDesc.trim() || concept.trim() || vendor.trim() || undefined) : undefined,
          mortgage_loan_id: mortgageLoanId || undefined,
        })
      } else if (type === 'ahorro') {
        if (!envelopeId) { setError('Seleccioná un sobre'); return }
        result = await createTransaction({
          type: 'ahorro', date, amount: amtCRC,
          envelope_id: envelopeId,
          vendor: ahorroVendor || undefined,
          concept: ahorroConcepto || undefined,
          notes: notes || undefined,
        })
      } else if (type === 'traslado') {
        if (!fromEnvelopeId || !toEnvelopeId) { setError('Seleccioná origen y destino'); return }
        result = await createTransaction({
          type: 'traslado', date, amount: amtCRC,
          from_envelope_id: fromEnvelopeId,
          to_envelope_id: toEnvelopeId,
          notes: notes || undefined,
        })
      }

      if (result?.error) { setError(result.error); return }
      if (hiLinkItemId && result?.id) await linkHomeImprovementLedgerTx(hiLinkItemId, result.id)
      close()
    })
  }

  function submitNext(e: React.MouseEvent) {
    e.preventDefault()
    setError(null)

    const amtCRC = saldoModeActive && saldoDelta !== null
      ? saldoDelta
      : (currency === 'USD' ? parseFloat(crcFromUSD || '0') : parseFloat(amount))
    if (saldoModeActive) {
      if (saldoDelta === null || Number.isNaN(saldoDelta) || saldoDelta === 0) { setError('Ingresá el saldo actual (tiene que ser distinto al registrado)'); return }
    } else if (!amtCRC || amtCRC <= 0) { setError('Monto inválido'); return }
    if (needsBucketConfirmation()) { setShowBucketWarning(true); return }

    startTransition(async () => {
      let result: { error: string | null; id?: string } | undefined

      if (type === 'gasto') {
        result = await createTransaction({
          type: 'gasto', date, amount: amtCRC,
          currency_code: currency,
          amount_usd: currency === 'USD' ? parseFloat(amountUSD) : undefined,
          exchange_rate_used: currency === 'USD' ? parseFloat(fxRate) : undefined,
          vendor, concept,
          expense_group: expenseGroup || 'na',
          category_code: categoryCode || undefined,
          is_settlement: isSettlement,
          is_survival_expense: isSurvival,
          notes: notes || undefined,
          debit_envelope_id: debitEnvelopeId || undefined,
          investment_bucket_id: investmentBucketId || undefined,
          loan_id: loanMode && loanMode !== 'new' ? loanMode : undefined,
          new_loan_description: loanMode === 'new' ? (newLoanDesc.trim() || concept.trim() || vendor.trim() || undefined) : undefined,
          mortgage_loan_id: mortgageLoanId || undefined,
        })
        if (!result.error) await linkLoanIfNeeded(result.id, amtCRC)
      } else if (type === 'ingreso') {
        result = await createTransaction({
          type: 'ingreso', date, amount: amtCRC,
          currency_code: currency,
          amount_usd: currency === 'USD' ? parseFloat(amountUSD) : undefined,
          exchange_rate_used: currency === 'USD' ? parseFloat(fxRate) : undefined,
          vendor, concept,
          category_code: categoryCode || undefined,
          is_passive_income: isPassive,
          is_valorizacion: isPassive && passiveKind === 'valorizacion',
          is_settlement: isSettlement,
          investment_bucket_id: investmentBucketId || undefined,
          notes: notes || undefined,
          credit_envelope_id: creditEnvelopeId || undefined,
          loan_id: loanMode && loanMode !== 'new' ? loanMode : undefined,
          new_loan_description: loanMode === 'new' ? (newLoanDesc.trim() || concept.trim() || vendor.trim() || undefined) : undefined,
          mortgage_loan_id: mortgageLoanId || undefined,
        })
      } else if (type === 'ahorro') {
        if (!envelopeId) { setError('Seleccioná un sobre'); return }
        result = await createTransaction({
          type: 'ahorro', date, amount: amtCRC,
          envelope_id: envelopeId,
          vendor: ahorroVendor || undefined,
          concept: ahorroConcepto || undefined,
          notes: notes || undefined,
        })
      } else if (type === 'traslado') {
        if (!fromEnvelopeId || !toEnvelopeId) { setError('Seleccioná origen y destino'); return }
        result = await createTransaction({
          type: 'traslado', date, amount: amtCRC,
          from_envelope_id: fromEnvelopeId,
          to_envelope_id: toEnvelopeId,
          notes: notes || undefined,
        })
      }

      if (result?.error) { setError(result.error); return }
      if (hiLinkItemId && result?.id) await linkHomeImprovementLedgerTx(hiLinkItemId, result.id)
      reset()
    })
  }

  const inputCls = 'w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 py-2 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40'
  const lbl = 'block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1'

  return (
    <>
      {/* FAB */}
      <button
        onClick={() => setOpen(true)}
        className="fixed bottom-20 right-4 md:bottom-6 md:right-6 z-40 w-12 h-12 rounded-full bg-[#a3e635] text-black flex items-center justify-center shadow-lg hover:bg-[#b4f040] transition-colors"
        aria-label="Registrar movimiento"
      >
        <Plus size={22} strokeWidth={3} />
      </button>

      {/* Backdrop + Panel */}
      {open && (
        <div className="fixed inset-0 z-[200] flex items-end md:items-center justify-center overflow-hidden">
          <div
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            onClick={close}
            onTouchMove={e => e.preventDefault()}
          />

          <div className="relative w-full md:max-w-lg bg-[#0d120d] border border-[#a3e635]/[0.12] rounded-t-2xl md:rounded-2xl flex flex-col h-[90dvh] md:h-auto md:max-h-[90vh]">
          <div className="overflow-y-auto overscroll-contain flex-1 p-5 space-y-4">

            {/* Header */}
            <div className="flex items-center justify-between">
              <p className="text-[9px] font-black text-[#a3e635]/50 uppercase tracking-[0.18em]">Nuevo movimiento</p>
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-0.5 bg-white/[0.04] rounded-lg p-0.5 border border-white/[0.06]">
                  <button type="button"
                    onClick={() => { setAiMode(false); setAiError(null); setReceiptMode(false); setBatchMode(false) }}
                    className={`px-2.5 py-1 rounded-md text-[10px] font-black transition-all ${!aiMode && !receiptMode && !batchMode ? 'bg-white/[0.10] text-white' : 'text-zinc-600 hover:text-zinc-400'}`}>
                    Manual
                  </button>
                  <button type="button"
                    onClick={() => { setAiMode(true); setAiError(null); setReceiptMode(false); setBatchMode(false) }}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-black transition-all ${aiMode && !receiptMode && !batchMode ? 'bg-[#a3e635]/20 text-[#a3e635]' : 'text-zinc-600 hover:text-zinc-400'}`}>
                    <Sparkles size={10} />
                    IA
                  </button>
                </div>
                <button onClick={close} className="text-zinc-600 hover:text-zinc-300 transition-colors"><X size={16} /></button>
              </div>
            </div>

            {/* ── AI panel ── */}
            {aiMode && !receiptMode && !batchMode && (
              <div className="space-y-3">
                {aiQuestion && (
                  <div className="flex gap-2 bg-[#a3e635]/[0.08] border border-[#a3e635]/20 rounded-xl p-3">
                    <Sparkles size={14} className="text-[#a3e635] mt-0.5 flex-shrink-0" />
                    <p className="text-sm text-[#a3e635]/90 leading-snug">{aiQuestion}</p>
                  </div>
                )}
                <div>
                  <label className={lbl}>{aiQuestion ? 'Tu respuesta' : 'Describí la transacción'}</label>
                  <textarea
                    value={aiQuestion ? aiAnswer : aiText}
                    onChange={e => aiQuestion ? setAiAnswer(e.target.value) : setAiText(e.target.value)}
                    placeholder={aiQuestion ? 'Escribí tu respuesta…' : 'Ej: "Pagué ₡15,000 en Spoon por almuerzo" o pegá el texto de un recibo…'}
                    rows={3}
                    className={`${inputCls} resize-none`}
                  />
                </div>
                {!aiQuestion && (
                  <div>
                    <label className={lbl}>O subí un archivo</label>
                    <div className="flex flex-wrap gap-2">
                      <button type="button"
                        onClick={() => imgInputRef.current?.click()}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200 text-xs font-medium transition-colors">
                        <Camera size={13} /> Tomar foto
                      </button>
                      <button type="button"
                        onClick={() => galleryInputRef.current?.click()}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200 text-xs font-medium transition-colors">
                        <FileText size={13} /> Galería / PDF
                      </button>
                      {/* capture="environment" opens rear camera directly on mobile */}
                      <input ref={imgInputRef} type="file" accept="image/*" capture="environment" className="hidden"
                        onChange={e => handleFileSelect(e.target.files?.[0], 'image')} />
                      <input ref={galleryInputRef} type="file" accept="image/*,.pdf,application/pdf" className="hidden"
                        onChange={e => handleFileSelect(e.target.files?.[0], e.target.files?.[0]?.type === 'application/pdf' ? 'pdf' : 'image')} />
                      <input ref={pdfInputRef} type="file" accept=".pdf,application/pdf" className="hidden"
                        onChange={e => handleFileSelect(e.target.files?.[0], 'pdf')} />
                    </div>
                    {aiFile && (
                      <div className="flex items-center gap-2 mt-2">
                        <span className="text-[11px] text-zinc-400 truncate max-w-[200px]">{aiFile.name}</span>
                        <button type="button" onClick={() => setAiFile(null)}
                          className="text-zinc-600 hover:text-zinc-300 transition-colors"><X size={11} /></button>
                      </div>
                    )}
                  </div>
                )}
                {aiError && (
                  <p className="text-xs text-rose-400 bg-rose-400/10 rounded-lg px-3 py-2">{aiError}</p>
                )}
                <button type="button" onClick={analyzeWithAI} disabled={aiLoading}
                  className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-[#a3e635]/20 border border-[#a3e635]/30 text-[#a3e635] text-sm font-black hover:bg-[#a3e635]/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                  {aiLoading
                    ? <><Loader2 size={14} className="animate-spin" /> Analizando…</>
                    : <><Sparkles size={14} /> {aiQuestion ? 'Responder →' : 'Analizar →'}</>
                  }
                </button>
              </div>
            )}

            {/* ── Receipt review (multi-item) ── */}
            {receiptMode && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 bg-[#a3e635]/[0.08] border border-[#a3e635]/20 rounded-xl p-3">
                  <Sparkles size={14} className="text-[#a3e635] flex-shrink-0" />
                  <p className="text-xs text-[#a3e635]/90 leading-snug">
                    Recibo detectado con {receiptItems.length} ítems — revisá y corregí antes de guardar. Se crea 1 transacción por ítem, todas vinculadas al recibo.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={lbl}>Comercio</label>
                    <input type="text" value={receiptVendor} onChange={e => setReceiptVendor(e.target.value)}
                      placeholder="AutoMercado…" className={inputCls} />
                  </div>
                  <div>
                    <label className={lbl}>Fecha</label>
                    <input type="date" value={receiptDate} onChange={e => setReceiptDate(e.target.value)} className={inputCls} />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className={lbl}>Ítems ({receiptItems.length})</label>
                    <button type="button" onClick={addReceiptItem}
                      className="text-[10px] font-black text-[#a3e635]/70 hover:text-[#a3e635] transition-colors">
                      + Ítem
                    </button>
                  </div>
                  <div className="space-y-2 max-h-[40vh] overflow-y-auto pr-0.5">
                    {receiptItems.map((it, i) => (
                      <div key={i} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-2.5 space-y-1.5">
                        <div className="flex gap-1.5">
                          <input type="text" value={it.concept}
                            onChange={e => updateReceiptItem(i, { concept: e.target.value })}
                            placeholder="Concepto"
                            className="flex-1 min-w-0 bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
                          <input type="number" min="0" step="any" value={it.amount || ''}
                            onChange={e => updateReceiptItem(i, { amount: parseFloat(e.target.value) || 0 })}
                            placeholder="₡"
                            className="w-24 shrink-0 bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
                          <button type="button" onClick={() => removeReceiptItem(i)}
                            className="shrink-0 px-1.5 text-zinc-600 hover:text-rose-400 transition-colors">
                            <X size={13} />
                          </button>
                        </div>
                        <CategorySelect categories={categories} value={it.category_code}
                          onChange={v => updateReceiptItem(i, { category_code: v })}
                          typeFilter="expense"
                          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#a3e635]/40" />
                      </div>
                    ))}
                    {receiptItems.length === 0 && (
                      <p className="text-xs text-zinc-600 text-center py-4">Sin ítems — agregá uno con &quot;+ Ítem&quot;.</p>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between px-1">
                  <span className="text-xs text-zinc-500">Suma de ítems</span>
                  <span className={`text-sm font-black tabular-nums ${
                    receiptParsedTotal > 0 && Math.abs(receiptItemsTotal - receiptParsedTotal) > 1 ? 'text-amber-400' : 'text-zinc-200'
                  }`}>
                    ₡{receiptItemsTotal.toLocaleString('es-CR')}
                  </span>
                </div>
                {receiptParsedTotal > 0 && Math.abs(receiptItemsTotal - receiptParsedTotal) > 1 && (
                  <p className="text-[10px] text-amber-400 px-1">
                    El recibo dice ₡{receiptParsedTotal.toLocaleString('es-CR')} — revisá que los ítems sumen bien (puede haber impuestos o algo sin desglosar).
                  </p>
                )}

                {leafEnvelopes.length > 0 && (
                  <div>
                    <label className={lbl}>Sobre de origen <span className="text-zinc-700 normal-case tracking-normal">(opcional)</span></label>
                    <select value={receiptEnvelopeId} onChange={e => setReceiptEnvelopeId(e.target.value)} className={inputCls}>
                      <option value="">Sin sobre (solo registra el gasto)</option>
                      {leafEnvelopes.map(env => (
                        <option key={env.id} value={env.id}>{envelopeLabel(env, leafEnvelopes)}</option>
                      ))}
                    </select>
                  </div>
                )}

                {receiptError && (
                  <p className="text-xs text-rose-400 bg-rose-400/10 rounded-lg px-3 py-2">{receiptError}</p>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => { setReceiptMode(false); setReceiptItems([]) }}
                    className="py-3 rounded-xl bg-white/[0.06] border border-white/[0.10] text-white text-sm font-black tracking-wide hover:bg-white/[0.10] transition-colors">
                    Cancelar
                  </button>
                  <button type="button" onClick={saveReceipt} disabled={receiptSaving || receiptItems.length === 0}
                    className="py-3 rounded-xl bg-[#a3e635] text-black text-sm font-black tracking-wide hover:bg-[#b4f040] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                    {receiptSaving ? 'Guardando…' : `Guardar ${receiptItems.length} ítems`}
                  </button>
                </div>
              </div>
            )}

            {/* ── Batch review (several independent transactions) ── */}
            {batchMode && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 bg-[#a3e635]/[0.08] border border-[#a3e635]/20 rounded-xl p-3">
                  <Sparkles size={14} className="text-[#a3e635] flex-shrink-0" />
                  <p className="text-xs text-[#a3e635]/90 leading-snug">
                    {batchItems.length} transacciones independientes detectadas — revisá y corregí antes de guardar.
                  </p>
                </div>

                <div>
                  <label className={lbl}>
                    Autopréstamo <span className="text-zinc-700 normal-case tracking-normal">(aplica a todas las líneas de gasto/ingreso)</span>
                  </label>
                  <select value={batchLoanMode} onChange={e => setBatchLoanMode(e.target.value)} className={inputCls}>
                    <option value="">— ninguno —</option>
                    <option value="new">+ Crear nuevo</option>
                    {loans.map(l => {
                      const remaining = Number(l.original_amount) - Number(l.amount_repaid)
                      return (
                        <option key={l.id} value={l.id}>
                          {l.description} · ₡{Math.round(remaining).toLocaleString('es-CR')} pendiente
                        </option>
                      )
                    })}
                  </select>
                  {batchLoanMode === 'new' && (
                    <input type="text" value={batchNewLoanDesc} onChange={e => setBatchNewLoanDesc(e.target.value)}
                      placeholder="Nombre del nuevo autopréstamo" className={`mt-1.5 ${inputCls}`} />
                  )}
                </div>

                <div className="flex items-center justify-between mb-1.5">
                  <label className={lbl}>Transacciones ({batchItems.length})</label>
                  <button type="button" onClick={addBatchItem}
                    className="text-[10px] font-black text-[#a3e635]/70 hover:text-[#a3e635] transition-colors">
                    + Transacción
                  </button>
                </div>
                <div className="space-y-2 max-h-[48vh] overflow-y-auto pr-0.5">
                  {batchItems.map((it, i) => (
                    <div key={i} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-2.5 space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <div className="flex items-center gap-0.5 bg-white/[0.04] rounded-lg p-0.5 border border-white/[0.08] shrink-0">
                          {(['gasto', 'ingreso', 'ahorro'] as BatchTxType[]).map(t => (
                            <button key={t} type="button"
                              onClick={() => updateBatchItem(i, { type: t, category_code: t === 'ahorro' ? '' : it.category_code })}
                              className={`px-1.5 py-1 rounded-md text-[9px] font-black uppercase transition-all ${
                                it.type === t ? 'bg-[#a3e635]/20 text-[#a3e635]' : 'text-zinc-600 hover:text-zinc-400'
                              }`}>
                              {t === 'gasto' ? 'Gasto' : t === 'ingreso' ? 'Ingreso' : 'Ahorro'}
                            </button>
                          ))}
                        </div>
                        <input type="date" value={it.date} onChange={e => updateBatchItem(i, { date: e.target.value })}
                          className="w-[118px] shrink-0 bg-white/[0.04] border border-white/[0.08] rounded-lg px-2 py-1.5 text-[11px] text-white focus:outline-none focus:border-[#a3e635]/40" />
                        <button type="button" onClick={() => removeBatchItem(i)}
                          className="ml-auto shrink-0 px-1.5 text-zinc-600 hover:text-rose-400 transition-colors">
                          <X size={13} />
                        </button>
                      </div>
                      <div className="flex gap-1.5">
                        <input type="text" value={it.type === 'ahorro' ? it.concept : it.vendor}
                          onChange={e => updateBatchItem(i, it.type === 'ahorro' ? { concept: e.target.value } : { vendor: e.target.value })}
                          placeholder={it.type === 'ahorro' ? 'Concepto' : 'Comercio / fuente'}
                          className="flex-1 min-w-0 bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
                        <input type="number" min="0" step="any" value={it.amount || ''}
                          onChange={e => updateBatchItem(i, { amount: parseFloat(e.target.value) || 0 })}
                          placeholder={it.currency === 'USD' ? '$' : '₡'}
                          className="w-24 shrink-0 bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
                      </div>
                      {it.type !== 'ahorro' && (
                        <input type="text" value={it.concept} onChange={e => updateBatchItem(i, { concept: e.target.value })}
                          placeholder="Concepto"
                          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40" />
                      )}
                      {it.type === 'ahorro' ? (
                        <select value={it.envelope_id} onChange={e => updateBatchItem(i, { envelope_id: e.target.value })}
                          className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#a3e635]/40">
                          <option value="">— elegí el sobre —</option>
                          {leafEnvelopes.map(env => (
                            <option key={env.id} value={env.id}>{envelopeLabel(env, leafEnvelopes)}</option>
                          ))}
                        </select>
                      ) : (
                        <>
                          <CategorySelect categories={categories} value={it.category_code}
                            onChange={v => updateBatchItem(i, { category_code: v })}
                            typeFilter={it.type === 'ingreso' ? 'income' : 'expense'}
                            className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#a3e635]/40" />
                          <select value={it.envelope_id} onChange={e => updateBatchItem(i, { envelope_id: e.target.value })}
                            className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-400 focus:outline-none focus:border-[#a3e635]/40">
                            <option value="">{it.type === 'ingreso' ? 'Crédito a sobre (opcional)' : 'Débito de sobre (opcional)'}</option>
                            {leafEnvelopes.map(env => (
                              <option key={env.id} value={env.id}>{envelopeLabel(env, leafEnvelopes)}</option>
                            ))}
                          </select>
                        </>
                      )}
                    </div>
                  ))}
                  {batchItems.length === 0 && (
                    <p className="text-xs text-zinc-600 text-center py-4">Sin transacciones — agregá una con &quot;+ Transacción&quot;.</p>
                  )}
                </div>

                {batchError && (
                  <p className="text-xs text-rose-400 bg-rose-400/10 rounded-lg px-3 py-2">{batchError}</p>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => { setBatchMode(false); setBatchItems([]); setBatchLoanMode(''); setBatchNewLoanDesc('') }}
                    className="py-3 rounded-xl bg-white/[0.06] border border-white/[0.10] text-white text-sm font-black tracking-wide hover:bg-white/[0.10] transition-colors">
                    Cancelar
                  </button>
                  <button type="button" onClick={saveBatch} disabled={batchSaving || batchItems.length === 0}
                    className="py-3 rounded-xl bg-[#a3e635] text-black text-sm font-black tracking-wide hover:bg-[#b4f040] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                    {batchSaving ? 'Guardando…' : `Guardar ${batchItems.length} transacciones`}
                  </button>
                </div>
              </div>
            )}

            {/* Type selector — hidden in AI mode */}
            {!aiMode && !receiptMode && !batchMode && <div className="grid grid-cols-2 gap-1.5">
              {TYPE_OPTIONS.map(opt => (
                <button key={opt.value} type="button" onClick={() => { setType(opt.value); setError(null); setInvestmentBucketId('') }}
                  className={`text-left px-3 py-2.5 rounded-xl border transition-all ${
                    type === opt.value ? 'bg-white/[0.06] border-white/[0.12]' : 'border-transparent hover:bg-white/[0.03]'
                  }`}>
                  <p className={`text-xs font-bold ${opt.color}`}>{opt.label}</p>
                  <p className="text-[9px] text-zinc-600 mt-0.5 leading-tight">{opt.desc}</p>
                </button>
              ))}
            </div>}

            {!aiMode && !receiptMode && !batchMode && <form id="tx-form" onSubmit={submit} className="space-y-3">

              {/* Revisión IA banner */}
              {aiPrefilled && (
                <div className="flex items-center gap-2 bg-[#a3e635]/[0.06] border border-[#a3e635]/20 rounded-xl px-3 py-2">
                  <Sparkles size={12} className="text-[#a3e635]/70 flex-shrink-0" />
                  <p className="text-[11px] text-[#a3e635]/70">Completado por IA — verificá los campos antes de guardar</p>
                  <button type="button" onClick={() => setAiPrefilled(false)} className="ml-auto text-zinc-600 hover:text-zinc-400 transition-colors"><X size={11} /></button>
                </div>
              )}

              {/* ── Duplicate warning ── */}
              {dupHits.length > 0 && !dupDismissed && (
                <div className="bg-amber-400/[0.08] border border-amber-400/25 rounded-xl px-3 py-2.5 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-black text-amber-400 uppercase tracking-[0.12em]">⚠ Posible duplicado</p>
                    <button type="button" onClick={() => setDupDismissed(true)} className="text-zinc-600 hover:text-zinc-300 transition-colors"><X size={11} /></button>
                  </div>
                  {dupHits.map(h => (
                    <p key={h.id} className="text-[11px] text-amber-300/80 leading-snug">
                      {h.date} · {h.vendor ?? h.concept} · ₡{Number(h.amount).toLocaleString('es-CR')}
                    </p>
                  ))}
                  <p className="text-[10px] text-zinc-600">Verificá antes de guardar o cerrá esta alerta para continuar.</p>
                </div>
              )}

              {/* ── Date + Amount ── */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={lbl}>Fecha</label>
                  <input type="date" value={date} onChange={e => setDate(e.target.value)} className={inputCls} required />
                </div>
                {type !== 'traslado' && (
                  <div>
                    <label className={lbl}>Moneda</label>
                    <div className="flex gap-1">
                      {(['CRC', 'USD'] as const).map(c => (
                        <button key={c} type="button" onClick={() => setCurrency(c)}
                          className={`flex-1 py-2 rounded-lg text-xs font-black transition-all border ${
                            currency === c ? 'bg-[#a3e635] text-black border-[#a3e635]' : 'text-zinc-500 border-white/[0.08] hover:text-zinc-300'
                          }`}>
                          {c === 'CRC' ? '₡' : '$'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Amount fields depend on currency — skipped entirely when the
                  "saldo actual" sub-mode is driving the amount instead */}
              {type === 'ingreso' && saldoModeActive ? null : (type === 'traslado' || currency === 'CRC') ? (
                <div>
                  <label className={lbl}>Monto (₡ CRC)</label>
                  <input type="number" min="0" step="any" value={amount}
                    onChange={e => setAmount(e.target.value)} placeholder="0" className={inputCls} required />
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className={lbl}>Monto (USD)</label>
                    <input type="number" min="0" step="any" value={amountUSD}
                      onChange={e => setAmountUSD(e.target.value)} placeholder="0" className={inputCls} required />
                  </div>
                  <div>
                    <label className={lbl}>Tipo de cambio</label>
                    <input type="number" min="0" step="any" value={fxRate}
                      onChange={e => setFxRate(e.target.value)} placeholder="530" className={inputCls} required />
                  </div>
                  <div>
                    <label className={lbl}>≈ CRC</label>
                    <div className={`${inputCls} text-zinc-400 pointer-events-none`}>
                      {crcFromUSD ? `₡${parseInt(crcFromUSD).toLocaleString('es-CR')}` : '—'}
                    </div>
                  </div>
                </div>
              )}

              {/* ── Gasto fields ── */}
              {type === 'gasto' && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={lbl}>Comercio / Vendor</label>
                      <input type="text" value={vendor} onChange={e => setVendor(e.target.value)}
                        placeholder="Spoon, PriceSmart…" className={inputCls} />
                    </div>
                    <div>
                      <label className={lbl}>Concepto</label>
                      <input type="text" list="catalog-expense" value={concept}
                        onChange={e => {
                          const v = e.target.value
                          setConcept(v)
                          const code = resolveCategory(v, 'expense')
                          if (code) setCategoryCode(code)
                        }}
                        onBlur={e => {
                          const code = resolveCategory(e.target.value, 'expense')
                          setCategoryCode(code)
                        }}
                        placeholder="Almuerzo, Supermercado…" className={inputCls} />
                      <datalist id="catalog-expense">
                        {CONCEPT_CATALOG.filter(e => e.type === 'expense').map(e =>
                          <option key={e.concepto} value={e.concepto} />
                        )}
                      </datalist>
                    </div>
                  </div>
                  <div>
                    <label className={lbl}>Categoría <span className="text-zinc-700 normal-case tracking-normal">(auto-asigna al elegir concepto)</span></label>
                    <CategorySelect categories={categories} value={categoryCode}
                      onChange={v => { setCategoryCode(v); if (!v) setExpenseGroup('personal'); saveMem(concept, v) }}
                      typeFilter="expense" className={inputCls} />
                  </div>
                  {!categoryCode && (
                    <div>
                      <label className={lbl}>Grupo de gasto</label>
                      <select value={expenseGroup} onChange={e => setExpenseGroup(e.target.value)} className={inputCls}>
                        <option value="personal">Personal / Discrecional</option>
                        <option value="necesario">Necesario / Esencial</option>
                        <option value="objetivos_financieros">Ahorro / Inversión</option>
                        <option value="na">Sin categoría</option>
                      </select>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setIsSurvival(v => !v)}
                      className={`text-[10px] px-2 py-0.5 rounded-full border transition-all ${
                        isSurvival
                          ? 'bg-amber-400/10 text-amber-400 border-amber-400/20'
                          : 'bg-white/[0.03] text-zinc-600 border-white/[0.06] hover:text-zinc-400'
                      }`}>
                      Gasto supervivencia
                    </button>
                    <button type="button" onClick={() => setIsSettlement(v => !v)}
                      className={`text-[10px] px-2 py-0.5 rounded-full border transition-all ${
                        isSettlement
                          ? 'bg-blue-400/10 text-blue-400 border-blue-400/20'
                          : 'bg-white/[0.03] text-zinc-600 border-white/[0.06] hover:text-zinc-400'
                      }`}>
                      Liquidacion de inversion
                    </button>
                  </div>
                </>
              )}

              {/* ── Ingreso fields ── */}
              {type === 'ingreso' && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={lbl}>Fuente / Pagador</label>
                      <input type="text" value={vendor} onChange={e => setVendor(e.target.value)}
                        placeholder="Empresa, cliente…" className={inputCls} />
                    </div>
                    <div>
                      <label className={lbl}>Descripción / Concepto</label>
                      <input type="text" list="catalog-income" value={concept}
                        onChange={e => {
                          const v = e.target.value
                          setConcept(v)
                          const code = resolveCategory(v, 'income')
                          if (code) setCategoryCode(code)
                        }}
                        onBlur={e => {
                          const code = resolveCategory(e.target.value, 'income')
                          setCategoryCode(code)
                        }}
                        placeholder="Salario, Rendimientos Farming…" className={inputCls} />
                      <datalist id="catalog-income">
                        {CONCEPT_CATALOG.filter(e => e.type === 'income').map(e =>
                          <option key={e.concepto} value={e.concepto} />
                        )}
                      </datalist>
                    </div>
                  </div>
                  <div>
                    <label className={lbl}>Categoría <span className="text-zinc-700 normal-case tracking-normal">(auto-asigna al elegir concepto)</span></label>
                    <CategorySelect categories={categories} value={categoryCode}
                      onChange={v => { setCategoryCode(v); saveMem(concept, v) }}
                      typeFilter="income" className={inputCls} />
                  </div>
                  {buckets.length > 0 && (
                    <div>
                      <label className={lbl}>
                        {isPassive ? 'Bucket de la inversión' : '¿Liquidación de inversión? Bucket origen'}
                        <span className="text-zinc-700 normal-case tracking-normal">
                          {isPassive ? ' (sin bucket no suma a ninguna inversión)' : ' (opcional)'}
                        </span>
                      </label>
                      <select
                        ref={bucketSelectRef}
                        value={investmentBucketId}
                        onChange={e => {
                          const v = e.target.value
                          setInvestmentBucketId(v)
                          // Picking a bucket only implies a liquidación for plain income.
                          // A rendimiento/valorización belongs TO the bucket — flagging it
                          // as settlement would debit the very bucket it should credit.
                          if (v && !isPassive) setIsSettlement(true)
                        }}
                        className={inputCls}>
                        <option value="">Sin bucket (solo liquidez)</option>
                        {buckets.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </select>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {!isPassive ? (
                      <button type="button" onClick={() => setIsPassive(true)}
                        className="text-[10px] px-2 py-0.5 rounded-full border transition-all bg-white/[0.03] text-zinc-600 border-white/[0.06] hover:text-zinc-400">
                        Ingreso pasivo
                      </button>
                    ) : (
                      <div className="w-full rounded-lg border border-cyan-400/20 bg-cyan-400/5 p-2.5 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-cyan-400 font-medium tracking-wide uppercase">¿Cómo recibiste este rendimiento?</span>
                          <button type="button"
                            onClick={() => { setIsPassive(false); setPassiveKind('cobrado') }}
                            className="text-[10px] text-zinc-500 hover:text-zinc-300 leading-none">✕</button>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button type="button"
                            onClick={() => setPassiveKind('cobrado')}
                            className={`text-[10px] px-2 py-1.5 rounded-md border text-left transition-all ${
                              passiveKind === 'cobrado'
                                ? 'bg-cyan-400/15 text-cyan-300 border-cyan-400/40'
                                : 'bg-white/[0.03] text-zinc-500 border-white/[0.06] hover:text-zinc-300'
                            }`}>
                            <div className="font-medium">Cobrado</div>
                            <div className="text-[9px] opacity-70 mt-0.5">llegó a tu cuenta/billetera</div>
                          </button>
                          <button type="button"
                            onClick={() => setPassiveKind('valorizacion')}
                            className={`text-[10px] px-2 py-1.5 rounded-md border text-left transition-all ${
                              passiveKind === 'valorizacion'
                                ? 'bg-purple-400/15 text-purple-300 border-purple-400/40'
                                : 'bg-white/[0.03] text-zinc-500 border-white/[0.06] hover:text-zinc-300'
                            }`}>
                            <div className="font-medium">Valorización</div>
                            <div className="text-[9px] opacity-70 mt-0.5">se reinvirtió en el fondo</div>
                          </button>
                        </div>

                        {canUseSaldoMode && (
                          <div className="pt-1 border-t border-white/[0.06] space-y-1.5">
                            <div className="flex items-center justify-between">
                              <span className="text-[9px] text-zinc-500">
                                Saldo registrado: {selectedBucket!.currentBalance!.toLocaleString('es-CR', { maximumFractionDigits: 0 })}
                              </span>
                              <button type="button"
                                onClick={() => {
                                  setSaldoMode(v => {
                                    const next = !v
                                    if (next && !concept.trim() && selectedBucket?.valorizacionConcept) setConcept(selectedBucket.valorizacionConcept)
                                    return next
                                  })
                                }}
                                className={`text-[10px] px-2 py-0.5 rounded-full border transition-all ${
                                  saldoMode
                                    ? 'bg-purple-400/15 text-purple-300 border-purple-400/40'
                                    : 'bg-white/[0.03] text-zinc-500 border-white/[0.06] hover:text-zinc-300'
                                }`}>
                                {saldoMode ? '✓ Digitando saldo actual' : 'Digitar saldo actual en vez del ajuste'}
                              </button>
                            </div>
                            {saldoMode && (
                              <div>
                                <input
                                  type="number" step="any" inputMode="decimal"
                                  value={saldoActual}
                                  onChange={e => setSaldoActual(e.target.value)}
                                  placeholder="Saldo total actual (₡)"
                                  className={inputCls}
                                />
                                {saldoDelta !== null && !Number.isNaN(saldoDelta) && (
                                  <p className={`text-[10px] mt-1 font-bold ${saldoDelta >= 0 ? 'text-[#a3e635]' : 'text-rose-400'}`}>
                                    {saldoDelta >= 0 ? '+' : ''}{saldoDelta.toLocaleString('es-CR', { maximumFractionDigits: 2 })} de {saldoDelta >= 0 ? 'rendimiento' : 'pérdida de valor'} implícito
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    <button type="button" onClick={() => setIsSettlement(v => !v)}
                      className={`text-[10px] px-2 py-0.5 rounded-full border transition-all ${
                        isSettlement
                          ? 'bg-blue-400/10 text-blue-400 border-blue-400/20'
                          : 'bg-white/[0.03] text-zinc-600 border-white/[0.06] hover:text-zinc-400'
                      }`}>
                      Liquidacion de inversion
                    </button>
                  </div>
                </>
              )}

              {/* ── Ahorro → Sobre fields ── */}
              {type === 'ahorro' && (
                <>
                  <div>
                    <label className={lbl}>Sobre destino</label>
                    <select value={envelopeId} onChange={e => setEnvelopeId(e.target.value)}
                      className={inputCls} required>
                      <option value="">Seleccioná un sobre…</option>
                      {leafEnvelopes.map(env => (
                        <option key={env.id} value={env.id}>{envelopeLabel(env, envelopes)}</option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={lbl}>Vendor <span className="text-zinc-700 normal-case tracking-normal">para portafolio (opcional)</span></label>
                      <input type="text" value={ahorroVendor} onChange={e => setAhorroVendor(e.target.value)}
                        placeholder="dominion, transcomer…" className={inputCls} />
                    </div>
                    <div>
                      <label className={lbl}>Concepto <span className="text-zinc-700 normal-case tracking-normal">(opcional)</span></label>
                      <input type="text" value={ahorroConcepto} onChange={e => setAhorroConcepto(e.target.value)}
                        placeholder="Compra cuotas…" className={inputCls} />
                    </div>
                  </div>
                  <p className="text-[9px] text-zinc-600">
                    Crea una transacción + movimiento de sobre. Si el sobre corresponde a un bucket de portafolio, ingresá el vendor exacto para que aparezca en Inversiones.
                  </p>
                </>
              )}

              {/* ── Optional side-effects + Notes (gasto / ingreso only) ── */}
              {(type === 'gasto' || type === 'ingreso') && (
                <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] overflow-hidden">
                  <button type="button" onClick={() => setShowOpcionales(v => !v)}
                    className="w-full flex items-center justify-between px-3 py-2.5 text-[9px] font-black text-zinc-500 uppercase tracking-[0.16em] hover:text-zinc-400 transition-colors">
                    Opcionales
                    <ChevronDown size={12} className={`transition-transform duration-150 ${showOpcionales ? 'rotate-180' : ''}`} />
                  </button>
                  {showOpcionales && (
                    <div className="px-3 pb-3 space-y-2 border-t border-white/[0.06]">
                      <div className="pt-2">
                        <label className={lbl}>Notas</label>
                        <input type="text" value={notes} onChange={e => setNotes(e.target.value)}
                          placeholder="Nota libre…" className={inputCls} />
                      </div>
                      {type === 'gasto' && (
                        <div>
                          <label className={lbl}>Débito de sobre</label>
                          <select value={debitEnvelopeId} onChange={e => setDebitEnvelope(e.target.value)} className={inputCls}>
                            <option value="">— ninguno —</option>
                            {leafEnvelopes.map(env => (
                              <option key={env.id} value={env.id}>{envelopeLabel(env, envelopes)}</option>
                            ))}
                          </select>
                        </div>
                      )}
                      {type === 'gasto' && buckets.length > 0 && (
                        <div>
                          <label className={lbl}>
                            Pagado con bucket de inversión
                            <span className="text-zinc-700 normal-case tracking-normal"> (ej. tarjeta de débito crypto — resta del bucket)</span>
                          </label>
                          <select value={investmentBucketId} onChange={e => setInvestmentBucketId(e.target.value)} className={inputCls}>
                            <option value="">— ninguno (pagado con líquido) —</option>
                            {buckets.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                          </select>
                        </div>
                      )}
                      {type === 'ingreso' && (
                        <div>
                          <label className={lbl}>Crédito a sobre <span className="text-zinc-700 normal-case tracking-normal">(el ingreso llega directo a este sobre)</span></label>
                          <select value={creditEnvelopeId} onChange={e => setCreditEnvelope(e.target.value)} className={inputCls}>
                            <option value="">— ninguno —</option>
                            {leafEnvelopes.map(env => (
                              <option key={env.id} value={env.id}>{envelopeLabel(env, envelopes)}</option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div>
                        <label className={lbl}>Autopréstamo</label>
                        <select value={loanMode} onChange={e => setLoanMode(e.target.value)} className={inputCls}>
                          <option value="">— ninguno —</option>
                          <option value="new">+ Crear nuevo</option>
                          {loans.map(l => {
                            const remaining = Number(l.original_amount) - Number(l.amount_repaid)
                            return (
                              <option key={l.id} value={l.id}>
                                {l.description} · ₡{Math.round(remaining).toLocaleString('es-CR')} pendiente
                              </option>
                            )
                          })}
                        </select>
                      </div>
                      {loanMode === 'new' && (
                        <div>
                          <label className={lbl}>Nombre del nuevo autopréstamo</label>
                          <input type="text" value={newLoanDesc} onChange={e => setNewLoanDesc(e.target.value)}
                            placeholder="Dejar vacío para usar concepto/vendor…" className={inputCls} />
                        </div>
                      )}
                      {mortgageLoans.length > 0 && (
                        <div>
                          <label className={lbl}>Préstamo bancario <span className="text-zinc-700 normal-case tracking-normal">(debita el saldo)</span></label>
                          <select value={mortgageLoanId} onChange={e => setMortgageLoanId(e.target.value)} className={inputCls}>
                            <option value="">— ninguno —</option>
                            {mortgageLoans.map(l => (
                              <option key={l.id} value={l.id}>
                                {l.name} · {l.lender} · {l.currency_code === 'USD' ? '$' : '₡'}{Number(l.current_balance).toLocaleString('en-US', { maximumFractionDigits: 0 })}
                              </option>
                            ))}
                          </select>
                          {mortgageLoanId && type === 'gasto' && (
                            <div className="mt-2 space-y-2">
                              <div>
                                <label className={lbl}>Tipo de pago</label>
                                <div className="flex gap-1.5">
                                  {(['normal', 'extra'] as const).map(t => (
                                    <button key={t} type="button" onClick={() => setLoanPaymentType(t)}
                                      className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                                        loanPaymentType === t
                                          ? 'bg-[#a3e635] text-black'
                                          : 'bg-white/[0.06] text-zinc-400 hover:bg-white/[0.1]'
                                      }`}>
                                      {t === 'normal' ? 'Normal (cuota)' : 'Abono extra'}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div>
                                <label className={lbl}>Saldo del préstamo después de este pago <span className="text-zinc-700 normal-case tracking-normal">(opcional)</span></label>
                                <input type="number" min="0" step="any" value={loanBalAfter}
                                  onChange={e => setLoanBalAfter(e.target.value)}
                                  placeholder="Dejar vacío para estimar automáticamente"
                                  className={inputCls} />
                              </div>
                            </div>
                          )}
                          {mortgageLoanId && type !== 'gasto' && (
                            <p className="text-[9px] text-amber-400/80 mt-1">
                              Solo debita el saldo en tipo &quot;Gasto&quot; — en otros tipos solo etiqueta la tx.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* ── Traslado fields ── */}
              {type === 'traslado' && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className={lbl}>Desde</label>
                    <select value={fromEnvelopeId} onChange={e => setFromEnvelopeId(e.target.value)}
                      className={inputCls} required>
                      <option value="">Origen…</option>
                      {leafEnvelopes.map(env => (
                        <option key={env.id} value={env.id}>{envelopeLabel(env, envelopes)}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={lbl}>Hacia</label>
                    <select value={toEnvelopeId} onChange={e => setToEnvelopeId(e.target.value)}
                      className={inputCls} required>
                      <option value="">Destino…</option>
                      {leafEnvelopes.filter(e => e.id !== fromEnvelopeId).map(env => (
                        <option key={env.id} value={env.id}>{envelopeLabel(env, envelopes)}</option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* ── Notes (traslado / ahorro only — gasto/ingreso notes are in Opcionales) ── */}
              {(type === 'traslado' || type === 'ahorro') && (
                <div>
                  <label className={lbl}>Notas <span className="text-zinc-700 normal-case tracking-normal">(opcional)</span></label>
                  <input type="text" value={notes} onChange={e => setNotes(e.target.value)}
                    placeholder="Nota libre…" className={inputCls} />
                </div>
              )}
            </form>}
          </div>{/* end scrollable */}

          {/* ── Sticky footer: error + submit buttons ── */}
          {!aiMode && !receiptMode && !batchMode && (
            <div className="shrink-0 px-5 pb-5 pt-3 border-t border-white/[0.06] space-y-2">
              {showBucketWarning && !investmentBucketId && (
                <div className="bg-blue-400/[0.08] border border-blue-400/25 rounded-xl px-3 py-2.5 space-y-2">
                  <p className="text-[11px] text-blue-300/90 leading-snug">
                    Marcaste esto como liquidación de inversión pero no asignaste bucket — el patrimonio invertido NO se va a debitar automáticamente.
                  </p>
                  <div className="flex gap-2">
                    <button type="button"
                      onClick={() => {
                        bucketSelectRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                        bucketSelectRef.current?.focus()
                      }}
                      className="flex-1 py-1.5 rounded-lg bg-blue-400/15 text-blue-300 text-[11px] font-bold hover:bg-blue-400/25 transition-colors">
                      Asignar bucket
                    </button>
                    <button type="button"
                      onClick={() => { setBucketWarningAcked(true); setShowBucketWarning(false) }}
                      className="flex-1 py-1.5 rounded-lg bg-white/[0.06] text-zinc-300 text-[11px] font-bold hover:bg-white/[0.10] transition-colors">
                      No vincular a ningún bucket
                    </button>
                  </div>
                </div>
              )}
              {error && (
                <p className="text-xs text-rose-400 bg-rose-400/10 rounded-lg px-3 py-2">{error}</p>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={submitNext} disabled={isPending}
                  className="py-3 rounded-xl bg-white/[0.06] border border-white/[0.10] text-white text-sm font-black tracking-wide hover:bg-white/[0.10] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                  {isPending ? '…' : 'Siguiente →'}
                </button>
                <button type="submit" form="tx-form" disabled={isPending}
                  className="py-3 rounded-xl bg-[#a3e635] text-black text-sm font-black tracking-wide hover:bg-[#b4f040] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                  {isPending ? 'Guardando…' : 'Guardar'}
                </button>
              </div>
            </div>
          )}
          </div>{/* end panel */}
        </div>
      )}
    </>
  )
}
