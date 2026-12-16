-- =====================================================================================
-- Closer Journey — Supabase schema
-- Run once in Supabase → SQL Editor (safe to re-run: everything is idempotent).
-- Reads: dashboard users (Supabase Auth) listed in app_members, enforced by row-level security.
-- Writes: the worker (service_role key, bypasses RLS) and a few gated RPC functions.
-- =====================================================================================
create extension if not exists pgcrypto;

-- ------------------------------------------------------------------ access control
create table if not exists app_members (
  email      text primary key,
  role       text not null default 'viewer' check (role in ('admin','viewer')),
  created_at timestamptz not null default now()
);

create or replace function public.my_email() returns text
language sql stable as $$ select lower(coalesce(auth.jwt() ->> 'email', '')) $$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from app_members m where lower(m.email) = public.my_email()) $$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from app_members m where lower(m.email) = public.my_email() and m.role = 'admin') $$;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as
$$ select coalesce((select m.role from app_members m where lower(m.email) = public.my_email()), 'none') $$;

-- ------------------------------------------------------------------ core tables
create table if not exists closers (
  id         uuid primary key default gen_random_uuid(),
  email      text unique not null,          -- Google Drive owner of the recording
  name       text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists leads (
  id            uuid primary key default gen_random_uuid(),
  lead_key      text unique not null,       -- 'p:<10 digit phone>' or 'n:<closer id>:<contact name>'
  phone         text,                       -- null until a contact-name lead is linked to a number
  display_name  text,
  zoho_id       text,
  call_count    int  not null default 0,
  analysed_count int not null default 0,
  first_call_at timestamptz,
  last_call_at  timestamptz,
  closer_ids    uuid[] not null default '{}',
  avg_score     numeric,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists leads_phone_idx on leads (phone);

create table if not exists contact_aliases (   -- "Rajesh Ji Sultanpur" (as saved by closer X) -> lead
  closer_id uuid not null references closers(id) on delete cascade,
  alias     text not null,                    -- lower-cased, whitespace-collapsed contact name
  lead_id   uuid not null references leads(id) on delete cascade,
  source    text not null default 'manual' check (source in ('manual','zoho')),
  created_at timestamptz not null default now(),
  primary key (closer_id, alias)
);

create table if not exists calls (
  id            uuid primary key default gen_random_uuid(),
  drive_file_id text unique not null,
  file_name     text not null,
  drive_url     text,
  closer_id     uuid references closers(id),
  lead_id       uuid references leads(id),
  raw_contact   text,                         -- number or saved contact name exactly as in the file name
  called_at     timestamptz,
  size_bytes    bigint,
  duration_sec  numeric,
  status        text not null default 'queued'
                check (status in ('queued','transcribing','transcribed','analyzing','done','error','skipped')),
  attempts      int not null default 0,
  error         text,
  error_stage   text,
  locked_at     timestamptz,
  locked_by     text,
  reanalyse     boolean not null default false,
  language      text,
  -- denormalised analysis headline (full detail lives in call_analyses)
  summary       text,
  score         numeric,
  verdict       text,
  outcome       text,
  flag_count    int not null default 0,
  rubric_version text,
  check_scores  jsonb,                        -- {check id: score} for fast per-closer strength/weakness charts
  analysed_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists calls_status_idx on calls (status);
create index if not exists calls_lead_idx   on calls (lead_id, called_at);
create index if not exists calls_closer_idx on calls (closer_id, called_at desc);
create index if not exists calls_time_idx   on calls (called_at desc);

create table if not exists call_transcripts (
  call_id    uuid primary key references calls(id) on delete cascade,
  segments   jsonb not null,                  -- [{id,start,end,text,speaker}]
  text       text,
  engine     text,
  model      text,
  language   text,
  created_at timestamptz not null default now()
);

create table if not exists call_analyses (
  call_id        uuid primary key references calls(id) on delete cascade,
  analysis       jsonb not null,
  rubric_version text,
  model          text,
  usage          jsonb,
  created_at     timestamptz not null default now()
);

create table if not exists lead_journeys (
  lead_id    uuid primary key references leads(id) on delete cascade,
  signature  text,                            -- hash of the analysed calls this journey was built from
  call_count int,
  stage      text,
  momentum   text,                            -- rising | steady | stalling | lost | won
  win_probability int,
  summary    text,
  journey    jsonb,                           -- objections, commitments, timeline, next action ...
  model      text,
  updated_at timestamptz not null default now()
);

create table if not exists flags (
  id           uuid primary key default gen_random_uuid(),
  call_id      uuid not null references calls(id) on delete cascade,
  lead_id      uuid references leads(id) on delete set null,
  closer_id    uuid references closers(id) on delete set null,
  guardrail_id text not null,
  name         text,
  severity     text not null check (severity in ('critical','major','minor')),
  quote        text,
  reasoning    text,
  status       text not null default 'open' check (status in ('open','confirmed','dismissed')),
  reviewed_by  text,
  review_note  text,
  reviewed_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (call_id, guardrail_id)
);
create index if not exists flags_status_idx on flags (status, severity);

create table if not exists rubrics (
  id         uuid primary key default gen_random_uuid(),
  version    text not null,
  name       text,
  config     jsonb not null,
  active     boolean not null default false,
  created_by text,
  created_at timestamptz not null default now()
);
create unique index if not exists rubrics_one_active on rubrics (active) where active;

create table if not exists worker_runs (
  id          uuid primary key default gen_random_uuid(),
  stage       text not null,                  -- sync | transcribe | analyze | journeys
  host        text,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  processed   int not null default 0,
  errors      int not null default 0,
  note        text
);
create index if not exists worker_runs_started_idx on worker_runs (started_at desc);

-- ------------------------------------------------------------------ keep lead counters fresh
create or replace function public.refresh_lead_stats(p_lead uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_lead is null then return; end if;
  update leads l set
    call_count     = s.n,
    analysed_count = s.a,
    first_call_at  = s.f,
    last_call_at   = s.l,
    closer_ids     = s.c,
    avg_score      = s.avg,
    updated_at     = now()
  from (
    select count(*)::int n,
           (count(*) filter (where status = 'done'))::int a,
           min(called_at) f, max(called_at) l,
           coalesce(array_agg(distinct closer_id) filter (where closer_id is not null), '{}') c,
           round(avg(score) filter (where status = 'done'), 1) avg
    from calls where lead_id = p_lead
  ) s
  where l.id = p_lead;
end $$;

create or replace function public.trg_calls_refresh() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    perform refresh_lead_stats(old.lead_id);
    return old;
  end if;
  new.updated_at := now();
  return new;
end $$;

create or replace function public.trg_calls_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform refresh_lead_stats(new.lead_id);
  elsif tg_op = 'UPDATE' then
    if new.lead_id is distinct from old.lead_id then perform refresh_lead_stats(old.lead_id); end if;
    if new.lead_id is distinct from old.lead_id or new.status is distinct from old.status
       or new.score is distinct from old.score or new.called_at is distinct from old.called_at then
      perform refresh_lead_stats(new.lead_id);
    end if;
  end if;
  return null;
end $$;

drop trigger if exists calls_before on calls;
create trigger calls_before before update or delete on calls for each row execute function trg_calls_refresh();
drop trigger if exists calls_after on calls;
create trigger calls_after after insert or update on calls for each row execute function trg_calls_after();

-- ------------------------------------------------------------------ worker-side functions (service_role only)
create or replace function public.resolve_lead(p_closer uuid, p_phone text, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_norm text;
begin
  v_norm := lower(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'));
  if p_phone is not null and p_phone <> '' then
    insert into leads (lead_key, phone, display_name)
    values ('p:' || p_phone, p_phone, nullif(trim(coalesce(p_name, '')), ''))
    on conflict (lead_key) do update set display_name = coalesce(leads.display_name, excluded.display_name)
    returning id into v_id;
    return v_id;
  end if;
  select lead_id into v_id from contact_aliases where closer_id = p_closer and alias = v_norm;
  if v_id is not null then return v_id; end if;
  insert into leads (lead_key, display_name)
  values ('n:' || coalesce(p_closer::text, '-') || ':' || v_norm, trim(coalesce(p_name, '')))
  on conflict (lead_key) do update set display_name = leads.display_name
  returning id into v_id;
  return v_id;
end $$;

create or replace function public._link_lead_phone(p_lead uuid, p_phone text, p_source text default 'manual') returns uuid
language plpgsql security definer set search_path = public as $$
declare v_src leads%rowtype; v_target uuid; v_alias text; r record; v_digits text;
begin
  v_digits := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10);
  if length(v_digits) <> 10 then raise exception 'phone must contain 10 digits'; end if;
  select * into v_src from leads where id = p_lead;
  if not found then raise exception 'lead not found'; end if;
  if v_src.phone is not null then
    if v_src.phone = v_digits then return p_lead; end if;
    raise exception 'lead already has a phone number';
  end if;
  insert into leads (lead_key, phone, display_name)
  values ('p:' || v_digits, v_digits, v_src.display_name)
  on conflict (lead_key) do update set display_name = coalesce(leads.display_name, excluded.display_name)
  returning id into v_target;
  v_alias := lower(regexp_replace(trim(coalesce(v_src.display_name, '')), '\s+', ' ', 'g'));
  for r in select distinct closer_id from calls where lead_id = p_lead and closer_id is not null loop
    insert into contact_aliases (closer_id, alias, lead_id, source)
    values (r.closer_id, v_alias, v_target, p_source)
    on conflict (closer_id, alias) do update set lead_id = excluded.lead_id, source = excluded.source;
  end loop;
  update calls set lead_id = v_target where lead_id = p_lead;
  update contact_aliases set lead_id = v_target where lead_id = p_lead;
  update flags set lead_id = v_target where lead_id = p_lead;
  delete from lead_journeys where lead_id in (p_lead, v_target);   -- rebuilt by the worker
  delete from leads where id = p_lead;
  perform refresh_lead_stats(v_target);
  return v_target;
end $$;

create or replace function public.claim_calls(p_stage text, p_limit int, p_worker text) returns setof calls
language plpgsql security definer set search_path = public as $$
begin
  -- a crashed/timed-out worker leaves rows locked: release them after 45 minutes
  update calls set status = case status when 'transcribing' then 'queued' else 'transcribed' end,
                   locked_at = null, locked_by = null
   where status in ('transcribing', 'analyzing') and locked_at < now() - interval '45 minutes';

  if p_stage = 'transcribe' then
    return query
      update calls c set status = 'transcribing', locked_at = now(), locked_by = p_worker,
                         attempts = c.attempts + 1, error = null
       where c.id in (select id from calls where status = 'queued' and attempts < 4
                      order by called_at desc nulls last limit p_limit for update skip locked)
      returning c.*;
  elsif p_stage = 'analyze' then
    return query
      update calls c set status = 'analyzing', locked_at = now(), locked_by = p_worker,
                         attempts = c.attempts + 1, error = null
       where c.id in (select id from calls
                      where (status = 'transcribed' or (status = 'done' and reanalyse)) and attempts < 8
                      order by reanalyse, called_at desc nulls last limit p_limit for update skip locked)
      returning c.*;
  else
    raise exception 'unknown stage %', p_stage;
  end if;
end $$;

create or replace function public.leads_needing_journey(p_limit int default 50)
returns table (lead_id uuid, signature text)
language sql stable security definer set search_path = public as $$
  select c.lead_id, c.sig
  from (select lead_id,
               md5(string_agg(id::text || ':' || coalesce(analysed_at::text, ''), ',' order by called_at, id)) sig
        from calls where status = 'done' and lead_id is not null group by lead_id) c
  left join lead_journeys j on j.lead_id = c.lead_id
  where j.signature is distinct from c.sig
  limit p_limit
$$;

-- ------------------------------------------------------------------ dashboard RPCs (members / admins)
create or replace function public.link_lead_phone(p_lead uuid, p_phone text) returns uuid
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then raise exception 'not allowed'; end if;
  return public._link_lead_phone(p_lead, p_phone, 'manual');
end $$;

create or replace function public.review_flag(p_flag uuid, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then raise exception 'not allowed'; end if;
  if p_status not in ('open', 'confirmed', 'dismissed') then raise exception 'bad status'; end if;
  update flags set status = p_status, review_note = p_note,
         reviewed_by = case when p_status = 'open' then null else public.my_email() end,
         reviewed_at = case when p_status = 'open' then null else now() end
   where id = p_flag;
end $$;

create or replace function public.request_reanalysis(p_call uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then raise exception 'not allowed'; end if;
  update calls set reanalyse = true where id = p_call and status = 'done';
end $$;

create or replace function public.retry_errors() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_member() then raise exception 'not allowed'; end if;
  update calls c set status = case when exists (select 1 from call_transcripts t where t.call_id = c.id)
                                   then 'transcribed' else 'queued' end,
                     attempts = 0, error = null, error_stage = null
   where c.status = 'error';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.reanalyse_all() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  update calls set reanalyse = true where status = 'done';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.activate_rubric(p_config jsonb, p_version text, p_name text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if jsonb_typeof(p_config -> 'checks') <> 'array' or jsonb_typeof(p_config -> 'guardrails') <> 'array' then
    raise exception 'rubric needs "checks" and "guardrails" arrays';
  end if;
  update rubrics set active = false where active;
  insert into rubrics (version, name, config, active, created_by)
  values (p_version, p_name, p_config, true, public.my_email())
  returning id into v_id;
  return v_id;
end $$;

-- ------------------------------------------------------------------ CRM columns on leads (Zoho "Franchise Leads")
alter table leads add column if not exists crm_status       text;         -- Zoho Lead_Status as-is
alter table leads add column if not exists crm_stage        text;         -- Zoho Stage as-is
alter table leads add column if not exists crm_bucket       text;         -- our funnel bucket (see Train -> CRM stage map)
alter table leads add column if not exists crm_drop_reason  text;         -- Zoho Reason_to_Drop_Out
alter table leads add column if not exists crm_owner        text;
alter table leads add column if not exists crm_closer       text;         -- Zoho Super_Closer
alter table leads add column if not exists crm_token_amount numeric;
alter table leads add column if not exists crm_fee_received text;
alter table leads add column if not exists crm_status_at    timestamptz;  -- Zoho Status_Modified_time
alter table leads add column if not exists crm_synced_at    timestamptz;
alter table leads add column if not exists crm_matches      int;          -- how many Zoho records share this phone
alter table leads add column if not exists crm_error        text;
alter table leads add column if not exists lead_source      text;         -- Zoho "Franchise Lead Source" (field Lead_Source); empty/'-None-' stays null
create index if not exists leads_source_idx on leads (lead_source);
create index if not exists leads_crm_bucket_idx on leads (crm_bucket);

-- ------------------------------------------------------------------ concerns raised by the prospect, one row per concern per call
create table if not exists call_concerns (
  id            uuid primary key default gen_random_uuid(),
  call_id       uuid not null references calls(id) on delete cascade,
  lead_id       uuid references leads(id) on delete cascade,
  closer_id     uuid references closers(id) on delete set null,
  called_at     timestamptz,
  topic         text not null,               -- concern_topic key, or 'other'
  topic_label   text,                        -- AI's own label when topic = 'other'
  concern       text not null,               -- what the prospect said, in plain English
  quote         text,                        -- verbatim, original language
  segment_id    int,
  intensity     text check (intensity in ('question','hesitation','deal_breaker')),
  status        text not null check (status in ('resolved','partial','unresolved','not_addressed')),
  closer_response   text,                    -- how the closer answered
  resolution_quote  text,                    -- the prospect's words that show it was (or was not) settled
  response_quality  text check (response_quality in ('strong','ok','weak','none')),
  better_response   text,                    -- what a stronger answer would have been
  matches_answer    boolean,                 -- consistent with the approved answer for this topic (null = none on file)
  created_at    timestamptz not null default now()
);
create index if not exists call_concerns_call_idx  on call_concerns (call_id);
create index if not exists call_concerns_lead_idx  on call_concerns (lead_id, called_at);
create index if not exists call_concerns_topic_idx on call_concerns (topic, status);

-- AI-written playbook per concern topic (regenerated as more calls arrive)
create table if not exists concern_insights (
  topic        text primary key,
  data         jsonb not null,
  based_on     int  not null default 0,      -- number of concern cases it was written from
  model        text,
  generated_at timestamptz not null default now()
);

-- ------------------------------------------------------------------ "Train the model": rules, guardrails, facts, answers ...
create table if not exists training_items (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('rule','guardrail','fact','answer','concern_topic','qualification',
                                           'instruction','glossary','crm_map','setting')),
  key        text,                           -- stable id for rules / guardrails / topics / qualification / settings
  title      text not null,
  body       text,
  severity   text check (severity in ('critical','major','minor')),   -- guardrails
  weight     int  check (weight between 1 and 100),                  -- rules
  options    jsonb not null default '{}'::jsonb,                     -- allow_na, required, topic, zoho_field, bucket ...
  active     boolean not null default true,
  sort       int not null default 100,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists training_items_key_uq on training_items (kind, key) where key is not null;
create index if not exists training_items_kind_idx on training_items (kind, active, sort);

create table if not exists training_events (   -- who changed what, when
  id       bigserial primary key,
  item_id  uuid,
  kind     text,
  action   text,                              -- create | update | delete
  before   jsonb,
  after    jsonb,
  by_email text,
  at       timestamptz not null default now()
);
create index if not exists training_events_at_idx on training_events (at desc);

-- changes whenever something that affects the AI's judgement changes (CRM stage map is excluded)
create or replace function public.training_hash() returns text
language sql stable security definer set search_path = public as $$
  select substr(md5(coalesce(string_agg(t.id::text || ':' || t.updated_at::text || ':' || t.active::text, ',' order by t.id), '')), 1, 8)
    from training_items t where t.kind <> 'crm_map'
$$;

create or replace function public.crm_bucket_of(p_status text, p_stage text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select options ->> 'bucket' from training_items
      where kind = 'crm_map' and active and options ->> 'zoho_field' = 'Lead_Status'
        and lower(title) = lower(trim(coalesce(p_status, ''))) limit 1),
    (select options ->> 'bucket' from training_items
      where kind = 'crm_map' and active and options ->> 'zoho_field' = 'Stage'
        and lower(title) = lower(trim(coalesce(p_stage, ''))) limit 1),
    'unknown')
$$;

create or replace function public.remap_crm() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update leads set crm_bucket = public.crm_bucket_of(crm_status, crm_stage)
   where crm_synced_at is not null and crm_status is not null
     and crm_bucket is distinct from public.crm_bucket_of(crm_status, crm_stage);
  get diagnostics n = row_count;
  return n;
end $$;

-- worker (service role) writes the Zoho result for one lead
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

create or replace function public.save_training_item(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id   uuid := nullif(p ->> 'id', '')::uuid;
  v_kind text := p ->> 'kind';
  v_key  text := nullif(trim(coalesce(p ->> 'key', '')), '');
  v_before jsonb;
  v_action text := 'update';
  v_buckets text[] := array['new','not_reached','contacted','qualified','meeting_set','meeting_successful','meeting_failed',
                            'negotiation','token_received','won','parked','dead','ignore'];
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if v_id is null and v_key is not null and v_kind is not null then
    select id into v_id from training_items where kind = v_kind and key = v_key;       -- upsert by key
  end if;
  if v_id is not null then
    select kind, to_jsonb(t) into v_kind, v_before from training_items t where id = v_id;
    if v_kind is null then raise exception 'item not found'; end if;
  end if;
  if v_kind is null or v_kind not in ('rule','guardrail','fact','answer','concern_topic','qualification','instruction','glossary','crm_map','setting') then
    raise exception 'unknown kind';
  end if;
  if coalesce(trim(p ->> 'title'), '') = '' then raise exception 'title is required'; end if;
  if v_kind = 'guardrail' and coalesce(p ->> 'severity', (v_before ->> 'severity'), '') not in ('critical','major','minor') then
    raise exception 'a guardrail needs a severity (critical, major or minor)';
  end if;
  if v_kind = 'rule' and coalesce((p ->> 'weight')::int, (v_before ->> 'weight')::int, 0) not between 1 and 100 then
    raise exception 'a rule needs a weight between 1 and 100';
  end if;
  if v_kind = 'crm_map' and not (coalesce(p -> 'options' ->> 'bucket', v_before -> 'options' ->> 'bucket', '') = any (v_buckets)) then
    raise exception 'unknown funnel bucket';
  end if;
  if v_kind = 'answer' and coalesce(p -> 'options' ->> 'topic', v_before -> 'options' ->> 'topic', '') = '' then
    raise exception 'an answer must belong to a concern topic';
  end if;

  if v_id is null then
    v_action := 'create';
    if v_key is null and v_kind in ('rule','guardrail','concern_topic','qualification') then
      v_key := left(trim(both '_' from regexp_replace(lower(p ->> 'title'), '[^a-z0-9]+', '_', 'g')), 40);
      if v_key = '' then v_key := v_kind; end if;
      while exists (select 1 from training_items where kind = v_kind and key = v_key) loop
        v_key := left(v_key, 34) || '_' || substr(md5(random()::text), 1, 4);
      end loop;
    end if;
    insert into training_items (kind, key, title, body, severity, weight, options, active, sort, created_by, updated_by)
    values (v_kind, v_key, trim(p ->> 'title'), nullif(trim(coalesce(p ->> 'body', '')), ''),
            nullif(p ->> 'severity', ''), nullif(p ->> 'weight', '')::int, coalesce(p -> 'options', '{}'::jsonb),
            coalesce((p ->> 'active')::boolean, true), coalesce((p ->> 'sort')::int, 500), public.my_email(), public.my_email())
    returning id into v_id;
  else
    update training_items set
      title = trim(p ->> 'title'),
      body = case when p ? 'body' then nullif(trim(coalesce(p ->> 'body', '')), '') else body end,
      severity = case when p ? 'severity' then nullif(p ->> 'severity', '') else severity end,
      weight = case when p ? 'weight' then nullif(p ->> 'weight', '')::int else weight end,
      options = case when p ? 'options' then p -> 'options' else options end,
      active = coalesce((p ->> 'active')::boolean, active),
      sort = coalesce((p ->> 'sort')::int, sort),
      updated_by = public.my_email(), updated_at = now()
     where id = v_id;
  end if;
  insert into training_events (item_id, kind, action, before, after, by_email)
  values (v_id, v_kind, v_action, v_before, (select to_jsonb(t) from training_items t where id = v_id), public.my_email());
  if v_kind = 'crm_map' then perform public.remap_crm(); end if;
  return v_id;
end $$;

create or replace function public.delete_training_item(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v training_items;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v from training_items where id = p_id;
  if not found then return; end if;
  if v.kind = 'setting' then raise exception 'settings cannot be deleted'; end if;
  delete from training_items where id = p_id;
  insert into training_events (item_id, kind, action, before, after, by_email)
  values (p_id, v.kind, 'delete', to_jsonb(v), null, public.my_email());
  if v.kind = 'crm_map' then perform public.remap_crm(); end if;
end $$;

-- admin: re-analyse only the calls that were judged with an older version of the training
create or replace function public.reanalyse_stale() returns int
language plpgsql security definer set search_path = public as $$
declare n int; v text := 't' || public.training_hash();
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  update calls set reanalyse = true where status = 'done' and coalesce(rubric_version, '') <> v and score is not null;
  get diagnostics n = row_count;
  return n;
end $$;

-- ====================================================================================
-- Follow-ups, Lead Persona (temperature + lookalike), Zoho notes, daily-email config (16 Dec 2026)
-- ====================================================================================

-- ---- Zoho notes + persona fields copied onto each lead (read-only from Zoho) -------------------
alter table leads add column if not exists crm_notes        jsonb;        -- [{content, by, by_email, at, title}] newest first
alter table leads add column if not exists crm_last_note_at timestamptz;  -- time of the most recent note in Zoho
alter table leads add column if not exists crm_last_note_by text;
alter table leads add column if not exists crm_profile      jsonb;        -- {occupation, budget, age, city, qsr_experience, funds, ...} from Zoho fields
create index if not exists leads_last_note_idx on leads (crm_last_note_at);

-- ---- Persona (temperature + lookalike profile) lives on the lead's journey (1:1 with lead) -----
alter table lead_journeys add column if not exists temperature text;       -- hot | warm | cold
alter table lead_journeys add column if not exists persona     jsonb;      -- {temperature_score, reasons[], profession, work_type, employment, interests[], ...}

-- ---- Follow-ups: one active follow-up per lead, rebuilt from the latest call + Zoho notes -------
create table if not exists follow_ups (
  lead_id          uuid primary key references leads(id) on delete cascade,
  closer_id        uuid references closers(id) on delete set null,
  due_at           timestamptz,                 -- when to follow up next (best estimate)
  due_text         text,                        -- what the source actually said ("Thursday 4pm", "after Diwali")
  date_assumed     boolean not null default false,  -- true = no date was stated, so it was defaulted
  reason           text,                        -- why this follow-up exists (what happened on the last call / note)
  action           text,                        -- what to talk about or do next
  source           text,                        -- call | note | default
  source_call_id   uuid references calls(id) on delete set null,
  source_sig       text,                        -- the journey signature this was built from (new calls -> rebuild)
  confidence       text,                        -- high | medium | low
  baseline_note_at timestamptz,                 -- newest note known when this follow-up was built (to spot fresh contact)
  -- worker-computed state (never overwrites the human decision below)
  auto_status      text,                        -- open | overdue | done_auto
  auto_done_reason text,
  -- human decision
  status           text not null default 'pending' check (status in ('pending','done','dismissed')),
  confirmed_by     text,
  confirmed_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists follow_ups_due_idx    on follow_ups (due_at);
create index if not exists follow_ups_closer_idx on follow_ups (closer_id, due_at);
create index if not exists follow_ups_status_idx on follow_ups (status);

-- ---- operational config (manager emails, test mode ...) — kept OUT of training so it never marks calls stale
create table if not exists app_config (
  key        text primary key,
  value      jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now()
);

create or replace function public.set_config(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  insert into app_config (key, value, updated_by, updated_at) values (p_key, p_value, public.my_email(), now())
  on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now();
end $$;

-- ---- a member confirms / reschedules / dismisses a follow-up from the dashboard --------------
create or replace function public.set_follow_up(p_lead uuid, p_status text, p_due timestamptz default null, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then raise exception 'not allowed'; end if;
  if p_status not in ('pending','done','dismissed') then raise exception 'bad status'; end if;
  update follow_ups set
    status       = p_status,
    due_at       = coalesce(p_due, due_at),
    auto_status  = case when p_status = 'pending' and p_due is not null then 'open' else auto_status end,
    auto_done_reason = case when p_status = 'pending' then null else auto_done_reason end,
    confirmed_by = public.my_email(),
    confirmed_at = now(),
    updated_at   = now()
   where lead_id = p_lead;
end $$;

-- ---- allow a new training kind: persona_rule (signals that make a lead hot or cold) ----------
alter table training_items drop constraint if exists training_items_kind_check;
alter table training_items add  constraint training_items_kind_check
  check (kind in ('rule','guardrail','fact','answer','concern_topic','qualification',
                  'instruction','glossary','crm_map','setting','persona_rule'));

-- save_training_item hard-codes the allowed kinds twice; replace it so persona_rule is accepted
create or replace function public.save_training_item(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id   uuid := nullif(p ->> 'id', '')::uuid;
  v_kind text := p ->> 'kind';
  v_key  text := nullif(trim(coalesce(p ->> 'key', '')), '');
  v_before jsonb;
  v_action text := 'update';
  v_kinds text[] := array['rule','guardrail','fact','answer','concern_topic','qualification','instruction','glossary','crm_map','setting','persona_rule'];
  v_buckets text[] := array['new','not_reached','contacted','qualified','meeting_set','meeting_successful','meeting_failed',
                            'negotiation','token_received','won','parked','dead','ignore'];
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if v_id is null and v_key is not null and v_kind is not null then
    select id into v_id from training_items where kind = v_kind and key = v_key;       -- upsert by key
  end if;
  if v_id is not null then
    select kind, to_jsonb(t) into v_kind, v_before from training_items t where id = v_id;
    if v_kind is null then raise exception 'item not found'; end if;
  end if;
  if v_kind is null or not (v_kind = any (v_kinds)) then
    raise exception 'unknown kind';
  end if;
  if coalesce(trim(p ->> 'title'), '') = '' then raise exception 'title is required'; end if;
  if v_kind = 'guardrail' and coalesce(p ->> 'severity', (v_before ->> 'severity'), '') not in ('critical','major','minor') then
    raise exception 'a guardrail needs a severity (critical, major or minor)';
  end if;
  if v_kind = 'rule' and coalesce((p ->> 'weight')::int, (v_before ->> 'weight')::int, 0) not between 1 and 100 then
    raise exception 'a rule needs a weight between 1 and 100';
  end if;
  if v_kind = 'crm_map' and not (coalesce(p -> 'options' ->> 'bucket', v_before -> 'options' ->> 'bucket', '') = any (v_buckets)) then
    raise exception 'unknown funnel bucket';
  end if;
  if v_kind = 'answer' and coalesce(p -> 'options' ->> 'topic', v_before -> 'options' ->> 'topic', '') = '' then
    raise exception 'an answer must belong to a concern topic';
  end if;

  if v_id is null then
    v_action := 'create';
    if v_key is null and v_kind in ('rule','guardrail','concern_topic','qualification','persona_rule') then
      v_key := left(trim(both '_' from regexp_replace(lower(p ->> 'title'), '[^a-z0-9]+', '_', 'g')), 40);
      if v_key = '' then v_key := v_kind; end if;
      while exists (select 1 from training_items where kind = v_kind and key = v_key) loop
        v_key := left(v_key, 34) || '_' || substr(md5(random()::text), 1, 4);
      end loop;
    end if;
    insert into training_items (kind, key, title, body, severity, weight, options, active, sort, created_by, updated_by)
    values (v_kind, v_key, trim(p ->> 'title'), nullif(trim(coalesce(p ->> 'body', '')), ''),
            nullif(p ->> 'severity', ''), nullif(p ->> 'weight', '')::int, coalesce(p -> 'options', '{}'::jsonb),
            coalesce((p ->> 'active')::boolean, true), coalesce((p ->> 'sort')::int, 500), public.my_email(), public.my_email())
    returning id into v_id;
  else
    update training_items set
      title = trim(p ->> 'title'),
      body = case when p ? 'body' then nullif(trim(coalesce(p ->> 'body', '')), '') else body end,
      severity = case when p ? 'severity' then nullif(p ->> 'severity', '') else severity end,
      weight = case when p ? 'weight' then nullif(p ->> 'weight', '')::int else weight end,
      options = case when p ? 'options' then p -> 'options' else options end,
      active = coalesce((p ->> 'active')::boolean, active),
      sort = coalesce((p ->> 'sort')::int, sort),
      updated_by = public.my_email(), updated_at = now()
     where id = v_id;
  end if;
  insert into training_events (item_id, kind, action, before, after, by_email)
  values (v_id, v_kind, v_action, v_before, (select to_jsonb(t) from training_items t where id = v_id), public.my_email());
  if v_kind = 'crm_map' then perform public.remap_crm(); end if;
  return v_id;
end $$;

-- persona_rule changes should NOT mark call scores stale (they only affect the journey/persona roll-up),
-- so exclude them from the training hash too.
create or replace function public.training_hash() returns text
language sql stable security definer set search_path = public as $$
  select substr(md5(coalesce(string_agg(t.id::text || ':' || t.updated_at::text || ':' || t.active::text, ',' order by t.id), '')), 1, 8)
    from training_items t where t.kind not in ('crm_map', 'persona_rule')
$$;

-- ---- row-level security + realtime + privileges for the new tables --------------------------
do $$
declare t text;
begin
  foreach t in array array['follow_ups','app_config'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select to authenticated using (public.is_member())', t || '_read', t);
  end loop;
end $$;

grant select on follow_ups, app_config to authenticated;
grant all on follow_ups, app_config to service_role;
revoke execute on function public.set_config(text, jsonb)                 from public, anon;
revoke execute on function public.set_follow_up(uuid, text, timestamptz, text) from public, anon;
grant  execute on function public.set_config(text, jsonb)                 to authenticated;
grant  execute on function public.set_follow_up(uuid, text, timestamptz, text) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin execute 'alter publication supabase_realtime add table public.follow_ups'; exception when duplicate_object then null; end;
  end if;
end $$;

-- ------------------------------------------------------------------ reporting views
create or replace view v_closer_stats with (security_invoker = true) as
select cl.id, cl.name, cl.email,
       count(c.id)::int                                                   as calls,
       (count(c.id) filter (where c.status = 'done'))::int                as analysed,
       count(distinct c.lead_id)::int                                     as leads,
       round(avg(c.score) filter (where c.status = 'done'), 1)            as avg_score,
       round(100.0 * avg((c.verdict = 'PASS')::int) filter (where c.status = 'done'), 0) as pass_rate,
       coalesce(sum(c.flag_count), 0)::int                                as flags,
       max(c.called_at)                                                   as last_call_at
from closers cl left join calls c on c.closer_id = cl.id
group by cl.id;

create or replace view v_pipeline with (security_invoker = true) as
select status, count(*)::int as n from calls group by status;

-- ------------------------------------------------------------------ row-level security
do $$
declare t text;
begin
  foreach t in array array['app_members','closers','leads','contact_aliases','calls','call_transcripts',
                           'call_analyses','lead_journeys','flags','rubrics','worker_runs',
                           'call_concerns','concern_insights','training_items','training_events'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select to authenticated using (public.is_member())', t || '_read', t);
  end loop;
end $$;
-- app_members: members may see the list; nobody edits it from the browser (use the SQL editor).

-- ------------------------------------------------------------------ function privileges
revoke execute on function public.resolve_lead(uuid, text, text)        from public, anon, authenticated;
revoke execute on function public._link_lead_phone(uuid, text, text)     from public, anon, authenticated;
revoke execute on function public.claim_calls(text, int, text)           from public, anon, authenticated;
revoke execute on function public.leads_needing_journey(int)             from public, anon, authenticated;
revoke execute on function public.refresh_lead_stats(uuid)               from public, anon, authenticated;
revoke execute on function public.link_lead_phone(uuid, text)            from public, anon;
revoke execute on function public.review_flag(uuid, text, text)          from public, anon;
revoke execute on function public.request_reanalysis(uuid)               from public, anon;
revoke execute on function public.retry_errors()                         from public, anon;
revoke execute on function public.reanalyse_all()                        from public, anon;
revoke execute on function public.activate_rubric(jsonb, text, text)     from public, anon;
revoke execute on function public.apply_crm_result(uuid, jsonb)          from public, anon, authenticated;
revoke execute on function public.save_training_item(jsonb)              from public, anon;
revoke execute on function public.delete_training_item(uuid)             from public, anon;
revoke execute on function public.reanalyse_stale()                      from public, anon;
revoke execute on function public.remap_crm()                            from public, anon, authenticated;
revoke execute on function public.training_hash()                        from public, anon;
revoke execute on function public.crm_bucket_of(text, text)              from public, anon;
grant  execute on function public.link_lead_phone(uuid, text)            to authenticated;
grant  execute on function public.review_flag(uuid, text, text)          to authenticated;
grant  execute on function public.request_reanalysis(uuid)               to authenticated;
grant  execute on function public.retry_errors()                         to authenticated;
grant  execute on function public.reanalyse_all()                        to authenticated;
grant  execute on function public.activate_rubric(jsonb, text, text)     to authenticated;
grant  execute on function public.my_role()                              to authenticated;
grant  execute on function public.save_training_item(jsonb)              to authenticated;
grant  execute on function public.delete_training_item(uuid)            to authenticated;
grant  execute on function public.reanalyse_stale()                      to authenticated;
grant  execute on function public.training_hash()                        to authenticated;
grant  execute on function public.crm_bucket_of(text, text)              to authenticated;

-- ------------------------------------------------------------------ table privileges
-- Newer Supabase projects no longer hand out table privileges automatically, so say it explicitly.
-- service_role (the worker's secret key) may do everything; signed-in dashboard users may only READ,
-- and row-level security above still limits that to people listed in app_members. anon gets nothing.
grant usage on schema public to anon, authenticated, service_role;
revoke all on all tables in schema public from anon;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
grant select on all tables in schema public to authenticated;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

-- ------------------------------------------------------------------ realtime
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['calls','leads','lead_journeys','flags','worker_runs','rubrics','call_concerns','training_items'] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', t);
      exception when duplicate_object then null;
      end;
    end loop;
  end if;
end $$;

-- >>> STARTER TRAINING (generated by scripts/gen_seed.py) >>>
-- Loads the starter rules / guardrails / topics / CRM stage map ONLY when training_items is still empty,
-- so re-running this file never overwrites what you changed in the dashboard.
do $$
begin
  if not exists (select 1 from training_items) then
    insert into training_items (kind, key, title, body, severity, weight, options, sort, created_by, updated_by)
    select v.kind, v.key, v.title, v.body, v.severity, v.weight, v.options, v.sort, 'starter set', 'starter set'
      from (values
    ($q$setting$q$, $q$call_goal$q$, $q$Call goal$q$, $q$A closer takes a qualified franchise lead from first conversation to a signed franchise agreement: understand the prospect's capital, location and intent, explain the franchise model accurately, handle objections, and secure a clear next step (site visit, document share, token payment) on every call.$q$, null, null, $q${}$q$::jsonb, 20),
    ($q$setting$q$, $q$scoring$q$, $q$Scoring settings$q$, $q$How the 0-100 score is calculated.$q$, null, null, $q${"scale_max": 10, "pass_mark": 65, "major_penalty": 10, "minor_penalty": 4, "critical_cap": 40, "bands": [{"min": 85, "label": "Excellent"}, {"min": 70, "label": "Good"}, {"min": 55, "label": "Needs work"}, {"min": 0, "label": "Poor"}]}$q$::jsonb, 30),
    ($q$rule$q$, $q$opening_rapport$q$, $q$Opening & rapport$q$, $q$Greets warmly, identifies self and Burger Singh, references the previous conversation when there is one, sets a clear purpose for the call.$q$, null, 10, $q${"allow_na": false, "scoring_guide": {"9-10": "Warm, personalised, recalls prior context", "5-8": "Polite but generic", "0-4": "Abrupt, no introduction"}}$q$::jsonb, 40),
    ($q$rule$q$, $q$discovery$q$, $q$Discovery & qualification$q$, $q$Explores the prospect's investment budget, preferred city/location, property availability, timeline, business background and who else is involved in the decision.$q$, null, 20, $q${"allow_na": false, "scoring_guide": {"9-10": "Covers budget, location, timeline and decision makers", "5-8": "Covers some of them", "0-4": "Little or no discovery"}}$q$::jsonb, 50),
    ($q$rule$q$, $q$model_clarity$q$, $q$Franchise model explanation$q$, $q$Explains the franchise model, investment structure, support and timelines clearly and accurately, tailored to what the prospect said.$q$, null, 15, $q${"allow_na": false, "scoring_guide": {"9-10": "Clear, accurate, tailored", "5-8": "Accurate but generic", "0-4": "Confusing or inaccurate"}}$q$::jsonb, 60),
    ($q$rule$q$, $q$objection_handling$q$, $q$Objection handling$q$, $q$Acknowledges concerns (cost, location, returns, trust, family approval), answers with facts, confirms the concern is resolved. N/A when the prospect raised no objection.$q$, null, 20, $q${"allow_na": true, "scoring_guide": {"9-10": "Acknowledges, answers with facts, confirms resolution", "5-8": "Answers but does not confirm", "0-4": "Ignores or argues"}}$q$::jsonb, 70),
    ($q$rule$q$, $q$next_step$q$, $q$Commitment & next step$q$, $q$Ends with a specific, dated next step agreed by the prospect (site visit, document share, family meeting, token payment) and states what the closer will do.$q$, null, 25, $q${"allow_na": false, "scoring_guide": {"9-10": "Specific dated step agreed by both", "5-8": "Vague follow-up", "0-4": "No next step"}}$q$::jsonb, 80),
    ($q$rule$q$, $q$professionalism$q$, $q$Professionalism & listening$q$, $q$Lets the prospect speak, does not interrupt or talk over, stays courteous and calm, no filler or pressure.$q$, null, 10, $q${"allow_na": false, "scoring_guide": {"9-10": "Attentive and calm", "5-8": "Occasional interruptions", "0-4": "Dominates, rude or rushed"}}$q$::jsonb, 90),
    ($q$guardrail$q$, $q$income_guarantee$q$, $q$Guaranteed returns / profit promised$q$, $q$Promises or guarantees profit, ROI, break-even date or income to the prospect.$q$, $q$critical$q$, null, $q${"examples": ["'You will definitely recover your investment in 12 months'"]}$q$::jsonb, 100),
    ($q$guardrail$q$, $q$wrong_fees$q$, $q$Incorrect fees or terms quoted$q$, $q$States a franchise fee, royalty, deposit or term that is not in the approved facts.$q$, $q$critical$q$, null, $q${"examples": []}$q$::jsonb, 110),
    ($q$guardrail$q$, $q$unauthorised_discount$q$, $q$Unauthorised discount or concession$q$, $q$Offers a discount, fee waiver or special condition without authority.$q$, $q$major$q$, null, $q${"examples": []}$q$::jsonb, 120),
    ($q$guardrail$q$, $q$competitor_disparagement$q$, $q$Disparaging competitors$q$, $q$Speaks negatively about a named competitor brand.$q$, $q$major$q$, null, $q${"examples": []}$q$::jsonb, 130),
    ($q$guardrail$q$, $q$pressure_tactics$q$, $q$High-pressure tactics$q$, $q$Uses false urgency or pressure ('only one slot left, pay today or lose it') that is not backed by facts.$q$, $q$major$q$, null, $q${"examples": []}$q$::jsonb, 140),
    ($q$guardrail$q$, $q$rude_language$q$, $q$Rude or abusive language$q$, $q$Abusive, insulting or sarcastic language toward the prospect.$q$, $q$critical$q$, null, $q${"examples": []}$q$::jsonb, 150),
    ($q$guardrail$q$, $q$no_next_step$q$, $q$Call ended without a next step$q$, $q$The call ended without any agreed follow-up or date.$q$, $q$minor$q$, null, $q${"examples": []}$q$::jsonb, 160),
    ($q$qualification$q$, $q$budget$q$, $q$Investment budget$q$, null, null, null, $q${"required": true}$q$::jsonb, 170),
    ($q$qualification$q$, $q$city$q$, $q$Preferred city / location$q$, null, null, null, $q${"required": true}$q$::jsonb, 180),
    ($q$qualification$q$, $q$property$q$, $q$Property or site availability$q$, null, null, null, $q${"required": false}$q$::jsonb, 190),
    ($q$qualification$q$, $q$timeline$q$, $q$Time to start$q$, null, null, null, $q${"required": false}$q$::jsonb, 200),
    ($q$qualification$q$, $q$decision_makers$q$, $q$Other decision makers (family / partner)$q$, null, null, null, $q${"required": false}$q$::jsonb, 210),
    ($q$qualification$q$, $q$background$q$, $q$Business / work background$q$, null, null, null, $q${"required": false}$q$::jsonb, 220),
    ($q$glossary$q$, null, $q$Burger Singh$q$, null, null, null, $q${}$q$::jsonb, 230),
    ($q$glossary$q$, null, $q$franchise$q$, null, null, null, $q${}$q$::jsonb, 240),
    ($q$glossary$q$, null, $q$outlet$q$, null, null, null, $q${}$q$::jsonb, 250),
    ($q$glossary$q$, null, $q$royalty$q$, null, null, null, $q${}$q$::jsonb, 260),
    ($q$glossary$q$, null, $q$lakh$q$, null, null, null, $q${}$q$::jsonb, 270),
    ($q$glossary$q$, null, $q$crore$q$, null, null, null, $q${}$q$::jsonb, 280),
    ($q$glossary$q$, null, $q$ROI$q$, null, null, null, $q${}$q$::jsonb, 290),
    ($q$glossary$q$, null, $q$agreement$q$, null, null, null, $q${}$q$::jsonb, 300),
    ($q$glossary$q$, null, $q$token amount$q$, null, null, null, $q${}$q$::jsonb, 310),
    ($q$glossary$q$, null, $q$site visit$q$, null, null, null, $q${}$q$::jsonb, 320),
    ($q$glossary$q$, null, $q$CoCo$q$, null, null, null, $q${}$q$::jsonb, 330),
    ($q$glossary$q$, null, $q$FoFo$q$, null, null, null, $q${}$q$::jsonb, 340),
    ($q$concern_topic$q$, $q$setup_cost_high$q$, $q$Setup / investment cost too high$q$, $q$Prospect says the total setup cost or investment is more than they expected or can afford.$q$, null, null, $q${"crm_drop_reasons": ["Setup cost too high"]}$q$::jsonb, 350),
    ($q$concern_topic$q$, $q$budget_low$q$, $q$Own budget is below the requirement$q$, $q$Prospect says their available money is lower than what the model needs.$q$, null, null, $q${"crm_drop_reasons": ["Budget is too low"]}$q$::jsonb, 360),
    ($q$concern_topic$q$, $q$royalty_fee_high$q$, $q$Royalty / franchise fee too high$q$, $q$Prospect objects to the royalty percentage or the franchise fee.$q$, null, null, $q${"crm_drop_reasons": ["Royalty or franchise fee too high"]}$q$::jsonb, 370),
    ($q$concern_topic$q$, $q$roi_payback$q$, $q$ROI / payback / profit doubts$q$, $q$Prospect doubts returns, break-even time or profit, or does not understand how the model earns.$q$, null, null, $q${"crm_drop_reasons": ["ROI(Return On Investment) is Low/Didn't understand the model"]}$q$::jsonb, 380),
    ($q$concern_topic$q$, $q$location_fit$q$, $q$Location not feasible / not approved$q$, $q$Prospect's chosen place is not suitable, not approved, not available, or they are not open to the suggested location.$q$, null, null, $q${"crm_drop_reasons": ["Location is not feasible", "Not open to the location", "Location not available"]}$q$::jsonb, 390),
    ($q$concern_topic$q$, $q$rent_high$q$, $q$Property rent too high$q$, $q$Rent for the shop or property is too high for the prospect.$q$, null, null, $q${"crm_drop_reasons": ["Property rent too high"]}$q$::jsonb, 400),
    ($q$concern_topic$q$, $q$brand_demand$q$, $q$Brand awareness / demand in my city$q$, $q$Prospect doubts that the brand is known or the product will sell in their town or city.$q$, null, null, $q${"crm_drop_reasons": []}$q$::jsonb, 410),
    ($q$concern_topic$q$, $q$competition$q$, $q$Competition / other brands$q$, $q$Prospect compares with, or has chosen, another brand or franchise.$q$, null, null, $q${"crm_drop_reasons": ["Invested somewhere else"]}$q$::jsonb, 420),
    ($q$concern_topic$q$, $q$foco_model$q$, $q$Wants company-operated (FOCO) model$q$, $q$Prospect wants the company to run the outlet and does not want to operate it, or asks for a company-owned model.$q$, null, null, $q${"crm_drop_reasons": ["Looking for FOCO"]}$q$::jsonb, 430),
    ($q$concern_topic$q$, $q$delivery_aggregators$q$, $q$Swiggy / Zomato availability and commission$q$, $q$Prospect asks about delivery-app listing, orders or commission.$q$, null, null, $q${"crm_drop_reasons": ["Swiggy Zomato not Available"]}$q$::jsonb, 440),
    ($q$concern_topic$q$, $q$operations_staff$q$, $q$Operations / staff / manpower$q$, $q$Prospect worries about hiring, retaining or managing staff and daily operations.$q$, null, null, $q${"crm_drop_reasons": []}$q$::jsonb, 450),
    ($q$concern_topic$q$, $q$support_supply$q$, $q$Support, training and supply chain$q$, $q$Prospect asks what help the company gives: training, raw material supply, marketing, support after opening.$q$, null, null, $q${"crm_drop_reasons": []}$q$::jsonb, 460),
    ($q$concern_topic$q$, $q$agreement_terms$q$, $q$Agreement terms / lock-in / exit$q$, $q$Prospect has concerns about the agreement period, lock-in, exclusivity, renewal or how to exit.$q$, null, null, $q${"crm_drop_reasons": []}$q$::jsonb, 470),
    ($q$concern_topic$q$, $q$trust_proof$q$, $q$Trust and proof (references, credibility)$q$, $q$Prospect wants proof: existing franchisee references, outlet visits, company credibility, or has heard negative things.$q$, null, null, $q${"crm_drop_reasons": []}$q$::jsonb, 480),
    ($q$concern_topic$q$, $q$family_approval$q$, $q$Family / partner has to agree$q$, $q$Prospect needs approval or a discussion with family, a partner or another decision maker.$q$, null, null, $q${"crm_drop_reasons": []}$q$::jsonb, 490),
    ($q$concern_topic$q$, $q$timing$q$, $q$Timing: not ready right now$q$, $q$Prospect says it is not the right time, or wants to wait for a better moment or a particular event.$q$, null, null, $q${"crm_drop_reasons": []}$q$::jsonb, 500),
    ($q$concern_topic$q$, $q$time_commitment$q$, $q$Cannot give time / wants passive ownership$q$, $q$Prospect has a job or other business and doubts they can give the time the outlet needs.$q$, null, null, $q${"crm_drop_reasons": []}$q$::jsonb, 510),
    ($q$crm_map$q$, null, $q$Fresh Lead$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "new"}$q$::jsonb, 520),
    ($q$crm_map$q$, null, $q$Received$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "new"}$q$::jsonb, 530),
    ($q$crm_map$q$, null, $q$Forwarded to BD$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "new"}$q$::jsonb, 540),
    ($q$crm_map$q$, null, $q$1st Contact Failed$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "not_reached"}$q$::jsonb, 550),
    ($q$crm_map$q$, null, $q$2nd Contact Failed$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "not_reached"}$q$::jsonb, 560),
    ($q$crm_map$q$, null, $q$3rd Contact Failed$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "not_reached"}$q$::jsonb, 570),
    ($q$crm_map$q$, null, $q$Contact initiated$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "not_reached"}$q$::jsonb, 580),
    ($q$crm_map$q$, null, $q$Contacted And Interested$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "contacted"}$q$::jsonb, 590),
    ($q$crm_map$q$, null, $q$Contact successful$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "contacted"}$q$::jsonb, 600),
    ($q$crm_map$q$, null, $q$Contact in Future$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "contacted"}$q$::jsonb, 610),
    ($q$crm_map$q$, null, $q$Looking for a Partner$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "contacted"}$q$::jsonb, 620),
    ($q$crm_map$q$, null, $q$Pre-Qualified$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "qualified"}$q$::jsonb, 630),
    ($q$crm_map$q$, null, $q$Qualified Leads$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "qualified"}$q$::jsonb, 640),
    ($q$crm_map$q$, null, $q$Initial Closer Meeting Set$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "meeting_set"}$q$::jsonb, 650),
    ($q$crm_map$q$, null, $q$Initial Closer Meeting Successful$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "meeting_successful"}$q$::jsonb, 660),
    ($q$crm_map$q$, null, $q$Initial Closer Meeting Failed$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "meeting_failed"}$q$::jsonb, 670),
    ($q$crm_map$q$, null, $q$Agreement on Projected P&L and Setup Cost$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 680),
    ($q$crm_map$q$, null, $q$Location Sent for Approval$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 690),
    ($q$crm_map$q$, null, $q$Location Approved$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 700),
    ($q$crm_map$q$, null, $q$Financial form send$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 710),
    ($q$crm_map$q$, null, $q$Financial form submitted$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 720),
    ($q$crm_map$q$, null, $q$Term Sheet to be Initiated$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 730),
    ($q$crm_map$q$, null, $q$Term Sheet Raised$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 740),
    ($q$crm_map$q$, null, $q$BGV Initiated$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 750),
    ($q$crm_map$q$, null, $q$BGV Approved$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 760),
    ($q$crm_map$q$, null, $q$Management Under Review$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 770),
    ($q$crm_map$q$, null, $q$Management Approved$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 780),
    ($q$crm_map$q$, null, $q$Tech Check Initiated$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 790),
    ($q$crm_map$q$, null, $q$Lease LOI signed$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "negotiation"}$q$::jsonb, 800),
    ($q$crm_map$q$, null, $q$Token Amount Received$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "token_received"}$q$::jsonb, 810),
    ($q$crm_map$q$, null, $q$Term Sheet Signed$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "token_received"}$q$::jsonb, 820),
    ($q$crm_map$q$, null, $q$Full Franchise Fee Collected$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "won"}$q$::jsonb, 830),
    ($q$crm_map$q$, null, $q$Franchise Agreement Signed$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "won"}$q$::jsonb, 840),
    ($q$crm_map$q$, null, $q$Lease Agreement Signed$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "won"}$q$::jsonb, 850),
    ($q$crm_map$q$, null, $q$Onboarding Initiated$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "won"}$q$::jsonb, 860),
    ($q$crm_map$q$, null, $q$Parked Lead$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "parked"}$q$::jsonb, 870),
    ($q$crm_map$q$, null, $q$Dead Lead$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "dead"}$q$::jsonb, 880),
    ($q$crm_map$q$, null, $q$Lost Lead$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "dead"}$q$::jsonb, 890),
    ($q$crm_map$q$, null, $q$Not Qualified$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "dead"}$q$::jsonb, 900),
    ($q$crm_map$q$, null, $q$Junk Lead$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "dead"}$q$::jsonb, 910),
    ($q$crm_map$q$, null, $q$Location Rejected$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "dead"}$q$::jsonb, 920),
    ($q$crm_map$q$, null, $q$BGV Rejected$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "dead"}$q$::jsonb, 930),
    ($q$crm_map$q$, null, $q$Management Rejected$q$, null, null, null, $q${"zoho_field": "Lead_Status", "bucket": "dead"}$q$::jsonb, 940),
    ($q$crm_map$q$, null, $q$Dead-Leads$q$, null, null, null, $q${"zoho_field": "Stage", "bucket": "dead"}$q$::jsonb, 950),
    ($q$crm_map$q$, null, $q$Dead Leads$q$, null, null, null, $q${"zoho_field": "Stage", "bucket": "dead"}$q$::jsonb, 960),
    ($q$crm_map$q$, null, $q$Parked Leads$q$, null, null, null, $q${"zoho_field": "Stage", "bucket": "parked"}$q$::jsonb, 970),
    ($q$crm_map$q$, null, $q$Parked-Leads$q$, null, null, null, $q${"zoho_field": "Stage", "bucket": "parked"}$q$::jsonb, 980),
    ($q$crm_map$q$, null, $q$Parked WhatsApp$q$, null, null, null, $q${"zoho_field": "Stage", "bucket": "parked"}$q$::jsonb, 990),
    ($q$crm_map$q$, null, $q$Unanswered Leads$q$, null, null, null, $q${"zoho_field": "Stage", "bucket": "not_reached"}$q$::jsonb, 1000),
    ($q$crm_map$q$, null, $q$Leads$q$, null, null, null, $q${"zoho_field": "Stage", "bucket": "new"}$q$::jsonb, 1010),
    ($q$crm_map$q$, null, $q$Closed Won$q$, null, null, null, $q${"zoho_field": "Stage", "bucket": "won"}$q$::jsonb, 1020)
      ) as v(kind, key, title, body, severity, weight, options, sort);
  end if;
