export const dynamic = 'force-dynamic'

import { getRatingFormData } from '@/app/actions/homeImprovementRatings'
import { RatingForm } from './RatingForm'

export default async function CalificarPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const data = await getRatingFormData(token)

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0a0a0a] p-6">
        <p className="text-zinc-500 text-sm">Este link ya no es válido. Pedí uno nuevo.</p>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-[#0a0a0a] p-4 md:p-6">
      <div className="max-w-lg mx-auto space-y-4">
        <div>
          <p className="text-[10px] font-black text-sky-400/60 uppercase tracking-[0.18em]">🏠 Mejoras de casa</p>
          <h1 className="text-xl font-black text-white mt-0.5">Hola, {data.raterName}</h1>
          <p className="text-[11px] text-zinc-500 mt-1">
            Calificá cada ítem del 1 al 5 según qué tan urgente y qué tan importante te parece. Así ayudás a decidir en qué orden hacer las cosas.
          </p>
        </div>
        <RatingForm token={token} items={data.items} envelopes={data.envelopes} />
      </div>
    </div>
  )
}
