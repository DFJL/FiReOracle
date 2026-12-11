export type Alert = {
  id: string
  type: 'runway' | 'budget' | 'goal' | 'trend'
  severity: 'warning' | 'error'
  title: string
  message: string
}

function fmtCRC(n: number) {
  return new Intl.NumberFormat('es-CR', { style: 'currency', currency: 'CRC', maximumFractionDigits: 0 }).format(n)
}

export function computeAlerts({
  liquidBalance,
  avgMonthlyExpense,
  runwayYellowMonths,
  runwayGreenMonths,
  budgetsWithCode,
  thisMonthSpendByCode,
  goals,
  goalFundingAlertRatio,
}: {
  liquidBalance: number
  avgMonthlyExpense: number
  runwayYellowMonths: number
  runwayGreenMonths: number
  budgetsWithCode: Array<{ id: string; category: string; auto_tx_category_code: string; monthly_limit: number }>
  thisMonthSpendByCode: Record<string, number>
  goals: Array<{
    id: string
    name: string
    current_amount: number
    target_amount_crc: number
    target_date: string | null
    monthly_rhythm: number
    created_at: string
    is_manual: boolean
    days_since_checkin: number | null
  }>
  goalFundingAlertRatio: number
}): Alert[] {
  const alerts: Alert[] = []

  // Runway Alert
  if (avgMonthlyExpense > 0) {
    const runwayMonths = liquidBalance / avgMonthlyExpense
    if (runwayMonths < runwayYellowMonths) {
      alerts.push({
        id: 'runway',
        type: 'runway',
        severity: runwayMonths < runwayYellowMonths * 0.5 ? 'error' : 'warning',
        title: 'Runway bajo',
        message: `Tu liquidez cubre ${runwayMonths.toFixed(1)} meses de gastos. Meta: ${runwayGreenMonths} meses.`,
      })
    }
  }

  // Category Budget Alert
  for (const budget of budgetsWithCode) {
    const spent = thisMonthSpendByCode[budget.auto_tx_category_code] ?? 0
    if (spent > budget.monthly_limit) {
      alerts.push({
        id: `budget-${budget.id}`,
        type: 'budget',
        severity: 'warning',
        title: budget.category,
        message: `Superó el presupuesto: ${fmtCRC(spent)} de ${fmtCRC(budget.monthly_limit)}.`,
      })
    }
  }

  // Goal at Risk Alert — pace-aware: a brand-new goal with a distant deadline
  // shouldn't alarm just because it isn't funded yet. Only fires once there's
  // a real monthly rhythm to judge, and that rhythm projects short of target
  // by the deadline.
  const now = new Date()
  for (const goal of goals) {
    if (!goal.target_date) continue
    if (goal.current_amount >= goal.target_amount_crc) continue
    if (goal.monthly_rhythm <= 0) continue // no deposit history yet — nothing to judge pace against

    const target = new Date(goal.target_date + 'T12:00:00')
    const monthsRemaining = Math.max(
      (target.getFullYear() - now.getFullYear()) * 12 + (target.getMonth() - now.getMonth()),
      0
    )
    const projected = goal.current_amount + goal.monthly_rhythm * monthsRemaining
    const ratio = goal.target_amount_crc > 0 ? projected / goal.target_amount_crc : 0
    if (ratio < goalFundingAlertRatio) {
      alerts.push({
        id: `goal-${goal.id}`,
        type: 'goal',
        severity: 'warning',
        title: goal.name,
        message: `Al ritmo actual, proyectás ${fmtCRC(projected)} de ${fmtCRC(goal.target_amount_crc)} para ${goal.target_date.slice(0, 7)}.`,
      })
    }
  }

  // Goal Checkin Reminder — manual goals go stale silently since nothing
  // updates them automatically; nudge after a month without a checkin.
  for (const goal of goals) {
    if (!goal.is_manual) continue
    if (goal.current_amount >= goal.target_amount_crc) continue
    const daysSince = goal.days_since_checkin ?? Math.floor((now.getTime() - new Date(goal.created_at).getTime()) / (1000 * 60 * 60 * 24))
    if (daysSince > 30) {
      alerts.push({
        id: `goal-checkin-${goal.id}`,
        type: 'goal',
        severity: 'warning',
        title: goal.name,
        message: `No actualizás el progreso hace ${daysSince} días. Dale un repaso.`,
      })
    }
  }

  return alerts
}
