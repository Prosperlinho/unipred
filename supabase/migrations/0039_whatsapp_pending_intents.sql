-- 0039: WhatsApp bot conversation state. When the bot asks a clarifying
-- question ("Which side for WILDAV — YES or NO?"), the pending trade is
-- stored per member + chat for 10 minutes so a bare "Yes" / "5000"
-- reply completes the original trade instead of starting over.
-- Safe to run more than once.
create table if not exists public.whatsapp_pending_intents (
  phone text not null,
  chat_id text not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  market_id uuid references public.markets(id) on delete cascade,
  code text,
  outcome text check (outcome in ('YES','NO')),
  amount_naira bigint check (amount_naira is null or amount_naira >= 1),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (phone, chat_id)
);
alter table public.whatsapp_pending_intents enable row level security;
revoke all on public.whatsapp_pending_intents from anon, authenticated;
notify pgrst, 'reload schema';
