'use client'

import { useState, useTransition } from 'react'
import { ShieldAlert, RefreshCw, Loader2, Copy, Check, Download, Plus, Trash2, Pencil } from 'lucide-react'
import {
  rotateEmergencyAccess,
  setEmergencyPin,
  saveEmergencySection,
  generateQrDataUrl,
  upsertEmergencyContact,
  deleteEmergencyContact,
} from '@/app/actions/emergencyAccess'
import { SECTION_KEYS, SECTION_LABELS, type EmergencySectionKey, type AssetKind } from '@/lib/emergencyAccess'
import { AssetNotesManager } from './AssetNotesManager'

type Section = { section_key: string; title: string; body: string }
type LogRow = { occurred_at: string; success: boolean }
type Contact = { id: string; name: string; role: string; phone: string; notes: string | null }
type AssetGroup = { kind: AssetKind; label: string; items: { id: string; name: string; meta?: string; instructions: string }[] }

type Status = {
  configured: boolean
  url: string | null
  createdAt: string | null
  rotatedAt: string | null
  sections: Section[]
  log: LogRow[]
  contacts: Contact[]
  assetGroups: AssetGroup[]
}

function fmtDate(s: string | null) {
  if (!s) return '—'
  return new Date(s).toLocaleString('es-CR', { dateStyle: 'medium', timeStyle: 'short' })
}

type ContactForm = { name: string; role: string; phone: string; notes: string }

