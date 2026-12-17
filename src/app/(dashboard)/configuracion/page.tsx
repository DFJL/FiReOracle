import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'
import { SetupWizard } from './SetupWizard'
import { EnvelopeManager } from './EnvelopeManager'
import { BucketManager } from './BucketManager'
import { FireConfigManager } from './FireConfigManager'
import { TelegramManager } from './TelegramManager'
import { PaymentRemindersManager } from './PaymentRemindersManager'
import { getPaymentReminders, suggestPaymentReminders } from '@/app/actions/inbox'
import { getTelegramConfig } from '@/app/actions/telegram'
import { buildOutlierRootCodeMap, cleanLifestyleOutliers, avgMonthlyInWindow } from '@/lib/lifestyleExpenses'
import { Section } from '@/components/ui/Section'
import { EmergencyAccessManager } from './EmergencyAccessManager'
import { getEmergencyAccessStatus } from '@/app/actions/emergencyAccess'

export default async function ConfiguracionPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()

  const [
    { data: profile },
    { data: envelopes },
    { data: buckets },
    { data: accounts },
    { data: fireConfig },
    { data: loans },
    { data: txs },
    { data: categories },
    telegramConfig,
    paymentReminders,
    reminderSuggestions,
    emergencyStatus,
  ] = await Promise.all([
    supabase
      .from('user_profiles')
      .select('onboarding_done, display_name, monthly_income, savings_goal_pct, main_currency')
      .eq('user_id', user.id)
      .maybeSingle(),
    admin.from('savings_envelopes')
      .select('id, name, custodio, color, annual_rate, sort_order, envelope_type')
      .eq('user_id', user.id).eq('is_active', true).order('sort_order'),
    admin.from('user_investment_buckets')
      .select('id, bucket_type, name, industry, color, vendors, concept_map, account_id, sort_order, liquidity_tier, thesis, sell_trigger')
      .eq('user_id', user.id).eq('is_active', true).order('sort_order'),
    admin.from('financial_accounts')
      .select('id, name, account_type, currency_code')
      .eq('user_id', user.id).eq('is_active', true).order('name'),
    admin.from('user_financial_config')
      .select('*').eq('user_id', user.id).maybeSingle(),
    admin.from('loans')
      .select('id, name, payment_day, currency_code')
      .eq('user_id', user.id).eq('is_active', true).order('sort_order'),
    // For the FIRE "gasto mensual objetivo" preview — real trailing-12m
    // average, same outlier-cleaned pipeline as /progreso, so the number
    // shown here never drifts from what actually drives the FIRE number.
    admin.from('transactions')
      .select('date, amount, movement_type, expense_group, category_code, concept, is_survival_expense')
      .eq('user_id', user.id)
      .not('amount', 'is', null)
      .range(0, 49999),
    admin.from('transaction_categories')
      .select('code, parent_code')
      .eq('is_active', true),
    getTelegramConfig(),
    getPaymentReminders(),
    suggestPaymentReminders(),
    getEmergencyAccessStatus(),
  ])

  const now = new Date()
  const rolling12StartStr = new Date(now.getFullYear(), now.getMonth() - 12, 1).toISOString().slice(0, 10)
  const rolling12EndStr   = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10)
  const getRootCode = buildOutlierRootCodeMap((categories ?? []) as { code: string; parent_code?: string | null }[])
  const { cleaned: cleanedLifestyleTxs } = cleanLifestyleOutliers(txs ?? [], getRootCode)
  const avgMonthlyExpenses = avgMonthlyInWindow(cleanedLifestyleTxs, rolling12StartStr, rolling12EndStr)

  return (
    <>
      <SetupWizard
        userEmail={user.email ?? ''}
        existing={profile ? {
          display_name:      profile.display_name ?? '',
          monthly_income:    profile.monthly_income?.toString() ?? '',
          savings_goal_pct:  profile.savings_goal_pct?.toString() ?? '20',
          main_currency:     profile.main_currency ?? 'CRC',
          onboarding_done:   profile.onboarding_done ?? false,
        } : undefined}
      />

      <div className="px-4 md:px-6 pb-12 max-w-xl mx-auto space-y-4">

        <Section
          title="Perfil & FIRE"
          subtitle="Parámetros iniciales — actualizalos cuando cambien tus metas o ingresos."
          sectionId="configuracion.perfil-fire"
        >
          <FireConfigManager existing={fireConfig ?? null} avgMonthlyExpenses={avgMonthlyExpenses} />
        </Section>

        <Section title="Telegram" sectionId="configuracion.telegram">
          <TelegramManager initial={telegramConfig} />
        </Section>

        <Section title="Recordatorios de pago" sectionId="configuracion.recordatorios-pago">
          <PaymentRemindersManager
            initialReminders={paymentReminders}
            loans={loans ?? []}
            suggestions={reminderSuggestions}
          />
        </Section>

        <Section title="Liquidez — Sobres" sectionId="configuracion.sobres">
          <EnvelopeManager envelopes={envelopes ?? []} />
        </Section>

        <Section title="Portafolio — Cubetas de inversión" sectionId="configuracion.cubetas">
          <BucketManager buckets={buckets ?? []} accounts={accounts ?? []} />
        </Section>

        {!('error' in emergencyStatus) && (
          <Section title="Acceso de emergencia (QR)" subtitle="Para tu esposa/hijas — sin tu sesión." accent="rose" sectionId="configuracion.emergencia">
            <EmergencyAccessManager initial={emergencyStatus} />
          </Section>
        )}

      </div>
    </>
  )
}
