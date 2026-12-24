-- =====================================================================
-- UniPred 0042: testnet USDC display/conversion records, Google onboarding,
-- passkey Elysium address.
--
-- Honest scope: Elysium testnet MockUSDC has no real value. Paystack naira
-- is recorded with its testnet USDC equivalent at the rate at credit time.
-- Real USDC needs a funded treasury/reserve, a conversion provider, custody
-- and compliance. Nothing here mints or promises real USDC.
-- Safe to run more than once.
-- =====================================================================

alter table public.settings
  add column if not exists ngn_per_usd numeric not null default 1398.16
    check (ngn_per_usd between 100 and 100000),
  add column if not exists usdc_rate_updated_at timestamptz not null default now();

alter table public.deposits
  add column if not exists ngn_per_usd numeric,
  add column if not exists usdc_units bigint,
  add column if not exists conversion_status text not null default 'claimable_testnet'
    check (conversion_status in ('claimable_testnet', 'claimed_testnet', 'real_usdc'));

alter table public.ledger
  add column if not exists ngn_per_usd numeric,
  add column if not exists usdc_units bigint;

alter table public.profiles
  add column if not exists elysium_address text
    check (elysium_address is null or elysium_address ~ '^0x[0-9a-fA-F]{40}$');
create unique index if not exists profiles_elysium_address_unique
  on public.profiles (lower(elysium_address)) where elysium_address is not null;

create table if not exists public.usdc_claims (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  source text not null check (source in ('deposit', 'bonus', 'unp_pool')),
  source_ref text not null,
  amount_kobo bigint not null,
  ngn_per_usd numeric not null,
  usdc_units bigint not null,
  status text not null default 'claimable_testnet'
    check (status in ('claimable_testnet', 'claimed_testnet', 'real_usdc')),
  tx_hash text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  unique (source, source_ref)
);
alter table public.usdc_claims enable row level security;
drop policy if exists "own usdc claims or admin" on public.usdc_claims;
create policy "own usdc claims or admin" on public.usdc_claims
  for select using (user_id = auth.uid() or public.is_admin());

create or replace function public._usdc_units(p_kobo bigint, p_rate numeric)
returns bigint language sql immutable as $$
  select floor((p_kobo / 100.0) / p_rate * 1000000)::bigint;
$$;

/** Stamp deposit/bonus ledger rows with the rate and testnet USDC equivalent. */
create or replace function public._ledger_usdc_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_rate numeric;
begin
  if new.kind in ('deposit', 'bonus') and new.amount_kobo > 0 and new.usdc_units is null then
    select ngn_per_usd into v_rate from public.settings where id = 1;
    new.ngn_per_usd := coalesce(v_rate, 1398.16);
    new.usdc_units := public._usdc_units(new.amount_kobo, new.ngn_per_usd);
    insert into public.usdc_claims (user_id, source, source_ref, amount_kobo, ngn_per_usd, usdc_units)
    values (
      new.user_id,
      case when new.kind = 'deposit' then 'deposit' else 'bonus' end,
      coalesce(new.reference, 'ledger:' || new.id::text),
      new.amount_kobo, new.ngn_per_usd, new.usdc_units)
    on conflict (source, source_ref) do nothing;
  end if;
  return new;
end $$;
drop trigger if exists ledger_usdc_stamp on public.ledger;
create trigger ledger_usdc_stamp before insert on public.ledger
  for each row execute function public._ledger_usdc_stamp();

/** Deposit credit records naira paid plus testnet USDC equivalent at credit time. */
create or replace function public.confirm_deposit(p_reference text, p_amount_kobo bigint, p_channel text)
returns boolean language plpgsql security definer set search_path = public as $$
declare d public.deposits; v_rate numeric;
begin
  select * into d from public.deposits where reference = p_reference for update;
  if not found then raise exception 'Unknown deposit reference'; end if;
  if d.status = 'success' then return false; end if;
  if p_amount_kobo <> d.amount_kobo then
    update public.deposits set status = 'failed' where reference = p_reference;
    raise exception 'Deposit amount mismatch';
  end if;
  select ngn_per_usd into v_rate from public.settings where id = 1;
  v_rate := coalesce(v_rate, 1398.16);
  update public.deposits
     set status = 'success', paid_at = now(), channel = p_channel,
         ngn_per_usd = v_rate, usdc_units = public._usdc_units(d.amount_kobo, v_rate),
         conversion_status = 'claimable_testnet'
   where reference = p_reference;
  perform public._wallet_move(d.user_id, d.amount_kobo, 'deposit', null, p_reference,
    'Wallet funding (Paystack), testnet USDC equivalent recorded');
  return true;
end $$;
grant execute on function public.confirm_deposit(text, bigint, text) to service_role;

