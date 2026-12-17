-- 最後更新：2026-12-18 00:10（台北）
-- 誰幫忙的：OpenBot／Claude
-- 修改摘要：兩格以上的題目（Q1、Q4、Q5、Q12、Q13）都改成答對最多格的人贏，同格數比速度
--
-- ═══════════════════════════════════════════════════════════
-- 看我私訊現場投票 — 資料庫建置（可公開，不含任何秘密）
--
-- 題目、正解、控台密碼在另一份 supabase-seed.private.sql（不上傳 GitHub）。
-- 所有資料表與函式都以 dmv_ 開頭，不會碰到同一個資料庫裡的其他企劃。
-- 重跑安全：資料表用 if not exists、函式用 create or replace，不會清掉資料。
-- ═══════════════════════════════════════════════════════════

-- ── 場次（公開：只有階段與題號，手機訂閱這張表）──────────────
create table if not exists dmv_sessions (
  id         uuid primary key default gen_random_uuid(),
  join_code  text unique not null,
  phase      text not null default 'lobby'
             check (phase in ('lobby','open','reveal','final')),
  qindex     int  not null default 0,
  rev        int  not null default 0,               -- 每次換階段 +1
  opened     jsonb not null default '{}'::jsonb,    -- 題號 → 開放作答的時間
  updated_at timestamptz not null default now()
);

-- ── 人數（公開：只有大螢幕訂閱，避免每一票都廣播給全場手機）──
create table if not exists dmv_counters (
  session_id     uuid primary key references dmv_sessions(id) on delete cascade,
  player_count   int not null default 0,
  answered_count int not null default 0
);

-- ── 控台密碼（不公開）────────────────────────────────────────
create table if not exists dmv_private (
  session_id  uuid primary key references dmv_sessions(id) on delete cascade,
  host_secret text not null
);

-- ── 題目（不公開：含正解，只能透過函式讀）────────────────────
-- parts   ：[{label, kind:'choice'|'multi'|'number', options:[..], pick, prefix, suffix}]
-- answers ：與 parts 一一對應。choice → 選項編號；multi → [選項編號…]；number → 數字
create table if not exists dmv_questions (
  session_id uuid not null references dmv_sessions(id) on delete cascade,
  idx        int  not null,
  title      text not null,
  parts      jsonb not null,
  answers    jsonb not null,
  slide_q    text,                                   -- 題目頁圖檔
  slide_a    text,                                   -- 答案頁圖檔
  primary key (session_id, idx)
);

-- ── 觀眾（不公開，名單只給控台與公布答案時用）────────────────
create table if not exists dmv_players (
  id         uuid primary key default gen_random_uuid(),
  session_id uuid not null references dmv_sessions(id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now()
);
create index if not exists dmv_players_session on dmv_players (session_id);

-- ── 作答（不公開；一人一題一筆）──────────────────────────────
create table if not exists dmv_answers (
  session_id   uuid not null references dmv_sessions(id) on delete cascade,
  qindex       int  not null,
  player_id    uuid not null references dmv_players(id) on delete cascade,
  picks        jsonb not null,
  elapsed_ms   int  not null,                        -- 從開放作答到送出，以伺服器時間計
  is_correct   boolean not null,                     -- 每一格都完全正確
  err          numeric,                              -- 數字題：與正解的差距總和；其他題為 null
  hits         int,                                  -- 兩格以上的題目：答對幾格；其他題為 null
  submitted_at timestamptz not null default now(),
  primary key (session_id, qindex, player_id)
);

alter table dmv_answers add column if not exists hits int;   -- 舊資料庫補欄位

-- ── 權限：只有場次與人數可以直接讀，其餘一律走函式 ───────────
alter table dmv_sessions  enable row level security;
alter table dmv_counters  enable row level security;
alter table dmv_private   enable row level security;
alter table dmv_questions enable row level security;
alter table dmv_players   enable row level security;
alter table dmv_answers   enable row level security;

drop policy if exists "dmv read sessions" on dmv_sessions;
create policy "dmv read sessions" on dmv_sessions for select to anon, authenticated using (true);
drop policy if exists "dmv read counters" on dmv_counters;
create policy "dmv read counters" on dmv_counters for select to anon, authenticated using (true);

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'dmv_sessions') then
      alter publication supabase_realtime add table dmv_sessions;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'dmv_counters') then
      alter publication supabase_realtime add table dmv_counters;
    end if;
  end if;
end $$;

-- ═══════════════ 內部工具（不開放外部呼叫）═══════════════

-- 檢查作答格式；不合法就丟出中文錯誤
create or replace function dmv_check_picks(p_parts jsonb, p_picks jsonb)
returns void language plpgsql immutable as $$
declare
  i int; part jsonb; pick jsonb; n int; v int; seen int[];
