import Anthropic from '@anthropic-ai/sdk'
import { createAdminClient } from '@/lib/supabase/admin'
import { matchAccountRefs, extractSenderDomain, looksLikeStatement, matchCreditCardAccountByDomain } from '@/lib/inbox-utils'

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

      const bodyHasAmount = /(₡|\$|colones?|CRC|USD|monto)\s*[\d,.]+/i.test(body)
      let pdfBase64: string | null = null
      if (msg.payload && !bodyHasAmount) {
        const pdfPart = findPdfPart(msg.payload)
        if (pdfPart?.body?.attachmentId) {
          pdfBase64 = await fetchPdfAttachment(msgId, pdfPart.body.attachmentId, accessToken)
        }
      }

      // A statement is one email with many line items — routing it through
      // the one-email-one-transaction extraction below would either fail or
      // silently keep just one line. Flag it instead (no AI call — cheap)
      // and let /tarjetas's own batch import handle the actual extraction
      // once the user opens it from the Bandeja banner.
      if (looksLikeStatement(subject, body, !!pdfBase64)) {
        const matched = registeredAccounts
          ? matchCreditCardAccountByDomain(registeredAccounts, extractSenderDomain(from))
          : null
        const { error: stmtErr } = await admin.from('transaction_inbox').insert({
          user_id:     userId,
          account_id:  accountId,
          email_id:    msgId,
          email_date:  emailDate,
          raw_subject: subject.slice(0, 500),
          raw_sender:  from.slice(0, 500) || null,
          raw_snippet: '[estado de cuenta detectado — revisar en Tarjetas]',
          extracted:   { is_statement: true, matched_account_id: matched?.id ?? null, matched_account_name: matched?.name ?? null } as never,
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
