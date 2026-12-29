'use client'

import { Fragment, type ReactNode } from 'react'

export type SelectableEnvelope = {
  id: string
  name: string
  custodio?: string | null
  parent_envelope_id: string | null
}

// Same labeling used across the app's envelope pickers — shows custodio/
// parent context so two envelopes with the same name at different nesting
// levels (e.g. two "Mariam" sobres) stay distinguishable.
export function envelopeLabel(env: SelectableEnvelope, all: SelectableEnvelope[]): string {
  const custodio = env.custodio ?? ''
  if (!env.parent_envelope_id) return custodio ? `${custodio} › ${env.name}` : env.name
  const parent = all.find(e => e.id === env.parent_envelope_id)
  if (!parent) return custodio ? `${custodio} › ${env.name}` : env.name
  return custodio ? `${custodio} › ${parent.name} › ${env.name}` : `${parent.name} › ${env.name}`
}

// Groups the dropdown by custodio (optgroup), then nests each envelope's
// children directly beneath their parent — finding "the Marchamo sobre
// under BAC" no longer means scanning one long flat list where parents and
// sub-sobres from every custodio are interleaved in whatever order the
// query returned them.
export function EnvelopeSelect({
  envelopes, value, onChange, placeholder = 'Seleccioná un sobre…', className, extraOptions, starred = [], disabled,
}: {
  envelopes: SelectableEnvelope[]
  value: string
  onChange: (v: string) => void
  placeholder?: string
  className?: string
  extraOptions?: ReactNode
  /** Likely matches (e.g. the bank account a statement matched) — listed
    * flat at the top with a ★, ahead of the custodio groups below, and
    * excluded from those groups so they don't appear twice. */
  starred?: SelectableEnvelope[]
  disabled?: boolean
}) {
  const starredIds = new Set(starred.map(e => e.id))
  const rest = envelopes.filter(e => !starredIds.has(e.id))
  const custodios: string[] = []
  for (const e of rest) {
    const c = e.custodio ?? ''
    if (!custodios.includes(c)) custodios.push(c)
  }

  return (
    <select value={value} onChange={e => onChange(e.target.value)} disabled={disabled} className={className}>
      <option value="">{placeholder}</option>
      {extraOptions}
      {starred.map(e => <option key={e.id} value={e.id}>★ {envelopeLabel(e, envelopes)}</option>)}
      {custodios.map(custodio => {
        const inGroup = rest.filter(e => (e.custodio ?? '') === custodio)
        // A "top" envelope here is either a true root, or a child whose
        // parent isn't part of this grouping pass (missing from the list
        // entirely, or pulled out into `starred` above) — so every
        // non-starred envelope still renders exactly once.
        const top = inGroup.filter(e => !e.parent_envelope_id || !rest.some(p => p.id === e.parent_envelope_id))
        if (top.length === 0) return null
        return (
          <optgroup key={custodio || '__none'} label={custodio || 'Sobres'}>
            {top.map(p => {
              const kids = inGroup.filter(e => e.parent_envelope_id === p.id && e.id !== p.id)
              return (
                <Fragment key={p.id}>
                  <option value={p.id}>{p.name}</option>
                  {kids.map(k => <option key={k.id} value={k.id}>{'\u00A0\u00A0'}↳ {k.name}</option>)}
                </Fragment>
              )
            })}
          </optgroup>
        )
      })}
    </select>
  )
}
