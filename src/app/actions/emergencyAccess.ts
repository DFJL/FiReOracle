'use server'

import { randomUUID } from 'crypto'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { cookies, headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import QRCode from 'qrcode'
import Anthropic from '@anthropic-ai/sdk'
import {
  generateEmergencyToken,
  generateEmergencyPin,
  hashPin,
  verifyPin,
  signEmergencySession,
  EMERGENCY_SESSION_COOKIE,
  EMERGENCY_MAX_ATTEMPTS,
  EMERGENCY_LOCK_MS,
  SECTION_KEYS,
  ASSET_KIND_LABELS,
  type EmergencySectionKey,
  type AssetKind,
  type AssetNoteItem,
  type AssetSubgroup,
  type AssetGroup,
} from '@/lib/emergencyAccess'

function baseUrl() {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? process.env.VERCEL_URL ?? 'fireoracle.vercel.app'
  return `https://${appUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}`
}

// ── Authenticated (dashboard / configuración) ──────────────────────────────

export async function getEmergencyAccessStatus() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' as const }

  const admin = createAdminClient()
  const [
    { data: access }, { data: sections }, { data: log }, { data: contacts },
    { data: envelopes }, { data: buckets }, { data: accounts }, { data: assets }, { data: loans }, { data: liabilities },
    { data: notes },
  ] = await Promise.all([
    admin.from('emergency_access').select('token, created_at, rotated_at').eq('user_id', user.id).maybeSingle(),
    admin.from('emergency_sections').select('section_key, title, body, sort_order').eq('user_id', user.id),
    admin.from('emergency_access_log').select('occurred_at, success').eq('user_id', user.id).order('occurred_at', { ascending: false }).limit(20),
    admin.from('emergency_contacts').select('id, name, role, phone, notes, sort_order').eq('user_id', user.id).order('sort_order'),
    admin.from('savings_envelopes').select('id, name, custodio').eq('user_id', user.id).eq('is_active', true).order('sort_order'),
    admin.from('user_investment_buckets').select('id, name, account_id').eq('user_id', user.id).eq('is_active', true).order('sort_order'),
    admin.from('financial_accounts').select('id, name, account_type, bank_name, custodio, last4').eq('user_id', user.id).eq('is_active', true).order('name'),
    admin.from('assets').select('id, name').eq('user_id', user.id).eq('is_active', true).order('sort_order'),
    admin.from('loans').select('id, name').eq('user_id', user.id).eq('is_active', true).order('sort_order'),
    admin.from('liabilities').select('id, name').eq('user_id', user.id).eq('is_active', true),
    admin.from('emergency_asset_notes').select('asset_kind, asset_id, instructions, name, group_key, subgroup_key').eq('user_id', user.id),
  ])

  const allNotes = notes ?? []
  const notesByKey = new Map(allNotes.filter(n => n.asset_kind !== 'manual').map(n => [`${n.asset_kind}:${n.asset_id}`, n.instructions]))
  const manualNotes = allNotes.filter(n => n.asset_kind === 'manual')

  function noteFor(kind: AssetKind, id: string, name: string, meta?: string): AssetNoteItem {
    return { kind, id, name, meta, instructions: notesByKey.get(`${kind}:${id}`) ?? '' }
  }
  function accountMeta(a: { bank_name: string | null; custodio: string | null; account_type: string; last4: string | null }) {
    return [a.bank_name || a.custodio, a.account_type, a.last4 && `···${a.last4}`].filter(Boolean).join(' · ')
  }
  function manualItemsFor(groupKey: string, subgroupKey: string | null): AssetNoteItem[] {
    return manualNotes
      .filter(n => n.group_key === groupKey && (n.subgroup_key ?? null) === subgroupKey)
      .map(n => ({ kind: 'manual' as AssetKind, id: n.asset_id, name: n.name ?? 'Sin nombre', instructions: n.instructions, isManual: true }))
  }

  // Tipo de activo = each investment bucket, with its wallets/cuentas nested
  // one level in — the synced account (if any), plus any extra wallet the
  // user adds by hand (e.g. a 2nd or 3rd crypto wallet with no DB row of
  // its own).
  const accountsList = accounts ?? []
  const linkedAccountIds = new Set((buckets ?? []).map(b => b.account_id).filter((id): id is string => !!id))

  const bucketGroups: AssetGroup[] = (buckets ?? []).map(b => {
    const groupKey = `bucket:${b.id}`
    const linkedAccount = b.account_id ? accountsList.find(a => a.id === b.account_id) : null
    const walletsSubgroup: AssetSubgroup = {
      key: `${groupKey}:wallets`,
      label: 'Cuentas y wallets',
      items: [
        ...(linkedAccount ? [noteFor('account', linkedAccount.id, linkedAccount.name, accountMeta(linkedAccount))] : []),
        ...manualItemsFor(groupKey, 'wallets'),
      ],
      addTarget: { groupKey, subgroupKey: 'wallets' },
    }
    return { key: groupKey, label: b.name, items: [noteFor('bucket', b.id, b.name)], subgroups: [walletsSubgroup] }
  })

  // Liquidez = everything not tied to an investment bucket: plain cash/bank
  // accounts, grouped by banco/custodio, with their sobres (virtual, optional)
  // nested right under that same banco.
  const unlinkedAccounts = accountsList.filter(a => !linkedAccountIds.has(a.id))
  const envRows = envelopes ?? []
  const custodios = Array.from(new Set([
    ...unlinkedAccounts.map(a => a.custodio).filter((c): c is string => !!c),
    ...envRows.map(e => e.custodio).filter((c): c is string => !!c),
    ...manualNotes.filter(n => n.group_key === 'liquidez' && n.subgroup_key).map(n => n.subgroup_key as string),
  ]))

  const liquidezSubgroups: AssetSubgroup[] = custodios.map(custodio => ({
    key: `liquidez:${custodio}`,
    label: custodio,
    items: [
      ...unlinkedAccounts.filter(a => a.custodio === custodio).map(a => noteFor('account', a.id, a.name, accountMeta(a))),
      ...envRows.filter(e => e.custodio === custodio).map(e => noteFor('envelope', e.id, e.name)),
      ...manualItemsFor('liquidez', custodio),
    ],
    addTarget: { groupKey: 'liquidez', subgroupKey: custodio },
  }))
  const liquidezDirectItems: AssetNoteItem[] = [
    ...unlinkedAccounts.filter(a => !a.custodio).map(a => noteFor('account', a.id, a.name, accountMeta(a))),
    ...envRows.filter(e => !e.custodio).map(e => noteFor('envelope', e.id, e.name)),
    ...manualItemsFor('liquidez', null),
  ]
  const liquidezGroup: AssetGroup = {
    key: 'liquidez', label: 'Liquidez', items: liquidezDirectItems, subgroups: liquidezSubgroups,
    addTarget: { groupKey: 'liquidez', subgroupKey: null },
  }

  const assetsGroup: AssetGroup = {
    key: 'assets', label: 'Activos ilíquidos',
    items: [...(assets ?? []).map(a => noteFor('asset', a.id, a.name)), ...manualItemsFor('assets', null)],
    subgroups: [],
    addTarget: { groupKey: 'assets', subgroupKey: null },
  }
  const debtGroup: AssetGroup = {
    key: 'debt', label: 'Préstamos y deudas',
    items: [
      ...(loans ?? []).map(l => noteFor('loan', l.id, l.name)),
      ...(liabilities ?? []).map(l => noteFor('liability', l.id, l.name)),
      ...manualItemsFor('debt', null),
    ],
    subgroups: [],
    addTarget: { groupKey: 'debt', subgroupKey: null },
  }

  const assetGroups = [...bucketGroups, liquidezGroup, assetsGroup, debtGroup]
    .filter(g => g.items.length > 0 || g.subgroups.some(sg => sg.items.length > 0))

  return {
    configured: !!access,
    url: access ? `${baseUrl()}/emergencia/${access.token}` : null,
    createdAt: access?.created_at ?? null,
    rotatedAt: access?.rotated_at ?? null,
    sections: sections ?? [],
    log: log ?? [],
    contacts: contacts ?? [],
    assetGroups,
  }
}

