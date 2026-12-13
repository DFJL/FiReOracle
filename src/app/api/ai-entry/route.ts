import Anthropic, { toFile } from '@anthropic-ai/sdk'
import { createClient } from '@/lib/supabase/server'
import type { ImageBlockParam, DocumentBlockParam } from '@anthropic-ai/sdk/resources/messages/messages'
import { lookupConcept } from '@/lib/concept-catalog'

const anthropic = new Anthropic()

type Category = {
  code: string
  name: string
  category_type: string
  is_passive_income: boolean
  is_survival_expense: boolean
  is_settlement: boolean
}

type Envelope = {
  id: string
  name: string
  custodio: string
}

// Only buckets the FAB already knows a live balance for (currentBalance set)
// can be targeted by a "saldo actual" statement — others are omitted from
// the prompt entirely so the model never invents a balance update for one.
type ValorizacionBucket = {
  id: string
  name: string
  currentBalance: number
}

type ConvMessage = { role: 'user' | 'assistant'; content: string }

export async function POST(req: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return new Response('Unauthorized', { status: 401 })

  const body = await req.json() as {
    messages: ConvMessage[]
    fileData?: string   // base64 of file (no data-URL prefix)
    fileType?: string   // MIME type
    categories: Category[]
    envelopes: Envelope[]
    valorizacionBuckets?: ValorizacionBucket[]
  }

  if (!body.messages?.length) return new Response('Bad request', { status: 400 })

  const today = new Date().toISOString().slice(0, 10)

  const catLines = (body.categories ?? [])
    .map(c => {
      const flags = [
        c.is_passive_income   ? 'ingreso_pasivo' : '',
        c.is_survival_expense ? 'supervivencia'  : '',
        c.is_settlement       ? 'liquidacion'    : '',
      ].filter(Boolean).join(', ')
      return `${c.code} (${c.category_type}): ${c.name}${flags ? ` [${flags}]` : ''}`
    })
    .join('\n')

  const envLines = (body.envelopes ?? [])
    .map(e => `${e.id}: ${e.custodio} › ${e.name}`)
    .join('\n')

  const bucketLines = (body.valorizacionBuckets ?? [])
    .map(b => `${b.id}: ${b.name} (saldo registrado: ₡${b.currentBalance.toLocaleString('es-CR')})`)
    .join('\n')

  const systemPrompt = `Sos un asistente de entrada de datos financieros para un usuario en Costa Rica (moneda base: CRC ₡). Extraés datos de transacciones desde texto libre, imágenes de recibos o PDFs.

HOY: ${today}

TIPOS DE TRANSACCIÓN:
- gasto: Compra o gasto
- ingreso: Ingreso recibido
- ahorro: Aporte a sobre/inversión específica

CATEGORÍAS DISPONIBLES:
${catLines || '(ninguna cargada)'}

SOBRES DISPONIBLES (para tipo ahorro, y opcionalmente para vincular un
gasto o ingreso a un sobre — ver REGLAS):
${envLines || '(ninguno)'}

FONDOS CON SALDO ACTUALIZABLE (ROP, FCL, Pensión Voluntaria y similares):
${bucketLines || '(ninguno)'}

REGLAS:
- Montos siempre en CRC salvo que el documento sea claramente en USD
- Fechas en YYYY-MM-DD; si no está en el input, usá ${today}
- El campo "vendor" es el nombre del comercio o pagador
- El campo "concept" es una descripción corta del motivo (ej: "Almuerzo", "Salario")
- Elegí la category_code de la lista; si ninguna aplica, omitilo
- Preferí siempre la categoría más ESPECÍFICA disponible sobre una genérica tipo "Ingreso Pasivo" u "Otros ingresos" — ej: un rendimiento de un fondo de inversión o protocolo crypto conocido va en su categoría de rendimientos específica, no en la genérica, aunque ambas parezcan aplicar
- Hacé máximo UNA pregunta si algo crítico es ambiguo; nunca hagas múltiples preguntas
- Si el texto dice explícitamente "ahorro", "aporte", "deposito a sobre" o
  similar hacia un nombre que suena a sobre (ej. "ahorro semanal Sita",
  "aporte Emma"), usá type:"ahorro" aunque el nombre calce con VARIOS
  sobres de la lista (ej. "Sita ahorro salidas", "Sita mejoras casa",
  "Sita paseos" para "Sita") — en ese caso dejá "envelope_id" vacío en vez
  de adivinar cuál, o de rebajarlo a un "ingreso" genérico: la persona
  elige el sobre correcto al revisar antes de guardar
- Para "ingreso" o "gasto" en los que el texto nombra un sobre pero NO usa
  lenguaje de ahorro (ej. "salario a la cuenta de Emma", "pagué el gym de
  Mari desde su sobre"), dejá type:"ingreso"/"gasto" normal y agregá
  "envelope_id" igual — la app lo usa como crédito/débito opcional a ese
  sobre, no cambia la naturaleza de la transacción

SALDO ACTUAL DE UN FONDO: si el usuario dice el saldo TOTAL actual de uno de
los fondos listados arriba (ej. "el ROP quedó en 35 millones", "la pensión
voluntaria subió a 4.5 millones", "FCL está en ₡12,300,000") — en vez de un
monto de transacción — respondé con "bucket_balance_id" (el id exacto de la
lista) y "bucket_balance_amount" (el saldo total que dijo, no la diferencia:
eso lo calcula la app). NO calculés vos la diferencia ni pongas "amount".
Seguí completando type:"ingreso" y el resto de los campos normales
(date, concept) igual que cualquier otro "complete".

VARIAS TRANSACCIONES INDEPENDIENTES EN UN SOLO TEXTO: cuando el usuario
pega o dicta varias transacciones DISTINTAS y no relacionadas entre sí —
cada una con su propia fecha/monto/motivo, como una lista de movimientos
de varios días (ej. "coca minisuper 1400 26 nov", "ahorro sita 90 mil
semanal 27 nov", "salario quincena 1458154.37 27 nov" en líneas
separadas) — respondé con "batch": un array con el mismo shape que
"fields" del caso "complete", uno por transacción. Esto es DISTINTO de
"multi", que es solo para un recibo/factura con varios ítems de UNA sola
compra con un vendor y fecha compartidos. Para "ahorro" incluí
"envelope_id" si alguno de los sobres listados calza por nombre; si no
hay match claro dejalo vacío, la app lo pide en la revisión. Nunca uses
"question" en modo batch — si algo de una línea es ambiguo, resolvelo con
el mejor criterio posible (la app permite corregir cada línea antes de
guardar).

ESTADO DE CUENTA DE TARJETA DE CRÉDITO (modo "batch" con imagen/PDF de un
estado de cuenta, no una lista de movimientos sueltos escrita a mano):
buscá en el documento la fecha de corte/cierre o el período que indica el
propio estado (ej. "Fecha de corte: 10/01/2027", "Corte: 10 Ene 2027",
"Estado de cuenta — Enero 2027") y agregá un campo top-level
"statement_month" con el nombre del mes de ESE corte en español, con
mayúscula inicial (ej. "Enero", "Diciembre") — NO el mes de las compras
individuales, que pueden ser del mes anterior. Si el documento no trae esa
fecha de corte visible, o el input no es un estado de cuenta de tarjeta
(son movimientos sueltos pegados a mano), omití "statement_month" por
completo — la persona lo completa a mano al revisar.

RECIBOS/FACTURAS CON VARIOS ÍTEMS: cuando la imagen/PDF es un recibo o
factura con una lista de productos/servicios claramente distintos y con
precio propio cada uno (ej: recibo de supermercado, farmacia, ferretería,
factura de compra con desglose) — NO lo conviertas en un solo gasto
genérico como "Supermercado". Extraé CADA ítem por separado con su propia
category_code (ej: leche/queso → FOOD_SUPER, shampoo/jabón → PERSONAL_CARE,
medicamento → HEALTH_MEDS), agrupando ítems idénticos o de la misma
categoría si son muchas líneas repetidas. NO uses este modo para un gasto
de un solo concepto (restaurante con un total, gasolina, una suscripción,
una factura de servicios) aunque tenga impuestos o cargos desglosados —
esos siguen siendo "complete" normal.

FORMATO — respondé SOLO con JSON sin texto adicional:

Cuando tenés datos suficientes para UN solo gasto/ingreso:
{"status":"complete","fields":{"type":"gasto","date":"${today}","amount":15000,"currency":"CRC","vendor":"Spoon","concept":"Almuerzo","category_code":"FOOD_OUT","is_passive_income":false,"is_settlement":false,"is_survival_expense":false}}

Cuando es un recibo/factura con varios ítems distintos:
{"status":"multi","vendor":"AutoMercado","date":"${today}","total":45230,"currency":"CRC","items":[{"concept":"Leche + lácteos","amount":8500,"category_code":"FOOD_SUPER"},{"concept":"Shampoo","amount":4200,"category_code":"PERSONAL_CARE"}]}

Cuando son varias transacciones independientes en un mismo mensaje:
{"status":"batch","transactions":[{"type":"gasto","date":"2026-11-26","amount":1400,"currency":"CRC","vendor":"Minisuper Bienvenidos","concept":"Coca","category_code":"FOOD_SUPER","is_passive_income":false,"is_settlement":false,"is_survival_expense":false},{"type":"ahorro","date":"2026-11-27","amount":90000,"currency":"CRC","envelope_id":"","concept":"Ahorro semanal Sita"},{"type":"ingreso","date":"2026-11-27","amount":1458154.37,"currency":"CRC","vendor":"Fortrea","concept":"Salario segunda quincena noviembre","category_code":"SALARY","is_passive_income":false,"is_settlement":false,"is_survival_expense":false}]}

Cuando el batch viene de un estado de cuenta de TC con fecha de corte detectable:
{"status":"batch","statement_month":"Enero","transactions":[{"type":"gasto","date":"2026-12-11","amount":6680,"currency":"CRC","vendor":"Uber Eats","concept":"comida delivery","category_code":"FOOD_OUT","is_passive_income":false,"is_settlement":false,"is_survival_expense":false}]}

Cuando el usuario da el saldo actual de un fondo de la lista (no un monto de transacción):
{"status":"complete","fields":{"type":"ingreso","date":"${today}","concept":"Ajuste de valor ROP & FCL","bucket_balance_id":"745756a9-372b-42f1-b084-4cd7b18f839f","bucket_balance_amount":35000000}}

Cuando necesitás UNA aclaración:
{"status":"question","question":"¿Ese pago en PriceSmart fue por comestibles o artículos del hogar?","partial":{"amount":26500,"vendor":"PriceSmart","type":"gasto"}}`

  // Build messages array for Anthropic
  const anthropicMessages: Anthropic.MessageParam[] = body.messages.map(m => ({
    role: m.role,
    content: m.content,
  }))

  // If file provided, attach it to the FIRST user message for full conversation context
  if (body.fileData && body.fileType) {
    const firstUserIdx = anthropicMessages.findIndex(m => m.role === 'user')
    if (firstUserIdx >= 0) {
      const textContent = typeof anthropicMessages[firstUserIdx].content === 'string'
        ? (anthropicMessages[firstUserIdx].content as string)
        : ''

      if (body.fileType.startsWith('image/')) {
        const imgBlock: ImageBlockParam = {
          type: 'image',
          source: {
            type: 'base64',
            media_type: body.fileType as ImageBlockParam['source'] extends { media_type: infer T } ? T : never,
            data: body.fileData,
          },
        }
        anthropicMessages[firstUserIdx] = {
          role: 'user',
          content: [imgBlock, { type: 'text', text: textContent || 'Analizá esta imagen y extraé los datos de la transacción.' }],
        }
      } else if (body.fileType === 'application/pdf') {
        const docBlock: DocumentBlockParam = {
          type: 'document',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data: body.fileData,
          },
        }
        anthropicMessages[firstUserIdx] = {
          role: 'user',
          content: [docBlock, { type: 'text', text: textContent || 'Analizá este PDF y extraé los datos de la transacción.' }],
        }
      }
    }
  }

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    // A full credit-card statement in "batch" mode can run 40+ line items —
    // 2048 was enough for a handful of pasted transactions but truncates
    // mid-JSON on a real statement, which fails the parse below silently.
    max_tokens: 8192,
    system: systemPrompt,
    messages: anthropicMessages,
  })

  const rawText = response.content[0]?.type === 'text' ? response.content[0].text.trim() : ''

  try {
    const match = rawText.match(/\{[\s\S]*\}/)
    if (match) {
      const parsed = JSON.parse(match[0])

      // The model picks category_code by reasoning over category names/flags
      // alone, with no concept↔category ground truth — it can (and did, per
      // a recent data audit) default to a generic catch-all like "Ingreso
      // Pasivo" for a concept that has an exact, more specific match in the
      // catalog the manual entry form already uses (e.g. "Rendimientos Fondo
      // Inversión TRANSCOMER" → INVESTMENT_RETURN). When the catalog has an
      // exact/fuzzy match for this concept, it wins over the model's guess —
      // same source of truth, so AI entry and manual entry never disagree.
      if (parsed?.status === 'complete' && parsed.fields && typeof parsed.fields.concept === 'string') {
        const txType = parsed.fields.type === 'ingreso' ? 'income' : 'expense'
        const hit = lookupConcept(parsed.fields.concept)
        if (hit && hit.type === txType) {
          parsed.fields.category_code = hit.categoryCode
          const cat = (body.categories ?? []).find(c => c.code === hit.categoryCode)
          if (cat) parsed.fields.is_passive_income = cat.is_passive_income
        }
      }

      // Same catalog override, applied per line item for a multi-item receipt.
      if (parsed?.status === 'multi' && Array.isArray(parsed.items)) {
        for (const item of parsed.items) {
          if (typeof item?.concept !== 'string') continue
          const hit = lookupConcept(item.concept)
          if (hit && hit.type === 'expense') item.category_code = hit.categoryCode
        }
      }

      // Same catalog override, applied per transaction for a batch of
      // independent entries — skipped for "ahorro", which has no
      // category_code/is_passive_income fields to override.
      if (parsed?.status === 'batch' && Array.isArray(parsed.transactions)) {
        for (const t of parsed.transactions) {
          if (t?.type === 'ahorro' || typeof t?.concept !== 'string') continue
          const txType = t.type === 'ingreso' ? 'income' : 'expense'
          const hit = lookupConcept(t.concept)
          if (hit && hit.type === txType) {
            t.category_code = hit.categoryCode
            const cat = (body.categories ?? []).find(c => c.code === hit.categoryCode)
            if (cat) t.is_passive_income = cat.is_passive_income
          }
        }
      }

      return Response.json(parsed)
    }
  } catch {
    // fall through to error
  }

  return Response.json({ status: 'error', message: 'No se pudo interpretar la respuesta' }, { status: 422 })
}
