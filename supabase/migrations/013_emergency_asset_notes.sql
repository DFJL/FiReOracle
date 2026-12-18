-- Per-asset emergency instructions: instead of one big free-text blob for
-- "instrucciones"/"wallets"/"procedimientos", each specific envelope,
-- investment bucket, financial account, illiquid asset, or loan/liability
-- can carry its own short note (e.g. "Cómo acceder", "A quién llamar para
-- esta cuenta específica"), shown right under that item on /emergencia.

create table public.emergency_asset_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  asset_kind text not null check (asset_kind in ('envelope', 'bucket', 'account', 'asset', 'loan', 'liability')),
  asset_id uuid not null,
  instructions text not null default '',
  updated_at timestamptz not null default now(),
  unique (user_id, asset_kind, asset_id)
);
create index emergency_asset_notes_user_id_idx on public.emergency_asset_notes (user_id);

alter table public.emergency_asset_notes enable row level security;
create policy "own emergency_asset_notes" on public.emergency_asset_notes
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