function ContactFormRow({ form, setForm, error, saving, onSave, onCancel }: {
  form: ContactForm
  setForm: (f: ContactForm) => void
  error: string
  saving: boolean
  onSave: () => void
  onCancel: () => void
}) {
  return (
    <div className="rounded-lg bg-white/[0.04] border border-[#a3e635]/[0.15] p-2.5 space-y-1.5">
      <div className="grid grid-cols-2 gap-1.5">
        <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Nombre"
          className="bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs focus:outline-none focus:border-[#a3e635]/40" />
        <input value={form.role} onChange={e => setForm({ ...form, role: e.target.value })} placeholder="Rol (abogado, contador...)"
          className="bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs focus:outline-none focus:border-[#a3e635]/40" />
      </div>
      <input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="Teléfono"
        className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs focus:outline-none focus:border-[#a3e635]/40" />
      <textarea value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Para qué contactarlo (opcional)" rows={2}
        className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs resize-y focus:outline-none focus:border-[#a3e635]/40" />
      {error && <p className="text-[10px] text-rose-400">{error}</p>}
      <div className="flex gap-1.5">
        <button onClick={onSave} disabled={saving} className="flex-1 py-1.5 rounded bg-[#a3e635] text-black text-[11px] font-bold disabled:opacity-50">
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
        <button onClick={onCancel} className="px-3 py-1.5 rounded bg-white/[0.06] text-zinc-400 text-[11px]">Cancelar</button>
      </div>
    </div>
  )
}

export function EmergencyAccessManager({ initial }: { initial: Status }) {
  const [status, setStatus] = useState(initial)
  const [reveal, setReveal] = useState<{ url: string; pin: string; qr: string } | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [newPin, setNewPin] = useState('')
  const [pinMsg, setPinMsg] = useState('')
  const [sections, setSections] = useState<Record<string, { title: string; body: string }>>(() => {
    const map: Record<string, { title: string; body: string }> = {}
    for (const key of SECTION_KEYS) {
      const existing = initial.sections.find(s => s.section_key === key)
      map[key] = { title: existing?.title ?? SECTION_LABELS[key], body: existing?.body ?? '' }
    }
    return map
  })
  const [savedKey, setSavedKey] = useState<string | null>(null)
  const [isPending, start] = useTransition()
  const [isSavingPin, startPin] = useTransition()
  const [savingSection, startSection] = useTransition()

  const [contacts, setContacts] = useState(initial.contacts)
  const [editingContact, setEditingContact] = useState<string | 'new' | null>(null)
  const [contactForm, setContactForm] = useState({ name: '', role: '', phone: '', notes: '' })
  const [contactError, setContactError] = useState('')
  const [savingContact, startContact] = useTransition()
  const [isDeletingContact, startDeleteContact] = useTransition()

  function openNewContact() {
    setContactForm({ name: '', role: '', phone: '', notes: '' })
    setContactError('')
    setEditingContact('new')
  }

  function openEditContact(c: Contact) {
    setContactForm({ name: c.name, role: c.role, phone: c.phone, notes: c.notes ?? '' })
    setContactError('')
    setEditingContact(c.id)
  }

  function doSaveContact() {
    setContactError('')
    if (!contactForm.name.trim()) { setContactError('El nombre es obligatorio'); return }
    startContact(async () => {
      const id = editingContact === 'new' ? null : editingContact
      const res = await upsertEmergencyContact(id, contactForm)
      if (res?.error) { setContactError(res.error); return }
      if (id) {
        setContacts(cs => cs.map(c => c.id === id ? { ...c, ...contactForm, notes: contactForm.notes || null } : c))
      } else {
        setContacts(cs => [...cs, { id: `tmp-${Date.now()}`, ...contactForm, notes: contactForm.notes || null }])
      }
      setEditingContact(null)
    })
  }

  function doDeleteContact(id: string) {
    startDeleteContact(async () => {
      await deleteEmergencyContact(id)
      setContacts(cs => cs.filter(c => c.id !== id))
    })
  }

  function doRotate() {
    setError('')
    start(async () => {
      const res = await rotateEmergencyAccess()
      if ('error' in res) { setError(res.error ?? 'Error'); return }
      const qr = await generateQrDataUrl(res.url)
      setReveal({ url: res.url, pin: res.pin, qr })
      setStatus(s => ({ ...s, configured: true, url: res.url, rotatedAt: new Date().toISOString() }))
    })
  }

  function doSetPin() {
    setPinMsg('')
    if (!/^\d{4,8}$/.test(newPin)) { setPinMsg('El PIN debe tener entre 4 y 8 dígitos'); return }
    startPin(async () => {
      const res = await setEmergencyPin(newPin)
      if (res?.error) { setPinMsg(res.error); return }
      setPinMsg('PIN actualizado.')
      setNewPin('')
    })
  }

  function doSaveSection(key: EmergencySectionKey) {
    startSection(async () => {
      await saveEmergencySection(key, sections[key].title, sections[key].body)
      setSavedKey(key)
      setTimeout(() => setSavedKey(null), 1500)
    })
  }

  function copyUrl() {
    const url = reveal?.url ?? status.url
    if (!url) return
    navigator.clipboard.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {})
  }

  function downloadQr() {
    if (!reveal) return
    const a = document.createElement('a')
    a.href = reveal.qr
    a.download = 'acceso-emergencia-qr.png'
    a.click()
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-zinc-500">
        Generá un código QR + PIN para que tu esposa/hijas puedan ver, sin tu sesión, un resumen de inversiones,
        cuentas, wallets, procedimientos y contactos. El QR solo sirve junto con el PIN, que les compartís de palabra
        (no lo imprimas junto al QR).
      </p>

      {error && <p className="text-xs text-rose-400">{error}</p>}

      {reveal ? (
        <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-4 space-y-3">
          <div className="flex items-start gap-2">
            <ShieldAlert size={14} className="text-amber-400 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-300">
              Guardá el PIN ahora — no se vuelve a mostrar. Compartilo de palabra, no lo escribas junto al QR impreso.
            </p>
          </div>
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={reveal.qr} alt="Código QR de acceso de emergencia" className="w-28 h-28 rounded-lg bg-white shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-[9px] text-zinc-500 uppercase tracking-wide">PIN</p>
              <p className="text-xl font-mono font-bold tracking-[0.2em] text-amber-300">{reveal.pin}</p>
              <button onClick={downloadQr} className="mt-2 text-[10px] text-zinc-400 hover:text-[#a3e635] flex items-center gap-1">
                <Download size={11} /> Descargar QR (PNG)
              </button>
            </div>
          </div>
          <button
            onClick={() => setReveal(null)}
            className="w-full py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-xs text-zinc-300"
          >
            Ya lo guardé
          </button>
        </div>
      ) : (
        <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-4 space-y-2">
          {status.configured ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-zinc-400">Activo desde {fmtDate(status.createdAt)} · último cambio {fmtDate(status.rotatedAt)}</p>
                <button onClick={copyUrl} className="shrink-0 text-[10px] text-zinc-400 hover:text-[#a3e635] flex items-center gap-1">
                  {copied ? <Check size={11} /> : <Copy size={11} />} Copiar link
                </button>
              </div>
            </>
          ) : (
            <p className="text-xs text-zinc-500">Todavía no has generado un acceso de emergencia.</p>
          )}
          <button
            onClick={doRotate}
            disabled={isPending}
            className="w-full py-2.5 rounded-lg bg-[#a3e635] text-black text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {isPending ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            {status.configured ? 'Regenerar QR y PIN (invalida el anterior)' : 'Generar acceso'}
          </button>
        </div>
      )}

      {status.configured && (
        <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-4 space-y-2">
          <p className="text-[9px] font-black uppercase tracking-[0.14em] text-zinc-500">Cambiar solo el PIN</p>
          <div className="flex gap-2">
            <input
              value={newPin}
              onChange={e => setNewPin(e.target.value.replace(/\D/g, ''))}
              placeholder="Nuevo PIN (4-8 dígitos)"
              maxLength={8}
              className="flex-1 bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 py-2 text-xs font-mono focus:outline-none focus:border-[#a3e635]/40"
            />
            <button
              onClick={doSetPin}
              disabled={isSavingPin}
              className="px-3 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-xs text-zinc-300 disabled:opacity-50"
            >
              {isSavingPin ? <Loader2 size={13} className="animate-spin" /> : 'Guardar'}
            </button>
          </div>
          {pinMsg && <p className={`text-[10px] ${pinMsg.includes('actualizado') ? 'text-[#a3e635]' : 'text-rose-400'}`}>{pinMsg}</p>}
        </div>
      )}

      {SECTION_KEYS.map(key => (
        <div key={key} className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-4 space-y-2">
          <p className="text-[9px] font-black uppercase tracking-[0.14em] text-zinc-500">{SECTION_LABELS[key]}</p>
          <textarea
            value={sections[key].body}
            onChange={e => setSections(s => ({ ...s, [key]: { ...s[key], body: e.target.value } }))}
            rows={4}
            placeholder={
              key === 'wallets' ? 'Ej: Ledger físico en caja fuerte de la casa. Binance con 2FA en mi teléfono. NUNCA escribas la seed/clave privada acá.' :
              key === 'procedimientos' ? 'Ej: Para retirar de Binance, primero verificar 2FA con el teléfono de respaldo guardado en...' :
              'Ej: Si algo me pasa, lo primero es contactar a...'
            }
            className="w-full bg-white/[0.04] border border-white/[0.08] rounded-lg px-3 py-2 text-xs leading-relaxed focus:outline-none focus:border-[#a3e635]/40 resize-y"
          />
          <button
            onClick={() => doSaveSection(key)}
            disabled={savingSection}
            className="text-[10px] text-zinc-400 hover:text-[#a3e635] disabled:opacity-50"
          >
            {savedKey === key ? '✓ Guardado' : savingSection ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      ))}

      {status.assetGroups.length > 0 && (
        <div className="space-y-2">
          <p className="text-[9px] font-black uppercase tracking-[0.14em] text-zinc-500">Instrucciones por activo</p>
          <AssetNotesManager groups={status.assetGroups} />
        </div>
      )}

      <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-4 space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-[9px] font-black uppercase tracking-[0.14em] text-zinc-500">Contactos de confianza</p>
          {editingContact === null && (
            <button onClick={openNewContact} className="text-[10px] text-zinc-400 hover:text-[#a3e635] flex items-center gap-1">
              <Plus size={11} /> Agregar
            </button>
          )}
        </div>

        {contacts.length === 0 && editingContact === null && (
          <p className="text-[11px] text-zinc-600">Sin contactos todavía — abogado, contador, asesor, banco, etc.</p>
        )}

        <div className="space-y-1.5">
          {contacts.map(c => editingContact === c.id ? (
            <ContactFormRow key={c.id} form={contactForm} setForm={setContactForm} error={contactError} saving={savingContact}
              onSave={doSaveContact} onCancel={() => setEditingContact(null)} />
          ) : (
            <div key={c.id} className="rounded-lg bg-white/[0.03] border border-white/[0.06] p-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold truncate">{c.name} {c.role && <span className="text-zinc-500 font-normal">— {c.role}</span>}</p>
                {c.phone && <p className="text-[10px] text-zinc-500">{c.phone}</p>}
                {c.notes && <p className="text-[10px] text-zinc-600 mt-0.5">{c.notes}</p>}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button onClick={() => openEditContact(c)} className="p-1.5 rounded text-zinc-500 hover:text-[#a3e635]"><Pencil size={12} /></button>
                <button onClick={() => doDeleteContact(c.id)} disabled={isDeletingContact} className="p-1.5 rounded text-zinc-500 hover:text-rose-400"><Trash2 size={12} /></button>
              </div>
            </div>
          ))}
          {editingContact === 'new' && (
            <ContactFormRow form={contactForm} setForm={setContactForm} error={contactError} saving={savingContact}
              onSave={doSaveContact} onCancel={() => setEditingContact(null)} />
          )}
        </div>
      </div>

      {status.log.length > 0 && (
        <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-4">
          <p className="text-[9px] font-black uppercase tracking-[0.14em] text-zinc-500 mb-2">Registro de accesos</p>
          <div className="space-y-1 max-h-40 overflow-y-auto">
            {status.log.map((row, i) => (
              <div key={i} className="flex items-center justify-between text-[10px]">
                <span className="text-zinc-500">{fmtDate(row.occurred_at)}</span>
                <span className={row.success ? 'text-[#a3e635]' : 'text-rose-400'}>{row.success ? 'Correcto' : 'PIN incorrecto'}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