begin
  if jsonb_typeof(p_picks) <> 'array' or jsonb_array_length(p_picks) <> jsonb_array_length(p_parts) then
    raise exception '作答格式不正確';
  end if;
  for i in 0 .. jsonb_array_length(p_parts) - 1 loop
    part := p_parts -> i; pick := p_picks -> i;
    if part->>'kind' = 'choice' then
      if jsonb_typeof(pick) <> 'number' or (pick::text) !~ '^[0-9]+$' then raise exception '每一題都要選'; end if;
      if (pick::text)::int >= jsonb_array_length(part->'options') then raise exception '選項不存在'; end if;
    elsif part->>'kind' = 'multi' then
      if jsonb_typeof(pick) <> 'array' then raise exception '作答格式不正確'; end if;
      n := jsonb_array_length(pick);
      if (part ? 'pick') and n <> (part->>'pick')::int then
        raise exception '請剛好選 % 個', (part->>'pick')::int;
      end if;
      if n < 1 then raise exception '至少要選一個'; end if;
      seen := '{}';
      for v in select (x::text)::int from jsonb_array_elements(pick) x where (x::text) ~ '^[0-9]+$' loop
        if v >= jsonb_array_length(part->'options') or v = any(seen) then raise exception '選項不正確'; end if;
        seen := seen || v;
      end loop;
      if coalesce(array_length(seen, 1), 0) <> n then raise exception '選項不正確'; end if;
    elsif part->>'kind' = 'number' then
      if jsonb_typeof(pick) <> 'number' then raise exception '請填數字'; end if;
      if (pick::text)::numeric < 0 or (pick::text)::numeric > 99999999 then raise exception '數字超出範圍'; end if;
    else
      raise exception '題目設定有誤';
    end if;
  end loop;
end $$;

-- 判分：ok＝每格都完全正確；err＝數字格的差距總和（沒有數字格為 null）
create or replace function dmv_grade(p_parts jsonb, p_answers jsonb, p_picks jsonb,
                                     out ok boolean, out err numeric)
language plpgsql immutable as $$
declare
  i int; part jsonb; pick jsonb; ans jsonb; d numeric;
begin
  ok := true; err := null;
  for i in 0 .. jsonb_array_length(p_parts) - 1 loop
    part := p_parts -> i; pick := p_picks -> i; ans := p_answers -> i;
    if part->>'kind' = 'choice' then
      if (pick::text)::int <> (ans::text)::int then ok := false; end if;
    elsif part->>'kind' = 'multi' then
      if (select coalesce(array_agg((x::text)::int order by (x::text)::int), '{}') from jsonb_array_elements(pick) x)
         <> (select coalesce(array_agg((x::text)::int order by (x::text)::int), '{}') from jsonb_array_elements(ans) x)
      then ok := false; end if;
    else
      d := abs((pick::text)::numeric - (ans::text)::numeric);
      err := coalesce(err, 0) + d;
      if d <> 0 then ok := false; end if;
    end if;
  end loop;
end $$;

-- 一題總共有幾格（多選題每個正解算一格）
create or replace function dmv_total(p_parts jsonb, p_answers jsonb)
returns int language sql immutable as $$
  select coalesce(sum(case when p->>'kind' = 'multi' then jsonb_array_length(p_answers -> (o - 1)::int) else 1 end), 0)::int
  from jsonb_array_elements(p_parts) with ordinality as x(p, o)
$$;

-- 答對幾格：只用在兩格以上、沒有數字格的題目（Q1、Q4、Q5、Q12、Q13），其他題回傳 null
create or replace function dmv_hits(p_parts jsonb, p_answers jsonb, p_picks jsonb)
returns int language plpgsql immutable as $$
declare i int; part jsonb; n int := 0;
begin
  if dmv_total(p_parts, p_answers) < 2
     or exists (select 1 from jsonb_array_elements(p_parts) p where p->>'kind' = 'number') then
    return null;
  end if;
  for i in 0 .. jsonb_array_length(p_parts) - 1 loop
    part := p_parts -> i;
    if part->>'kind' = 'choice' then
      if (p_picks -> i)::text = (p_answers -> i)::text then n := n + 1; end if;
    else
      n := n + (select count(*) from jsonb_array_elements(p_picks -> i) x
                where x in (select y from jsonb_array_elements(p_answers -> i) y))::int;
    end if;
  end loop;
  return n;
end $$;

-- 每筆作答算不算「答對」：一般題＝全對；數字題＝全場最接近（同差距都算）；
-- 兩格以上的題目＝答對最多格的人（至少一格，同格數都算，名次再比速度）
create or replace function dmv_scored(p_sid uuid)
returns table (qindex int, player_id uuid, elapsed_ms int, win boolean, err numeric, picks jsonb)
language sql stable security definer set search_path = public as $$
  select a.qindex, a.player_id, a.elapsed_ms,
         case when a.err is not null then a.err = min(a.err) over (partition by a.qindex)
              when a.hits is not null then a.hits > 0 and a.hits = max(a.hits) over (partition by a.qindex)
              else a.is_correct end,
         a.err, a.picks
  from dmv_answers a where a.session_id = p_sid
$$;

