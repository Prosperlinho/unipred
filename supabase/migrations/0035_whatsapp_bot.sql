-- 0035: WhatsApp group bot: link numbers to accounts, trade on behalf (service role only).
create table if not exists public.whatsapp_links (
  phone text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  linked_at timestamptz not null default now()
);
alter table public.whatsapp_links enable row level security;
revoke all on public.whatsapp_links from anon, authenticated;

create or replace function public.place_bet_for(p_user uuid, p_market uuid, p_outcome public.outcome, p_amount_kobo bigint)
returns json language plpgsql security definer set search_path = public as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  return public.place_bet(p_market, p_outcome, p_amount_kobo);
end $$;
revoke execute on function public.place_bet_for(uuid, uuid, public.outcome, bigint) from public, anon, authenticated;
grant execute on function public.place_bet_for(uuid, uuid, public.outcome, bigint) to service_role;
notify pgrst, 'reload schema';
