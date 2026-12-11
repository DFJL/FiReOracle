import Anthropic from '@anthropic-ai/sdk'

const anthropic = new Anthropic()

export type InvestmentStatementRow = {
  date: string
  type: 'rendimiento' | 'aporte' | 'retiro' | 'otro'
  amount: number
  description: string
  operation_ref: string | null
}

export type InvestmentInstrumentHeader = {
  external_ref: string | null
  name: string | null
  instrument_type: string | null
  currency_code: string
  purchase_date: string | null
  maturity_date: string | null
  term_months: number | null
  annual_rate: number | null
  monthly_contribution: number | null
  metadata: Record<string, unknown>
}

export type StatementExtraction = {
  vendor: string
  instrument: InvestmentInstrumentHeader | null
  periodStart: string | null
  periodEnd: string | null
  rows: InvestmentStatementRow[]
}

export type ClassifyResult =
  | { kind: 'statement'; data: StatementExtraction }
  | { kind: 'not_statement' }

// Calibrated against a real Transcomer/TBI "Reporte de Operaciones" (fondo de
// inversión / CDP capitalizable), but phrased generically — the brand/vendor,
// instrument header and movement types are all read from the document
// itself, not hardcoded, so other brokers/funds get picked up the same way
// once they show up.
const SYSTEM = `Sos un extractor de estados de cuenta de INSTRUMENTOS DE INVERSIÓN (fondos de inversión, CDP, bonos, puestos de bolsa) emitidos en Costa Rica — por ejemplo Transcomer/TBI, Dominion, Multimoney, etc. NO es un estado de tarjeta de crédito ni una notificación bancaria de una sola transacción: estos documentos listan VARIOS movimientos de una cuenta de inversión a lo largo de un período.

Si el documento NO es este tipo de estado de cuenta (es una notificación de una sola transacción, un estado de tarjeta de crédito, un recibo, o algo irrelevante), respondé exactamente:
{"not_statement": true}

Si SÍ lo es, extraé:

1. "vendor": la marca/emisor del instrumento tal como aparece en el documento (ej: "TRANSCOMER"), en mayúsculas, sin el resto del nombre legal.

2. "instrument": datos del instrumento/operación específica si el documento los muestra (bloque tipo "Cliente"/"Tipo de Operación"/"Fecha de Compra"/"Plazo en Meses"/"Fecha de Liquidación"/"Rendimiento Anual"/"Monto de Operaciones Transadas"), o null si no aparecen:
   {
     "external_ref": "OI-902",          // código de operación/cuenta (ej "OI-902"), o null
     "name": "OI-902",                   // igual al external_ref si no hay otro nombre
     "instrument_type": "fixed_income",  // "fixed_income" para CDP/bonos/capitalizable, "equity_etf" si son acciones/ETFs, "other" si no está claro
     "currency_code": "CRC",
     "purchase_date": "2019-05-16",      // Fecha de Compra, YYYY-MM-DD, o null
     "maturity_date": "2031-01-16",      // Fecha de Liquidación/vencimiento, YYYY-MM-DD, o null
     "term_months": 120,                 // Plazo en Meses, o null
     "annual_rate": 12.25,               // Rendimiento Anual en %, o null
     "monthly_contribution": 50000,      // aporte recurrente típico si se puede inferir de los montos de "aporte" del período, o null
     "metadata": { "emisor": "...", "tipo_operacion": "Capitalizable", "monto_operaciones_transadas": 4250000 }
   }

3. "periodStart" / "periodEnd": el rango del "Reporte de Operaciones" (ej "01 sep 2026 A 10 dic 2026"), YYYY-MM-DD, o null si no aparece.

4. "rows": cada fila de la tabla de movimientos, EXCLUYENDO la fila de saldo inicial (la que solo repite el balance anterior sin ningún detalle/monto nuevo — es el punto de partida, no un movimiento). Para cada fila real:
   {
     "date": "2026-10-16",                               // YYYY-MM-DD
     "type": "rendimiento" | "aporte" | "retiro" | "otro",
     "amount": 68079.46,                                  // siempre positivo
     "description": "OI-902-69 - vence el 16 ene 2031",   // el texto de la columna "Detalles" tal cual
     "operation_ref": "OI-902-69"                         // el código específico de esa línea si lo tiene, o null
   }

   Cómo clasificar "type" (heurística confirmada contra un estado real de Transcomer, pero aplicá el mismo criterio a otros formatos):
   - Si el monto cae en una columna de reembolsos/retiros/redención → "retiro".
   - Si el monto cae en la columna de créditos/rendimientos Y el detalle es solo un código corto de referencia (ej "OI-902-68 - vence el ...", SIN fecha/hora de ejecución) → "rendimiento" (capitalización automática de intereses).
   - Si el monto cae en la columna de créditos Y el detalle incluye una fecha/hora específica de ejecución (ej "OI-902 - 2026-10-01 03:15:41 - vence el ...") → "aporte" (un depósito/compra nueva del cliente).
   - Cualquier otro caso (comisiones, ajustes, lo que no calce claramente) → "otro", conservando la descripción tal cual.

Montos: quitá separadores de miles, usá punto decimal. Fechas: convertí "16 sep 2026" → "2026-09-16".

FORMATO — respondé SOLO con el JSON de "not_statement" o con:
{"vendor": "...", "instrument": {...} | null, "periodStart": "...", "periodEnd": "...", "rows": [...]}`

