// Shared helpers — no 'use server' / 'use client', safe for both sides

export type AccountRegistryEntry = { id: string; name: string; account_type: string; custodio: string | null; last4: string | null }
export type MatchedAccountRef = { id: string; name: string; account_type: string; custodio: string | null }

// Known Costa Rican bank notification domains (same list GMAIL_QUERY filters
// on) mapped to the name fragments a user might type into a free-text
// `custodio` field for that bank — used only to break a tie when two
// registered accounts happen to share the same last4, never to reject a
// match outright (an unmapped domain or missing custodio just means "can't
// confirm", not "wrong").
const BANK_DOMAIN_ALIASES: { domains: string[]; aliases: string[] }[] = [
  // Banks send from more than one TLD/subdomain (.com, .cr, .fi.cr) — list
  // every variant actually seen, rather than assuming one.
  { domains: ['baccredomatic.com', 'baccredomatic.cr'], aliases: ['bac'] },
  { domains: ['bncr.fi.cr'],        aliases: ['banco nacional', 'bncr', 'bn'] },
  { domains: ['banconal.fi.cr'],    aliases: ['banco nacional', 'bncr', 'bn'] },
  { domains: ['bancobcr.com'],      aliases: ['bcr', 'banco de costa rica'] },
  { domains: ['bcr.fi.cr'],         aliases: ['bcr', 'banco de costa rica'] },
  { domains: ['scotiabankcr.com'],  aliases: ['scotia'] },
  { domains: ['popular.fi.cr'],     aliases: ['popular'] },
  { domains: ['bpdc.fi.cr'],        aliases: ['popular'] },
  { domains: ['davivienda.com'],    aliases: ['davivienda', 'davi'] },
  { domains: ['promerica.fi.cr'],   aliases: ['promerica'] },
  { domains: ['cathay.fi.cr'],      aliases: ['cathay'] },
]

export function extractSenderDomain(rawSender: string | null | undefined): string | null {
  if (!rawSender) return null
  const match = rawSender.match(/@([\w.-]+\.\w+)/)
  return match ? match[1].toLowerCase() : null
}

function custodioMatchesDomain(custodio: string | null, domain: string | null | undefined): boolean {
  if (!custodio || !domain) return true
  const bank = BANK_DOMAIN_ALIASES.find(b => b.domains.some(d => domain.endsWith(d)))
  if (!bank) return true
  const c = custodio.toLowerCase()
  return bank.aliases.some(a => c.includes(a))
}

/**
 * Cross-references the AI-extracted account_ref/counterparty_ref (raw last-4
 * digits read off the email) against the user's registered accounts —
 * deterministic, so it overrides the wording-based is_credit_card guess
 * instead of just supplementing it. When BOTH refs match a DIFFERENT known
 * account, it's very likely money moving between the user's own accounts,
 * not real income/expense.
 *
 * `senderDomain` (the notification email's From domain) only kicks in when
 * two of the user's own accounts share the same last4 — the email always
 * comes from the bank that owns the account_ref side, so it breaks that tie
 * instead of picking the first match arbitrarily.
 */
export function matchAccountRefs(
  extracted: { account_ref?: string | null; counterparty_ref?: string | null },
  accounts: AccountRegistryEntry[],
  senderDomain?: string | null,
): {
  matched_account: MatchedAccountRef | null
  matched_counterparty: MatchedAccountRef | null
  is_internal_transfer: boolean
} {
  const toRef = (a: AccountRegistryEntry): MatchedAccountRef =>
    ({ id: a.id, name: a.name, account_type: a.account_type, custodio: a.custodio })

  const byLast4 = (ref: string | null | undefined, disambiguateByDomain: boolean): MatchedAccountRef | null => {
    if (!ref) return null
    const digits = ref.replace(/\D/g, '').slice(-4)
    if (digits.length !== 4) return null
    const candidates = accounts.filter(a => a.last4 === digits)
    if (candidates.length === 0) return null
    if (candidates.length === 1) return toRef(candidates[0])
    if (disambiguateByDomain) {
      const domainMatch = candidates.find(a => custodioMatchesDomain(a.custodio, senderDomain))
      if (domainMatch) return toRef(domainMatch)
    }
    return toRef(candidates[0])
  }

  const matched_account = byLast4(extracted.account_ref, true)
  const matched_counterparty = byLast4(extracted.counterparty_ref, false)
  const is_internal_transfer = !!matched_account && !!matched_counterparty && matched_account.id !== matched_counterparty.id

  return { matched_account, matched_counterparty, is_internal_transfer }
}

