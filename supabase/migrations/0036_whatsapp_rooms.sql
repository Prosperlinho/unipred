-- 0036: WhatsApp bot room commands (service role only, acts as linked user).
create or replace function public.create_room_for(p_user uuid, p_name text)
returns json language plpgsql security definer set search_path = public as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  return public.create_room(p_name, 'Created from WhatsApp', true);
end $$;
create or replace function public.join_room_for(p_user uuid, p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  v_id := public.join_room(null, p_code);
  return json_build_object('id', v_id);
end $$;
create or replace function public.room_market_for(p_user uuid, p_room uuid, p_question text)
returns json language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  v_id := public.room_drop_question(p_room, p_question, '', 'Politics & News', now() + interval '24 hours');
  return json_build_object('id', v_id);
end $$;
revoke execute on function public.create_room_for(uuid, text) from public, anon, authenticated;
revoke execute on function public.join_room_for(uuid, text) from public, anon, authenticated;
revoke execute on function public.room_market_for(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_room_for(uuid, text) to service_role;
grant execute on function public.join_room_for(uuid, text) to service_role;
grant execute on function public.room_market_for(uuid, uuid, text) to service_role;
notify pgrst, 'reload schema';
