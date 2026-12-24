-- =====================================================================
-- UniPred 0043: mainnet payout address for airdrop / leaderboard
-- distribution (real USDC or HYPE on Elysium mainnet / HyperEVM).
-- Testnet balance and mainnet payout address are separate things.
-- No private keys are stored. Safe to run more than once.
-- =====================================================================

alter table public.profiles
  add column if not exists payout_address text
    check (payout_address is null or payout_address ~ '^0x[0-9a-fA-F]{40}$'),
  add column if not exists payout_address_source text
    check (payout_address_source is null or payout_address_source in ('passkey', 'external')),
  add column if not exists payout_address_updated_at timestamptz;

create table if not exists public.payout_address_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  old_address text,
  new_address text not null,
  source text not null check (source in ('passkey', 'external')),
  created_at timestamptz not null default now()
);
create index if not exists payout_address_history_user_idx
  on public.payout_address_history (user_id, created_at desc);
alter table public.payout_address_history enable row level security;
drop policy if exists "own payout address history or admin" on public.payout_address_history;
create policy "own payout address history or admin" on public.payout_address_history
  for select using (user_id = auth.uid() or public.is_admin());

create or replace function public.set_payout_address(p_address text, p_source text default 'external')
returns json language plpgsql security definer set search_path = public as $$
declare v_old text;
begin
  if auth.uid() is null then raise exception 'Please log in'; end if;
  if p_address !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'That address is not valid. It should start with 0x and have 40 characters after it.';
  end if;
  if p_source not in ('passkey', 'external') then raise exception 'Invalid address source'; end if;
  select payout_address into v_old from public.profiles where id = auth.uid() for update;
  if v_old is distinct from p_address then
    insert into public.payout_address_history (user_id, old_address, new_address, source)
    values (auth.uid(), v_old, p_address, p_source);
  end if;
  update public.profiles
     set payout_address = p_address,
         payout_address_source = p_source,
         payout_address_updated_at = now()
   where id = auth.uid();
  return json_build_object('payout_address', p_address, 'source', p_source);
end $$;
grant execute on function public.set_payout_address(text, text) to authenticated;

/** Passkey wallet becomes the default payout address until overridden. */
create or replace function public.set_elysium_address(p_address text)
returns json language plpgsql security definer set search_path = public as $$
declare v_payout text;
begin
  if auth.uid() is null then raise exception 'Please log in'; end if;
  if p_address !~ '^0x[0-9a-fA-F]{40}$' then raise exception 'Invalid Elysium address'; end if;
  select payout_address into v_payout from public.profiles where id = auth.uid() for update;
  update public.profiles set elysium_address = p_address where id = auth.uid();
  if v_payout is null then
    perform public.set_payout_address(p_address, 'passkey');
  end if;
  return json_build_object('elysium_address', p_address,
    'payout_address', coalesce(v_payout, p_address));
end $$;
grant execute on function public.set_elysium_address(text) to authenticated;

/** Admin distribution export: payout addresses with latest UNP totals. */
create or replace function public.admin_payout_addresses()
returns table (username text, payout_address text, source text, total_unp numeric, share_pct numeric)
language plpgsql stable security definer set search_path = public as $$
declare v_snap uuid;
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  select id into v_snap from public.unp_snapshots
   order by case status when 'final' then 0 else 1 end, created_at desc limit 1;
  return query
    select p.username, p.payout_address, p.payout_address_source,
           coalesce(pt.total_unp, 0), coalesce(pt.share_pct, 0)
      from public.profiles p
      left join public.unp_points pt
        on pt.snapshot_id = v_snap and pt.user_id = p.id
     where p.payout_address is not null
     order by coalesce(pt.total_unp, 0) desc, p.username;
end $$;
grant execute on function public.admin_payout_addresses() to authenticated;

notify pgrst, 'reload schema';
