-- Change 3 資料層：事件相關性規則表（兩層：exact 標題優先 > Day A-F 預設 noise > keyword 包含 > context）
-- ＋ events.day_cycle 由 cycle_days 自動推導與一次性回填
--
-- 設計重點：
-- 1. events 對前端（authenticated）繼續保持只讀（唔改既有 grant）。
--    前端只寫 public.event_relevance_rules，由 SECURITY DEFINER trigger 自動重算 events.relevance。
-- 2. BEFORE INSERT OR UPDATE trigger 喺 events 每次寫入（包括 n8n sync 硬寫 relevance='context'）
--    時自動填入 day_cycle 同計算後嘅 relevance，所以唔需要改動 45-node n8n workflow。
-- 3. 標題正規化（normalize_event_title）去除所有空白並轉小寫，令「放學ICU」與「放學 ICU」命中同一條規則。

create or replace function public.normalize_event_title(p_title text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(
    lower(coalesce(p_title, '')),
    E'[[:space:]\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\u2028\u2029\u202f\u205f\u2060\u3000\ufeff\u180e]+',
    '',
    'g'
  )
$$;

revoke execute on function public.normalize_event_title(text) from public, anon;
grant execute on function public.normalize_event_title(text) to authenticated;

create table public.event_relevance_rules (
  id          uuid primary key default gen_random_uuid(),
  match_type  text not null,
  pattern     text not null,
  pattern_key text generated always as (public.normalize_event_title(pattern)) stored,
  relevance   text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint event_relevance_rules_match_type_check check (match_type in ('exact', 'keyword')),
  constraint event_relevance_rules_relevance_check  check (relevance in ('linked', 'context', 'noise')),
  constraint event_relevance_rules_pattern_check check (
    char_length(btrim(pattern, E'\u0020\u0009\u000a\u000b\u000c\u000d\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\u2028\u2029\u202f\u205f\u2060\u3000\ufeff\u180e')) between 1 and 200
    and pattern = btrim(pattern, E'\u0020\u0009\u000a\u000b\u000c\u000d\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u200b\u2028\u2029\u202f\u205f\u2060\u3000\ufeff\u180e')
  ),
  constraint event_relevance_rules_unique_key unique (match_type, pattern_key)
);

create index event_relevance_rules_type_key_idx
  on public.event_relevance_rules (match_type, pattern_key);

create function public.touch_event_relevance_rules_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke execute on function public.touch_event_relevance_rules_updated_at() from public, anon, authenticated;

create trigger event_relevance_rules_touch_updated_at
  before update on public.event_relevance_rules
  for each row
  execute function public.touch_event_relevance_rules_updated_at();

-- 兩層相關性計算：
-- ① exact 規則（最高優先，可覆寫一切）
-- ② Day A-F 校曆循環日標記（預設 noise）
-- ③ keyword 規則（strpos 子串匹配，安全無萬用字元；多條命中時 linked > noise > context）
-- ④ 預設 context
create function public.compute_event_relevance(p_title text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_norm text;
  v_rel  text;
begin
  v_norm := public.normalize_event_title(p_title);
  if v_norm = '' then
    return 'context';
  end if;

  select r.relevance into v_rel
  from public.event_relevance_rules r
  where r.match_type = 'exact'
    and r.pattern_key = v_norm
  limit 1;
  if v_rel is not null then
    return v_rel;
  end if;

  if btrim(coalesce(p_title, '')) ~ '^Day[[:space:]]*[A-FＡ-Ｆ]' then
    return 'noise';
  end if;

  select r.relevance into v_rel
  from public.event_relevance_rules r
  where r.match_type = 'keyword'
    and r.pattern_key <> ''
    and strpos(v_norm, r.pattern_key) > 0
  order by case r.relevance
    when 'linked' then 0
    when 'noise' then 1
    else 2
  end,
  char_length(r.pattern_key) desc
  limit 1;
  if v_rel is not null then
    return v_rel;
  end if;

  return 'context';
end;
$$;

revoke execute on function public.compute_event_relevance(text) from public, anon, authenticated;

-- events 寫入前自動填入 day_cycle（HKT 日期查 cycle_days）與 relevance
create function public.events_enrich_before_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hk_date date;
begin
  v_hk_date := (new.start_time at time zone 'Asia/Hong_Kong')::date;
  select c.day_label into new.day_cycle
  from public.cycle_days c
  where c.date = v_hk_date;

  new.relevance := public.compute_event_relevance(new.title);
  return new;
end;
$$;

revoke execute on function public.events_enrich_before_write() from public, anon, authenticated;

create trigger events_enrich_trigger
  before insert or update on public.events
  for each row
  execute function public.events_enrich_before_write();

-- cycle_days 變更時同步更新當日 events.day_cycle（只寫有變化嘅行）
create function public.cycle_days_sync_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if TG_OP = 'DELETE' then
    update public.events
    set day_cycle = null
    where (start_time at time zone 'Asia/Hong_Kong')::date = old.date
      and day_cycle is not null;
    return old;
  end if;

  update public.events
  set day_cycle = new.day_label
  where (start_time at time zone 'Asia/Hong_Kong')::date = new.date
    and day_cycle is distinct from new.day_label;

  if TG_OP = 'UPDATE' and old.date is distinct from new.date then
    update public.events
    set day_cycle = (select c.day_label from public.cycle_days c where c.date = old.date)
    where (start_time at time zone 'Asia/Hong_Kong')::date = old.date;
  end if;

  return new;
end;
$$;

revoke execute on function public.cycle_days_sync_events() from public, anon, authenticated;

create trigger cycle_days_sync_events_trigger
  after insert or update or delete on public.cycle_days
  for each row
  execute function public.cycle_days_sync_events();

-- event_relevance_rules 變更時重算有變化嘅 events.relevance（statement-level，只觸發有變嘅行）
create function public.event_relevance_rules_sync_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.events e
  set relevance = public.compute_event_relevance(e.title)
  where e.relevance is distinct from public.compute_event_relevance(e.title);
  return null;
end;
$$;

revoke execute on function public.event_relevance_rules_sync_events() from public, anon, authenticated;

create trigger event_relevance_rules_sync_events_trigger
  after insert or update or delete on public.event_relevance_rules
  for each statement
  execute function public.event_relevance_rules_sync_events();

-- RLS + 精確權限（anon 零權限，owner 經 is_owner() 讀寫）
alter table public.event_relevance_rules enable row level security;

create policy "owner can read event_relevance_rules"
  on public.event_relevance_rules for select to authenticated using (public.is_owner());
create policy "owner can insert event_relevance_rules"
  on public.event_relevance_rules for insert to authenticated with check (public.is_owner());
create policy "owner can update event_relevance_rules"
  on public.event_relevance_rules for update to authenticated
  using (public.is_owner()) with check (public.is_owner());
create policy "owner can delete event_relevance_rules"
  on public.event_relevance_rules for delete to authenticated using (public.is_owner());

revoke all on table public.event_relevance_rules from anon, authenticated;
grant select, delete on table public.event_relevance_rules to authenticated;
grant insert (match_type, pattern, relevance) on table public.event_relevance_rules to authenticated;
grant update (pattern, relevance) on table public.event_relevance_rules to authenticated;

-- 加入 supabase_realtime（冪等）
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'publication supabase_realtime absent - skipping realtime setup';
  else
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'event_relevance_rules'
    ) then
      alter publication supabase_realtime add table public.event_relevance_rules;
    end if;
  end if;
end;
$$;

-- 預設種子：匯入既有 briefing/relevance.ts 的 13 個關鍵字（全部 linked）
insert into public.event_relevance_rules (match_type, pattern, relevance)
values
  ('keyword', '民', 'linked'),
  ('keyword', 'Dickson', 'linked'),
  ('keyword', '林民平', 'linked'),
  ('keyword', 'Lam Man Ping', 'linked'),
  ('keyword', '課程主任', 'linked'),
  ('keyword', 'PSMCD', 'linked'),
  ('keyword', '學教', 'linked'),
  ('keyword', '常識', 'linked'),
  ('keyword', '人文', 'linked'),
  ('keyword', '科學', 'linked'),
  ('keyword', '國安', 'linked'),
  ('keyword', '國家安全', 'linked'),
  ('keyword', '觀課', 'linked')
on conflict (match_type, pattern_key) do nothing;

-- 一次性回填既有所有 events 的 day_cycle 與 relevance
update public.events e
set
  day_cycle = (
    select c.day_label
    from public.cycle_days c
    where c.date = (e.start_time at time zone 'Asia/Hong_Kong')::date
  ),
  relevance = public.compute_event_relevance(e.title);
