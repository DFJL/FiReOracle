import { createAdminClient } from '@/lib/supabase/admin'
import { sendTelegramMessage } from '@/app/actions/telegram'
import { getDailyFact } from '@/lib/dailyFacts'
import { computeNetWorthTotals } from '@/lib/netWorthTotals'

// Crash Letter: tracks each user's net-worth peak and, the first time net
// worth falls crash_trigger_pct below it, sends the letter they pre-wrote
// for exactly this moment. crash_alert_fired_peak remembers which peak the
// alert already fired for, so it sends once per drawdown episode — it
// re-arms only once a new, higher peak is set.
async function checkCrashAlert(admin: ReturnType<typeof createAdminClient>, userId: string, chatId: string) {
  const { data: fc } = await admin
    .from('user_financial_config')
    .select('crash_letter, crash_trigger_pct, net_worth_peak_crc, net_worth_peak_date, crash_alert_fired_peak')
    .eq('user_id', userId)
    .maybeSingle()
  if (!fc) return

  const netWorth = await computeNetWorthTotals(admin, userId)
  const current = netWorth.patrimonio_total_crc
  const peak = fc.net_worth_peak_crc !== null ? Number(fc.net_worth_peak_crc) : null
  const today = new Date().toISOString().slice(0, 10)

  if (peak === null || current > peak) {
    await admin.from('user_financial_config')
      .update({ net_worth_peak_crc: current, net_worth_peak_date: today })
      .eq('user_id', userId)
    return
  }

  if (!fc.crash_letter || peak <= 0) return
  const drawdownPct = ((peak - current) / peak) * 100
  const triggerPct = Number(fc.crash_trigger_pct ?? 30)
  const alreadyFired = fc.crash_alert_fired_peak !== null && Number(fc.crash_alert_fired_peak) === peak
  if (drawdownPct < triggerPct || alreadyFired) return

  const text = `📉 *Caída de ${drawdownPct.toFixed(1)}% desde tu máximo — tu carta*\n\n${fc.crash_letter}`
  const err = await sendTelegramMessage(chatId, text)
  if (!err) {
    await admin.from('user_financial_config').update({ crash_alert_fired_peak: peak }).eq('user_id', userId)
  }
}

export async function GET(req: Request) {
  // Protect: only Vercel Cron or requests with CRON_SECRET
  const auth = req.headers.get('authorization')
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response('Unauthorized', { status: 401 })
  }

  const admin = createAdminClient()

  // All users with active Telegram config
  const { data: configs } = await admin
    .from('user_telegram_config')
    .select('user_id, chat_id')
    .eq('is_active', true)

  if (!configs || configs.length === 0) return Response.json({ sent: 0 })

  let sent = 0

  for (const { user_id, chat_id } of configs) {
    await checkCrashAlert(admin, user_id, chat_id)

    const fact = await getDailyFact(user_id)
    if (!fact) continue

    const text = `${fact.emoji} *Dato del día — FiReOracle*\n\n${fact.text}`
    const err = await sendTelegramMessage(chat_id, text)
    if (!err) sent++
  }

  return Response.json({ sent, total: configs.length })
}
