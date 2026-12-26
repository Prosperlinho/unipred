-- Wallet-address withdrawals alongside bank withdrawals.
alter table public.withdrawals
  add column if not exists destination_type text not null default 'bank'
    check (destination_type in ('bank', 'wallet')),
  add column if not exists wallet_address text
    check (wallet_address is null or wallet_address ~ '^0x[0-9a-fA-F]{40}$');

alter table public.withdrawals
  alter column bank_name drop not null,
  alter column account_number drop not null,
  alter column account_name drop not null,
  alter column recipient_code drop not null;

alter table public.withdrawals drop constraint if exists withdrawals_destination_check;
alter table public.withdrawals add constraint withdrawals_destination_check check (
  (destination_type = 'bank' and bank_name is not null and account_number is not null
    and account_name is not null and recipient_code is not null)
  or
  (destination_type = 'wallet' and wallet_address is not null)
);

create or replace function public.request_wallet_withdrawal(p_amount_kobo bigint, p_address text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_min bigint; v_id uuid;
begin
  if v_uid is null then raise exception 'Please log in'; end if;
  if p_address is null or p_address !~ '^0x[0-9a-fA-F]{40}$' then
    raise exception 'Enter a valid wallet address';
  end if;
  select min_withdrawal_kobo into v_min from public.settings where id = 1;
  if p_amount_kobo is null or p_amount_kobo < v_min then
    raise exception 'Minimum withdrawal is %', v_min / 100;
  end if;
  insert into public.withdrawals (user_id, amount_kobo, destination_type, wallet_address)
  values (v_uid, p_amount_kobo, 'wallet', p_address)
  returning id into v_id;
  perform public._wallet_move(v_uid, -p_amount_kobo, 'withdrawal', null, v_id::text,
    format('Withdrawal to wallet %s…%s', left(p_address, 6), right(p_address, 4)));
  return v_id;
end $$;

revoke execute on function public.request_wallet_withdrawal(bigint, text) from public, anon;
grant execute on function public.request_wallet_withdrawal(bigint, text) to authenticated;
notify pgrst, 'reload schema';
