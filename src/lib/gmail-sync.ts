import Anthropic from '@anthropic-ai/sdk'
import { createAdminClient } from '@/lib/supabase/admin'
import { matchAccountRefs, extractSenderDomain, looksLikeStatement, matchCreditCardAccountByDomain } from '@/lib/inbox-utils'
import type { ImportDraftRow } from '@/app/actions/creditCards'

const anthropic = new Anthropic()

export const GMAIL_QUERY =
  'newer_than:90d (' +
  'from:baccredomatic.com OR from:bancobcr.com OR from:bncr.fi.cr OR from:banconal.fi.cr OR ' +
  'from:scotiabankcr.com OR from:bcr.fi.cr OR from:popular.fi.cr OR from:bpdc.fi.cr OR ' +
  'from:davivienda.com OR from:promerica.fi.cr OR from:cathay.fi.cr OR ' +
  '"SINPE Móvil" OR "SINPE movil" OR ' +
  'subject:"Aviso de transaccion" OR subject:"Aviso de transacción" OR ' +
  'subject:"Notificacion" OR subject:"Notificación" OR ' +
  'subject:"Comprobante de Transacción" OR subject:"Comprobante de transaccion" OR ' +
  'subject:"Pago de cuota" OR subject:"Débito automático" OR subject:"Debito automatico"' +
  ')'

const EXTRACTION_SYSTEM = `Sos un extractor de datos de correos de notificación bancaria de Costa Rica.
Analizás el asunto y cuerpo del correo y extraés los datos de la transacción.
Bancos soportados: BAC Credomatic, Banco Nacional (BNCR/BN), BCR, Scotiabank, Banco Popular, Davivienda, Promerica, Banco Cathay, SINPE Móvil.
HOY: __TODAY__
REGLAS:
- Montos en CRC salvo que el correo diga explícitamente USD
- Fechas en YYYY-MM-DD; si no hay fecha en el correo, usá la fecha del correo o hoy
- vendor = nombre del comercio, persona o banco
- concept = descripción corta (ej: "Compra supermercado", "SINPE recibido", "Pago de servicios", "Comprobante BNCR")
- movement_type: "expense" para débitos/compras/pagos de préstamo, "income" para créditos/depósitos/SINPE recibido, "cash_withdrawal" para retiros de cajero
- is_credit_card: true si el correo indica claramente que es una transacción de TARJETA DE CRÉDITO (TC, crédito, Visa Crédito, Mastercard, etc.); false si es débito, SINPE, transferencia, retiro u otro instrumento; omitir si no es claro. NOTA: esto es solo un respaldo — si el correo menciona los últimos 4 dígitos de la tarjeta/cuenta (account_ref), el sistema cruza eso contra las cuentas reales del usuario y esa coincidencia manda sobre esta inferencia.
- account_ref: los ÚLTIMOS 4 DÍGITOS de la tarjeta o cuenta que origina/recibe esta transacción, tal como aparecen en el correo (ej. "tarjeta terminada en 1234", "cuenta ****5678" → "1234"/"5678"). null si el correo no los menciona.
- counterparty_ref: SOLO si es una transferencia/SINPE con cuenta de contraparte explícita, los últimos 4 dígitos de esa OTRA cuenta (destino si es saliente, origen si es entrante). null en cualquier otro caso (compras, retiros, pagos a comercios).
- confidence: "high" si tenés todos los datos claramente, "medium" si hay algo inferido, "low" si hay ambigüedad
CASO ESPECIAL — comprobantes con PDF adjunto (BNCR "BN Contacto Digital", etc.):
Si el correo es claramente bancario pero el monto está en un PDF adjunto y no en el cuerpo,
devolvé lo que podés (fecha del asunto, vendor="Banco Nacional", concept="Comprobante transacción") con amount=0 y confidence="low".
NO uses skip:true para comprobantes bancarios aunque falte el monto.
Usá skip:true SOLO para correos claramente no bancarios: marketing, boletines, estados de cuenta sin transacción, cambios de contraseña.
FORMATO — respondé SOLO con JSON:
{"amount":15000,"currency":"CRC","vendor":"Walmart","concept":"Compra supermercado","date":"2026-06-01","movement_type":"expense","is_credit_card":true,"account_ref":"1234","counterparty_ref":null,"category_code":"FOOD_MARKET","confidence":"high"}
Si no es correo bancario: {"skip":true,"reason":"No es notificación de transacción"}`

