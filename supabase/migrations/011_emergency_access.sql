-- "Emergency access" feature: a QR-code + PIN gated public page
-- (/emergencia/[token]) that shows a read-only summary of investments,
-- accounts, wallets, procedures and contacts to family members who don't
-- have (and shouldn't need) a login to this app.
--
-- Security model: the token in the URL is a long random identifier (not a
-- secret by itself); the PIN is the actual secret, shared verbally/out of
-- band, never printed alongside the QR. The public route always goes
-- through the service-role (admin) client, so RLS here is defense in depth
-- for any other access path, not the primary gate.

create table public.emergency_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token text not null unique,
  pin_hash text not null,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  rotated_at timestamptz not null default now(),
  unique (user_id)
);

create table public.emergency_access_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  occurred_at timestamptz not null default now(),
  success boolean not null,
  user_agent text
);
create index emergency_access_log_user_id_occurred_at_idx
  on public.emergency_access_log (user_id, occurred_at desc);

create table public.emergency_sections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  section_key text not null check (section_key in ('instrucciones', 'wallets', 'procedimientos', 'contactos')),
  title text not null default '',
  body text not null default '',
  sort_order int not null default 0,
  updated_at timestamptz not null default now(),
  unique (user_id, section_key)
);

alter table public.emergency_access enable row level security;
alter table public.emergency_access_log enable row level security;
alter table public.emergency_sections enable row level security;

create policy "own emergency_access" on public.emergency_access
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own emergency_access_log" on public.emergency_access_log
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own emergency_sections" on public.emergency_sections
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
