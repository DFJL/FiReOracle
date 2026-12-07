'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { saveLifeReview } from '@/app/actions/lifeReview'

type GoalStatus = {
  id: string
  name: string
  target_amount_crc: number
  target_date: string | null
  current_amount: number
}

type LifeReviewRow = {
  anti_vision_life: string | null
  vision_life: string | null
  one_year_lens: string | null
  one_month_project: string | null
  daily_levers: string | null
  constraints: string | null
} | null

type Props = {
  year: number
  goalStatuses: GoalStatus[]
  thisYearReview: LifeReviewRow
  priorYearReview: LifeReviewRow
}

function fmtCRC(n: number) {
  return new Intl.NumberFormat('es-CR', { style: 'currency', currency: 'CRC', maximumFractionDigits: 0 }).format(n)
}

const FIELDS: { key: keyof NonNullable<LifeReviewRow>; label: string; question: string; placeholder: string }[] = [
  {
    key: 'anti_vision_life',
    label: 'Anti-visión',
    question: '¿Qué te niegas a que tu vida sea? (comprimido en una frase, debería doler un poco al leerla)',
    placeholder: '',
  },
  {
    key: 'vision_life',
    label: 'Visión',
    question: '¿Qué estás construyendo, sabiendo que va a evolucionar?',
    placeholder: '',
  },
  {
    key: 'one_year_lens',
    label: 'Meta a 1 año',
    question: '¿Qué tendría que ser cierto en un año para saber que rompiste el patrón viejo? Una cosa concreta.',
    placeholder: '',
  },
  {
    key: 'one_month_project',
    label: 'Proyecto a 1 mes',
    question: '¿Qué necesitas aprender, qué habilidad adquirir, o qué puedes construir que te acerque a esa meta de 1 año?',
    placeholder: '',
  },
  {
    key: 'daily_levers',
    label: 'Palancas diarias',
    question: '¿Qué 2-3 acciones puedes bloquear en tu calendario que la persona en la que te estás convirtiendo simplemente haría?',
    placeholder: '',
  },
  {
    key: 'constraints',
    label: 'Restricciones',
    question: '¿Qué no estás dispuesto a sacrificar para lograr tu visión?',
    placeholder: '',
  },
]

export function RevisionView({ year, goalStatuses, thisYearReview, priorYearReview }: Props) {
  const [isPending, startTransition] = useTransition()
  const [saved, setSaved] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [form, setForm] = useState({
    anti_vision_life: thisYearReview?.anti_vision_life ?? '',
    vision_life: thisYearReview?.vision_life ?? '',
    one_year_lens: thisYearReview?.one_year_lens ?? '',
    one_month_project: thisYearReview?.one_month_project ?? '',
    daily_levers: thisYearReview?.daily_levers ?? '',
    constraints: thisYearReview?.constraints ?? '',
  })
  const [showPriorYear, setShowPriorYear] = useState(false)

  function set(key: keyof typeof form, value: string) {
    setForm(prev => ({ ...prev, [key]: value }))
    setSaved(false)
  }

  function handleSave() {
    setErrorMsg(null)
    startTransition(async () => {
      const result = await saveLifeReview({ review_year: year, ...form })
      if (result.error) setErrorMsg(result.error)
      else setSaved(true)
    })
  }

  return (
    <div className="space-y-6">
      <div>
        <Link href="/metas" className="text-[10px] font-black text-zinc-500 hover:text-zinc-300 transition-colors">
          ← Metas
        </Link>
        <p className="text-[9px] font-black text-[#a3e635]/50 uppercase tracking-[0.18em] mt-2">Ritual anual</p>
        <h1 className="text-xl font-black text-white">Revisión {year}</h1>
        <p className="text-xs text-zinc-500 mt-1">
          Primero mira los números reales. Después, escribe tus propias respuestas — esto no te las va a sugerir.
        </p>
      </div>

      {/* Real numbers: goal status */}
      <div className="bg-white/[0.03] border border-white/[0.06] rounded-2xl p-5 space-y-3">
        <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em]">Tus metas ahora — con números reales</p>
        {goalStatuses.length === 0 ? (
          <p className="text-xs text-zinc-600">No tenés metas activas todavía.</p>
        ) : (
          <div className="space-y-2">
            {goalStatuses.map(g => {
              const hit = g.target_amount_crc > 0 && g.current_amount >= g.target_amount_crc
              const pct = g.target_amount_crc > 0 ? Math.min(g.current_amount / g.target_amount_crc, 1) * 100 : 0
              return (
                <div key={g.id} className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-zinc-300 truncate">{g.name}</span>
                  <span className={`shrink-0 font-black ${hit ? 'text-[#a3e635]' : 'text-zinc-500'}`}>
                    {hit ? '✓ ' : ''}{fmtCRC(g.current_amount)} / {fmtCRC(g.target_amount_crc)} ({pct.toFixed(0)}%)
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Prior year reference, read-only */}
      {priorYearReview && (
        <div className="bg-white/[0.02] border border-white/[0.06] rounded-2xl p-4">
          <button
            onClick={() => setShowPriorYear(v => !v)}
            className="text-[10px] font-black text-zinc-500 hover:text-zinc-300 transition-colors"
          >
            {showPriorYear ? '− ' : '+ '}Lo que escribiste el año pasado
          </button>
          {showPriorYear && (
            <div className="mt-3 space-y-2">
              {FIELDS.map(f => priorYearReview[f.key] && (
                <p key={f.key} className="text-[11px] text-zinc-500">
                  <span className="text-zinc-400 font-bold">{f.label}: </span>{priorYearReview[f.key]}
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Blank synthesis fields */}
      <div className="space-y-4">
        {FIELDS.map(f => (
          <div key={f.key}>
            <label className="block text-[9px] font-black text-zinc-500 uppercase tracking-[0.14em] mb-1">
              {f.label}
            </label>
            <p className="text-[11px] text-zinc-600 mb-1.5">{f.question}</p>
            <textarea
              value={form[f.key]}
              onChange={e => set(f.key, e.target.value)}
              rows={2}
              className="w-full bg-white/[0.04] border border-white/[0.08] rounded-xl px-3 py-2.5 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-[#a3e635]/40 transition-colors resize-none"
            />
          </div>
        ))}
      </div>

      {errorMsg && (
        <div className="px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-400">
          {errorMsg}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          onClick={handleSave}
          disabled={isPending}
          className="px-4 py-2 bg-[#a3e635] text-black text-xs font-black rounded-xl hover:bg-[#b4f040] transition-colors disabled:opacity-50"
        >
          {isPending ? 'Guardando...' : 'Guardar'}
        </button>
        {saved && <p className="text-[10px] font-bold text-[#a3e635]">Guardado — tu Visión/Anti-visión de vida se actualizó en /metas</p>}
      </div>
    </div>
  )
}