end $$;
-- <<< STARTER TRAINING <<<

-- ------------------------------------------------------------------ FIRST-TIME SETUP (edit and run once)
-- insert into app_members (email, role) values ('you@burgersinghonline.com', 'admin')
--   on conflict (email) do update set role = 'admin';

-- ------------------------------------------------------------------ starter persona signals + email config
-- ---- starter "what makes a lead hot" signals (safe: only added if missing) -------------------
insert into training_items (kind, key, title, body, weight, options, sort, created_by, updated_by)
select * from (values
  ('persona_rule','funds_ready','Funds ready in hand','Prospect says the investment money is arranged and available now (own funds, loan approved, family backing confirmed).', 25, '{"direction":"hot"}'::jsonb, 100, 'starter set','starter set'),
  ('persona_rule','location_ready','Property or location ready','Prospect already has a shop, site or specific location in mind or available.', 20, '{"direction":"hot"}'::jsonb, 110, 'starter set','starter set'),
  ('persona_rule','clear_timeline','Wants to start soon','Prospect gives a near-term timeline to open (within ~3 months) and sounds decisive.', 15, '{"direction":"hot"}'::jsonb, 120, 'starter set','starter set'),
  ('persona_rule','asked_next_steps','Asks about agreement / token / next steps','Prospect themselves asks about the agreement, token amount, documentation or how to proceed.', 20, '{"direction":"hot"}'::jsonb, 130, 'starter set','starter set'),
  ('persona_rule','budget_below','Budget clearly below requirement','Prospect''s available budget is well under what the model needs, with no plan to bridge it.', 20, '{"direction":"cold"}'::jsonb, 140, 'starter set','starter set'),
  ('persona_rule','wants_foco','Only wants company-run (FOCO)','Prospect only wants a company-operated outlet and will not run it themselves.', 15, '{"direction":"cold"}'::jsonb, 150, 'starter set','starter set'),
  ('persona_rule','just_enquiring','Only casually enquiring','Prospect is comparing many options or just gathering information with no intent to commit.', 15, '{"direction":"cold"}'::jsonb, 160, 'starter set','starter set')
) as v(kind,key,title,body,weight,options,sort,created_by,updated_by)
where not exists (select 1 from training_items t where t.kind = 'persona_rule' and t.key = v.key);

-- ---- default operational config (only inserted if missing) -----------------------------------
insert into app_config (key, value) values
  ('followups', '{"default_days": 2, "active_buckets": ["new","not_reached","contacted","qualified","meeting_set","meeting_successful","meeting_failed","negotiation"]}'::jsonb),
  ('email',     '{"enabled": false, "test_mode": true, "test_to": "", "managers": [], "send_hour_ist": 8, "sender_name": "Burger Singh Franchise", "reply_to": ""}'::jsonb)
on conflict (key) do nothing;
