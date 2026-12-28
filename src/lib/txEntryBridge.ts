// Lets a module far from the global TransactionEntryFAB (which lives in the
// root layout, mounted once for the whole app) ask it to open pre-filled —
// e.g. "mejoras de casa" marking an item done, wanting the real ledger
// transaction entered through the full manual-entry experience (category
// picker, duplicate detection, envelope debit, loan linking, AI mode, etc.)
// instead of a bare row nobody reviews. A plain window CustomEvent avoids
// wiring a new global store just for this one cross-tree nudge.
export const OPEN_TX_ENTRY_EVENT = 'fro:open-tx-entry'

export type TxEntryPrefill = {
  date: string
  concept: string
  vendor?: string
  currency: 'CRC' | 'USD'
  amount?: string      // CRC amount as a string, when currency is 'CRC'
  amountUSD?: string
  fxRate?: string
  debitEnvelopeId?: string
  linkHomeImprovementItemId?: string
}

export function openTxEntry(prefill: TxEntryPrefill) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<TxEntryPrefill>(OPEN_TX_ENTRY_EVENT, { detail: prefill }))
}
