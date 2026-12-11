-- 0034: AI-assisted market drafts from news feeds.
--
--   * Reads Punch and other Nigerian/global RSS feeds, asks an AI model to
--     turn suitable headlines into Yes/No markets, and stores the ideas here.
--   * Nothing goes live automatically: an admin reviews each draft in
--     Admin -> AI news, then approves (publishes) or rejects it.
--   * A daily pg_cron job (when pg_cron + pg_net are available) calls
--     /api/news/scan so the queue is fresh each morning.

create table if not exists public.market_drafts (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  question text not null,
  category text not null,
  criteria text not null,
  source text not null,
  school_id text not null default 'all',
  closes_at timestamptz not null,
  -- Where the idea came from.
  headline text not null,
  article_url text not null,
  feed_name text not null,
  published_at timestamptz,
  -- What the AI thought (shown to the admin, never to traders).
  ai_model text,
  confidence numeric,
  reasoning text,
  -- Review bookkeeping.
  created_by uuid references public.profiles(id) on delete set null,
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  market_id uuid references public.markets(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists market_drafts_status_created_idx
  on public.market_drafts (status, created_at desc);
create index if not exists market_drafts_article_idx
  on public.market_drafts (article_url);

alter table public.market_drafts enable row level security;

-- Admins can read the queue with their own session if ever needed. Writes and
-- reads by the app go through the service-role client (bypasses RLS).
drop policy if exists "Admins can read market drafts" on public.market_drafts;
create policy "Admins can read market drafts" on public.market_drafts
  for select to authenticated
  using (public.is_admin());

revoke all on public.market_drafts from anon;

-- ---------------------------------------------------------------------
-- Daily news scan. The website does the fetching and AI work; this only
-- pings it with the shared cron secret.
-- ---------------------------------------------------------------------
create or replace function public.news_tick()
returns json language plpgsql security definer set search_path = public as $$
declare
  v_url text;
  v_secret text;
begin
  select site_url || '/api/news/scan' into v_url from public.settings where id = 1;
  select value into v_secret from public.app_secrets where key = 'cron_secret';

  begin
    execute 'select net.http_post(url := $1, headers := $2, body := ''{}''::jsonb)'
      using v_url, jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret);
  exception when others then
    raise notice 'news scan ping skipped: %', sqlerrm;
    return json_build_object('scheduled', false, 'reason', sqlerrm);
  end;

  return json_build_object('scheduled', true);
end $$;

revoke execute on function public.news_tick() from public, anon, authenticated;
grant execute on function public.news_tick() to service_role;

-- Every day at 06:00 Lagos time (05:00 UTC).
do $$
begin
  begin
    create extension if not exists pg_net;
  exception when others then raise notice 'pg_net not available: %', sqlerrm;
  end;
  begin
    create extension if not exists pg_cron;
    perform cron.unschedule(jobid) from cron.job where jobname = 'unipred-news';
    perform cron.schedule('unipred-news', '0 5 * * *', 'select public.news_tick()');
  exception when others then raise notice 'pg_cron not available: %', sqlerrm;
  end;
end $$;
