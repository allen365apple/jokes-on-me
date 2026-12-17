-- 最後更新：2026-12-17 08:35
-- 誰幫忙的：OpenBot／Claude
-- 修改摘要：控制指令「save」多存輸贏附帶（stakeType／stake），下一輪開始時一起套用
--
-- 在 Supabase Dashboard → SQL Editor 貼上整份執行一次即可，可以重複執行。
-- 只替換 jlv_live_command 這個函式：不刪資料、不改選票、不改權限（函式名稱與參數不變，原本的執行權限保留）。
-- 舊版前端不送輸贏附帶，存檔行為和以前一樣；新版前端存檔時才會寫入。
-- 內容與 supabase-live.sql 裡的同名函式一致，改其中一份要同步另一份（tests/room.test.mjs 會檢查）。
begin;
create or replace function public.jlv_live_command(p_secret text,p_round uuid,p_operation text,p_command uuid,p_settings jsonb default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare s jsonb; last_id uuid; totals jsonb; t jsonb; m jsonb; begin
 if not public.jlv_live_access(p_secret) then raise exception '需要有效的控制端操作碼。' using errcode='42501'; end if;
 if p_command is null then raise exception '缺少操作識別碼。'; end if;
 select snapshot,last_command into s,last_id from public.jlv_live_room where id='main' for update;
 if last_id=p_command then return s; end if;
 if (s->>'id')::uuid is distinct from p_round then raise exception '輪次已更新，請重新確認畫面。'; end if;
 if p_operation='open' and s->>'status'='ready' then s:=s||jsonb_build_object('status','open','opened_at',clock_timestamp());
 elsif p_operation='close' and s->>'status'='open' then
  select jsonb_build_array(count(*) filter(where team='blue'),count(*) filter(where team='orange')) into totals from public.jlv_live_ballots where round_id=p_round;
  s:=s||jsonb_build_object('status','closed','counts',totals,'closed_at',clock_timestamp());
 elsif p_operation='restart' and s->>'status'='closed' then
  update public.jlv_live_rounds set snapshot=s where id=p_round;
  s:=s||jsonb_build_object('id',gen_random_uuid(),'round',(s->>'round')::bigint+1,'version',0,'status','open','counts',jsonb_build_array(0,0),'opened_at',clock_timestamp(),'closed_at',null,'created_at',clock_timestamp());
  insert into public.jlv_live_rounds values((s->>'id')::uuid,s);
 elsif p_operation='save' and s->>'status'<>'open' then
  if jsonb_typeof(p_settings->'teams') is distinct from 'array' then raise exception '請設定兩隊。'; end if;
  if jsonb_array_length(p_settings->'teams')<>2 or octet_length(p_settings::text)>48000 then raise exception '設定格式不正確。'; end if;
  if p_settings->'teams'->0->>'id' is distinct from 'blue' or p_settings->'teams'->1->>'id' is distinct from 'orange' then raise exception '隊伍識別碼不正確。'; end if;
  if (p_settings->>'expected')::integer not between 1 and 10000 or coalesce(char_length(trim(p_settings->>'title')),0) not between 1 and 60 then raise exception '場次名稱或人數不正確。'; end if;
  for t in select value from jsonb_array_elements(p_settings->'teams') loop
   if coalesce(char_length(trim(t->>'name')),0) not between 1 and 12 or coalesce(t->>'color','') !~ '^#[0-9a-fA-F]{6}$' then raise exception '隊名或顏色不正確。'; end if;
   if jsonb_typeof(t->'members') is distinct from 'array' then raise exception '成員格式不正確。'; end if;
   if jsonb_array_length(t->'members') not between 1 and 8 then raise exception '每隊需有 1～8 位成員。'; end if;
   for m in select value from jsonb_array_elements(t->'members') loop
    if coalesce(char_length(trim(m->>'name')),0) not between 1 and 16 then raise exception '成員名稱不正確。'; end if;
    if coalesce(m->>'avatar','')<>'' and coalesce(m->>'avatar','') !~ '^(https://|\.\./love-improv/profiles/)' then raise exception '頭像網址不正確。'; end if;
   end loop;
  end loop;
  -- 輸贏附帶可省略（舊版前端不送），有送才檢查並覆蓋。
  if p_settings ? 'stakeType' and (coalesce(p_settings->>'stakeType','') not in ('reward','penalty') or jsonb_typeof(p_settings->'stake') is distinct from 'string' or char_length(p_settings->>'stake')>120) then raise exception '輸贏附帶格式不正確。'; end if;
  -- Ended round metadata is immutable; saved settings apply only to the next round.
  if s->>'status'='closed' then
   s:=s||jsonb_build_object('next_settings',p_settings);
  else
   s:=s||jsonb_build_object('teams',p_settings->'teams','title',p_settings->>'title','expected',(p_settings->>'expected')::integer);
   if p_settings ? 'stakeType' then s:=s||jsonb_build_object('stakeType',p_settings->'stakeType','stake',p_settings->'stake'); end if;
  end if;
 else raise exception '狀態已變更，請重新確認畫面。'; end if;
 if p_operation='restart' and s ? 'next_settings' then
  s:=s||jsonb_build_object('teams',s->'next_settings'->'teams','title',s->'next_settings'->>'title','expected',(s->'next_settings'->>'expected')::integer);
  if s->'next_settings' ? 'stakeType' then s:=s||jsonb_build_object('stakeType',s->'next_settings'->'stakeType','stake',s->'next_settings'->'stake'); end if;
  s:=s-'next_settings';
 end if;
 s:=s||jsonb_build_object('version',(s->>'version')::bigint+1);
 update public.jlv_live_room set snapshot=s,last_command=p_command where id='main';
 if s->>'status'='closed' then update public.jlv_live_rounds set snapshot=s where id=(s->>'id')::uuid; end if;
 update public.jlv_live_signal set round=(s->>'round')::bigint,version=(s->>'version')::bigint where id='main';
 return s;
end $$;
commit;
