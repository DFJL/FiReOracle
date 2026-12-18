'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import {
  ChevronDown, Sparkles, Loader2, Check, Plus, Trash2, Phone,
  TrendingUp, Wallet, Layers, Home, Landmark, CreditCard,
} from 'lucide-react'
import { saveAssetInstructions, enhanceAssetInstructions, addManualAssetNote, deleteManualAssetNote } from '@/app/actions/emergencyAccess'
import type { AssetKind, AssetNoteItem, AssetSubgroup, AssetGroup, AddTarget } from '@/lib/emergencyAccess'
import { InstructionText, insertContactToken, type TokenContact } from '@/lib/instructionTokens'

const KIND_ICON: Record<AssetKind, typeof Wallet> = {
  bucket: TrendingUp,
  account: Wallet,
  manual: Wallet,
  envelope: Layers,
  asset: Home,
  loan: Landmark,
  liability: CreditCard,
}

const GROUP_ACCENT: Record<string, string> = {
  liquidez: 'text-sky-400',
  assets: 'text-amber-400',
  debt: 'text-rose-400',
}
function groupAccent(key: string) {
  if (key.startsWith('bucket:')) return 'text-emerald-400'
  return GROUP_ACCENT[key] ?? 'text-zinc-500'
}

function ContactPickerButton({ contacts, onPick }: { contacts: TokenContact[]; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  if (contacts.length === 0) return null
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-[#a3e635] transition-colors"
      >
        <Phone size={11} /> Insertar contacto
      </button>
      {open && (
        <div className="absolute z-10 bottom-full mb-1 left-0 w-48 rounded-lg bg-[#10140f] border border-white/10 shadow-xl py-1 max-h-48 overflow-y-auto">
          {contacts.map(c => (
            <button
              key={c.id}
              onClick={() => { onPick(c.id); setOpen(false) }}
              className="w-full text-left px-2.5 py-1.5 text-[11px] hover:bg-white/[0.06] truncate"
            >
              {c.name}{c.role && <span className="text-zinc-600"> — {c.role}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function AssetNoteRow({ item, contacts, onDelete }: { item: AssetNoteItem; contacts: TokenContact[]; onDelete?: () => void }) {
  const [text, setText] = useState(item.instructions)
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [isSaving, startSave] = useTransition()
  const [isEnhancing, startEnhance] = useTransition()
  const [isDeleting, startDelete] = useTransition()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const Icon = KIND_ICON[item.kind]

  function doSave(value: string) {
    setSaved(false)
    startSave(async () => {
      await saveAssetInstructions(item.kind, item.id, value)
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    })
  }

  function doEnhance() {
    setError('')
    startEnhance(async () => {
      const res = await enhanceAssetInstructions(item.kind, item.name, text)
      if ('error' in res) { setError(res.error); return }
      setPreview(res.text)
    })
  }

  function doDelete() {
    if (!onDelete) return
    startDelete(async () => {
      const res = await deleteManualAssetNote(item.id)
      if (res?.error) { setError(res.error); return }
      onDelete()
    })
  }

  function doInsertContact(contactId: string) {
    const token = insertContactToken(contactId)
    const el = textareaRef.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    const next = text.slice(0, start) + token + text.slice(end)
    setText(next)
    doSave(next)
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  return (
    <div className="group/row rounded-lg bg-white/[0.03] border border-white/[0.06] hover:border-white/[0.1] transition-colors p-2.5 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon size={11} className="text-zinc-600 shrink-0" />
          <p className="text-xs font-semibold truncate">{item.name}</p>
          {item.kind === 'envelope' && <span className="shrink-0 text-[9px] font-normal text-zinc-600 bg-white/[0.04] rounded px-1 py-px">virtual</span>}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {item.meta && <p className="text-[10px] text-zinc-600">{item.meta}</p>}
          {item.isManual && onDelete && (
            <button
              onClick={doDelete}
              disabled={isDeleting}
              className="text-zinc-700 hover:text-rose-400 opacity-0 group-hover/row:opacity-100 transition-opacity disabled:opacity-40"
            >
              {isDeleting ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} />}
            </button>
          )}
        </div>
      </div>

      {preview !== null ? (
        <div className="rounded-md bg-[#a3e635]/[0.06] border border-[#a3e635]/[0.15] p-2 space-y-1.5">
          <p className="text-[9px] text-[#a3e635]/70 uppercase tracking-wide">Propuesta de la IA — revisala antes de guardar</p>
          <p className="text-[11px] text-zinc-300 whitespace-pre-wrap leading-relaxed">{preview}</p>
          <div className="flex gap-1.5">
            <button
              onClick={() => { setText(preview); setPreview(null); doSave(preview) }}
              className="flex-1 py-1.5 rounded bg-[#a3e635] text-black text-[11px] font-bold"
            >
              Usar y guardar
            </button>
            <button onClick={() => setPreview(null)} className="px-3 py-1.5 rounded bg-white/[0.06] text-zinc-400 text-[11px]">
              Descartar
            </button>
          </div>
        </div>
      ) : (
        <>
          <textarea
            ref={textareaRef}
            value={text}
            onChange={e => setText(e.target.value)}
            onBlur={() => { if (text !== item.instructions) doSave(text) }}
            rows={2}
            placeholder="Ej: cómo acceder, a quién llamar, qué hacer primero... ($contacto para referenciar a alguien de Contactos)"
            className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs leading-relaxed resize-y focus:outline-none focus:border-[#a3e635]/40"
          />
          {text.includes('$contacto:') && (
            <p className="text-[11px] text-zinc-400 bg-white/[0.02] rounded px-2 py-1">
              <span className="text-zinc-600">Vista previa: </span>
              <InstructionText text={text} contacts={contacts} />
            </p>
          )}
          {error && <p className="text-[10px] text-rose-400">{error}</p>}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button
                onClick={doEnhance}
                disabled={isEnhancing || !text.trim()}
                className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-[#a3e635] disabled:opacity-40"
              >
                {isEnhancing ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />} Mejorar con IA
              </button>
              <ContactPickerButton contacts={contacts} onPick={doInsertContact} />
            </div>
            {(isSaving || saved) && (
              <span className="text-[10px] text-zinc-500 flex items-center gap-1">
                {saved ? <><Check size={10} className="text-[#a3e635]" /> Guardado</> : 'Guardando…'}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function AddItemRow({ addTarget, placeholder, onAdded }: { addTarget: AddTarget; placeholder: string; onAdded: (item: AssetNoteItem) => void }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [isPending, start] = useTransition()

  function submit() {
    if (!name.trim()) return
    setError('')
    start(async () => {
      const res = await addManualAssetNote(addTarget.groupKey, addTarget.subgroupKey, name)
      if ('error' in res) { setError(res.error); return }
      onAdded(res.item)
      setName('')
      setOpen(false)
    })
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="flex items-center gap-1 text-[10px] text-zinc-500 hover:text-[#a3e635] transition-colors">
        <Plus size={11} /> Agregar
      </button>
    )
  }
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <input
          autoFocus
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') setOpen(false) }}
          placeholder={placeholder}
          className="flex-1 bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1 text-xs focus:outline-none focus:border-[#a3e635]/40"
        />
        <button
          onClick={submit}
          disabled={isPending || !name.trim()}
          className="shrink-0 px-2.5 py-1 rounded bg-[#a3e635] text-black text-[10px] font-bold disabled:opacity-40 flex items-center gap-1"
        >
          {isPending && <Loader2 size={10} className="animate-spin" />} Agregar
        </button>
        <button onClick={() => { setOpen(false); setName(''); setError('') }} className="shrink-0 px-2.5 py-1 rounded bg-white/[0.06] text-zinc-400 text-[10px]">
          Cancelar
        </button>
      </div>
      {error && <p className="text-[10px] text-rose-400">{error}</p>}
    </div>
  )
}

function SubgroupBlock({
  subgroup, contacts, onAdded, onDeleted,
}: {
  subgroup: AssetSubgroup
  contacts: TokenContact[]
  onAdded: (target: AddTarget, item: AssetNoteItem) => void
  onDeleted: (id: string) => void
}) {
  return (
    <div className="pl-2.5 border-l-2 border-white/[0.06] space-y-1.5">
      <div className="flex items-center gap-1.5">
        <Wallet size={10} className="text-zinc-700" />
        <p className="text-[9px] font-black uppercase tracking-[0.1em] text-zinc-600">{subgroup.label}</p>
      </div>
      <div className="space-y-1.5">
        {subgroup.items.map(item => (
          <AssetNoteRow key={`${item.kind}:${item.id}`} item={item} contacts={contacts} onDelete={item.isManual ? () => onDeleted(item.id) : undefined} />
        ))}
      </div>
      {subgroup.addTarget && (
        <AddItemRow
          addTarget={subgroup.addTarget}
          placeholder={`Nombre de la wallet/cuenta en ${subgroup.label}`}
          onAdded={item => onAdded(subgroup.addTarget!, item)}
        />
      )}
    </div>
  )
}

function countNotes(items: AssetNoteItem[], subgroups: AssetSubgroup[]) {
  const sub = subgroups.flatMap(sg => sg.items)
  const all = [...items, ...sub]
  return { filled: all.filter(i => i.instructions.trim()).length, total: all.length }
}

function AssetGroupCard({
  group, contacts, onAdded, onDeleted,
}: {
  group: AssetGroup
  contacts: TokenContact[]
  onAdded: (groupKey: string, target: AddTarget, item: AssetNoteItem) => void
  onDeleted: (groupKey: string, id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const { filled, total } = countNotes(group.items, group.subgroups)
  const Icon = group.key.startsWith('bucket:') ? TrendingUp : group.key === 'liquidez' ? Wallet : group.key === 'assets' ? Home : Landmark
  const accent = groupAccent(group.key)

  return (
    <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] overflow-hidden">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-white/[0.02] transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className={`shrink-0 rounded-lg bg-white/[0.05] p-1.5 ${accent}`}>
            <Icon size={13} />
          </div>
          <p className="text-[11px] font-semibold truncate">{group.label}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className={`text-[10px] font-medium rounded-full px-2 py-0.5 ${filled > 0 ? 'bg-[#a3e635]/10 text-[#a3e635]/80' : 'bg-white/[0.04] text-zinc-600'}`}>
            {filled}/{total} con nota
          </span>
          <ChevronDown size={13} className={`text-zinc-600 transition-transform ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-3 border-t border-white/[0.04] pt-3">
          {group.items.map(item => (
            <AssetNoteRow key={`${item.kind}:${item.id}`} item={item} contacts={contacts} onDelete={item.isManual ? () => onDeleted(group.key, item.id) : undefined} />
          ))}
          {group.addTarget && (
            <AddItemRow
              addTarget={group.addTarget}
              placeholder="Nombre, ej: Ledger #2, Casa de playa..."
              onAdded={item => onAdded(group.key, group.addTarget!, item)}
            />
          )}
          {group.subgroups.map(sg => (
            <SubgroupBlock
              key={sg.key}
              subgroup={sg}
              contacts={contacts}
              onAdded={(target, item) => onAdded(group.key, target, item)}
              onDeleted={id => onDeleted(group.key, id)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function addItemToGroups(groups: AssetGroup[], groupKey: string, target: AddTarget, item: AssetNoteItem): AssetGroup[] {
  return groups.map(g => {
    if (g.key !== groupKey) return g
    if (target.subgroupKey === null) return { ...g, items: [...g.items, item] }
    return {
      ...g,
      subgroups: g.subgroups.map(sg =>
        sg.addTarget && sg.addTarget.groupKey === target.groupKey && sg.addTarget.subgroupKey === target.subgroupKey
          ? { ...sg, items: [...sg.items, item] }
          : sg,
      ),
    }
  })
}

function removeItemFromGroups(groups: AssetGroup[], groupKey: string, id: string): AssetGroup[] {
  return groups.map(g => {
    if (g.key !== groupKey) return g
    return {
      ...g,
      items: g.items.filter(i => i.id !== id),
      subgroups: g.subgroups.map(sg => ({ ...sg, items: sg.items.filter(i => i.id !== id) })),
    }
  })
}

export function AssetNotesManager({ groups, contacts }: { groups: AssetGroup[]; contacts: TokenContact[] }) {
  const [localGroups, setLocalGroups] = useState(groups)

  return (
    <div className="space-y-2">
      <p className="text-[10px] text-zinc-600">
        Notas específicas por activo, organizadas por tipo — inversión, cuenta/wallet, y sus sobres virtuales si aplica.
        Se guardan solas al salir del campo. Agregá las wallets/cuentas que falten con &quot;Agregar&quot;, y usá
        &quot;Insertar contacto&quot; para referenciar a alguien de Contactos sin repetir su teléfono — si lo cambiás
        ahí, se actualiza solo en todas las notas.
      </p>
      {localGroups.map(g => (
        <AssetGroupCard
          key={g.key}
          group={g}
          contacts={contacts}
          onAdded={(groupKey, target, item) => setLocalGroups(gs => addItemToGroups(gs, groupKey, target, item))}
          onDeleted={(groupKey, id) => setLocalGroups(gs => removeItemFromGroups(gs, groupKey, id))}
        />
      ))}
    </div>
  )
}
