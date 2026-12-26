// Suggests which corte (billing cycle) a credit card charge belongs to,
// given the card's cutoff day — e.g. a card that cuts on the 10th bills a
// charge dated the 10th or earlier under that same month's corte, and
// anything after under the next month's. Pure date math, no I/O, so it's
// usable both server-side (import/add flows) and client-side (the ✏️
// editor's "sugerir" button).
const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
]

export function computeStatementLabel(dateStr: string, cutoffDay: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  let year = y
  let month = m // 1-12
  if (d > cutoffDay) {
    month += 1
    if (month > 12) { month = 1; year += 1 }
  }
  const name = MESES[month - 1]
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${year}`
}
