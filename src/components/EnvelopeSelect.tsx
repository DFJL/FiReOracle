'use client'

import { Fragment, type ReactNode, type Ref } from 'react'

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
// descendants beneath it at any depth (sobre → sub-sobre → grandchild) —
// finding "the Marchamo sobre under BAC" no longer means scanning one long
// flat list where parents and sub-sobres from every custodio are
// interleaved in whatever order the query returned them.
export function EnvelopeSelect<T extends SelectableEnvelope>({
  envelopes, value, onChange, placeholder = 'Seleccioná un sobre…', className, extraOptions, starred = [], disabled,
  optionSuffix, selectRef, required,
}: {
  envelopes: T[]
  value: string
  onChange: (v: string) => void
  placeholder?: string
  className?: string
  extraOptions?: ReactNode
  /** Likely matches (e.g. the bank account a statement matched) — listed
    * flat at the top with a ★, ahead of the custodio groups below, and
    * excluded from those groups so they don't appear twice. */
  starred?: T[]
  disabled?: boolean
  /** Extra text appended after an envelope's name, e.g. its live balance. */
  optionSuffix?: (env: T) => string
  /** For callers that need to imperatively focus the <select> (e.g. a
    * "fix this" button next to a validation warning). A plain prop rather
    * than forwardRef, which doesn't infer this component's generic type. */
  selectRef?: Ref<HTMLSelectElement>
  required?: boolean
}) {
  const starredIds = new Set(starred.map(e => e.id))
  const rest = envelopes.filter(e => !starredIds.has(e.id))
  const custodios: string[] = []
  for (const e of rest) {
    const c = e.custodio ?? ''
    if (!custodios.includes(c)) custodios.push(c)
  }
  const suffix = (e: T) => optionSuffix?.(e) ?? ''

  function renderNode(e: T, depth: number, inGroup: T[]): ReactNode {
    const kids = inGroup.filter(k => k.parent_envelope_id === e.id && k.id !== e.id)
    return (
      <Fragment key={e.id}>
        <option value={e.id}>{depth > 0 ? `${'\u00A0\u00A0'.repeat(depth)}↳ ` : ''}{e.name}{suffix(e)}</option>
        {kids.map(k => renderNode(k, depth + 1, inGroup))}
      </Fragment>
    )
  }

  return (
    <select ref={selectRef} value={value} onChange={e => onChange(e.target.value)} disabled={disabled} required={required} className={className}>
      <option value="">{placeholder}</option>
      {extraOptions}
      {starred.map(e => <option key={e.id} value={e.id}>★ {envelopeLabel(e, envelopes)}{suffix(e)}</option>)}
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
            {top.map(p => renderNode(p, 0, inGroup))}
          </optgroup>
        )
      })}
    </select>
  )
}
