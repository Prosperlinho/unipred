-- 0040: durable WhatsApp bot pairing. Render's free tier wipes the bot's
-- local filesystem on redeploy/spin-down, which killed the WhatsApp
-- pairing and forced a fresh QR scan each time. The bot now stores its
-- Baileys auth state here through /api/whatsapp/auth. Values are
-- encrypted in the bot (AES-256-GCM, key derived from the bot secret)
-- and keys are hashes, so this table holds only ciphertext.
-- Safe to run more than once.
create table if not exists public.whatsapp_bot_auth (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.whatsapp_bot_auth enable row level security;
revoke all on public.whatsapp_bot_auth from anon, authenticated;
notify pgrst, 'reload schema';
