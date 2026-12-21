alter table public.markets add column if not exists code text;
create unique index if not exists markets_code_idx on public.markets (upper(code)) where code is not null;
drop function if exists public.room_market_for(uuid, uuid, text, int);
create or replace function public.room_market_for(p_user uuid, p_room uuid, p_question text, p_minutes int default 1440)
returns json language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  v_id := public.room_drop_question(p_room, p_question, '', 'Politics & News', now() + make_interval(mins => greatest(5, least(20160, coalesce(p_minutes, 1440)))));
  return json_build_object('id', v_id);
end $$;
revoke execute on function public.room_market_for(uuid, uuid, text, int) from public, anon, authenticated;
grant execute on function public.room_market_for(uuid, uuid, text, int) to service_role;
notify pgrst, 'reload schema';