-- 累計排行（算到第 p_upto 題為止）：前三名，加上指定觀眾自己的名次
create or replace function dmv_board(p_sid uuid, p_upto int, p_player uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with r as (
    select p.id, p.name,
           count(*) filter (where sc.win) as correct,
           row_number() over (order by count(*) filter (where sc.win) desc,
                                       coalesce(sum(sc.elapsed_ms) filter (where sc.win), 0) asc,
                                       p.created_at asc) as rk
    from dmv_players p
    left join dmv_scored(p_sid) sc on sc.player_id = p.id and sc.qindex <= p_upto
    where p.session_id = p_sid
    group by p.id, p.name, p.created_at)
  select jsonb_build_object(
    'players', (select count(*) from r),
    'top', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'correct', correct) order by rk)
                     from r where rk <= 3), '[]'::jsonb),
    'rank', (select rk from r where id = p_player),
    'correct', (select correct from r where id = p_player))
$$;

create or replace function dmv_sid(p_code text)
returns uuid language sql stable security definer set search_path = public as $$
  select id from dmv_sessions where join_code = p_code
$$;

-- 換階段（內部用）：記下每題第一次開放的時間，並把「本題已作答」歸位
create or replace function dmv_set_phase(p_sid uuid, p_phase text, p_qindex int)
returns void language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  select count(*) into v_n from dmv_questions where session_id = p_sid;
  if p_phase not in ('lobby','open','reveal','final') then raise exception '階段不正確'; end if;
  if p_phase in ('open','reveal') and (p_qindex < 0 or p_qindex >= v_n) then raise exception '沒有這一題'; end if;
  update dmv_sessions set
    phase = p_phase, qindex = p_qindex, rev = rev + 1, updated_at = now(),
    opened = case when p_phase = 'open' and not (opened ? p_qindex::text)
                  then opened || jsonb_build_object(p_qindex::text, now()) else opened end
  where id = p_sid;
  update dmv_counters set answered_count =
    (select count(*) from dmv_answers where session_id = p_sid and qindex = p_qindex)
  where session_id = p_sid;
end $$;

create or replace function dmv_host_check(p_code text, p_secret text)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  select s.id into v_id from dmv_sessions s join dmv_private p on p.session_id = s.id
  where s.join_code = p_code and p.host_secret = p_secret;
  if v_id is null then raise exception '控台密碼不正確'; end if;
  return v_id;
end $$;

-- ═══════════════ 觀眾端 ═══════════════