// A statement email is fundamentally different from a transaction notice —
// one email, many line items — so it needs routing to /tarjetas's batch
// import instead of being forced through the one-email-one-transaction
// extraction. Subject wording is the strongest signal; a PDF attached with
// no single amount sitting in the body text is the fallback for statements
// that only say "your statement is ready" with everything in the PDF.
export function looksLikeStatement(subject: string | null, body: string | null, hasPdfAttachment: boolean): boolean {
  const text = `${subject ?? ''} ${body ?? ''}`.toLowerCase()
  if (/estado\s+de\s+cuenta|resumen\s+de\s+cuenta|corte\s+de\s+cuenta|su\s+factura\s+mensual/.test(text)) return true
  if (!hasPdfAttachment) return false
  const bodyHasAmount = /(₡|\$|colones?|crc|usd|monto)\s*[\d,.]+/i.test(body ?? '')
  const looksLikeSingleTxNotice = /aviso\s+de\s+transacci[oó]n|comprobante\s+de\s+transacci[oó]n|notificaci[oó]n/.test(text)
  return !bodyHasAmount && !looksLikeSingleTxNotice
}

// For a statement email there's no account_ref digits to go on (the subject
// rarely spells out the card's last 4) — the sender's bank domain is the
// only signal, so this only resolves when the user has exactly one credit
// card at that bank. Two cards at the same bank is a genuine ambiguity the
// UI has to ask about, not something worth guessing at.
export function matchCreditCardAccountByDomain(
  accounts: AccountRegistryEntry[],
  senderDomain: string | null | undefined,
): MatchedAccountRef | null {
  const cards = accounts.filter(a => a.account_type === 'credit_card')
  const matches = cards.filter(a => custodioMatchesDomainStrict(a.custodio, senderDomain))
  return matches.length === 1 ? { id: matches[0].id, name: matches[0].name, account_type: matches[0].account_type, custodio: matches[0].custodio } : null
}

// custodioMatchesDomain treats an unmapped domain/missing custodio as "can't
// rule it out" (used to break ties, never to reject a match). Statement
// detection needs the opposite default — no evidence means no match, not a
// pass — so it only returns true on an actual alias hit.
function custodioMatchesDomainStrict(custodio: string | null, domain: string | null | undefined): boolean {
  if (!custodio || !domain) return false
  const bank = BANK_DOMAIN_ALIASES.find(b => b.domains.some(d => domain.endsWith(d)))
  if (!bank) return false
  const c = custodio.toLowerCase()
  return bank.aliases.some(a => c.includes(a))
}

export function isCreditCardEmail(subject: string | null, snippet: string | null): boolean {
  const text = `${subject ?? ''} ${snippet ?? ''}`.toLowerCase()
  // Explicit debit / non-credit signals → not a TC
  if (/tarjeta\s+de\s+d[eé]bito|\btd\b|d[eé]bito\s+en\s+cuenta|sinpe|retiro\s+atm|cuenta\s+corriente|cuenta\s+de\s+ahorro/.test(text)) return false
  // Credit card signals (TC, Visa Crédito, Mastercard, BAC/Davivienda card patterns)
  return (
    /tarjeta\s+de\s+cr[eé]dito|\btc\b|cargo\s+a\s+tc|compra\s+tc/.test(text) ||
    /cr[eé]dito.*visa|visa.*cr[eé]dito|visa.*cr[eé]d/.test(text) ||
    /mastercard.*cr[eé]dito|cr[eé]dito.*mastercard|\bmastercard\b/.test(text) ||
    /\bvisa\b.*\b(gold|platinum|signature|infinite|classic|black)\b/.test(text) ||
    /aviso\s+de\s+compra|compra\s+con\s+tarjeta|cargo\s+a\s+su\s+tarjeta/.test(text) ||
    /notificaci[oó]n.*cr[eé]dito|cr[eé]dito.*notificaci[oó]n/.test(text)
  )
}
