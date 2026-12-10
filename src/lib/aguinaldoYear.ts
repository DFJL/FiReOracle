// NOTE: this is plain calendar year, NOT /presupuesto's Dec-rollover accrual
// period (aguinaldoPeriodStart = `${year-1}-12-01`..`${year}-11-30`) — that
// formula estimates which payout a given salary date's withholding counts
// toward. aguinaldo_allocations.year, as actually used by the spending
// bitácora (navidad/regalos/etc.), is the calendar year you receive AND
// spend that bonus in — e.g. every allocation row created this session for
// Christmas 2026 spending is tagged year=2026, December charges included.
// Do not reintroduce the +1 rollover here without re-checking real data.
export function aguinaldoYearFor(dateStr: string): number {
  return parseInt(dateStr.slice(0, 4), 10)
}
