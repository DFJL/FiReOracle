'use client'

import { useState, useTransition } from 'react'
import { ChevronDown, Sparkles, Loader2, Check } from 'lucide-react'
import { saveAssetInstructions, enhanceAssetInstructions } from '@/app/actions/emergencyAccess'
import type { AssetKind } from '@/lib/emergencyAccess'

type AssetItem = { id: string; name: string; meta?: string; instructions: string }
type AssetGroup = { kind: AssetKind; label: string; items: AssetItem[] }

function AssetNoteRow({ kind, item }: { kind: AssetKind; item: AssetItem }) {
  const [text, setText] = useState(item.instructions)
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [isSaving, startSave] = useTransition()
  const [isEnhancing, startEnhance] = useTransition()

  function doSave(value: string) {
    setSaved(false)
    startSave(async () => {
      await saveAssetInstructions(kind, item.id, value)
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    })
  }

  function doEnhance() {
    setError('')
    startEnhance(async () => {
      const res = await enhanceAssetInstructions(kind, item.name, text)
      if ('error' in res) { setError(res.error); return }
      setPreview(res.text)
    })
  }

  return (
    <div className="rounded-lg bg-white/[0.03] border border-white/[0.06] p-2.5 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold truncate">{item.name}</p>
        {item.meta && <p className="text-[10px] text-zinc-600 shrink-0">{item.meta}</p>}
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
            value={text}
            onChange={e => setText(e.target.value)}
            onBlur={() => { if (text !== item.instructions) doSave(text) }}
            rows={2}
            placeholder="Ej: cómo acceder, a quién llamar, qué hacer primero..."
            className="w-full bg-white/[0.04] border border-white/[0.08] rounded px-2 py-1.5 text-xs leading-relaxed resize-y focus:outline-none focus:border-[#a3e635]/40"
          />
          {error && <p className="text-[10px] text-rose-400">{error}</p>}
          <div className="flex items-center justify-between">
            <button
              onClick={doEnhance}
              disabled={isEnhancing || !text.trim()}
              className="flex items-center gap-1 text-[10px] text-zinc-400 hover:text-[#a3e635] disabled:opacity-40"
            >
              {isEnhancing ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />} Mejorar con IA
            </button>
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

function AssetGroupCard({ group }: { group: AssetGroup }) {
  const [open, setOpen] = useState(false)
  const filled = group.items.filter(i => i.instructions.trim()).length

  return (
    <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] overflow-hidden">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left hover:bg-white/[0.02]"
      >
        <p className="text-[11px] font-semibold">{group.label}</p>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[10px] text-zinc-600">{filled}/{group.items.length} con nota</span>
          <ChevronDown size={13} className={`text-zinc-600 transition-transform ${open ? 'rotate-180' : ''}`} />
        </div>
      </button>
      {open && (
        <div className="px-3 pb-3 space-y-1.5">
          {group.items.map(item => <AssetNoteRow key={item.id} kind={group.kind} item={item} />)}
        </div>
      )}
    </div>
  )
}

export function AssetNotesManager({ groups }: { groups: AssetGroup[] }) {
  return (
    <div className="space-y-2">
      <p className="text-[10px] text-zinc-600">
        Notas específicas por activo — cómo acceder, a quién llamar para ese caso puntual. Se guardan solas al salir del campo.
      </p>
      {groups.map(g => <AssetGroupCard key={g.kind} group={g} />)}
    </div>
  )
}