-- 手機一次拿齊目前該顯示的東西。正解只有在公布答案之後才會出現。
create or replace function dmv_state(p_code text, p_player uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  s dmv_sessions%rowtype; q dmv_questions%rowtype; r jsonb; v_me jsonb; a dmv_answers%rowtype;
begin
  select * into s from dmv_sessions where join_code = p_code;
  if not found then raise exception '找不到這個場次'; end if;

  r := jsonb_build_object(
    'session_id', s.id, 'phase', s.phase, 'qindex', s.qindex, 'rev', s.rev,
    'question_count', (select count(*) from dmv_questions where session_id = s.id),
    'player_count', (select player_count from dmv_counters where session_id = s.id),
    'answered_count', (select answered_count from dmv_counters where session_id = s.id));

  if p_player is not null then
    select jsonb_build_object('id', id, 'name', name) into v_me
    from dmv_players where id = p_player and session_id = s.id;
  end if;
  r := r || jsonb_build_object('me', v_me);

  if s.phase in ('open','reveal') then
    select * into q from dmv_questions where session_id = s.id and idx = s.qindex;
    r := r || jsonb_build_object('question',
      jsonb_build_object('idx', q.idx, 'title', q.title, 'parts', q.parts));
    if v_me is not null then
      select * into a from dmv_answers where session_id = s.id and qindex = s.qindex and player_id = p_player;
      if found then
        r := r || jsonb_build_object('my', jsonb_build_object('picks', a.picks, 'elapsed_ms', a.elapsed_ms));
      end if;
    end if;
    if s.phase = 'reveal' then
      r := r || jsonb_build_object('reveal', jsonb_build_object(
        'answers', q.answers,
        'win', (select sc.win from dmv_scored(s.id) sc where sc.qindex = s.qindex and sc.player_id = p_player),
        'err', (select sc.err from dmv_scored(s.id) sc where sc.qindex = s.qindex and sc.player_id = p_player),
        'rank', (select x.rk from (
                   select sc.player_id, row_number() over (order by sc.elapsed_ms) as rk
                   from dmv_scored(s.id) sc where sc.qindex = s.qindex and sc.win) x
                 where x.player_id = p_player),
        'win_count', (select count(*) from dmv_scored(s.id) sc where sc.qindex = s.qindex and sc.win),
        'total', dmv_total(q.parts, q.answers),
        'hits', (select x.hits from dmv_answers x where x.session_id = s.id and x.qindex = s.qindex and x.player_id = p_player),
        'best', (select max(x.hits) from dmv_answers x where x.session_id = s.id and x.qindex = s.qindex)));
      r := r || jsonb_build_object('board', dmv_board(s.id, s.qindex, p_player));
    end if;
  end if;

  if s.phase = 'final' and v_me is not null then
    r := r || jsonb_build_object('final', (
      select jsonb_build_object('rank', x.rk, 'correct', x.correct, 'players', x.total)
      from (
        select p.id,
               count(*) filter (where sc.win) as correct,
               row_number() over (order by count(*) filter (where sc.win) desc,
                                           coalesce(sum(sc.elapsed_ms) filter (where sc.win), 0) asc,
                                           p.created_at asc) as rk,
               count(*) over () as total
        from dmv_players p left join dmv_scored(s.id) sc on sc.player_id = p.id
        where p.session_id = s.id group by p.id, p.created_at) x
      where x.id = p_player));
  end if;
  return r;
end $$;

create or replace function dmv_clean_name(p_name text)
returns text language plpgsql immutable as $$
declare v text;
begin
  v := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  if char_length(v) < 1 or char_length(v) > 10 then raise exception '名字請填 1～10 個字'; end if;
  return v;
end $$;

create or replace function dmv_join(p_code text, p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_sid uuid; v_pid uuid; v_name text;
begin
  v_name := dmv_clean_name(p_name);
  v_sid := dmv_sid(p_code);
  if v_sid is null then raise exception '找不到這個場次'; end if;
  if (select count(*) from dmv_players where session_id = v_sid) >= 600 then
    raise exception '人數已滿';
  end if;
  insert into dmv_players (session_id, name) values (v_sid, v_name) returning id into v_pid;
  update dmv_counters set player_count = player_count + 1 where session_id = v_sid;
  return jsonb_build_object('id', v_pid, 'name', v_name);
end $$;

create or replace function dmv_rename(p_player uuid, p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  v_name := dmv_clean_name(p_name);
  update dmv_players set name = v_name where id = p_player;
  if not found then raise exception '找不到你的進場紀錄，請重新整理'; end if;
  return jsonb_build_object('id', p_player, 'name', v_name);
end $$;

-- 送出作答：不回傳對錯，公布答案時才知道
create or replace function dmv_submit(p_player uuid, p_qindex int, p_picks jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s dmv_sessions%rowtype; q dmv_questions%rowtype; v_sid uuid;
  v_ok boolean; v_err numeric; v_ms int; v_rows int;
begin
  select session_id into v_sid from dmv_players where id = p_player;
  if v_sid is null then raise exception '找不到你的進場紀錄，請重新整理'; end if;
  select * into s from dmv_sessions where id = v_sid;
  if s.phase <> 'open' or s.qindex <> p_qindex then raise exception '這一題已經截止'; end if;
  select * into q from dmv_questions where session_id = v_sid and idx = p_qindex;
  perform dmv_check_picks(q.parts, p_picks);
  select g.ok, g.err into v_ok, v_err from dmv_grade(q.parts, q.answers, p_picks) g;
  v_ms := greatest(0, (extract(epoch from (now() - (s.opened ->> p_qindex::text)::timestamptz)) * 1000)::int);

  insert into dmv_answers (session_id, qindex, player_id, picks, elapsed_ms, is_correct, err, hits)
  values (v_sid, p_qindex, p_player, p_picks, v_ms, v_ok, v_err, dmv_hits(q.parts, q.answers, p_picks))
  on conflict do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then raise exception '你已經送出答案了'; end if;

  update dmv_counters set answered_count = answered_count + 1 where session_id = v_sid;
  return jsonb_build_object('picks', p_picks, 'elapsed_ms', v_ms);
end $$;

-- ═══════════════ 大螢幕 ═══════════════

-- 公布答案用：正解、答對名單（依速度）、數字題的最接近排行。公布前呼叫一律拿不到。
create or replace function dmv_result(p_code text, p_qindex int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s dmv_sessions%rowtype; q dmv_questions%rowtype;
begin
  select * into s from dmv_sessions where join_code = p_code;
  if not found then raise exception '找不到這個場次'; end if;
  if not (s.phase = 'final' or (s.phase = 'reveal' and p_qindex = s.qindex)
          or (s.phase in ('open','reveal') and p_qindex < s.qindex)) then
    raise exception '這一題還沒公布';
  end if;
  select * into q from dmv_questions where session_id = s.id and idx = p_qindex;
  if not found then raise exception '沒有這一題'; end if;
  return jsonb_build_object(
    'qindex', p_qindex, 'title', q.title, 'parts', q.parts, 'answers', q.answers,
    'answered', (select count(*) from dmv_answers where session_id = s.id and qindex = p_qindex),
    'win_count', (select count(*) from dmv_scored(s.id) sc where sc.qindex = p_qindex and sc.win),
    'total', dmv_total(q.parts, q.answers),
    'best', (select max(hits) from dmv_answers where session_id = s.id and qindex = p_qindex),
    'winners', coalesce((
      select jsonb_agg(jsonb_build_object('name', x.name, 'ms', x.elapsed_ms) order by x.elapsed_ms)
      from (select p.name, sc.elapsed_ms from dmv_scored(s.id) sc join dmv_players p on p.id = sc.player_id
            where sc.qindex = p_qindex and sc.win order by sc.elapsed_ms limit 80) x), '[]'::jsonb),
    'closest', coalesce((
      select jsonb_agg(jsonb_build_object('name', x.name, 'ms', x.elapsed_ms, 'err', x.err, 'picks', x.picks)
                       order by x.err, x.elapsed_ms)
      from (select p.name, sc.elapsed_ms, sc.err, sc.picks from dmv_scored(s.id) sc join dmv_players p on p.id = sc.player_id
            where sc.qindex = p_qindex and sc.err is not null order by sc.err, sc.elapsed_ms limit 8) x), '[]'::jsonb));
end $$;

-- 總排行：答對題數多的在前；同題數比「答對那幾題」的總秒數
create or replace function dmv_final(p_code text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s dmv_sessions%rowtype;
begin
  select * into s from dmv_sessions where join_code = p_code;
  if not found then raise exception '找不到這個場次'; end if;
  if s.phase <> 'final' then raise exception '還沒到總排行'; end if;
  return jsonb_build_object(
    'players', (select count(*) from dmv_players where session_id = s.id),
    'question_count', (select count(*) from dmv_questions where session_id = s.id),
    'top', coalesce((
      select jsonb_agg(jsonb_build_object('name', x.name, 'correct', x.correct, 'ms', x.ms) order by x.rk)
      from (
        select p.name,
               count(*) filter (where sc.win) as correct,
               coalesce(sum(sc.elapsed_ms) filter (where sc.win), 0) as ms,
               row_number() over (order by count(*) filter (where sc.win) desc,
                                           coalesce(sum(sc.elapsed_ms) filter (where sc.win), 0) asc,
                                           p.created_at asc) as rk
        from dmv_players p left join dmv_scored(s.id) sc on sc.player_id = p.id
        where p.session_id = s.id group by p.id, p.name, p.created_at) x
      where x.rk <= 20), '[]'::jsonb));
end $$;

-- ═══════════════ 控台（都要控台密碼）═══════════════

-- 下一步。呼叫端要說「我以為現在在哪」，對不上就不動，避免連按或兩台電腦同時按而跳題。
create or replace function dmv_host_advance(p_code text, p_secret text, p_from_phase text, p_from_qindex int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; s dmv_sessions%rowtype; v_n int;
begin
  v_id := dmv_host_check(p_code, p_secret);
  select * into s from dmv_sessions where id = v_id for update;
  if s.phase <> p_from_phase or s.qindex <> p_from_qindex then return dmv_state(p_code); end if;
  select count(*) into v_n from dmv_questions where session_id = v_id;
  if v_n = 0 then raise exception '還沒有題目'; end if;
  if s.phase = 'lobby' then perform dmv_set_phase(v_id, 'open', 0);
  elsif s.phase = 'open' then perform dmv_set_phase(v_id, 'reveal', s.qindex);
  elsif s.phase = 'reveal' then
    if s.qindex + 1 < v_n then perform dmv_set_phase(v_id, 'open', s.qindex + 1);
    else perform dmv_set_phase(v_id, 'final', s.qindex); end if;
  end if;
  return dmv_state(p_code);
end $$;

-- 上一步：只退階段，不刪任何作答
create or replace function dmv_host_back(p_code text, p_secret text, p_from_phase text, p_from_qindex int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; s dmv_sessions%rowtype;
begin
  v_id := dmv_host_check(p_code, p_secret);
  select * into s from dmv_sessions where id = v_id for update;
  if s.phase <> p_from_phase or s.qindex <> p_from_qindex then return dmv_state(p_code); end if;
  if s.phase = 'final' then perform dmv_set_phase(v_id, 'reveal', s.qindex);
  elsif s.phase = 'reveal' then perform dmv_set_phase(v_id, 'open', s.qindex);
  elsif s.phase = 'open' then
    if s.qindex > 0 then perform dmv_set_phase(v_id, 'reveal', s.qindex - 1);
    else perform dmv_set_phase(v_id, 'lobby', 0); end if;
  end if;
  return dmv_state(p_code);
end $$;

-- 直接跳到某一題的某個階段
create or replace function dmv_host_goto(p_code text, p_secret text, p_phase text, p_qindex int)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  v_id := dmv_host_check(p_code, p_secret);
  perform 1 from dmv_sessions where id = v_id for update;
  perform dmv_set_phase(v_id, p_phase, case when p_phase = 'lobby' then 0 else p_qindex end);
  return dmv_state(p_code);
end $$;

-- 重置：清掉作答，回到進場畫面。p_keep_players = true 時保留已進場的觀眾。
create or replace function dmv_host_reset(p_code text, p_secret text, p_keep_players boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  v_id := dmv_host_check(p_code, p_secret);
  delete from dmv_answers where session_id = v_id;
  if not p_keep_players then delete from dmv_players where session_id = v_id; end if;
  update dmv_sessions set phase = 'lobby', qindex = 0, rev = rev + 1, opened = '{}'::jsonb, updated_at = now()
  where id = v_id;
  update dmv_counters set answered_count = 0,
    player_count = (select count(*) from dmv_players where session_id = v_id)
  where session_id = v_id;
  return dmv_state(p_code);
end $$;

-- 全部題目（含正解與圖檔），給大螢幕預先載入與題目編輯用
create or replace function dmv_host_questions(p_code text, p_secret text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  v_id := dmv_host_check(p_code, p_secret);
  return coalesce((
    select jsonb_agg(jsonb_build_object('idx', idx, 'title', title, 'parts', parts, 'answers', answers,
                                        'slide_q', slide_q, 'slide_a', slide_a) order by idx)
    from dmv_questions where session_id = v_id), '[]'::jsonb);
end $$;

-- 改單一題的文字、選項、正解（已有人作答的題目不能改選項，避免舊答案對不上）
create or replace function dmv_host_save_question(p_code text, p_secret text, p_idx int,
                                                  p_title text, p_parts jsonb, p_answers jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; q dmv_questions%rowtype;
begin
  v_id := dmv_host_check(p_code, p_secret);
  select * into q from dmv_questions where session_id = v_id and idx = p_idx;
  if not found then raise exception '沒有這一題'; end if;
  if char_length(btrim(coalesce(p_title, ''))) = 0 then raise exception '題目不能空白'; end if;
  if jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) < 1 then raise exception '題目至少要有一格'; end if;
  perform dmv_check_picks(p_parts, p_answers);           -- 正解本身也要是合法作答
  if exists (select 1 from dmv_answers where session_id = v_id and qindex = p_idx)
     and (p_parts is distinct from q.parts or p_answers is distinct from q.answers) then
    raise exception '這一題已經有人作答，請先重置再改選項或答案';
  end if;
  update dmv_questions set title = btrim(p_title), parts = p_parts, answers = p_answers
  where session_id = v_id and idx = p_idx;
  update dmv_sessions set rev = rev + 1, updated_at = now() where id = v_id;
  return dmv_host_questions(p_code, p_secret);
end $$;

-- 整批換題目（含圖檔對照）。已有人作答時不能換，要先重置。
create or replace function dmv_host_import_questions(p_code text, p_secret text, p_questions jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare v_id uuid; q jsonb; i int := 0;
begin
  v_id := dmv_host_check(p_code, p_secret);
  if jsonb_typeof(p_questions) <> 'array' or jsonb_array_length(p_questions) < 1 then raise exception '至少要有一題'; end if;
  if exists (select 1 from dmv_answers where session_id = v_id) then
    raise exception '已經有人作答，請先重置再匯入題目';
  end if;
  for q in select * from jsonb_array_elements(p_questions) loop
    if char_length(btrim(coalesce(q->>'title', ''))) = 0 then raise exception '第 % 題沒有題目', i + 1; end if;
    perform dmv_check_picks(q->'parts', q->'answers');
  end loop;
  delete from dmv_questions where session_id = v_id;
  insert into dmv_questions (session_id, idx, title, parts, answers, slide_q, slide_a)
  select v_id, (x.ord - 1)::int, btrim(x.q->>'title'), x.q->'parts', x.q->'answers', x.q->>'slide_q', x.q->>'slide_a'
  from jsonb_array_elements(p_questions) with ordinality as x(q, ord);
  update dmv_sessions set phase = 'lobby', qindex = 0, rev = rev + 1, opened = '{}'::jsonb, updated_at = now() where id = v_id;
  return jsonb_array_length(p_questions);
end $$;

create or replace function dmv_host_players(p_code text, p_secret text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  v_id := dmv_host_check(p_code, p_secret);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by created_at desc)
    from dmv_players where session_id = v_id), '[]'::jsonb);
end $$;

-- 把某位觀眾請出去（例如名字不適合上大螢幕）。他的作答會一起清掉。
create or replace function dmv_host_remove_player(p_code text, p_secret text, p_player uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; s dmv_sessions%rowtype;
begin
  v_id := dmv_host_check(p_code, p_secret);
  delete from dmv_players where id = p_player and session_id = v_id;
  select * into s from dmv_sessions where id = v_id;
  update dmv_counters set
    player_count = (select count(*) from dmv_players where session_id = v_id),
    answered_count = (select count(*) from dmv_answers where session_id = v_id and qindex = s.qindex)
  where session_id = v_id;
  return dmv_host_players(p_code, p_secret);
end $$;

-- ── 內部工具不開放給外部直接呼叫 ─────────────────────────────
revoke execute on function dmv_scored(uuid) from public, anon, authenticated;
revoke execute on function dmv_board(uuid, int, uuid) from public, anon, authenticated;
revoke execute on function dmv_set_phase(uuid, text, int) from public, anon, authenticated;
revoke execute on function dmv_sid(text) from public, anon, authenticated;
revoke execute on function dmv_grade(jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function dmv_total(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function dmv_hits(jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function dmv_check_picks(jsonb, jsonb) from public, anon, authenticated;

-- ═══════════════════════════════════════════════════════════
-- 修改題目頁（edit.html）：團隊夥伴替錯誤選項寫更好笑的版本
-- 2026-12-17 新增。只會寫進 dmv_suggestions，不會改到 dmv_questions。
-- 用「團隊專屬連結」的代碼驗證身分；代碼存在 dmv_edit_config（不公開），
-- 實際的值寫在 supabase-seed.private.sql 與 keys.private.json（都不上傳）。
-- ═══════════════════════════════════════════════════════════

-- ── 設定（不公開）：哪一場、代碼、開放修改哪幾題 ─────────────
-- questions 是題號（Q 幾，從 1 開始）。數字題就算列進來也不會出現。
-- 之後要改開放的題目：update dmv_edit_config set questions = '{2,3,4}';
create table if not exists dmv_edit_config (
  session_id uuid primary key references dmv_sessions(id) on delete cascade,
  token      text not null unique check (char_length(token) >= 12),
  questions  int[] not null default '{2,3,4,5,7,8,9,10,11,12,13}'
);
-- invent：「發明模式」的題號。這些題不改原本的錯誤選項，而是請大家寫新的正確答案
-- （例如 Q12：錯誤選項是芭樂真的叫過的暱稱，請大家發明他「沒叫過」的），每人最多 5 個，opt 記成 100～104。
alter table dmv_edit_config add column if not exists invent int[] not null default '{12}';

-- ── 建議（不公開，只能透過函式讀寫）─────────────────────────
-- part：第幾格（從 0 開始）。好幾格共用同一組選項時（例如 Q13），記在第一格。
-- opt ：選項編號（從 0 開始），只能是錯誤選項。同一人同一選項只有一筆。
create table if not exists dmv_suggestions (
  session_id uuid not null references dmv_sessions(id) on delete cascade,
  qindex     int  not null,
  part       int  not null,
  opt        int  not null,
  author     text not null,
  body       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (session_id, qindex, part, opt, author)
);

alter table dmv_edit_config enable row level security;
alter table dmv_suggestions enable row level security;
revoke all on table dmv_edit_config from anon, authenticated;
revoke all on table dmv_suggestions from anon, authenticated;

-- 內部：檢查代碼，回傳場次 id
create or replace function dmv_edit_check(p_token text)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  if p_token is null or char_length(p_token) < 12 then raise exception '請用團隊給的專屬連結開啟'; end if;
  select session_id into v_id from dmv_edit_config where token = p_token;
  if v_id is null then raise exception '請用團隊給的專屬連結開啟'; end if;
  return v_id;
end $$;

-- 內部：這個（格, 選項）能不能收建議＝是這組選項的第一格、選項存在、而且不是任何共用這組選項的格子的正解
create or replace function dmv_edit_wrong_opt(p_parts jsonb, p_answers jsonb, p_part int, p_opt int)
returns boolean language plpgsql immutable as $$
declare part jsonb; j int;
begin
  if p_part < 0 or p_part >= jsonb_array_length(p_parts) then return false; end if;
  part := p_parts -> p_part;
  if part->>'kind' not in ('choice', 'multi') then return false; end if;
  if p_opt < 0 or p_opt >= jsonb_array_length(part->'options') then return false; end if;
  for j in 0 .. jsonb_array_length(p_parts) - 1 loop
    if p_parts->j->>'kind' = part->>'kind' and p_parts->j->'options' = part->'options' then
      if j < p_part then return false; end if;           -- 不是這組的第一格
      if part->>'kind' = 'choice' and (p_answers->>j)::int = p_opt then return false; end if;
      if part->>'kind' = 'multi' and (p_answers->j) @> to_jsonb(p_opt) then return false; end if;
    end if;
  end loop;
  return true;
end $$;

-- 內部：開放修改的題目（含正解）。整題有數字格的不算。
create or replace function dmv_edit_list(p_sid uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  -- slide：題目頁投影片（本來就公開在大螢幕上）；答案頁圖檔不回傳
  select coalesce(jsonb_agg(jsonb_build_object('idx', q.idx, 'title', q.title, 'parts', q.parts, 'answers', q.answers,
                                               'slide', q.slide_q, 'invent', (q.idx + 1) = any(c.invent))
                            order by q.idx), '[]'::jsonb)
  from dmv_questions q join dmv_edit_config c on c.session_id = q.session_id
  where q.session_id = p_sid
    and (q.idx + 1) = any(c.questions)
    and not exists (select 1 from jsonb_array_elements(q.parts) p where p->>'kind' not in ('choice', 'multi'))
$$;

-- 內部：某人目前的建議
create or replace function dmv_edit_mine_of(p_sid uuid, p_author text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('q', qindex, 'part', part, 'opt', opt, 'body', body)
                            order by qindex, part, opt), '[]'::jsonb)
  from dmv_suggestions where session_id = p_sid and author = btrim(p_author)
$$;

-- 修改題目頁：取得可以改的題目（含正解與目前選項文字）
create or replace function dmv_edit_questions(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  return dmv_edit_list(dmv_edit_check(p_token));
end $$;

-- 修改題目頁：讀某人已送出的建議
create or replace function dmv_edit_mine(p_token text, p_author text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  v_id := dmv_edit_check(p_token);
  return dmv_edit_mine_of(v_id, coalesce(p_author, ''));
end $$;

-- 修改題目頁：整批送出某人的建議。body 空白＝刪掉那一筆（撤回）。回傳這個人送出後的所有建議。
-- p_items：[{q:題目編號(idx), part:格, opt:選項, body:文字}]
create or replace function dmv_edit_submit(p_token text, p_author text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_author text; it jsonb; v_q int; v_part int; v_opt int; v_body text; q dmv_questions%rowtype;
begin
  v_id := dmv_edit_check(p_token);
  v_author := btrim(regexp_replace(coalesce(p_author, ''), '\s+', ' ', 'g'));
  -- 只接受看我笑話八位成員（和 edit.mjs 的 MEMBERS 一致；要加人兩邊一起改）
  if not v_author = any (array['傑哥', '柏文', '大弋', '竹節蟲', '芭樂', '兔子', '巧達', '又又']) then
    raise exception '名字不在成員名單裡';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception '資料格式不正確'; end if;
  if jsonb_array_length(p_items) > 300 then raise exception '一次最多送 300 筆'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) <> 'object' or jsonb_typeof(it->'q') <> 'number' or jsonb_typeof(it->'part') <> 'number'
       or jsonb_typeof(it->'opt') <> 'number' or (it ? 'body' and jsonb_typeof(it->'body') not in ('string', 'null')) then
      raise exception '資料格式不正確';
    end if;
    v_q := (it->>'q')::int; v_part := (it->>'part')::int; v_opt := (it->>'opt')::int;
    v_body := btrim(regexp_replace(coalesce(it->>'body', ''), '\s+', ' ', 'g'));
    select * into q from dmv_questions where session_id = v_id and idx = v_q;
    if not found or not exists (select 1 from jsonb_array_elements(dmv_edit_list(v_id)) e where (e->>'idx')::int = v_q) then
      raise exception '第 % 題不開放修改', v_q + 1;
    end if;
    if exists (select 1 from dmv_edit_config c where c.session_id = v_id and (v_q + 1) = any(c.invent)) then
      -- 發明模式：只收第一格的 5 個空格（100～104）
      if v_part <> 0 or v_opt not between 100 and 104 then raise exception 'Q% 的這個選項不能改', v_q + 1; end if;
    elsif not dmv_edit_wrong_opt(q.parts, q.answers, v_part, v_opt) then
      raise exception 'Q% 的這個選項不能改', v_q + 1;
    end if;
    if char_length(v_body) = 0 then
      delete from dmv_suggestions
      where session_id = v_id and qindex = v_q and part = v_part and opt = v_opt and author = v_author;
    elsif char_length(v_body) > 60 then
      raise exception '建議最多 60 個字（Q%）', v_q + 1;
    else
      insert into dmv_suggestions (session_id, qindex, part, opt, author, body)
      values (v_id, v_q, v_part, v_opt, v_author, v_body)
      on conflict (session_id, qindex, part, opt, author)
      do update set body = excluded.body,
                    updated_at = case when dmv_suggestions.body = excluded.body then dmv_suggestions.updated_at else now() end;
    end if;
  end loop;
  return dmv_edit_mine_of(v_id, v_author);
end $$;

-- 修改題目頁：總表＝題目（含正解）＋所有人的建議
create or replace function dmv_edit_summary(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  v_id := dmv_edit_check(p_token);
  return jsonb_build_object(
    'questions', dmv_edit_list(v_id),
    'suggestions', coalesce((
      select jsonb_agg(jsonb_build_object('q', qindex, 'part', part, 'opt', opt, 'author', author,
                                          'body', body, 'updated_at', updated_at)
                       order by qindex, part, opt, updated_at)
      from dmv_suggestions where session_id = v_id), '[]'::jsonb));
end $$;

-- 控台用：密碼對了才給修改題目頁的專屬連結代碼（大螢幕控制台的「修改題目頁」按鈕用；代碼不寫在公開程式裡）
create or replace function dmv_host_edit_token(p_code text, p_secret text)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_id uuid; v_token text;
begin
  v_id := dmv_host_check(p_code, p_secret);
  select token into v_token from dmv_edit_config where session_id = v_id;
  if v_token is null then   -- 排練場沒有自己的修改題目頁，就給正式場的
    select c.token into v_token from dmv_edit_config c join dmv_sessions s on s.id = c.session_id where s.join_code = 'DM2026';
  end if;
  if v_token is null then raise exception '還沒設定修改題目頁'; end if;
  return v_token;
end $$;

revoke execute on function dmv_edit_check(text) from public, anon, authenticated;
revoke execute on function dmv_edit_wrong_opt(jsonb, jsonb, int, int) from public, anon, authenticated;
revoke execute on function dmv_edit_list(uuid) from public, anon, authenticated;
revoke execute on function dmv_edit_mine_of(uuid, text) from public, anon, authenticated;
