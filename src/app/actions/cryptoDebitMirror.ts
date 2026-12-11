'use server'

// Mirrors a FireOracle expense paid "con bucket de inversión" (the FAB's
// crypto-debit-card option, e.g. a PriceSmart purchase billed straight to
// the etherfi card) into crypto.transactions as a transfer_out.
//
// Without this, bucketBalance.ts's snapshot_based balance (which NEVER
// replays FireOracle transactions — only account_balance_snapshots, itself
// fed exclusively from crypto.transactions) stays inflated forever: the
// expense shows up correctly in FireOracle's own ledger, but the crypto
// wallet it actually came out of never shrinks, and computeYieldHistory's
// flow calc for a crypto-linked bucket also ignores FireOracle transactions
// entirely, so the spend would otherwise get misread as negative yield.
//
// A bucket with no active crypto_portfolio_links (IBKR, Dominion, etc.) is
// a no-op, not an error — this only applies to crypto-backed buckets.
//
// Idempotent via source_tx_id (unique on crypto.transactions): safe to call
// again on every edit of the same FireOracle transaction, and clears the
// mirror if the bucket is removed or changed to a non-crypto one.

import { createClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { fetchExchangeRate } from '@/lib/exchange-rate'

function createCryptoAdminClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false }, db: { schema: 'crypto' } }
  )
}

export async function syncCryptoDebitMirror(params: {
  txId: string
  bucketId: string | null
  date: string
  vendor: string | null
  amountCrc: number
  amountUsd: number | null
  exchangeRateUsed: number | null
}): Promise<{ error: string | null }> {
  const crypto = createCryptoAdminClient()

  if (!params.bucketId) {
    const { error } = await crypto.from('transactions').delete().eq('source_tx_id', params.txId)
    return { error: error?.message ?? null }
  }

  const admin = createAdminClient()
  const { data: links } = await admin
    .from('crypto_portfolio_links')
    .select('portfolio_id, ownership_pct')
    .eq('bucket_id', params.bucketId)
    .eq('is_active', true)

  if (!links || links.length === 0) {
    // Not (or no longer) a crypto-backed bucket — remove any stale mirror
    // from a previous edit that did point at one.
    const { error } = await crypto.from('transactions').delete().eq('source_tx_id', params.txId)
    return { error: error?.message ?? null }
  }

  const portfolioId = [...links].sort((a, b) => Number(b.ownership_pct) - Number(a.ownership_pct))[0].portfolio_id

  let amountUsd = params.amountUsd
  if (amountUsd == null) {
    const rate = params.exchangeRateUsed ?? (await fetchExchangeRate()).sell
    amountUsd = params.amountCrc / rate
  }

  const { data: usdcAsset } = await crypto.from('assets').select('id').eq('symbol', 'USDC').maybeSingle()
  if (!usdcAsset) return { error: 'No se encontró el activo USDC en crypto.assets' }

  const { error } = await crypto.from('transactions').upsert(
    {
      portfolio_id: portfolioId,
      asset_id: usdcAsset.id,
      type: 'transfer_out',
      qty: +amountUsd.toFixed(6),
      price_usd: 1,
      fee_usd: 0,
      date: params.date,
      notes: `Tarjeta - ${params.vendor ?? 'gasto'} CRC`,
      source_tx_id: params.txId,
    },
    { onConflict: 'source_tx_id' }
  )

  return { error: error?.message ?? null }
}

export async function removeCryptoDebitMirror(txId: string): Promise<{ error: string | null }> {
  const crypto = createCryptoAdminClient()
  const { error } = await crypto.from('transactions').delete().eq('source_tx_id', txId)
  return { error: error?.message ?? null }
}
