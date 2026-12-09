// The "Zero Audit" from the Wealth Day framework: a handful of ways an
// otherwise sound portfolio gets reset to zero. Every check here reads data
// the app already computes elsewhere (loans, runway, bucket balances, goal
// dates) — nothing here is a parallel copy of a formula that lives
// somewhere else. The two checks that have no data signal at all (leverage,
// forced-seller risk) stay as the reviewer's own written answer in
// life_reviews instead of being faked here.

export type ZeroAuditStatus = 'ok' | 'warn'

export type ZeroAuditFinding = {
  id: string
  label: string
  status: ZeroAuditStatus
  detail: string
}

export type ZeroAuditInput = {
  loans: { name: string; interestRate: number; balanceCrc: number }[]
  expensiveDebtThreshold: number // e.g. fire_expected_return — borrowing above this costs more than markets can be expected to return
  // Liquid ÷ outlier-cleaned avg monthly spend. Deliberately NOT /progreso's
  // "runway" (net burn = obligations minus passive income) — kept as a
  // separate, simpler figure so the two numbers are never mixed up.
  freedomMonths: number
  freedomMonthsFloor: number
  buckets: { name: string; balanceCrc: number; liquidityTier: string }[]
  investedCrc: number
  concentrationThreshold?: number // default 0.10
  goalsDueSoonIlliquid: { name: string; targetDate: string }[] // pre-filtered by the caller: target_date within 5y AND funded from a non-liquid source
}

export function computeZeroAudit(input: ZeroAuditInput): ZeroAuditFinding[] {
  const concentrationThreshold = input.concentrationThreshold ?? 0.10
  const findings: ZeroAuditFinding[] = []

  const expensiveLoans = input.loans.filter(l => l.interestRate > input.expensiveDebtThreshold)
  findings.push(
    expensiveLoans.length === 0
      ? { id: 'expensive_debt', label: 'Deuda cara', status: 'ok', detail: 'Ninguna deuda por encima del retorno esperado.' }
      : {
          id: 'expensive_debt',
          label: 'Deuda cara',
          status: 'warn',
          detail: expensiveLoans
            .map(l => `${l.name} al ${(l.interestRate * 100).toFixed(1)}%`)
            .join(', '),
        }
  )

  findings.push(
    input.freedomMonths >= input.freedomMonthsFloor
      ? { id: 'freedom_months', label: 'Meses de libertad', status: 'ok', detail: `${input.freedomMonths.toFixed(1)} meses — por encima de tu mínimo (${input.freedomMonthsFloor}).` }
      : { id: 'freedom_months', label: 'Meses de libertad', status: 'warn', detail: `${input.freedomMonths.toFixed(1)} meses — por debajo de tu mínimo (${input.freedomMonthsFloor}).` }
  )

  const concentrated = input.investedCrc > 0
    ? input.buckets.filter(b => b.balanceCrc / input.investedCrc > concentrationThreshold)
    : []
  findings.push(
    concentrated.length === 0
      ? { id: 'concentration', label: 'Concentración', status: 'ok', detail: `Ningún bucket supera ${(concentrationThreshold * 100).toFixed(0)}% de lo invertido.` }
      : {
          id: 'concentration',
          label: 'Concentración',
          status: 'warn',
          detail: concentrated
            .map(b => `${b.name} (${((b.balanceCrc / input.investedCrc) * 100).toFixed(0)}%)`)
            .join(', '),
        }
  )

  findings.push(
    input.goalsDueSoonIlliquid.length === 0
      ? { id: 'money_due_soon', label: 'Dinero a <5 años en activos no líquidos', status: 'ok', detail: 'Ninguna meta con fecha próxima depende de vender inversiones.' }
      : {
          id: 'money_due_soon',
          label: 'Dinero a <5 años en activos no líquidos',
          status: 'warn',
          detail: input.goalsDueSoonIlliquid.map(g => `${g.name} (${g.targetDate})`).join(', '),
        }
  )

  return findings
}
