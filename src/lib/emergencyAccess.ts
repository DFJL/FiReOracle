import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHmac } from 'crypto'

// Shared crypto/session helpers for the "emergency access" QR+PIN feature.
// The token (in the URL) only needs to be unguessable — it isn't the secret.
// The PIN is the actual secret, shared out of band (verbally), never printed
// next to the QR. Both the token and the PIN-derived session cookie are
// checked on every request to the public /emergencia/[token] route.

export type EmergencySectionKey = 'instrucciones' | 'wallets' | 'procedimientos'
export const SECTION_KEYS: EmergencySectionKey[] = ['instrucciones', 'wallets', 'procedimientos']
export const SECTION_LABELS: Record<EmergencySectionKey, string> = {
  instrucciones: 'Instrucciones generales',
  wallets: 'Wallets y custodia (sin claves)',
  procedimientos: 'Procedimientos',
}

export type AssetKind = 'envelope' | 'bucket' | 'account' | 'asset' | 'loan' | 'liability' | 'manual'
export const ASSET_KINDS: AssetKind[] = ['envelope', 'bucket', 'account', 'asset', 'loan', 'liability', 'manual']
export const ASSET_KIND_LABELS: Record<AssetKind, string> = {
  envelope: 'Sobre (liquidez)',
  bucket: 'Inversión',
  account: 'Cuenta / wallet',
  asset: 'Activo ilíquido',
  loan: 'Préstamo',
  liability: 'Otra deuda',
  manual: 'Cuenta / wallet adicional',
}

// Per-asset instruction notes, organized the way a family member actually
// thinks about it: by tipo de activo (each investment bucket, or "Liquidez")
// first, with its accounts/wallets — and, only under Liquidez, the virtual
// sobres that split that cash — nested one level in. A group/subgroup marked
// `addable` can also hold free-standing "manual" entries the user typed in
// directly (e.g. a 2nd or 3rd crypto wallet with no matching DB row).
export type AssetNoteItem = { kind: AssetKind; id: string; name: string; meta?: string; instructions: string; isManual?: boolean }
export type AddTarget = { groupKey: string; subgroupKey: string | null }
export type AssetSubgroup = { key: string; label: string; items: AssetNoteItem[]; addTarget?: AddTarget }
export type AssetGroup = { key: string; label: string; items: AssetNoteItem[]; subgroups: AssetSubgroup[]; addTarget?: AddTarget }

export const EMERGENCY_SESSION_COOKIE = 'ea_session'
export const EMERGENCY_SESSION_TTL_MS = 12 * 60 * 60 * 1000 // 12h — long enough for one visit, short enough not to stay open forever on a shared device
export const EMERGENCY_MAX_ATTEMPTS = 5
export const EMERGENCY_LOCK_MS = 30 * 60 * 1000 // temporary, never permanent — a wrong guess must not lock out the people this exists for

export function generateEmergencyToken(): string {
  return randomBytes(24).toString('base64url')
}

export function generateEmergencyPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

export function hashPin(pin: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(pin, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

export function verifyPin(pin: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(':')
  if (!saltHex || !hashHex) return false
  const salt = Buffer.from(saltHex, 'hex')
  const expected = Buffer.from(hashHex, 'hex')
  const actual = scryptSync(pin, salt, 64)
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

function sessionSecret(): string {
  // Server-only secret already present in every environment this runs in —
  // avoids requiring a new env var just for this feature.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY not set')
  return key
}

export function signEmergencySession(token: string, userId: string): string {
  const expires = Date.now() + EMERGENCY_SESSION_TTL_MS
  const payload = `${token}.${userId}.${expires}`
  const mac = createHmac('sha256', sessionSecret()).update(payload).digest('hex')
  return `${expires}.${mac}`
}

export function verifyEmergencySession(cookieValue: string | undefined, token: string, userId: string): boolean {
  if (!cookieValue) return false
  const [expiresStr, mac] = cookieValue.split('.')
  if (!expiresStr || !mac) return false
  const expires = Number(expiresStr)
  if (!Number.isFinite(expires) || expires < Date.now()) return false
  const payload = `${token}.${userId}.${expires}`
  const expectedMac = createHmac('sha256', sessionSecret()).update(payload).digest('hex')
  const a = Buffer.from(mac)
  const b = Buffer.from(expectedMac)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
