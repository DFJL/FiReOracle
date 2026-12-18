export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ShieldAlert, Phone, PieChart, TrendingUp, Wallet, Home, Landmark, Users, FileText, ListChecks,
} from 'lucide-react'
import { createAdminClient } from '@/lib/supabase/admin'
import { computeNetWorthTotals } from '@/lib/netWorthTotals'
import { computeEnvelopeBalances } from '@/lib/envelopeBalances'
import { fetchExchangeRate } from '@/lib/exchange-rate'
import {
  verifyEmergencySession,
  EMERGENCY_SESSION_COOKIE,
  SECTION_KEYS,
  SECTION_LABELS,
  type EmergencySectionKey,
  type AssetKind,
} from '@/lib/emergencyAccess'
import { EmergencyPinForm } from './EmergencyPinForm'
import { CollapsibleSection } from './CollapsibleSection'
import { InstructionText } from '@/lib/instructionTokens'
import { DisplayPrefsProvider, DisplayToggleBar, Amt, BucketBarChart } from './DisplayPrefs'

const TIER_LABELS: Record<string, string> = {
  liquid: 'Líquido',
  semi_liquid: 'Semi-líquido',
  locked: 'Bloqueado',
}

// Same donut-chart construction used on /inversiones — colored arc segments
// sized by % of total, just without the click-to-filter interactivity.
function NetWorthDonut({ liquid, invested, iliquid }: { liquid: number; invested: number; iliquid: number }) {
  const total = liquid + invested + iliquid
  if (total <= 0) return null
  const R = 40, cx = 50, cy = 50, strokeW = 14
  const circ = 2 * Math.PI * R
  let offset = 0
  const segments = [
    { label: 'Líquido', value: liquid, color: '#f59e0b' },
    { label: 'Inversiones', value: invested, color: '#a3e635' },
    { label: 'Activos ilíquidos', value: iliquid, color: '#b45309' },
  ].filter(s => s.value > 0).map(s => {
    const pct = (s.value / total) * 100
    const len = (pct / 100) * circ
    const seg = { ...s, pct, len, offset }
    offset += len
    return seg
  })

  return (
    <div className="flex items-center gap-4 rounded-xl bg-[#0d120d] border border-[#a3e635]/[0.10] p-3">
      <svg viewBox="0 0 100 100" width="92" height="92" className="shrink-0">
        {segments.map((s, i) => (
          <circle
            key={i}
            cx={cx} cy={cy} r={R}
            fill="none"
            stroke={s.color}
            strokeWidth={strokeW}
            strokeDasharray={`${s.len} ${circ - s.len}`}
            strokeDashoffset={-s.offset}
            style={{ transform: 'rotate(-90deg)', transformOrigin: '50% 50%' }}
          />
        ))}
      </svg>
      <div className="space-y-1.5 flex-1 min-w-0">
        {segments.map(s => (
          <div key={s.label} className="flex items-center justify-between gap-2 text-[11px]">
            <span className="flex items-center gap-1.5 text-zinc-400 truncate">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: s.color }} />
              {s.label}
            </span>
            <span className="font-semibold shrink-0 tabular-nums">{s.pct.toFixed(0)}%</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function InvalidLink() {
  return (
    <div className="min-h-screen bg-[#080c08] text-[#f0f4ee] flex items-center justify-center px-4">
      <div className="max-w-xs text-center">
        <ShieldAlert size={24} className="text-zinc-600 mx-auto mb-3" />
        <p className="text-sm text-zinc-400">Este enlace ya no es válido. Pedile uno nuevo a quien te lo compartió. 💛</p>
      </div>
    </div>
  )
}

export default async function EmergenciaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const admin = createAdminClient()

  const { data: access } = await admin
    .from('emergency_access')
    .select('user_id')
    .eq('token', token)
    .maybeSingle()

  if (!access) return <InvalidLink />

  const cookieStore = await cookies()
  const sessionCookie = cookieStore.get(EMERGENCY_SESSION_COOKIE)?.value
  const authorized = verifyEmergencySession(sessionCookie, token, access.user_id)

  if (!authorized) return <EmergencyPinForm token={token} />

  const userId = access.user_id

  const [
    exchangeRate,
    totals, { data: accounts }, { data: buckets }, { data: sectionsRaw }, { data: profile },
    { data: envelopes }, { data: movements }, { data: assets }, { data: loans }, { data: liabilities },
    { data: contacts }, { data: assetNotesRaw },
  ] = await Promise.all([
    fetchExchangeRate(),
    computeNetWorthTotals(admin, userId),
    admin.from('financial_accounts')
      .select('id, name, account_type, bank_name, custodio, last4, currency_code')
      .eq('user_id', userId).eq('is_active', true).order('name'),
    admin.from('user_investment_buckets')
      .select('name, liquidity_tier, thesis, sell_trigger')
      .eq('user_id', userId).eq('is_active', true).order('sort_order'),
    admin.from('emergency_sections')
      .select('section_key, title, body')
      .eq('user_id', userId),
    admin.from('user_profiles').select('display_name').eq('user_id', userId).maybeSingle(),
    admin.from('savings_envelopes')
      .select('id, name, custodio, parent_envelope_id, is_active')
      .eq('user_id', userId).eq('is_active', true),
    admin.from('envelope_movements')
      .select('envelope_id, amount, movement_type')
      .eq('user_id', userId),
    admin.from('assets')
      .select('id, name, asset_type, value_crc, purchase_date, notes')
      .eq('user_id', userId).eq('is_active', true).order('sort_order'),
    admin.from('loans')
      .select('id, name, lender, current_balance, currency_code, payment_day, loan_type')
      .eq('user_id', userId).eq('is_active', true).order('sort_order'),
    admin.from('liabilities')
      .select('id, name, liability_type, current_balance')
      .eq('user_id', userId).eq('is_active', true),
    admin.from('emergency_contacts')
      .select('id, name, role, phone, notes')
      .eq('user_id', userId).order('sort_order'),
    admin.from('emergency_asset_notes')
      .select('asset_kind, asset_id, instructions, name, group_key, subgroup_key')
      .eq('user_id', userId),
  ])

  const sectionsByKey = new Map((sectionsRaw ?? []).map(s => [s.section_key as EmergencySectionKey, s]))
  const allAssetNotes = assetNotesRaw ?? []
  const assetNotesMap = new Map(allAssetNotes.filter(n => n.asset_kind !== 'manual').map(n => [`${n.asset_kind}:${n.asset_id}`, n.instructions]))
  const manualNotes = allAssetNotes.filter(n => n.asset_kind === 'manual')
  function assetNote(kind: AssetKind, id: string): string | null {
    const text = assetNotesMap.get(`${kind}:${id}`)
    return text?.trim() ? text : null
  }
  function manualNotesFor(groupKey: string, subgroupKey: string | null) {
    return manualNotes.filter(n => n.group_key === groupKey && (n.subgroup_key ?? null) === subgroupKey)
  }
  const contactsForTokens = (contacts ?? []).map(c => ({ id: c.id, name: c.name, role: c.role, phone: c.phone }))
  function AssetNote({ text }: { text: string | null }) {
    if (!text) return null
    return (
      <p className="text-[11px] text-zinc-400 mt-1.5 whitespace-pre-wrap">
        <span className="text-zinc-600">Instrucciones: </span>
        <InstructionText text={text} contacts={contactsForTokens} />
      </p>
    )
  }
  function ManualCard({ name, instructions }: { name: string; instructions: string }) {
    return (
      <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
        <p className="text-sm font-semibold truncate">{name}</p>
        {instructions.trim() && <AssetNote text={instructions} />}
      </div>
    )
  }
  function AccountRow({ a }: { a: { id: string; name: string; account_type: string; bank_name: string | null; custodio: string | null; last4: string | null; currency_code: string } }) {
    return (
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate">{a.name}</p>
            <p className="text-[10px] text-zinc-500">
              {[a.bank_name || a.custodio, a.account_type, a.last4 && `···${a.last4}`].filter(Boolean).join(' · ')}
            </p>
          </div>
          <p className="text-[10px] text-zinc-600 shrink-0">{a.currency_code}</p>
        </div>
        <AssetNote text={assetNote('account', a.id)} />
      </div>
    )
  }
  // Un sobre no es plata aparte — es una porción virtual del saldo de su cuenta.
  function EnvelopeRow({ e }: { e: { id: string; name: string; balance: number } }) {
    return (
      <div className="pl-3 border-l-2 border-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-zinc-300 truncate">
            ↳ {e.name} <span className="text-[9px] text-zinc-600 font-normal">· sobre virtual</span>
          </p>
          <p className="text-xs font-semibold shrink-0"><Amt value={e.balance} /></p>
        </div>
        <AssetNote text={assetNote('envelope', e.id)} />
      </div>
    )
  }

  const envRows = envelopes ?? []
  const envBalances = computeEnvelopeBalances(envRows, movements ?? [])
  const envelopesDisplay = envRows
    .filter(e => envBalances.countableIds.has(e.id))
    .map(e => ({ id: e.id, name: e.name, custodio: e.custodio, balance: envBalances.ownBalance[e.id] ?? 0 }))
    .filter(e => Math.abs(e.balance) > 0.5)
    .sort((a, b) => b.balance - a.balance)

  // Liquidez: agrupada por cuenta (custodio), con los sobres anidados debajo como tercer nivel.
  const liquidezAccounts = accounts ?? []
  const liquidezCustodios = Array.from(new Set([
    ...liquidezAccounts.map(a => a.custodio).filter((c): c is string => !!c),
    ...envelopesDisplay.map(e => e.custodio).filter((c): c is string => !!c),
    ...manualNotes.filter(n => n.group_key === 'liquidez' && n.subgroup_key).map(n => n.subgroup_key as string),
  ]))
  const liquidezDirectAccounts = liquidezAccounts.filter(a => !a.custodio)
  const liquidezDirectEnvelopes = envelopesDisplay.filter(e => !e.custodio)
  const liquidezDirectManual = manualNotesFor('liquidez', null)

  return (
    <DisplayPrefsProvider rate={exchangeRate.sell}>
    <div className="min-h-screen bg-[#080c08] text-[#f0f4ee] pb-16">
      <header className="px-5 pt-8 pb-5 border-b border-white/[0.06]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[9px] font-black uppercase tracking-[0.18em] text-[#a3e635]/70">💛 Acceso de emergencia</p>
            <h1 className="text-lg font-bold mt-1">Finanzas de {profile?.display_name || 'la familia'}</h1>
          </div>
          <DisplayToggleBar />
        </div>
        <p className="text-xs text-zinc-500 mt-1">
          Preparé esto con mucho cariño, pensando en vos. Es confidencial, solo tuyo: acá vas a encontrar todo lo que necesitás saber — qué hay, dónde está, y a quién llamar si me necesitás. 🤍
        </p>
      </header>

      <div className="px-5 pt-5 max-w-xl mx-auto space-y-5">

        {/* Resumen */}
        <CollapsibleSection title="Resumen" icon={<PieChart size={13} />} accent="lime">
          <NetWorthDonut liquid={totals.liquid_crc} invested={totals.invested_crc} iliquid={totals.iliquid_crc} />
          <div className="grid grid-cols-2 gap-2 mt-2">
            {[
              ['Líquido (efectivo/sobres)', totals.liquid_crc],
              ['Inversiones', totals.invested_crc],
              ['Activos ilíquidos', totals.iliquid_crc],
              ['Deudas', totals.liabilities_crc],
            ].map(([label, value]) => (
              <div key={label as string} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                <p className="text-[9px] text-zinc-500">{label}</p>
                <p className="text-sm font-bold mt-0.5"><Amt value={value as number} /></p>
              </div>
            ))}
          </div>
          <div className="rounded-xl bg-[#a3e635]/[0.06] border border-[#a3e635]/[0.15] p-3 mt-2">
            <p className="text-[9px] text-[#a3e635]/70">Patrimonio neto total</p>
            <p className="text-base font-bold mt-0.5"><Amt value={totals.patrimonio_total_crc} /></p>
          </div>
        </CollapsibleSection>

        {/* Liquidez — por cuenta, con los sobres (virtuales) anidados debajo */}
        <CollapsibleSection title="Liquidez" icon={<Wallet size={13} />} accent="sky">
          <div className="space-y-1.5">
            {liquidezCustodios.map(custodio => (
              <div key={custodio} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3 space-y-2">
                <p className="text-[9px] font-bold uppercase tracking-wider text-zinc-500">{custodio}</p>
                {liquidezAccounts.filter(a => a.custodio === custodio).map(a => (
                  <AccountRow key={a.id} a={a} />
                ))}
                {envelopesDisplay.filter(e => e.custodio === custodio).map(e => (
                  <EnvelopeRow key={e.id} e={e} />
                ))}
                {manualNotesFor('liquidez', custodio).map(n => (
                  <div key={n.asset_id} className="pl-3 border-l-2 border-white/[0.06]">
                    <p className="text-xs font-semibold">{n.name}</p>
                    <AssetNote text={n.instructions} />
                  </div>
                ))}
              </div>
            ))}
            {liquidezDirectAccounts.map(a => (
              <div key={a.id} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                <AccountRow a={a} />
              </div>
            ))}
            {liquidezDirectEnvelopes.map(e => (
              <div key={e.id} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold truncate">
                    {e.name} <span className="text-[9px] text-zinc-600 font-normal">· sobre virtual</span>
                  </p>
                  <p className="text-sm font-bold shrink-0"><Amt value={e.balance} /></p>
                </div>
                <AssetNote text={assetNote('envelope', e.id)} />
              </div>
            ))}
            {liquidezDirectManual.map(n => (
              <ManualCard key={n.asset_id} name={n.name ?? 'Sin nombre'} instructions={n.instructions} />
            ))}
          </div>
        </CollapsibleSection>

        {/* Inversiones detalladas */}
        <CollapsibleSection title="Inversiones — detalle" icon={<TrendingUp size={13} />} accent="emerald">
          {totals.bucketBreakdown.length > 1 && (
            <BucketBarChart data={totals.bucketBreakdown.map(b => ({ label: b.name, value: b.balanceCrc }))} />
          )}
          <div className="space-y-2">
            {totals.bucketBreakdown.map(b => {
              const extra = (buckets ?? []).find(x => x.name === b.name)
              return (
                <div key={b.id} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold">{b.name}</p>
                    <p className="text-sm font-bold"><Amt value={b.balanceCrc} /></p>
                  </div>
                  <p className="text-[10px] text-zinc-500 mt-0.5">{TIER_LABELS[b.liquidityTier] ?? b.liquidityTier}</p>
                  {extra?.thesis && <p className="text-[11px] text-zinc-400 mt-1.5"><span className="text-zinc-600">Por qué existe: </span>{extra.thesis}</p>}
                  {extra?.sell_trigger && <p className="text-[11px] text-zinc-400 mt-1"><span className="text-zinc-600">Cuándo vender: </span>{extra.sell_trigger}</p>}
                  <AssetNote text={assetNote('bucket', b.id)} />
                  {manualNotesFor(`bucket:${b.id}`, 'wallets').map(n => (
                    <div key={n.asset_id} className="mt-2 pt-2 border-t border-white/[0.06]">
                      <p className="text-xs font-semibold">{n.name}</p>
                      <AssetNote text={n.instructions} />
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </CollapsibleSection>

        {/* Activos ilíquidos */}
        {((assets ?? []).length > 0 || manualNotes.some(n => n.group_key === 'assets')) && (
          <CollapsibleSection title="Activos ilíquidos" icon={<Home size={13} />} accent="amber">
            <div className="space-y-1.5">
              {(assets ?? []).map(a => (
                <div key={a.name} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate">{a.name}</p>
                      <p className="text-[10px] text-zinc-500">
                        {[a.asset_type, a.purchase_date && `desde ${a.purchase_date}`].filter(Boolean).join(' · ')}
                      </p>
                      {a.notes && <p className="text-[11px] text-zinc-400 mt-1">{a.notes}</p>}
                    </div>
                    <p className="text-sm font-bold shrink-0"><Amt value={a.value_crc} /></p>
                  </div>
                  <AssetNote text={assetNote('asset', a.id)} />
                </div>
              ))}
              {manualNotesFor('assets', null).map(n => (
                <ManualCard key={n.asset_id} name={n.name ?? 'Sin nombre'} instructions={n.instructions} />
              ))}
            </div>
          </CollapsibleSection>
        )}

        {/* Pasivos */}
        {((loans ?? []).length > 0 || (liabilities ?? []).length > 0 || manualNotes.some(n => n.group_key === 'debt')) && (
          <CollapsibleSection title="Pasivos" icon={<Landmark size={13} />} accent="rose">
            <div className="space-y-1.5">
              {(loans ?? []).map(l => (
                <div key={l.name} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate">{l.name}</p>
                      <p className="text-[10px] text-zinc-500">
                        {[l.lender, l.loan_type, `paga día ${l.payment_day}`].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <p className="text-sm font-bold shrink-0">
                      <Amt value={l.current_balance} native={l.currency_code === 'USD' ? 'USD' : 'CRC'} />
                    </p>
                  </div>
                  <AssetNote text={assetNote('loan', l.id)} />
                </div>
              ))}
              {(liabilities ?? []).map(l => (
                <div key={l.name} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate">{l.name}</p>
                      <p className="text-[10px] text-zinc-500">{l.liability_type}</p>
                    </div>
                    <p className="text-sm font-bold shrink-0"><Amt value={l.current_balance} /></p>
                  </div>
                  <AssetNote text={assetNote('liability', l.id)} />
                </div>
              ))}
              {manualNotesFor('debt', null).map(n => (
                <ManualCard key={n.asset_id} name={n.name ?? 'Sin nombre'} instructions={n.instructions} />
              ))}
            </div>
          </CollapsibleSection>
        )}

        {/* Contactos de confianza */}
        {(contacts ?? []).length > 0 && (
          <CollapsibleSection title="Contactos de confianza" icon={<Users size={13} />} accent="lime">
            <div className="space-y-1.5">
              {(contacts ?? []).map(c => (
                <div key={c.name} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">{c.name} {c.role && <span className="text-zinc-500 font-normal">— {c.role}</span>}</p>
                    {c.notes && <p className="text-[11px] text-zinc-400 mt-0.5">{c.notes}</p>}
                  </div>
                  {c.phone && (
                    <a href={`tel:${c.phone.replace(/\s+/g, '')}`} className="shrink-0 flex items-center gap-1.5 text-xs font-semibold text-[#a3e635] bg-[#a3e635]/10 rounded-lg px-2.5 py-1.5">
                      <Phone size={12} /> {c.phone}
                    </a>
                  )}
                </div>
              ))}
            </div>
          </CollapsibleSection>
        )}

        {/* Secciones editables: wallets, instrucciones, procedimientos */}
        {SECTION_KEYS.map(key => {
          const section = sectionsByKey.get(key)
          if (!section?.body?.trim()) return null
          const icon = key === 'wallets' ? <Wallet size={13} /> : key === 'procedimientos' ? <ListChecks size={13} /> : <FileText size={13} />
          return (
            <CollapsibleSection key={key} title={section.title || SECTION_LABELS[key]} icon={icon} accent="zinc">
              <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-4 text-sm text-zinc-300 leading-relaxed [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 [&_li]:mt-1 [&_p]:mt-2 first:[&_p]:mt-0 [&_strong]:text-[#f0f4ee] [&_strong]:font-semibold [&_a]:text-[#a3e635] [&_a]:underline [&_h1]:text-[#f0f4ee] [&_h1]:font-bold [&_h1]:mt-3 [&_h2]:text-[#f0f4ee] [&_h2]:font-bold [&_h2]:mt-3 [&_code]:text-[#a3e635] [&_code]:text-xs">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{section.body}</ReactMarkdown>
              </div>
            </CollapsibleSection>
          )
        })}

      </div>
    </div>
    </DisplayPrefsProvider>
  )
}
