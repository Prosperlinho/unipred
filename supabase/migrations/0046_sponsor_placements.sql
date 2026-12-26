-- Admin-chosen pages where the sponsor bar shows. Default: everywhere except login/signup.
alter table public.settings add column if not exists sponsor_placements text[] not null
  default '{home,markets,leaderboard,wallet,portfolio,market_detail}';
