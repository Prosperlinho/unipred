-- 0035: WhatsApp group bot: link numbers to accounts with a one-time code from
-- Settings (never by username alone), trade on behalf (service role only).
-- Safe to run more than once.
create table if not exists public.whatsapp_links (
  phone text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  linked_at timestamptz not null default now()
);
alter table public.whatsapp_links enable row level security;
revoke all on public.whatsapp_links from anon, authenticated;

create table if not exists public.whatsapp_link_codes (
  code_hash text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.whatsapp_link_codes enable row level security;
revoke all on public.whatsapp_link_codes from anon, authenticated;

-- One row per WhatsApp message already acted on, so a redelivered message
-- can never place the same trade twice.
create table if not exists public.whatsapp_processed_messages (
  message_id text primary key,
  created_at timestamptz not null default now()
);
alter table public.whatsapp_processed_messages enable row level security;
revoke all on public.whatsapp_processed_messages from anon, authenticated;

create or replace function public.place_bet_for(p_user uuid, p_market uuid, p_outcome public.outcome, p_amount_kobo bigint)
returns json language plpgsql security definer set search_path = public as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  return public.place_bet(p_market, p_outcome, p_amount_kobo);
end $$;
revoke execute on function public.place_bet_for(uuid, uuid, public.outcome, bigint) from public, anon, authenticated;
grant execute on function public.place_bet_for(uuid, uuid, public.outcome, bigint) to service_role;
notify pgrst, 'reload schema';
