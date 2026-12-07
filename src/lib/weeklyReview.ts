// Weekly passive digest sent over Telegram (see /api/cron/weekly-review) —
// "qué cumpliste, qué no, y por qué". The budget system tracks completion
// per QUINCENA (Q1 = días 1-15, Q2 = 16-fin de mes), not per week, so this
// reports quincena progress honestly labeled as such instead of pretending
// a weekly cadence the data doesn't have. The real transaction activity
// over the last 7 days IS genuinely weekly, so that part is reported as-is.

import Anthropic from '@anthropic-ai/sdk'
import { createAdminClient } from '@/lib/supabase/admin'
import { getGroupLabel } from '@/app/(dashboard)/resumen/categoryUtils'

const anthropic = new Anthropic()

export type WeeklyReview = {
  quincena: { label: string; q: 1 | 2; done: { category: string; amount: number }[]; pending: { category: string; amount: number }[]; daysLeft: number }
  week: { totalSpent: number; topCategories: { label: string; amount: number }[]; from: string; to: string }
  whyGuess: string | null
}

function fmtCRC(n: number): string {
  return `₡${Math.round(n).toLocaleString('es-CR')}`
}

export async function getWeeklyReview(userId: string): Promise<WeeklyReview | null> {
  const admin = createAdminClient()
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  const day = now.getDate()
  const q: 1 | 2 = day <= 15 ? 1 : 2
  const lastDayOfMonthNum = new Date(year, month, 0).getDate()
  const lastDayOfMonth = new Date(year, month, 0).toISOString().slice(0, 10)
  const quincenaEndDay = q === 1 ? 15 : lastDayOfMonthNum
  const daysLeftInQuincena = Math.max(quincenaEndDay - day, 0)

  const weekEnd = new Date(now)
  const weekStart = new Date(now)
  weekStart.setDate(weekStart.getDate() - 6)
  const weekStartStr = weekStart.toISOString().slice(0, 10)
  const weekEndStr = weekEnd.toISOString().slice(0, 10)

  const [
    { data: allBudgetRows },
    { data: doneRows },
    { data: weekTxs },
  ] = await Promise.all([
    admin.from('budgets')
      .select('category, budget_type, q1_amount, q2_amount, effective_from')
      .eq('user_id', userId)
      .eq('is_active', true)
      .in('budget_type', ['expense', 'savings'])
      .lte('effective_from', lastDayOfMonth)
      .order('category')
      .order('effective_from', { ascending: false }),
    admin.from('budget_monthly_done')
      .select('category, q1_done, q2_done')
      .eq('user_id', userId).eq('year', year).eq('month', month),
    admin.from('transactions')
      .select('amount, category_code, vendor, concept, movement_type, date')
      .eq('user_id', userId)
      .gte('date', weekStartStr).lte('date', weekEndStr)
      .in('movement_type', ['expense', 'cash_withdrawal'])
      .not('amount', 'is', null),
  ])

  // Dedup: most recent row per (category, budget_type) — same fix as /presupuesto.
  const seen = new Set<string>()
  const budgetRows = (allBudgetRows ?? []).filter(b => {
    const key = `${b.category}|${b.budget_type}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  const doneMap = new Map((doneRows ?? []).map(d => [d.category, d]))
  const done: { category: string; amount: number }[] = []
  const pending: { category: string; amount: number }[] = []
  for (const b of budgetRows) {
    const amount = q === 1 ? Number(b.q1_amount ?? 0) : Number(b.q2_amount ?? 0)
    if (amount <= 0) continue
    const isDone = doneMap.get(b.category)?.[q === 1 ? 'q1_done' : 'q2_done'] ?? false
    ;(isDone ? done : pending).push({ category: b.category, amount })
  }

  const weekRows = weekTxs ?? []
  const totalSpent = weekRows.reduce((s, t) => s + Number(t.amount ?? 0), 0)
  const byGroup = new Map<string, number>()
  for (const t of weekRows) {
    const label = getGroupLabel(t.category_code ?? 'MISC')
    byGroup.set(label, (byGroup.get(label) ?? 0) + Number(t.amount ?? 0))
  }
  const topCategories = [...byGroup.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([label, amount]) => ({ label, amount }))

  if (done.length === 0 && pending.length === 0 && weekRows.length === 0) return null

  // Pending items aren't actually a signal until the quincena is close to
  // closing — most are funded on payday, not continuously, so guessing a
  // "why" when there's still a week+ left just invents a plausible-sounding
  // but wrong story (e.g. blaming December spending on day 6 of a 15-day window).
  const whyGuess = daysLeftInQuincena <= 3
    ? await guessWhy({ pending, topCategories, weekRows })
    : null

  return {
    quincena: { label: `Q${q} de ${MONTH_NAMES[month - 1]}`, q, done, pending, daysLeft: daysLeftInQuincena },
    week: { totalSpent, topCategories, from: weekStartStr, to: weekEndStr },
    whyGuess,
  }
}

const MONTH_NAMES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre']

async function guessWhy(input: {
  pending: { category: string; amount: number }[]
  topCategories: { label: string; amount: number }[]
  weekRows: { vendor: string | null; concept: string | null; amount: number | null }[]
}): Promise<string | null> {
  if (input.pending.length === 0) return null

  const sampleConcepts = input.weekRows
    .filter(t => Number(t.amount ?? 0) > 0)
    .sort((a, b) => Number(b.amount ?? 0) - Number(a.amount ?? 0))
    .slice(0, 8)
    .map(t => `${t.concept ?? t.vendor ?? 'gasto'} (${fmtCRC(Number(t.amount ?? 0))})`)

  const prompt = `Categorías de presupuesto pendientes esta quincena: ${input.pending.map(p => `${p.category} (${fmtCRC(p.amount)})`).join(', ') || 'ninguna'}.
Categorías con más gasto esta semana: ${input.topCategories.map(c => `${c.label} (${fmtCRC(c.amount)})`).join(', ') || 'ninguna'}.
Transacciones más grandes de la semana: ${sampleConcepts.join(', ') || 'ninguna'}.

Con esto, proponé en UNA sola oración corta (máximo 25 palabras) una posible razón de por qué esas categorías pendientes no se han cumplido. Framealo como hipótesis ("parece que...", "quizás..."), nunca como un hecho. Responde en español de Costa Rica, sin markdown, sin asteriscos, solo la oración.`

  try {
    const res = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 100,
      messages: [{ role: 'user', content: prompt }],
    })
    const text = res.content.find((b): b is Anthropic.TextBlock => b.type === 'text')?.text
    return text ? text.replace(/[*_]/g, '').trim() : null
  } catch {
    return null
  }
}

export function formatWeeklyReviewMessage(r: WeeklyReview): string {
  const lines: string[] = []
  lines.push(`📅 *Revisión semanal — FiReOracle*`)
  lines.push('')
  lines.push(`*${r.quincena.label}*`)
  if (r.quincena.done.length > 0) {
    lines.push(`✅ Cumplido: ${r.quincena.done.map(d => d.category).join(', ')}`)
  }
  if (r.quincena.pending.length > 0) {
    const deadline = r.quincena.daysLeft <= 0
      ? 'cierra hoy'
      : r.quincena.daysLeft === 1
        ? 'queda 1 día'
        : `quedan ${r.quincena.daysLeft} días`
    lines.push(`⏳ Pendiente (${deadline} de quincena): ${r.quincena.pending.map(p => `${p.category} (${fmtCRC(p.amount)})`).join(', ')}`)
  }
  lines.push('')
  lines.push(`*Esta semana* (${r.week.from} a ${r.week.to})`)
  lines.push(`Gastaste ${fmtCRC(r.week.totalSpent)} en total.`)
  if (r.week.topCategories.length > 0) {
    lines.push(`Más en: ${r.week.topCategories.map(c => `${c.label} (${fmtCRC(c.amount)})`).join(', ')}`)
  }
  if (r.whyGuess) {
    lines.push('')
    lines.push(`🤔 ${r.whyGuess}`)
  }
  return lines.join('\n')
}