// Same job as /tarjetas's own "Importar estado de cuenta" panel — extract
// every charge line as an independent transaction — but run automatically
// at sync time so the user lands on a ready-to-approve draft instead of
// having to copy/paste the statement in by hand.
const STATEMENT_EXTRACTION_SYSTEM = `Sos un extractor de líneas de un estado de cuenta de tarjeta de crédito emitido en Costa Rica (moneda base: CRC ₡).
HOY: __TODAY__
CATEGORÍAS DISPONIBLES (elegí la más específica que aplique a cada línea; si ninguna aplica bien, omití category_code):
__CATEGORIES__
REGLAS:
- Extraé TODAS las líneas de cargo/compra individuales del estado, una transacción por línea.
- Líneas de abono, crédito, devolución o pago recibido: marcalas con "type":"ingreso" en vez de omitirlas.
- NO generes una línea para el total a pagar, saldo anterior, pago mínimo, límite de crédito ni tasas/condiciones generales — eso es resumen del estado, no un cargo. Si el estado sí cobra intereses o una comisión/cuota de manejo como cargo real, incluila como su propia línea.
- Montos en CRC salvo que la línea diga explícitamente USD o $.
- Fechas en YYYY-MM-DD; si el estado usa DD/MM o DD-MMM sin año, inferí el año de la fecha de corte del estado.
- vendor = comercio tal como aparece. concept = descripción corta.
- Un estado de TARJETA DE CRÉDITO real solo tiene cargos a comercios bajo el número/nombre de esa tarjeta — NUNCA incluye movimientos de SINPE Móvil, transferencias entre cuentas, depósitos ni retiros de cajero, porque esos son exclusivos de una cuenta bancaria (corriente/ahorros) pagada con tarjeta de DÉBITO, no de crédito.
- Si el documento trae CUALQUIER línea de SINPE, transferencia, depósito o retiro de cajero, o se titula "estado de cuenta bancaria"/"cuenta(s) bancaria(s)" en vez de tarjeta de crédito, es un estado de CUENTA BANCARIA (débito) — respondé transactions: [] aunque algunas líneas parezcan compras, porque esas compras se hicieron con tarjeta de débito, no la de crédito que estás procesando.
- Si el documento NO es en realidad un estado de cuenta de tarjeta de crédito (ej. es un estado de cuenta bancaria regular, sin cargos de compra), respondé con transactions vacío en vez de inventar líneas.
- Buscá en el documento la fecha de corte/cierre del estado (ej. "Fecha de corte: 10/01/2027", "Corte: 10 Ene 2027", encabezado "Enero 2027") y agregá un campo top-level "statement_month" con el nombre de ESE mes en español, mayúscula inicial (ej. "Enero") — no el mes de las compras individuales. Si no la encontrás, omití el campo.
FORMATO — respondé SOLO con JSON:
{"statement_month":"Enero","transactions":[{"date":"2026-11-03","vendor":"Automercado Plaza","concept":"Compra supermercado","amount":21960,"currency":"CRC","type":"gasto","category_code":"FOOD_MARKET"}]}
Si no encontrás ninguna línea de cargo: {"transactions":[]}`

export async function extractStatementRows(
  pdfBase64: string | null,
  subject: string,
  body: string,
  categories: { code: string; name: string }[],
  today: string,
): Promise<ImportDraftRow[]> {
  if (!pdfBase64 && !body.trim()) return []

  const catLines = categories.map(c => `${c.code}: ${c.name}`).join('\n')
  const system = STATEMENT_EXTRACTION_SYSTEM
    .replace('__TODAY__', today)
    .replace('__CATEGORIES__', catLines || '(ninguna)')

  type ContentBlock =
    | { type: 'text'; text: string }
    | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }

  const textPrompt = `Asunto: ${subject}\n\n${body ? `Cuerpo:\n${body.slice(0, 3000)}` : '(ver PDF adjunto)'}\n\nExtraé todas las líneas de cargo de este estado de cuenta.`
  const userContent: string | ContentBlock[] = pdfBase64
    ? [{ type: 'text', text: textPrompt }, { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 } }]
    : textPrompt

  try {
    const aiRes = await anthropic.messages.create({
      model: 'claude-sonnet-4-6',
      // A full statement can run 40+ line items — enough headroom to not
      // truncate mid-JSON like a smaller cap would on a real statement.
      max_tokens: 8192,
      system,
      messages: [{ role: 'user', content: userContent as never }],
    })
    const raw = aiRes.content[0]?.type === 'text' ? aiRes.content[0].text.trim() : ''
    const match = raw.match(/\{[\s\S]*\}/)
    if (!match) return []
    const parsed = JSON.parse(match[0]) as { transactions?: Record<string, unknown>[]; statement_month?: string }
    if (!Array.isArray(parsed.transactions)) return []
    const detectedLabel = typeof parsed.statement_month === 'string' ? parsed.statement_month : ''
    return parsed.transactions
      .map((t): ImportDraftRow => ({
        date:        typeof t.date === 'string' ? t.date : today,
        vendor:      typeof t.vendor === 'string' ? t.vendor : '',
        concept:     typeof t.concept === 'string' ? t.concept : '',
        amount:      typeof t.amount === 'number' ? t.amount : 0,
        currency:    t.currency === 'USD' ? 'USD' : 'CRC',
        category_code: typeof t.category_code === 'string' ? t.category_code : '',
        aguinaldo_id: '',
        aguinaldo_splits: [],
        suggested_envelope_id: '',
        is_credit:   t.type === 'ingreso',
        excluded:    t.type === 'ingreso',
        statement_label: detectedLabel,
      }))
      .filter(r => r.amount > 0)
  } catch (err) {
    console.error('Error extracting statement rows:', err)
    return []
  }
}

