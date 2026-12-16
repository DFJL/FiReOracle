export interface BucketPosition {
  symbol: string
  quantity: number
  market_value_usd: number
  avg_cost_usd: number | null
}

export type RungTriggerType = 'pct_gain' | 'price' | 'cost_recovery'

export interface SellPlanRung {
  id: string
  sort_order: number
  trigger_type: RungTriggerType
  trigger_value: number | null
  sell_pct: number | null
  executed: boolean
  executed_at: string | null
  executed_qty: number | null
  executed_price: number | null
  notes: string | null
}

export interface SellPlan {
  id: string
  account_id: string
  symbol: string
  notes: string | null
  rungs: SellPlanRung[]
}

export interface BucketData {
  key: string
  name: string
  industry: string
  color: string
  vendors: string[]
  deposits: number
  liquidaciones: number
  rendimientos: number
  passiveValuation: number
  markToMarketLoss: number
  directSpend: number
  balance: number
  valorizationNet: number
  positions?: BucketPosition[]
  sellPlans?: SellPlan[]
  accountId?: string | null
  accountCurrency?: string
  cryptoLinked?: boolean
  balanceNative?: number
  balanceHistory?: { date: string; balance: number; balanceNative: number | null }[]
}

export type BucketTxType = 'deposit' | 'liquidacion' | 'rendimiento' | 'valorizacion' | 'perdida' | 'gasto_directo' | 'otro'

export interface BucketTx {
  id: string
  date: string
  amount: number
  concept: string | null
  vendor: string | null
  tx_type: BucketTxType
}