export async function rotateEmergencyAccess() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const token = generateEmergencyToken()
  const pin = generateEmergencyPin()
  const admin = createAdminClient()

  const { error } = await admin.from('emergency_access').upsert({
    user_id: user.id,
    token,
    pin_hash: hashPin(pin),
    failed_attempts: 0,
    locked_until: null,
    rotated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' })

  if (error) return { error: error.message }

  revalidatePath('/configuracion')
  // Returned once, in plaintext — this is the only time the PIN exists
  // outside the hash. The caller must show it once and never log it.
  return { url: `${baseUrl()}/emergencia/${token}`, pin }
}

export async function setEmergencyPin(newPin: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  if (!/^\d{4,8}$/.test(newPin)) return { error: 'El PIN debe tener entre 4 y 8 dígitos' }

  const admin = createAdminClient()
  const { error } = await admin.from('emergency_access')
    .update({ pin_hash: hashPin(newPin), failed_attempts: 0, locked_until: null })
    .eq('user_id', user.id)

  if (error) return { error: error.message }
  revalidatePath('/configuracion')
}

export async function saveEmergencySection(sectionKey: EmergencySectionKey, title: string, body: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('emergency_sections').upsert({
    user_id: user.id,
    section_key: sectionKey,
    title: title.trim(),
    body,
    sort_order: SECTION_KEYS.indexOf(sectionKey),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,section_key' })

  if (error) return { error: error.message }
  revalidatePath('/configuracion')
}

export type EmergencyContactInput = { name: string; role: string; phone: string; notes?: string | null }

export async function upsertEmergencyContact(id: string | null, data: EmergencyContactInput) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  if (!data.name.trim()) return { error: 'El nombre es obligatorio' }

  const admin = createAdminClient()

  if (id) {
    const { error } = await admin.from('emergency_contacts')
      .update({
        name: data.name.trim(),
        role: data.role.trim(),
        phone: data.phone.trim(),
        notes: data.notes?.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id).eq('user_id', user.id)
    if (error) return { error: error.message }
  } else {
    const { data: maxRow } = await admin.from('emergency_contacts')
      .select('sort_order').eq('user_id', user.id).order('sort_order', { ascending: false }).limit(1).maybeSingle()
    const { error } = await admin.from('emergency_contacts').insert({
      user_id: user.id,
      name: data.name.trim(),
      role: data.role.trim(),
      phone: data.phone.trim(),
      notes: data.notes?.trim() || null,
      sort_order: (maxRow?.sort_order ?? 0) + 1,
    })
    if (error) return { error: error.message }
  }

  revalidatePath('/configuracion')
}

export async function deleteEmergencyContact(id: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('emergency_contacts').delete().eq('id', id).eq('user_id', user.id)
  if (error) return { error: error.message }
  revalidatePath('/configuracion')
}

export async function generateQrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, { margin: 2, width: 480, color: { dark: '#080c08', light: '#ffffff' } })
}

export async function saveAssetInstructions(kind: AssetKind, assetId: string, instructions: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('emergency_asset_notes').upsert({
    user_id: user.id,
    asset_kind: kind,
    asset_id: assetId,
    instructions,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id,asset_kind,asset_id' })

  if (error) return { error: error.message }
  revalidatePath('/configuracion')
}

export async function addManualAssetNote(
  groupKey: string,
  subgroupKey: string | null,
  name: string,
): Promise<{ item: AssetNoteItem } | { error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }
  if (!name.trim()) return { error: 'Ponele un nombre' }

  const admin = createAdminClient()
  const id = randomUUID()
  const { error } = await admin.from('emergency_asset_notes').insert({
    user_id: user.id,
    asset_kind: 'manual',
    asset_id: id,
    name: name.trim(),
    instructions: '',
    group_key: groupKey,
    subgroup_key: subgroupKey,
  })
  if (error) return { error: error.message }

  revalidatePath('/configuracion')
  return { item: { kind: 'manual', id, name: name.trim(), instructions: '', isManual: true } }
}

export async function deleteManualAssetNote(id: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  const admin = createAdminClient()
  const { error } = await admin.from('emergency_asset_notes')
    .delete()
    .eq('user_id', user.id).eq('asset_kind', 'manual').eq('asset_id', id)
  if (error) return { error: error.message }
  revalidatePath('/configuracion')
}

const ENHANCE_SYSTEM_PROMPT = `Ayudás a alguien a escribir instrucciones de "acceso de emergencia" para que su familia
(sin conocimiento financiero) sepa qué hacer con un activo específico si a esa persona le pasa algo.

Recibís el tipo de activo, su nombre, y un borrador de instrucciones que la persona ya escribió. Tu trabajo:

- Reescribir y ordenar el borrador para que sea más claro y completo (pasos numerados si aplica, tono calmado y directo).
- NUNCA inventés datos nuevos: ni nombres de personas, ni teléfonos, ni bancos, ni ubicaciones, ni procedimientos
  específicos que el usuario no haya mencionado. Si falta información para completar un paso, señalalo entre
  corchetes, ej: "[Agregar: nombre del banco donde está la cuenta de respaldo]" — nunca lo inventes.
- Si el borrador contiene algo que parece una clave privada, seed phrase o contraseña, dejalo exactamente igual
  (no lo repitas, no lo reformules, no lo muevas) pero agregá al final una advertencia en mayúsculas diciendo que
  ese dato no debería estar escrito ahí.
- Si el borrador contiene un token como $contacto:xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx$, dejalo EXACTAMENTE
  igual, en el mismo lugar del texto (es una referencia viva a un contacto guardado, no texto para reescribir).
  Nunca inventés un token nuevo ni reemplaces un nombre que el usuario escribió por uno de estos tokens.
- Respondé SOLO con el texto final en markdown simple (negritas, listas) — sin saludos, explicaciones, ni texto
  antes o después del resultado.`

export async function enhanceAssetInstructions(
  kind: AssetKind,
  name: string,
  draft: string,
): Promise<{ text: string } | { error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'No autenticado' }

  if (!draft.trim()) return { error: 'Escribí al menos una idea antes de mejorar con IA.' }

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return { error: 'IA no configurada (falta ANTHROPIC_API_KEY).' }

  const client = new Anthropic({ apiKey })
  try {
    const msg = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 1024,
      system: ENHANCE_SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: `Tipo de activo: ${ASSET_KIND_LABELS[kind]}\nNombre: ${name}\n\nBorrador:\n${draft}`,
      }],
    })
    const text = msg.content[0]?.type === 'text' ? msg.content[0].text.trim() : ''
    if (!text) return { error: 'La IA no devolvió texto. Intentá de nuevo.' }
    return { text }
  } catch {
    return { error: 'No se pudo generar el texto. Intentá de nuevo en un momento.' }
  }
}

