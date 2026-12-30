'use client'

export type SelectableCategory = {
  code: string
  name: string
  parent_code: string | null
  category_type?: string
}

// Groups the dropdown by parent category (<optgroup>), nesting children
// beneath their parent — the same hierarchization applied to envelope
// pickers (see EnvelopeSelect.tsx), so a category list reads as a tree
// instead of one long flat list mixing parents and children from every
// group in whatever order the query returned them.
export function CategorySelect<T extends SelectableCategory>({
  categories, value, onChange, typeFilter, disabled, className, placeholder = 'Sin categoría', optionClassName,
  parentSelectableWhenHasKids = true,
}: {
  categories: T[]
  value: string
  onChange: (v: string) => void
  /** Filter to one category_type before grouping. Omit if the caller
    * already passed a pre-filtered list. */
  typeFilter?: string
  disabled?: boolean
  className: string
  placeholder?: string
  /** Applied to every <option> (e.g. a fixed background on a dark theme). */
  optionClassName?: string
  /** False forces picking a specific child whenever a parent has any —
    * the parent itself isn't offered as an option in that case. */
  parentSelectableWhenHasKids?: boolean
}) {
  const all = typeFilter ? categories.filter(c => c.category_type === typeFilter) : categories
  // A "top" category here is either a true root, or a child whose parent
  // isn't in this set (e.g. inactive) — so every category still renders
  // exactly once instead of silently vanishing.
  const parents = all.filter(c => !c.parent_code || !all.some(p => p.code === c.parent_code))
  return (
    <select value={value} onChange={e => onChange(e.target.value)} disabled={disabled} className={className}>
      <option value="" className={optionClassName}>{placeholder}</option>
      {parents.map(p => {
        const kids = all.filter(c => c.parent_code === p.code && c.code !== p.code)
        return kids.length > 0 ? (
          <optgroup key={p.code} label={p.name}>
            {parentSelectableWhenHasKids && <option value={p.code} className={optionClassName}>{p.name}</option>}
            {kids.map(c => (
              <option key={c.code} value={c.code} className={optionClassName}>{'\u00A0\u00A0'}↳ {c.name}</option>
            ))}
          </optgroup>
        ) : (
          <option key={p.code} value={p.code} className={optionClassName}>{p.name}</option>
        )
      })}
    </select>
  )
}
