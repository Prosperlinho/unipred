-- UniPred 0044: UNP formula rescaled to USDC (approved 2026-12-24).
-- Old: 1 UNP per N1 profit gave a N2M-profit member 2,000,000 UNP.
-- New: 1 UNP per $1 profit (rate N1,398.16/$), 25 UNP per resolved
-- main market traded, 0.1 UNP per $1 earned balance capped at 250.
-- Bonuses alone still zero. Safe to run more than once.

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
           else greatest(0, floor(profit_kobo / 100.0 / 1398.16)) end as p_unp,
      case when reason is not null or not has_traded then 0
           else resolved_markets * 25 end as a_unp,
      case when reason is not null or not has_traded then 0
           else least(250, floor(earned_kobo / 100.0 / 1398.16 * 0.1)) end as b_unp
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


revoke execute on function public._unp_calculate(timestamptz) from public, anon, authenticated;
grant execute on function public._unp_calculate(timestamptz) to service_role;
notify pgrst, 'reload schema';