/** Welcome bonus wording: testnet USDC equivalent, internal naira credit unchanged. */
create or replace function public._welcome_bonus()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_bonus bigint; v_rate numeric;
begin
  select signup_bonus_kobo, ngn_per_usd into v_bonus, v_rate from public.settings where id = 1;
  if coalesce(v_bonus, 0) > 0 then
    perform public._wallet_move(new.user_id, v_bonus, 'bonus', null, null,
      format('Welcome bonus: %s testnet USDC equivalent',
        round((v_bonus / 100.0) / coalesce(v_rate, 1398.16), 2)));
  end if;
  return new;
end $$;

/**
 * Google sign-in creates an auth user without UniPred profile fields.
 * Do not fail auth creation; the app sends them to /onboarding to finish.
 * Email sign-up still carries full metadata and creates the profile here.
 */
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_dob date; v_ref uuid;
begin
  if coalesce(new.raw_user_meta_data ->> 'username', '') = ''
     or coalesce(new.raw_user_meta_data ->> 'school_id', '') = ''
     or coalesce(new.raw_user_meta_data ->> 'date_of_birth', '') = '' then
    return new;
  end if;
  v_dob := (new.raw_user_meta_data ->> 'date_of_birth')::date;
  if v_dob is null or v_dob > (current_date - interval '18 years') then
    raise exception 'You must be at least 18 years old to use UniPred';
  end if;
  insert into public.profiles (id, username, full_name, school_id, date_of_birth)
  values (new.id, new.raw_user_meta_data ->> 'username',
          coalesce(new.raw_user_meta_data ->> 'full_name', ''),
          new.raw_user_meta_data ->> 'school_id', v_dob)
  on conflict (id) do nothing;
  insert into public.wallets (user_id) values (new.id) on conflict (user_id) do nothing;
  select id into v_ref from public.profiles
   where lower(username) = lower(new.raw_user_meta_data ->> 'ref') and id <> new.id;
  if v_ref is not null then
    update public.profiles set referred_by = v_ref where id = new.id and referred_by is null;
  end if;
  return new;
end $$;

/** Finish a Google account: profile + wallet (welcome bonus trigger fires). */
create or replace function public.complete_profile(
  p_username text, p_full_name text, p_school_id text, p_date_of_birth date)
returns json language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Please log in'; end if;
  if exists (select 1 from public.profiles where id = v_uid) then
    return json_build_object('already_complete', true);
  end if;
  if p_username !~ '^[A-Za-z0-9_]{3,20}$' then
    raise exception 'Username must be 3-20 letters, numbers or underscores.';
  end if;
  if p_date_of_birth is null or p_date_of_birth > (current_date - interval '18 years') then
    raise exception 'You must be at least 18 years old to use UniPred';
  end if;
  if not exists (select 1 from public.schools where id = p_school_id and active) then
    raise exception 'Choose your university from the list.';
  end if;
  insert into public.profiles (id, username, full_name, school_id, date_of_birth)
  values (v_uid, p_username, coalesce(p_full_name, ''), p_school_id, p_date_of_birth);
  insert into public.wallets (user_id) values (v_uid) on conflict (user_id) do nothing;
  return json_build_object('already_complete', false);
end $$;
grant execute on function public.complete_profile(text, text, text, date) to authenticated;

create or replace function public.set_elysium_address(p_address text)
returns json language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Please log in'; end if;
  if p_address !~ '^0x[0-9a-fA-F]{40}$' then raise exception 'Invalid Elysium address'; end if;
  update public.profiles set elysium_address = p_address where id = auth.uid();
  return json_build_object('elysium_address', p_address);
end $$;
grant execute on function public.set_elysium_address(text) to authenticated;

create or replace function public.my_usdc_status()
returns json language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_rate numeric;
  v_balance bigint;
  v_address text;
  v_claimable bigint;
begin
  if v_uid is null then raise exception 'Please log in'; end if;
  select ngn_per_usd into v_rate from public.settings where id = 1;
  v_rate := coalesce(v_rate, 1398.16);
  select coalesce(balance_kobo, 0) into v_balance from public.wallets where user_id = v_uid;
  select elysium_address into v_address from public.profiles where id = v_uid;
  select coalesce(sum(usdc_units), 0) into v_claimable
    from public.usdc_claims where user_id = v_uid and status = 'claimable_testnet';
  return json_build_object(
    'ngn_per_usd', v_rate,
    'balance_kobo', coalesce(v_balance, 0),
    'balance_usdc_units', public._usdc_units(coalesce(v_balance, 0), v_rate),
    'claimable_usdc_units', v_claimable,
    'elysium_address', v_address,
    'network', 'Elysium testnet',
    'real_value', false);
end $$;
grant execute on function public.my_usdc_status() to authenticated;

create or replace function public.admin_set_usdc_rate(p_rate numeric)
returns json language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only'; end if;
  if p_rate is null or p_rate < 100 or p_rate > 100000 then
    raise exception 'Rate looks wrong. Check it and try again.';
  end if;
  update public.settings set ngn_per_usd = p_rate, usdc_rate_updated_at = now() where id = 1;
  return json_build_object('ngn_per_usd', p_rate);
end $$;
grant execute on function public.admin_set_usdc_rate(numeric) to authenticated;

notify pgrst, 'reload schema';
