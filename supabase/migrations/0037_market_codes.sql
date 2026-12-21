-- 0037: Short market codes for WhatsApp trading, e.g. HOF26.
alter table public.markets add column if not exists code text;
create unique index if not exists markets_code_idx on public.markets (upper(code)) where code is not null;
-- room_market_for with settable close time
create or replace function public.room_market_for(p_user uuid, p_room uuid, p_question text, p_hours int default 24)
returns json language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  v_id := public.room_drop_question(p_room, p_question, '', 'Politics & News', now() + make_interval(hours => greatest(1, least(336, coalesce(p_hours, 24)))));
  return json_build_object('id', v_id);
end $$;
revoke execute on function public.room_market_for(uuid, uuid, text, int) from public, anon, authenticated;
grant execute on function public.room_market_for(uuid, uuid, text, int) to service_role;
notify pgrst, 'reload schema';
