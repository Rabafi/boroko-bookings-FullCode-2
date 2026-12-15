-- Intermediate recovery issuers under the offline root.
-- Additive: the root remains the trust anchor and may still sign Bar
-- certificates directly. An issuer can only be trusted when its root is active.
create table if not exists public.bar_recovery_authority_issuers (
  issuer_id uuid primary key,
  root_id uuid not null references public.bar_recovery_authority_roots(root_id),
  algorithm text not null check (algorithm = 'Ed25519'),
  public_key_b64 text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  retired_at timestamptz
);

create index if not exists bar_recovery_authority_issuers_root_idx
  on public.bar_recovery_authority_issuers(root_id) where active;

alter table public.bar_recovery_authority_issuers enable row level security;

revoke all on table public.bar_recovery_authority_issuers from public, anon, authenticated;
grant select, insert, update, delete on table public.bar_recovery_authority_issuers to service_role;

comment on table public.bar_recovery_authority_issuers is
  'Ed25519 intermediate issuers trusted under an offline recovery root. Private issuer keys are never stored here.';
