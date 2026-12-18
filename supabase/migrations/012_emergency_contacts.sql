-- "Contactos de confianza" moves from the free-text emergency_sections row
-- to a proper structured list (name/role/phone/notes), so the emergency
-- page can render them as cards with a tap-to-call phone link instead of
-- parsed markdown.

create table public.emergency_contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  role text not null default '',
  phone text not null default '',
  notes text,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index emergency_contacts_user_id_sort_order_idx
  on public.emergency_contacts (user_id, sort_order);

alter table public.emergency_contacts enable row level security;
create policy "own emergency_contacts" on public.emergency_contacts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 'contactos' is now structured (emergency_contacts), not a free-text section.
delete from public.emergency_sections where section_key = 'contactos';
alter table public.emergency_sections drop constraint emergency_sections_section_key_check;
alter table public.emergency_sections add constraint emergency_sections_section_key_check
  check (section_key in ('instrucciones', 'wallets', 'procedimientos'));
