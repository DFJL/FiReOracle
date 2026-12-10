// The app's aguinaldo cycle runs Dec of (year-1) through Nov of (year) —
// the bonus itself lands in December of `year`. Mirrors the same math
// /presupuesto uses (aguinaldoPeriodStart = `${year-1}-12-01`, end =
// `${year}-11-30`), so a December charge always belongs to NEXT year's
// cycle even though the calendar year hasn't turned yet.
export function aguinaldoYearFor(dateStr: string): number {
  const [y, m] = dateStr.split('-').map(Number)
  return m === 12 ? y + 1 : y
}
