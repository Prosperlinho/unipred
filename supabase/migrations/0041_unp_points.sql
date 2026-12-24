-- =====================================================================
-- UniPred 0041: UNP testnet airdrop points (profit-first).
--
-- Formula (announced plan, 2026-12-22, approved 2026-12-24):
--   * Net trading profit: 1 UNP per N1 of realised profit (biggest part).
--   * Activity: 1,000 UNP per resolved main market traded (3+ traders,
--     room markets excluded so nobody farms their own room).
--   * Earned balance: balance above free funds (welcome/task bonuses,
--     invite bonuses, test deposits, transfers in, adjustments) at
--     0.1 UNP per N1, capped at 10,000 UNP. Small on purpose.
--   * Welcome/task/invite bonuses earn zero by themselves.
--   * No main-market trades = zero. Suspended, flagged, leaderboard-hidden,
--     manually excluded and admin accounts are excluded.
-- UNP is not money and not 1:1 with USDC. It decides each member's share
-- of the first sponsor-funded pool. Safe to run more than once.
-- =====================================================================

create table if not exists public.unp_settings (
  id int primary key default 1 check (id = 1),
  snapshot_at timestamptz,
  status text not null default 'open' check (status in ('open', 'final')),
  sponsor_pool_usdc numeric check (sponsor_pool_usdc is null or sponsor_pool_usdc >= 0),
  updated_at timestamptz not null default now()
);
insert into public.unp_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.unp_snapshots (
  id uuid primary key default gen_random_uuid(),
  snapshot_at timestamptz not null,
  status text not null check (status in ('preview', 'final')),
  total_unp numeric not null default 0,
  eligible_accounts int not null default 0,
  excluded_accounts int not null default 0,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  finalized_at timestamptz
);
create unique index if not exists unp_one_final_snapshot
  on public.unp_snapshots (status) where status = 'final';