// ── Public (no Supabase session — called from /emergencia/[token]) ────────

export async function verifyEmergencyPin(token: string, pin: string): Promise<{ ok: boolean; error?: string }> {
  const admin = createAdminClient()
  const { data: access } = await admin
    .from('emergency_access')
    .select('user_id, pin_hash, failed_attempts, locked_until')
    .eq('token', token)
    .maybeSingle()

  if (!access) return { ok: false, error: 'Este enlace ya no es válido. 💛' }

  const ua = (await headers()).get('user-agent') ?? null

  if (access.locked_until && new Date(access.locked_until) > new Date()) {
    const minutes = Math.ceil((new Date(access.locked_until).getTime() - Date.now()) / 60000)
    await admin.from('emergency_access_log').insert({ user_id: access.user_id, success: false, user_agent: ua })
    return { ok: false, error: `Ya intentaste varias veces. Esperá ${minutes} min, tranquila, y volvé a intentar. 💛` }
  }

  const valid = verifyPin(pin, access.pin_hash)

  if (!valid) {
    const attempts = access.failed_attempts + 1
    const lockNow = attempts >= EMERGENCY_MAX_ATTEMPTS
    await admin.from('emergency_access')
      .update({
        failed_attempts: lockNow ? 0 : attempts,
        locked_until: lockNow ? new Date(Date.now() + EMERGENCY_LOCK_MS).toISOString() : null,
      })
      .eq('token', token)
    await admin.from('emergency_access_log').insert({ user_id: access.user_id, success: false, user_agent: ua })
    return { ok: false, error: 'Ese PIN no es el correcto, probá de nuevo. 💛' }
  }

  await admin.from('emergency_access')
    .update({ failed_attempts: 0, locked_until: null })
    .eq('token', token)
  await admin.from('emergency_access_log').insert({ user_id: access.user_id, success: true, user_agent: ua })

  const cookieStore = await cookies()
  cookieStore.set(EMERGENCY_SESSION_COOKIE, signEmergencySession(token, access.user_id), {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: `/emergencia/${token}`,
    maxAge: 12 * 60 * 60,
  })

  return { ok: true }
}
