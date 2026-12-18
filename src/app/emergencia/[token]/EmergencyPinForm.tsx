'use client'

import { useState, useTransition } from 'react'
import { ShieldCheck, Loader2 } from 'lucide-react'
import { verifyEmergencyPin } from '@/app/actions/emergencyAccess'

export function EmergencyPinForm({ token }: { token: string }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [isPending, start] = useTransition()

  function submit() {
    setError('')
    start(async () => {
      const res = await verifyEmergencyPin(token, pin)
      if (!res.ok) {
        setError(res.error ?? 'Ese PIN no es el correcto, probá de nuevo. 💛')
        setPin('')
        return
      }
      // Re-fetch the page as a Server Component now that the session cookie is set.
      window.location.reload()
    })
  }

  return (
    <div className="min-h-screen bg-[#080c08] text-[#f0f4ee] flex items-center justify-center px-4">
      <div className="w-full max-w-xs">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-11 h-11 rounded-full bg-[#a3e635]/10 flex items-center justify-center mb-3">
            <ShieldCheck size={20} className="text-[#a3e635]" />
          </div>
          <h1 className="text-sm font-bold">Hola, bienvenida 💛</h1>
          <p className="text-xs text-zinc-500 mt-1">Ingresá el PIN que te compartí para entrar tranquila. Esto lo preparé con mucho cariño, para vos. 🔒</p>
        </div>

        <form
          onSubmit={(e) => { e.preventDefault(); if (pin.length >= 4 && !isPending) submit() }}
          className="flex flex-col gap-3"
        >
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            autoFocus
            maxLength={8}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            placeholder="PIN"
            className="w-full text-center text-xl tracking-[0.3em] font-mono bg-white/[0.04] border border-white/[0.08] rounded-xl py-3 focus:outline-none focus:border-[#a3e635]/40"
          />
          {error && <p className="text-xs text-rose-400 text-center">{error}</p>}
          <button
            type="submit"
            disabled={pin.length < 4 || isPending}
            className="w-full py-3 rounded-xl bg-[#a3e635] text-black text-sm font-bold disabled:opacity-40 flex items-center justify-center gap-2"
          >
            {isPending ? <Loader2 size={15} className="animate-spin" /> : 'Entrar 💛'}
          </button>
        </form>
      </div>
    </div>
  )
}