function parseJson(raw: string): Record<string, unknown> | null {
  const match = raw.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    return JSON.parse(match[0])
  } catch {
    return null
  }
}

export async function classifyInvestmentStatement(input: {
  text?: string
  pdfBase64?: string
  imageBase64?: string
  imageMediaType?: string
}): Promise<ClassifyResult> {
  const textPrompt = input.text?.trim()
    ? `Texto del documento:\n\n${input.text.trim().slice(0, 15_000)}`
    : 'Ver el documento adjunto.'

  type ContentBlock =
    | { type: 'text'; text: string }
    | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }
    | { type: 'image'; source: { type: 'base64'; media_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string } }

  const content: ContentBlock[] = [{ type: 'text', text: textPrompt }]
  if (input.pdfBase64) {
    content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: input.pdfBase64 } })
  }
  if (input.imageBase64) {
    const mediaType = (input.imageMediaType ?? 'image/png') as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
    content.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data: input.imageBase64 } })
  }

  const aiRes = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 4096,
    system: SYSTEM,
    messages: [{ role: 'user', content }],
  })

  const raw = aiRes.content[0]?.type === 'text' ? aiRes.content[0].text.trim() : ''
  const parsed = parseJson(raw)
  if (!parsed || parsed.not_statement) return { kind: 'not_statement' }

  const rows = Array.isArray(parsed.rows) ? parsed.rows as Record<string, unknown>[] : []
  const data: StatementExtraction = {
    vendor: String(parsed.vendor ?? '').trim().toUpperCase(),
    instrument: parsed.instrument && typeof parsed.instrument === 'object'
      ? normalizeInstrument(parsed.instrument as Record<string, unknown>)
      : null,
    periodStart: parsed.periodStart ? String(parsed.periodStart) : null,
    periodEnd: parsed.periodEnd ? String(parsed.periodEnd) : null,
    rows: rows.map(r => ({
      date: String(r.date ?? ''),
      type: (['rendimiento', 'aporte', 'retiro', 'otro'].includes(String(r.type)) ? r.type : 'otro') as InvestmentStatementRow['type'],
      amount: Math.abs(Number(r.amount ?? 0)),
      description: String(r.description ?? ''),
      operation_ref: r.operation_ref ? String(r.operation_ref) : null,
    })).filter(r => r.date && r.amount > 0),
  }

  if (!data.vendor || data.rows.length === 0) return { kind: 'not_statement' }
  return { kind: 'statement', data }
}

function normalizeInstrument(raw: Record<string, unknown>): InvestmentInstrumentHeader {
  return {
    external_ref:         raw.external_ref ? String(raw.external_ref) : null,
    name:                 raw.name ? String(raw.name) : (raw.external_ref ? String(raw.external_ref) : null),
    instrument_type:      raw.instrument_type ? String(raw.instrument_type) : null,
    currency_code:        raw.currency_code ? String(raw.currency_code) : 'CRC',
    purchase_date:        raw.purchase_date ? String(raw.purchase_date) : null,
    maturity_date:        raw.maturity_date ? String(raw.maturity_date) : null,
    term_months:          raw.term_months != null ? Number(raw.term_months) : null,
    annual_rate:          raw.annual_rate != null ? Number(raw.annual_rate) : null,
    monthly_contribution: raw.monthly_contribution != null ? Number(raw.monthly_contribution) : null,
    metadata:             raw.metadata && typeof raw.metadata === 'object' ? raw.metadata as Record<string, unknown> : {},
  }
}
