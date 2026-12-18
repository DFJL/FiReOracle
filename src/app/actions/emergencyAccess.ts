'use server'

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { cookies, headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import QRCode from 'qrcode'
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
  type EmergencySectionKey,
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
  const [{ data: access }, { data: sections }, { data: log }, { data: contacts }] = await Promise.all([
    admin.from('emergency_access').select('token, created_at, rotated_at').eq('user_id', user.id).maybeSingle(),
    admin.from('emergency_sections').select('section_key, title, body, sort_order').eq('user_id', user.id),
    admin.from('emergency_access_log').select('occurred_at, success').eq('user_id', user.id).order('occurred_at', { ascending: false }).limit(20),
    admin.from('emergency_contacts').select('id, name, role, phone, notes, sort_order').eq('user_id', user.id).order('sort_order'),
  ])

  return {
    configured: !!access,
    url: access ? `${baseUrl()}/emergencia/${access.token}` : null,
    createdAt: access?.created_at ?? null,
    rotatedAt: access?.rotated_at ?? null,
    sections: sections ?? [],
    log: log ?? [],
    contacts: contacts ?? [],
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

// ── Public (no Supabase session — called from /emergencia/[token]) ────────

export async function verifyEmergencyPin(token: string, pin: string): Promise<{ ok: boolean; error?: string }> {
  const admin = createAdminClient()
  const { data: access } = await admin
    .from('emergency_access')
    .select('user_id, pin_hash, failed_attempts, locked_until')
    .eq('token', token)
    .maybeSingle()

  if (!access) return { ok: false, error: 'Enlace no válido.' }

  const ua = (await headers()).get('user-agent') ?? null

  if (access.locked_until && new Date(access.locked_until) > new Date()) {
    const minutes = Math.ceil((new Date(access.locked_until).getTime() - Date.now()) / 60000)
    await admin.from('emergency_access_log').insert({ user_id: access.user_id, success: false, user_agent: ua })
    return { ok: false, error: `Demasiados intentos. Esperá ${minutes} min e intentá de nuevo.` }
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
    return { ok: false, error: 'PIN incorrecto.' }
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
