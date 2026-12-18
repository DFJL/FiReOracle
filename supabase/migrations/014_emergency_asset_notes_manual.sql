-- Lets the user add extra, free-standing wallets/accounts per section (e.g. a
-- second or third crypto wallet under the "Crypto / DeFi" bucket) that don't
-- correspond to any existing envelope/bucket/account/asset/loan/liability row.
-- These carry their own name and a (group_key, subgroup_key) pair saying
-- which section/subsection of the emergency-access editor they belong to.

alter table public.emergency_asset_notes
  add column name text,
  add column group_key text,
  add column subgroup_key text;

alter table public.emergency_asset_notes drop constraint emergency_asset_notes_asset_kind_check;
alter table public.emergency_asset_notes add constraint emergency_asset_notes_asset_kind_check
  check (asset_kind in ('envelope', 'bucket', 'account', 'asset', 'loan', 'liability', 'manual'));
