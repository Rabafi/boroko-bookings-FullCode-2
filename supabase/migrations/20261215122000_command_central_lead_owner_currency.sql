-- CC11: typed lead owner/currency/version storage.
-- SOURCE ONLY — not deployed by this change. Until deployed, the desktop
-- domain keeps the legacy update path for stage/notes/value edits and
-- fails closed (draft kept in the renderer) for owner/currency edits.
--
-- Adds the typed server fields the lead editor already collects:
--   owner_id     master-admin identity (FK, set-null on removal)
--   currency     ISO-style 3-letter code stored with estimated_value
--   crm_version  optimistic-lock revision for versioned edits
-- A new update_lead_crm overload (11 params + clear-owner flag) applies
-- the same field semantics as the 20260614140000 RPC for the original
-- parameters, COALESCE-keeps owner/currency when not supplied, clears
-- the owner only on the explicit flag, checks the expected version
-- under row lock, bumps crm_version, and returns the new version.
-- The original 8-parameter overload remains for existing callers.

alter table public.marketing_leads
  add column if not exists owner_id uuid references public.master_admins(id) on delete set null,
  add column if not exists currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  add column if not exists crm_version integer not null default 1 check (crm_version >= 1),
  add column if not exists updated_at timestamptz;

create index if not exists idx_marketing_leads_owner on public.marketing_leads (owner_id)
  where owner_id is not null;

create or replace function public.update_lead_crm(
  p_lead_id uuid,
  p_stage text default null,
  p_follow_up_at timestamptz default null,
  p_sales_notes text default null,
  p_estimated_value numeric default null,
  p_probability int default null,
  p_lost_reason text default null,
  p_converted_lodge_id uuid default null,
  p_owner_id uuid default null,
  p_clear_owner boolean default false,
  p_currency text default null,
  p_expected_version integer default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.marketing_leads%rowtype;
  v_currency text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
begin
  if not (public.app_is_service_role() or public.app_current_role() = 'super_admin') then
    raise exception 'Access denied: admin only';
  end if;
  if v_currency is not null and v_currency !~ '^[A-Z]{3}$' then
    raise exception 'Currency must be a 3-letter code (for example BWP).' using errcode = '22023';
  end if;

  select * into v_row from public.marketing_leads where id = p_lead_id for update;
  if not found then
    raise exception 'Lead not found' using errcode = 'P0002';
  end if;
  if p_expected_version is not null and p_expected_version <> v_row.crm_version then
    raise exception 'LEAD_VERSION_CONFLICT' using errcode = '40001';
  end if;

  update public.marketing_leads
     set stage = coalesce(p_stage, stage),
         status = coalesce(p_stage, status),
         follow_up_at = p_follow_up_at,
         sales_notes = p_sales_notes,
         estimated_value = coalesce(p_estimated_value, estimated_value),
         probability = coalesce(p_probability, probability),
         lost_reason = p_lost_reason,
         converted_lodge_id = p_converted_lodge_id,
         owner_id = case when coalesce(p_clear_owner, false) then null
                         else coalesce(p_owner_id, owner_id) end,
         currency = coalesce(v_currency, currency),
         crm_version = crm_version + 1,
         updated_at = now()
   where id = p_lead_id
   returning crm_version into v_row.crm_version;
  return v_row.crm_version;
end;
$$;

revoke all on function public.update_lead_crm(uuid,text,timestamptz,text,numeric,int,text,uuid,uuid,boolean,text,integer) from public;
grant execute on function public.update_lead_crm(uuid,text,timestamptz,text,numeric,int,text,uuid,uuid,boolean,text,integer) to authenticated, service_role;
