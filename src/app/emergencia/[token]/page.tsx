export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ShieldAlert, Phone } from 'lucide-react'
import { createAdminClient } from '@/lib/supabase/admin'
import { computeNetWorthTotals } from '@/lib/netWorthTotals'
import { computeEnvelopeBalances } from '@/lib/envelopeBalances'
import {
  verifyEmergencySession,
  EMERGENCY_SESSION_COOKIE,
  SECTION_KEYS,
  SECTION_LABELS,
  type EmergencySectionKey,
  type AssetKind,
} from '@/lib/emergencyAccess'
import { EmergencyPinForm } from './EmergencyPinForm'
import { InstructionText } from '@/lib/instructionTokens'

function fmtCRC(n: number) {
  return '₡' + Math.round(n).toLocaleString('es-CR')
}

const TIER_LABELS: Record<string, string> = {
  liquid: 'Líquido',
  semi_liquid: 'Semi-líquido',
  locked: 'Bloqueado',
}

function InvalidLink() {
  return (
    <div className="min-h-screen bg-[#080c08] text-[#f0f4ee] flex items-center justify-center px-4">
      <div className="max-w-xs text-center">
        <ShieldAlert size={24} className="text-zinc-600 mx-auto mb-3" />
        <p className="text-sm text-zinc-400">Este enlace no es válido o fue revocado.</p>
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
    totals, { data: accounts }, { data: buckets }, { data: sectionsRaw }, { data: profile },
    { data: envelopes }, { data: movements }, { data: assets }, { data: loans }, { data: liabilities },
    { data: contacts }, { data: assetNotesRaw },
  ] = await Promise.all([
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

  const envRows = envelopes ?? []
  const envBalances = computeEnvelopeBalances(envRows, movements ?? [])
  const envelopesDisplay = envRows
    .filter(e => envBalances.countableIds.has(e.id))
    .map(e => ({ id: e.id, name: e.name, custodio: e.custodio, balance: envBalances.ownBalance[e.id] ?? 0 }))
    .filter(e => Math.abs(e.balance) > 0.5)
    .sort((a, b) => b.balance - a.balance)

  return (
    <div className="min-h-screen bg-[#080c08] text-[#f0f4ee] pb-16">
      <header className="px-5 pt-8 pb-5 border-b border-white/[0.06]">
        <p className="text-[9px] font-black uppercase tracking-[0.18em] text-[#a3e635]/70">Acceso de emergencia</p>
        <h1 className="text-lg font-bold mt-1">Finanzas de {profile?.display_name || 'la familia'}</h1>
        <p className="text-xs text-zinc-500 mt-1">
          Información confidencial. Esta pantalla fue pensada para que sepas qué hay, dónde está, y a quién llamar.
        </p>
      </header>

      <div className="px-5 pt-5 max-w-xl mx-auto space-y-5">

        {/* Resumen */}
        <section>
          <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600 mb-2">Resumen</h2>
          <div className="grid grid-cols-2 gap-2">
            {[
              ['Líquido (efectivo/sobres)', totals.liquid_crc],
              ['Inversiones', totals.invested_crc],
              ['Activos ilíquidos', totals.iliquid_crc],
              ['Deudas', totals.liabilities_crc],
            ].map(([label, value]) => (
              <div key={label as string} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                <p className="text-[9px] text-zinc-500">{label}</p>
                <p className="text-sm font-bold mt-0.5">{fmtCRC(value as number)}</p>
              </div>
            ))}
          </div>
          <div className="rounded-xl bg-[#a3e635]/[0.06] border border-[#a3e635]/[0.15] p-3 mt-2">
            <p className="text-[9px] text-[#a3e635]/70">Patrimonio neto total</p>
            <p className="text-base font-bold mt-0.5">{fmtCRC(totals.patrimonio_total_crc)}</p>
          </div>
        </section>

        {/* Liquidez — sobres */}
        {envelopesDisplay.length > 0 && (
          <section>
            <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600 mb-2">Liquidez — sobres</h2>
            <div className="space-y-1.5">
              {envelopesDisplay.map(e => (
                <div key={e.name} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate">{e.name}</p>
                      <p className="text-[10px] text-zinc-500">{e.custodio}</p>
                    </div>
                    <p className="text-sm font-bold shrink-0">{fmtCRC(e.balance)}</p>
                  </div>
                  <AssetNote text={assetNote('envelope', e.id)} />
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Inversiones detalladas */}
        <section>
          <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600 mb-2">Inversiones — detalle</h2>
          <div className="space-y-2">
            {totals.bucketBreakdown.map(b => {
              const extra = (buckets ?? []).find(x => x.name === b.name)
              return (
                <div key={b.id} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold">{b.name}</p>
                    <p className="text-sm font-bold">{fmtCRC(b.balanceCrc)}</p>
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
        </section>

        {/* Cuentas */}
        <section>
          <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600 mb-2">Cuentas</h2>
          <div className="space-y-1.5">
            {(accounts ?? []).map(a => (
              <div key={a.name} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-3">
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
            ))}
            {manualNotes.filter(n => n.group_key === 'liquidez').map(n => (
              <ManualCard key={n.asset_id} name={n.name ?? 'Sin nombre'} instructions={n.instructions} />
            ))}
          </div>
        </section>

        {/* Activos ilíquidos */}
        {((assets ?? []).length > 0 || manualNotes.some(n => n.group_key === 'assets')) && (
          <section>
            <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600 mb-2">Activos ilíquidos</h2>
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
                    <p className="text-sm font-bold shrink-0">{fmtCRC(a.value_crc)}</p>
                  </div>
                  <AssetNote text={assetNote('asset', a.id)} />
                </div>
              ))}
              {manualNotesFor('assets', null).map(n => (
                <ManualCard key={n.asset_id} name={n.name ?? 'Sin nombre'} instructions={n.instructions} />
              ))}
            </div>
          </section>
        )}

        {/* Pasivos */}
        {((loans ?? []).length > 0 || (liabilities ?? []).length > 0 || manualNotes.some(n => n.group_key === 'debt')) && (
          <section>
            <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600 mb-2">Pasivos</h2>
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
                      {l.currency_code === 'USD' ? '$' + Math.round(l.current_balance).toLocaleString('en-US') : fmtCRC(l.current_balance)}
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
                    <p className="text-sm font-bold shrink-0">{fmtCRC(l.current_balance)}</p>
                  </div>
                  <AssetNote text={assetNote('liability', l.id)} />
                </div>
              ))}
              {manualNotesFor('debt', null).map(n => (
                <ManualCard key={n.asset_id} name={n.name ?? 'Sin nombre'} instructions={n.instructions} />
              ))}
            </div>
          </section>
        )}

        {/* Contactos de confianza */}
        {(contacts ?? []).length > 0 && (
          <section>
            <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600 mb-2">Contactos de confianza</h2>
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
          </section>
        )}

        {/* Secciones editables: wallets, instrucciones, procedimientos */}
        {SECTION_KEYS.map(key => {
          const section = sectionsByKey.get(key)
          if (!section?.body?.trim()) return null
          return (
            <section key={key}>
              <h2 className="text-[9px] font-black uppercase tracking-[0.18em] text-zinc-600 mb-2">
                {section.title || SECTION_LABELS[key]}
              </h2>
              <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-4 text-sm text-zinc-300 leading-relaxed [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:list-decimal [&_ol]:pl-4 [&_li]:mt-1 [&_p]:mt-2 first:[&_p]:mt-0 [&_strong]:text-[#f0f4ee] [&_strong]:font-semibold [&_a]:text-[#a3e635] [&_a]:underline [&_h1]:text-[#f0f4ee] [&_h1]:font-bold [&_h1]:mt-3 [&_h2]:text-[#f0f4ee] [&_h2]:font-bold [&_h2]:mt-3 [&_code]:text-[#a3e635] [&_code]:text-xs">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{section.body}</ReactMarkdown>
              </div>
            </section>
          )
        })}

      </div>
    </div>
  )
}
