// Suggests which corte (billing cycle) a credit card charge belongs to,
// given the card's cutoff day — e.g. a card that cuts on the 10th already
// rolls a charge dated the 10th itself into the NEXT month's corte (the cut
// happens at the start of that day), and only days strictly before it stay
// in the current month's. Pure date math, no I/O, so it's usable both
// server-side (import/add flows) and client-side (the ✏️ editor's "sugerir"
// button).
const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
]

export function computeStatementLabel(dateStr: string, cutoffDay: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  let year = y
  let month = m // 1-12
  if (d >= cutoffDay) {
    month += 1
    if (month > 12) { month = 1; year += 1 }
  }
  const name = MESES[month - 1]
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${year}`
}