create table if not exists public.unp_points (
  snapshot_id uuid not null references public.unp_snapshots (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  username text not null,
  profit_kobo bigint not null default 0,
  resolved_markets int not null default 0,
  balance_kobo bigint not null default 0,
  free_funds_kobo bigint not null default 0,
  earned_balance_kobo bigint not null default 0,
  profit_unp numeric not null default 0,
  activity_unp numeric not null default 0,
  balance_unp numeric not null default 0,
  total_unp numeric not null default 0,
  share_pct numeric not null default 0,
  excluded boolean not null default false,
  exclude_reason text,
  primary key (snapshot_id, user_id)
);
create index if not exists unp_points_snapshot_total_idx
  on public.unp_points (snapshot_id, total_unp desc);

create table if not exists public.unp_exclusions (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  reason text not null default 'Duplicate or farmed account',
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.unp_settings enable row level security;
alter table public.unp_snapshots enable row level security;
alter table public.unp_points enable row level security;
alter table public.unp_exclusions enable row level security;

drop policy if exists "unp settings are public" on public.unp_settings;
create policy "unp settings are public" on public.unp_settings for select using (true);
drop policy if exists "unp snapshots are public" on public.unp_snapshots;
create policy "unp snapshots are public" on public.unp_snapshots for select using (true);
drop policy if exists "own unp points or admin" on public.unp_points;
create policy "own unp points or admin" on public.unp_points
  for select using (user_id = auth.uid() or public.is_admin());
drop policy if exists "unp exclusions admin only" on public.unp_exclusions;
create policy "unp exclusions admin only" on public.unp_exclusions
  for select using (public.is_admin());

/** The full calculation at a cutoff. Internal: callers gate access. */
create or replace function public._unp_calculate(p_at timestamptz)
returns table (
  user_id uuid, username text, profit_kobo bigint, resolved_markets int,
  balance_kobo bigint, free_funds_kobo bigint, earned_balance_kobo bigint,
  profit_unp numeric, activity_unp numeric, balance_unp numeric,
  total_unp numeric, share_pct numeric, excluded boolean, exclude_reason text
)
language sql stable security definer set search_path = public as $$
  with cutoff as (select least(p_at, now()) as at),
  profit as (
    select r.uid, sum(r.profit_kobo)::bigint as profit_kobo
      from cutoff c cross join lateral public._realized_pnl('-infinity'::timestamptz, c.at) r
     group by r.uid
  ),
  activity as (
    select t.user_id as uid, count(distinct t.market_id)::int as markets
      from public.trades t
      join public.markets mk on mk.id = t.market_id
      cross join cutoff c
     where t.side = 'buy' and t.user_id is not null
       and mk.room_id is null and mk.status = 'resolved'
       and mk.resolved_at is not null and mk.resolved_at <= c.at
       and t.created_at <= mk.resolved_at
       and (select count(distinct l.user_id) from public.ledger l
             where l.market_id = mk.id and l.kind = 'trade_buy') >= 3
     group by t.user_id
  ),
  traded as (
    select distinct t.user_id as uid
      from public.trades t join public.markets mk on mk.id = t.market_id
      cross join cutoff c
     where t.side = 'buy' and t.user_id is not null
       and mk.room_id is null and t.created_at <= c.at
  ),
  free_funds as (
    select l.user_id as uid,
           sum(l.amount_kobo)::bigint as free_kobo
      from public.ledger l cross join cutoff c
     where l.created_at <= c.at and l.amount_kobo > 0
       and l.kind in ('bonus', 'referral', 'deposit', 'transfer_in', 'adjustment')
     group by l.user_id
  ),
  balances as (
    select p.id as uid,
           coalesce((
             select l.balance_after_kobo from public.ledger l
              where l.user_id = p.id and l.created_at <= (select at from cutoff)
              order by l.created_at desc, l.id desc limit 1
           ), 0)::bigint as balance_kobo
      from public.profiles p
  ),
  base as (
    select p.id as uid, p.username,
           coalesce(pr.profit_kobo, 0)::bigint as profit_kobo,
           coalesce(a.markets, 0)::int as resolved_markets,
           b.balance_kobo,
           coalesce(f.free_kobo, 0)::bigint as free_kobo,
           greatest(0, b.balance_kobo - coalesce(f.free_kobo, 0))::bigint as earned_kobo,
           (tr.uid is not null) as has_traded,
           case
             when p.is_admin then 'Admin account'
             when p.is_banned then 'Suspended account'
             when p.flagged_reason is not null then 'Flagged for review'
             when p.leaderboard_hidden then 'Hidden from leaderboard'
             when x.user_id is not null then x.reason
             else null
           end as reason
      from public.profiles p
      join balances b on b.uid = p.id
      left join profit pr on pr.uid = p.id
      left join activity a on a.uid = p.id
      left join traded tr on tr.uid = p.id
      left join free_funds f on f.uid = p.id
      left join public.unp_exclusions x on x.user_id = p.id
  ),
  scored as (
    select *,
      case when reason is not null or not has_traded then 0
           else greatest(0, floor(profit_kobo / 100.0)) end as p_unp,
      case when reason is not null or not has_traded then 0
           else resolved_markets * 1000 end as a_unp,
      case when reason is not null or not has_traded then 0
           else least(10000, floor(earned_kobo / 100.0 * 0.1)) end as b_unp
    from base
  ),
  totals as (select coalesce(sum(p_unp + a_unp + b_unp), 0) as total from scored)
  select uid, username, profit_kobo, resolved_markets, balance_kobo, free_kobo,
         earned_kobo, p_unp, a_unp, b_unp, (p_unp + a_unp + b_unp),
         case when (select total from totals) > 0
              then round((p_unp + a_unp + b_unp) / (select total from totals) * 100, 4)
              else 0 end,
         reason is not null, reason
    from scored;
$$;

/** One member's UNP: final snapshot if it exists, else a live estimate. */
create or replace function public._unp_for_user(p_user uuid)
returns json language plpgsql stable security definer set search_path = public as $$
declare
  v_settings public.unp_settings;
  v_snap public.unp_snapshots;
  v_row record;
  v_total numeric;
  v_rank int;
begin
  select * into v_settings from public.unp_settings where id = 1;
  select * into v_snap from public.unp_snapshots where status = 'final' limit 1;
  if found then
    select * into v_row from public.unp_points
     where snapshot_id = v_snap.id and user_id = p_user;
    select count(*) + 1 into v_rank from public.unp_points
     where snapshot_id = v_snap.id and not excluded
       and total_unp > coalesce(v_row.total_unp, 0);
    return json_build_object(
      'status', 'final', 'snapshot_at', v_snap.snapshot_at,
      'sponsor_pool_usdc', v_settings.sponsor_pool_usdc,
      'total_unp_all', v_snap.total_unp, 'rank', v_rank,
      'username', v_row.username, 'profit_kobo', coalesce(v_row.profit_kobo, 0),
      'resolved_markets', coalesce(v_row.resolved_markets, 0),
      'balance_kobo', coalesce(v_row.balance_kobo, 0),
      'free_funds_kobo', coalesce(v_row.free_funds_kobo, 0),
      'earned_balance_kobo', coalesce(v_row.earned_balance_kobo, 0),
      'profit_unp', coalesce(v_row.profit_unp, 0),
      'activity_unp', coalesce(v_row.activity_unp, 0),
      'balance_unp', coalesce(v_row.balance_unp, 0),
      'total_unp', coalesce(v_row.total_unp, 0),
      'share_pct', coalesce(v_row.share_pct, 0),
      'excluded', coalesce(v_row.excluded, false),
      'exclude_reason', v_row.exclude_reason);
  end if;

  select * into v_row from public._unp_calculate(coalesce(v_settings.snapshot_at, now()))
   where user_id = p_user;
  select coalesce(sum(total_unp), 0) into v_total
    from public._unp_calculate(coalesce(v_settings.snapshot_at, now()));
  select count(*) + 1 into v_rank
    from public._unp_calculate(coalesce(v_settings.snapshot_at, now()))
   where not excluded and total_unp > coalesce(v_row.total_unp, 0);
  return json_build_object(
    'status', 'estimated', 'snapshot_at', v_settings.snapshot_at,
    'sponsor_pool_usdc', v_settings.sponsor_pool_usdc,
    'total_unp_all', v_total, 'rank', v_rank,
    'username', v_row.username, 'profit_kobo', coalesce(v_row.profit_kobo, 0),
    'resolved_markets', coalesce(v_row.resolved_markets, 0),
    'balance_kobo', coalesce(v_row.balance_kobo, 0),
    'free_funds_kobo', coalesce(v_row.free_funds_kobo, 0),
    'earned_balance_kobo', coalesce(v_row.earned_balance_kobo, 0),
    'profit_unp', coalesce(v_row.profit_unp, 0),
    'activity_unp', coalesce(v_row.activity_unp, 0),
    'balance_unp', coalesce(v_row.balance_unp, 0),
    'total_unp', coalesce(v_row.total_unp, 0),
    'share_pct', coalesce(v_row.share_pct, 0),
    'excluded', coalesce(v_row.excluded, false),
    'exclude_reason', v_row.exclude_reason);
end $$;

create or replace function public.my_unp_points()
returns json language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Please log in'; end if;
  return public._unp_for_user(auth.uid());
end $$;

/** Bot path: service role only, the route already verified the link. */
create or replace function public.unp_points_for_user(p_user uuid)
returns json language sql stable security definer set search_path = public as $$
  select public._unp_for_user(p_user);
$$;

create or replace function public.unp_leaderboard(p_limit int default 20)
returns table (rank int, username text, total_unp numeric, share_pct numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_snap public.unp_snapshots;
begin
  select * into v_snap from public.unp_snapshots where status = 'final' limit 1;
  if found then
    return query
      select (row_number() over (order by pt.total_unp desc, pt.username))::int,
             pt.username, pt.total_unp, pt.share_pct
        from public.unp_points pt
       where pt.snapshot_id = v_snap.id and not pt.excluded and pt.total_unp > 0
       order by pt.total_unp desc, pt.username
       limit greatest(1, least(p_limit, 100));
  else
    return query
      select (row_number() over (order by c.total_unp desc, c.username))::int,
             c.username, c.total_unp, c.share_pct
        from public._unp_calculate(now()) c
       where not c.excluded and c.total_unp > 0
       order by c.total_unp desc, c.username
       limit greatest(1, least(p_limit, 100));
  end if;
end $$;

create or replace function public.admin_set_unp_snapshot(p_at timestamptz)
returns json language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if exists (select 1 from public.unp_snapshots where status = 'final') then
    raise exception 'The final UNP snapshot is already locked.';
  end if;
  update public.unp_settings set snapshot_at = p_at, updated_at = now() where id = 1;
  return json_build_object('snapshot_at', p_at);
end $$;

create or replace function public.admin_run_unp_snapshot(p_final boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_at timestamptz;
  v_snap public.unp_snapshots;
  v_id uuid;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  select snapshot_at into v_at from public.unp_settings where id = 1;
  v_at := coalesce(v_at, now());
  if p_final then
    select * into v_snap from public.unp_snapshots where status = 'final' limit 1;
    if found then
      return json_build_object('id', v_snap.id, 'status', 'final',
        'snapshot_at', v_snap.snapshot_at, 'total_unp', v_snap.total_unp,
        'eligible_accounts', v_snap.eligible_accounts,
        'excluded_accounts', v_snap.excluded_accounts, 'already_final', true);
    end if;
    if v_at > now() then
      raise exception 'Snapshot date is still in the future. Preview now, finalise after that date.';
    end if;
  end if;

  delete from public.unp_snapshots where status = 'preview';
  insert into public.unp_snapshots (snapshot_at, status, created_by, finalized_at)
  values (v_at, case when p_final then 'final' else 'preview' end, auth.uid(),
          case when p_final then now() else null end)
  returning id into v_id;

  insert into public.unp_points (
    snapshot_id, user_id, username, profit_kobo, resolved_markets, balance_kobo,
    free_funds_kobo, earned_balance_kobo, profit_unp, activity_unp, balance_unp,
    total_unp, share_pct, excluded, exclude_reason)
  select v_id, user_id, username, profit_kobo, resolved_markets, balance_kobo,
         free_funds_kobo, earned_balance_kobo, profit_unp, activity_unp, balance_unp,
         total_unp, share_pct, excluded, exclude_reason
    from public._unp_calculate(v_at);

  update public.unp_snapshots s set
    total_unp = coalesce((select sum(total_unp) from public.unp_points where snapshot_id = v_id), 0),
    eligible_accounts = (select count(*) from public.unp_points where snapshot_id = v_id and not excluded and total_unp > 0),
    excluded_accounts = (select count(*) from public.unp_points where snapshot_id = v_id and excluded)
   where s.id = v_id
   returning * into v_snap;

  if p_final then
    update public.unp_settings set status = 'final', updated_at = now() where id = 1;
  end if;
  return json_build_object('id', v_snap.id, 'status', v_snap.status,
    'snapshot_at', v_snap.snapshot_at, 'total_unp', v_snap.total_unp,
    'eligible_accounts', v_snap.eligible_accounts,
    'excluded_accounts', v_snap.excluded_accounts, 'already_final', false);
end $$;

create or replace function public.admin_unp_overview()
returns json language plpgsql stable security definer set search_path = public as $$
declare
  v_settings public.unp_settings;
  v_snap public.unp_snapshots;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  select * into v_settings from public.unp_settings where id = 1;
  select * into v_snap from public.unp_snapshots
   order by case status when 'final' then 0 else 1 end, created_at desc limit 1;
  if found then
    return json_build_object(
      'snapshot_at', v_settings.snapshot_at, 'settings_status', v_settings.status,
      'sponsor_pool_usdc', v_settings.sponsor_pool_usdc,
      'snapshot', json_build_object('id', v_snap.id, 'status', v_snap.status,
        'snapshot_at', v_snap.snapshot_at, 'total_unp', v_snap.total_unp,
        'eligible_accounts', v_snap.eligible_accounts,
        'excluded_accounts', v_snap.excluded_accounts),
      'rows', coalesce((
        select json_agg(to_jsonb(pt) order by pt.total_unp desc)
          from (select * from public.unp_points where snapshot_id = v_snap.id
                 order by total_unp desc limit 100) pt), '[]'::json));
  end if;
  return json_build_object(
    'snapshot_at', v_settings.snapshot_at, 'settings_status', v_settings.status,
    'sponsor_pool_usdc', v_settings.sponsor_pool_usdc, 'snapshot', null,
    'rows', coalesce((
      select json_agg(to_jsonb(c) order by c.total_unp desc)
        from (select * from public._unp_calculate(coalesce(v_settings.snapshot_at, now()))
               order by total_unp desc limit 100) c), '[]'::json));
end $$;

create or replace function public.admin_set_unp_excluded(p_user uuid, p_excluded boolean, p_reason text default null)
returns json language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if exists (select 1 from public.unp_snapshots where status = 'final') then
    raise exception 'The final UNP snapshot is already locked.';
  end if;
  if p_excluded then
    insert into public.unp_exclusions (user_id, reason, created_by)
    values (p_user, coalesce(nullif(trim(p_reason), ''), 'Duplicate or farmed account'), auth.uid())
    on conflict (user_id) do update set reason = excluded.reason, created_by = excluded.created_by;
  else
    delete from public.unp_exclusions where user_id = p_user;
  end if;
  return json_build_object('user_id', p_user, 'excluded', p_excluded);
end $$;

revoke execute on function public._unp_calculate(timestamptz) from public, anon, authenticated;
revoke execute on function public._unp_for_user(uuid) from public, anon, authenticated;
revoke execute on function public.unp_points_for_user(uuid) from public, anon, authenticated;
grant execute on function public._unp_calculate(timestamptz) to service_role;
grant execute on function public._unp_for_user(uuid) to service_role;
grant execute on function public.unp_points_for_user(uuid) to service_role;
grant execute on function public.my_unp_points() to authenticated;
grant execute on function public.unp_leaderboard(int) to anon, authenticated;
grant execute on function public.admin_set_unp_snapshot(timestamptz) to authenticated;
grant execute on function public.admin_run_unp_snapshot(boolean) to authenticated;
grant execute on function public.admin_unp_overview() to authenticated;
grant execute on function public.admin_set_unp_excluded(uuid, boolean, text) to authenticated;

notify pgrst, 'reload schema';
