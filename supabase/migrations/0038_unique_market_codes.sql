-- UniPred 0038: every market gets a stored, unique short code.
-- Main markets created on web/admin/AI paths had code = null, so the
-- WhatsApp bot's question-derived fallback collided (two "Will Bitcoin…"
-- markets both showed #WILBIT). Backfill nulls and assign on insert.
-- Existing codes/trades are untouched. Safe to run more than once.

create or replace function public._market_code_base(p_question text)
returns text language plpgsql immutable as $$
declare
  v_words text[];
  v_base text := '';
  w text;
begin
  v_words := string_to_array(regexp_replace(lower(coalesce(p_question, '')), '[^a-z0-9 ]', '', 'g'), ' ');
  foreach w in array v_words loop
    if length(w) > 2 then
      v_base := v_base || substr(w, 1, 3);
      exit when length(v_base) >= 6;
    end if;
  end loop;
  if v_base = '' then v_base := 'mkt'; end if;
  return upper(substr(v_base, 1, 6));
end $$;

create or replace function public._assign_market_code()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_base text;
  v_candidate text;
  i int;
begin
  if new.code is not null and btrim(new.code) <> '' then
    new.code := upper(btrim(new.code));
    return new;
  end if;
  v_base := public._market_code_base(new.question);
  for i in 0..7 loop
    v_candidate := substr(v_base || upper(substr(md5(new.id::text), i * 2 + 1, 2)), 1, 8);
    if not exists (select 1 from public.markets where upper(code) = v_candidate) then
      new.code := v_candidate;
      return new;
    end if;
  end loop;
  new.code := substr(v_base || upper(substr(md5(random()::text), 1, 2)), 1, 8);
  return new;
end $$;

drop trigger if exists markets_assign_code on public.markets;
create trigger markets_assign_code before insert on public.markets
  for each row execute function public._assign_market_code();

-- Backfill markets that never got a code (one by one so the unique
-- index on upper(code) arbitrates each assignment).
do $$
declare
  m record;
  v_base text;
  v_candidate text;
  i int;
begin
  for m in select id, question from public.markets where code is null or btrim(code) = '' loop
    v_base := public._market_code_base(m.question);
    for i in 0..7 loop
      v_candidate := substr(v_base || upper(substr(md5(m.id::text), i * 2 + 1, 2)), 1, 8);
      if not exists (select 1 from public.markets where upper(code) = v_candidate) then
        update public.markets set code = v_candidate where id = m.id;
        exit;
      end if;
    end loop;
  end loop;
end $$;

notify pgrst, 'reload schema';
