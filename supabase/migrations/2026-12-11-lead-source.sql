-- 11 Dec 2026: add the Zoho "Franchise Lead Source" to every lead. Safe to run more than once.
alter table leads add column if not exists lead_source text;
create index if not exists leads_source_idx on leads (lead_source);

create or replace function public.apply_crm_result(p_lead uuid, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p ->> 'found' = 'true' then
    update leads set
      zoho_id = p ->> 'id', crm_status = p ->> 'status', crm_stage = p ->> 'stage',
      crm_bucket = public.crm_bucket_of(p ->> 'status', p ->> 'stage'),
      crm_drop_reason = nullif(p ->> 'drop_reason', ''), crm_owner = p ->> 'owner', crm_closer = p ->> 'closer',
      crm_token_amount = nullif(p ->> 'token_amount', '')::numeric, crm_fee_received = p ->> 'fee_received',
      crm_status_at = nullif(p ->> 'status_at', '')::timestamptz, crm_matches = coalesce((p ->> 'matches')::int, 1),
      lead_source = nullif(nullif(btrim(p ->> 'source'), ''), '-None-'),
      crm_synced_at = now(), crm_error = null
     where id = p_lead;
  else
    update leads set crm_status = null, crm_stage = null, crm_bucket = 'not_in_crm', crm_drop_reason = null,
           crm_matches = 0, crm_synced_at = now(), crm_error = nullif(p ->> 'error', '')
     where id = p_lead;
  end if;
end $$;

-- make the robot re-read every lead that is in Zoho once, so the source is filled in for existing leads
update leads set crm_synced_at = null where phone is not null and zoho_id is not null;