export type GmailPart = {
  mimeType: string
  filename?: string
  body?: { data?: string; attachmentId?: string }
  parts?: GmailPart[]
}

export function findPdfPart(part: GmailPart): GmailPart | null {
  const isPdf = part.mimeType === 'application/pdf' ||
    part.filename?.toLowerCase().endsWith('.pdf')
  if (isPdf && part.body?.attachmentId) return part
  if (part.parts) {
    for (const p of part.parts) {
      const found = findPdfPart(p)
      if (found) return found
    }
  }
  return null
}

export async function fetchPdfAttachment(msgId: string, attachmentId: string, accessToken: string): Promise<string | null> {
  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msgId}/attachments/${attachmentId}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  )
  if (!res.ok) return null
  const data = await res.json() as { data?: string }
  if (!data.data) return null
  return data.data.replace(/-/g, '+').replace(/_/g, '/')
}

export function stripHtml(text: string): string {
  return text
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ').trim()
}

export function decodeEmailBody(part: GmailPart): string {
  if (part.body?.data) {
    const raw = Buffer.from(part.body.data, 'base64url').toString('utf-8')
    return part.mimeType === 'text/html' ? stripHtml(raw) : raw
  }
  if (part.parts) {
    const textPart = part.parts.find(p => p.mimeType === 'text/plain')
    if (textPart) return decodeEmailBody(textPart)
    const htmlPart = part.parts.find(p => p.mimeType === 'text/html')
    if (htmlPart) return decodeEmailBody(htmlPart)
    for (const p of part.parts) {
      const body = decodeEmailBody(p)
      if (body) return body
    }
  }
  return ''
}

export async function refreshGmailAccessToken(refreshToken: string): Promise<string | null> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    new URLSearchParams({
      client_id:     process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      refresh_token: refreshToken,
      grant_type:    'refresh_token',
    }),
  })
  if (!res.ok) return null
  const data = await res.json() as { access_token?: string }
  return data.access_token ?? null
}

// Each message costs a handful of sequential network round trips (fetch
// detail, maybe a PDF, an AI extraction call, an insert) — after months
// without syncing, `newer_than:90d` can match hundreds of emails, and
// processing them all in one invocation reliably blows past a serverless
// function's execution timeout. The connection gets cut before a response
// is ever sent, which surfaces client-side as a bare network error ("Load
// failed"/"Failed to fetch"), not a clean error message. Capping how many
// NEW messages get processed per call keeps each invocation safely inside
// the timeout; already-inserted messages are skipped via the existingIds
// check either way, so calling this again just picks up where it left off.
const MAX_MESSAGES_PER_SYNC = 30

