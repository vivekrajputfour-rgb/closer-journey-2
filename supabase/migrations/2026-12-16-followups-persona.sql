-- =====================================================================================
-- 16 Dec 2026 — Follow-ups, Lead Persona (temperature + lookalike), Zoho notes, daily email settings.
-- Safe to run more than once. Paste the whole block into Supabase → SQL Editor → Run.
-- =====================================================================================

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
