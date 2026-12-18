import { Phone } from 'lucide-react'

// Lets an instructions note reference a contact by id instead of typing out
// their name/phone — so if the contact's number changes, every note that
// points to them updates automatically instead of going stale.
// Syntax: $contacto:<contact id>$
export const CONTACT_TOKEN_RE = /\$contacto:([0-9a-f-]+)\$/gi

export type TokenContact = { id: string; name: string; role?: string | null; phone: string }

export function insertContactToken(id: string) {
  return `$contacto:${id}$`
}

/** Renders instructions text, substituting any $contacto:<id>$ token with a live tel: chip. */
export function InstructionText({ text, contacts, className }: { text: string; contacts: TokenContact[]; className?: string }) {
  const parts: ({ type: 'text'; value: string } | { type: 'contact'; id: string })[] = []
  let lastIndex = 0
  const re = new RegExp(CONTACT_TOKEN_RE)
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    if (match.index > lastIndex) parts.push({ type: 'text', value: text.slice(lastIndex, match.index) })
    parts.push({ type: 'contact', id: match[1] })
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) parts.push({ type: 'text', value: text.slice(lastIndex) })

  return (
    <span className={className}>
      {parts.map((p, i) => {
        if (p.type === 'text') return <span key={i}>{p.value}</span>
        const contact = contacts.find(c => c.id === p.id)
        if (!contact) return <span key={i} className="italic text-rose-400/70">[contacto eliminado]</span>
        return (
          <a
            key={i}
            href={`tel:${contact.phone.replace(/\s+/g, '')}`}
            className="inline-flex items-center gap-0.5 font-semibold text-[#a3e635] whitespace-nowrap"
          >
            <Phone size={10} className="inline -mt-0.5" /> {contact.name}{contact.role && ` (${contact.role})`}
          </a>
        )
      })}
    </span>
  )
}