export async function syncGmailAccount(
  accessToken: string,
  userId: string,
  accountId: string,
  admin: ReturnType<typeof createAdminClient>,
  today: string,
): Promise<{ found: number; inserted: number; remaining: number }> {
  const allIds: string[] = []
  let pageToken: string | undefined
  do {
    const url =
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=200&q=${encodeURIComponent(GMAIL_QUERY)}` +
      (pageToken ? `&pageToken=${pageToken}` : '')
    const listRes = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
    if (!listRes.ok) break
    const listData = await listRes.json() as { messages?: { id: string }[]; nextPageToken?: string }
    allIds.push(...(listData.messages ?? []).map(m => m.id))
    pageToken = listData.nextPageToken
  } while (pageToken)

  await admin.from('connected_email_accounts')
    .update({ last_synced_at: new Date().toISOString() })
    .eq('id', accountId)

  if (allIds.length === 0) return { found: 0, inserted: 0, remaining: 0 }

  const { data: existing } = await admin
    .from('transaction_inbox')
    .select('email_id')
    .eq('user_id', userId)
    .in('email_id', allIds)

  const existingIds = new Set((existing ?? []).map(r => r.email_id))
  const allNewIds = allIds.filter(id => !existingIds.has(id))

  if (allNewIds.length === 0) return { found: allIds.length, inserted: 0, remaining: 0 }

  const newIds = allNewIds.slice(0, MAX_MESSAGES_PER_SYNC)
  const remaining = allNewIds.length - newIds.length

  // Fetched once per sync, not per message — cross-referenced against each
  // extraction's account_ref/counterparty_ref below to replace the
  // wording-based credit-card guess with a certain one, and to catch
  // transfers between the user's own accounts.
  const { data: registeredAccounts } = await admin
    .from('financial_accounts')
    .select('id, name, account_type, custodio, last4')
    .eq('user_id', userId)
    .not('last4', 'is', null)

  // Fetched once per sync too — the one extra query is cheap next to the
  // per-message Gmail/AI round trips, and a statement can show up in any
  // of the up-to-30 messages this call processes.
  const { data: expenseCategories } = await admin
    .from('transaction_categories')
    .select('code, name')
    .eq('is_active', true)
    .eq('category_type', 'expense')

  const system = EXTRACTION_SYSTEM.replace('__TODAY__', today)
  let inserted = 0

  for (const msgId of newIds) {
    try {
      const msgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msgId}?format=full`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      )
      if (!msgRes.ok) continue

      const msg = await msgRes.json() as {
        id: string
        internalDate?: string
        payload?: GmailPart & { headers?: { name: string; value: string }[] }
      }

      const headers   = msg.payload?.headers ?? []
      const subject   = headers.find(h => h.name.toLowerCase() === 'subject')?.value ?? ''
      const from      = headers.find(h => h.name.toLowerCase() === 'from')?.value ?? ''
      const body      = msg.payload ? decodeEmailBody(msg.payload) : ''
      const emailDate = msg.internalDate
        ? new Date(parseInt(msg.internalDate)).toISOString()
        : new Date().toISOString()

      const subjectSuggestsStatement = /estado\s+de\s+cuenta|resumen\s+de\s+cuenta|corte\s+de\s+cuenta|su\s+factura\s+mensual/i.test(subject)
      const bodyHasAmount = /(₡|\$|colones?|CRC|USD|monto)\s*[\d,.]+/i.test(body)
      let pdfBase64: string | null = null
      // A likely statement's real line items are almost always in the PDF,
      // not the body — fetch it even when the body happens to mention an
      // amount (usually just the total), which would otherwise skip this.
      if (msg.payload && (subjectSuggestsStatement || !bodyHasAmount)) {
        const pdfPart = findPdfPart(msg.payload)
        if (pdfPart?.body?.attachmentId) {
          pdfBase64 = await fetchPdfAttachment(msgId, pdfPart.body.attachmentId, accessToken)
        }
      }

      // A statement is one email with many line items — routing it through
      // the one-email-one-transaction extraction below would either fail or
      // silently keep just one line. Parse it with its own extraction pass
      // instead and land the result as a ready-to-review import draft for
      // the matched card — the same draft /tarjetas's own "Importar estado
      // de cuenta" panel reads, so the user approves instead of pasting.
      if (looksLikeStatement(subject, body, !!pdfBase64)) {
        const matched = registeredAccounts
          ? matchCreditCardAccountByDomain(registeredAccounts, extractSenderDomain(from))
          : null

        const parsedRows = await extractStatementRows(pdfBase64, subject, body, expenseCategories ?? [], today)

        let draftSaved = false
        if (matched && parsedRows.length > 0) {
          // Never overwrite a draft the user is already mid-review on —
          // this sync may run again before they finish it.
          const { data: existingDraft } = await admin
            .from('credit_card_import_drafts')
            .select('account_id')
            .eq('user_id', userId)
            .eq('account_id', matched.id)
            .maybeSingle()
          if (!existingDraft) {
            const { error: draftErr } = await admin.from('credit_card_import_drafts').upsert({
              user_id:    userId,
              account_id: matched.id,
              source:     'gmail_statement',
              rows:       parsedRows as never,
              updated_at: new Date().toISOString(),
            }, { onConflict: 'user_id,account_id' })
            if (draftErr) console.error(`Error saving auto-parsed statement draft for ${msgId}:`, draftErr)
            else draftSaved = true
          }
        }

        const { error: stmtErr } = await admin.from('transaction_inbox').insert({
          user_id:     userId,
          account_id:  accountId,
          email_id:    msgId,
          email_date:  emailDate,
          raw_subject: subject.slice(0, 500),
          raw_sender:  from.slice(0, 500) || null,
          raw_snippet: '[estado de cuenta detectado — revisar en Tarjetas]',
          extracted:   {
            is_statement: true,
            matched_account_id: matched?.id ?? null,
            matched_account_name: matched?.name ?? null,
            parsed_rows_count: draftSaved ? parsedRows.length : 0,
            // No matched card yet (ambiguous bank) — keep the parsed lines
            // on the inbox row itself so assignStatementAccount can move
            // them into the right draft once the user picks the card.
            pending_rows: (!matched && parsedRows.length > 0) ? parsedRows : undefined,
          } as never,
          status:      'pending',
        })
        if (stmtErr) console.error(`Error flagging statement email ${msgId}:`, stmtErr)
        else inserted++
        continue
      }

      const textContent = [
        subject ? `Asunto: ${subject}` : '',
        from    ? `De: ${from}` : '',
        body    ? `Cuerpo:\n${body.slice(0, 2000)}` : '',
      ].filter(Boolean).join('\n\n')

      if (!textContent.trim() && !pdfBase64) continue

      type ContentBlock =
        | { type: 'text'; text: string }
        | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }

      const userContent: string | ContentBlock[] = pdfBase64
        ? [
            { type: 'text', text: textContent || '(ver PDF adjunto)' },
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 } },
          ]
        : textContent

      const aiRes = await anthropic.messages.create({
        model:      pdfBase64 ? 'claude-sonnet-4-6' : 'claude-haiku-4-5-20251001',
        max_tokens: 256,
        system,
        messages:   [{ role: 'user', content: userContent as never }],
      })

      const raw = aiRes.content[0]?.type === 'text' ? aiRes.content[0].text.trim() : ''
      let extracted: Record<string, unknown> | null = null
      try {
        const match = raw.match(/\{[\s\S]*\}/)
        if (match) {
          const parsed = JSON.parse(match[0]) as Record<string, unknown>
          if (parsed.skip) continue
          extracted = parsed
        }
      } catch { /* skip */ }

      if (extracted && registeredAccounts && registeredAccounts.length > 0) {
        const { matched_account, matched_counterparty, is_internal_transfer } = matchAccountRefs(
          { account_ref: extracted.account_ref as string | null, counterparty_ref: extracted.counterparty_ref as string | null },
          registeredAccounts,
          extractSenderDomain(from),
        )
        if (matched_account) {
          extracted.matched_account = matched_account
          extracted.is_credit_card = matched_account.account_type === 'credit_card'
        }
        if (matched_counterparty) extracted.matched_counterparty = matched_counterparty
        if (is_internal_transfer) extracted.is_internal_transfer = true
      }

      const { error: insertErr } = await admin.from('transaction_inbox').insert({
        user_id:     userId,
        account_id:  accountId,
        email_id:    msgId,
        email_date:  emailDate,
        raw_subject: subject.slice(0, 500),
        raw_sender:  from.slice(0, 500) || null,
        raw_snippet: (pdfBase64 && !body.trim() ? '[datos extraídos del PDF adjunto]' : body.slice(0, 500)),
        extracted:   extracted as never,
        status:      'pending',
      })
      // A silent insert failure here (e.g. a constraint violation) used to
      // still count as `inserted++` and move on — the message was never
      // actually saved, so the next sync's existingIds check never found it
      // either, and it got sent to the AI model again every single sync,
      // forever. Throwing routes it through the same catch as everything
      // else below, which at least logs it instead of pretending success.
      if (insertErr) throw insertErr
      inserted++
    } catch (err) {
      console.error(`Error processing Gmail message ${msgId}:`, err)
    }
  }

  return { found: allIds.length, inserted, remaining }
}
