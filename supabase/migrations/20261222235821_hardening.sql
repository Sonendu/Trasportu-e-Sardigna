-- Sicurezza: permessi minimi per i visitatori e limiti sui preferiti.
-- Nessun dato viene cancellato o modificato. Guida: docs/SICUREZZA.md

-- 1. Il sito legge soltanto. Finora anon/authenticated avevano anche INSERT, UPDATE,
--    DELETE e TRUNCATE su ogni tabella, e solo la RLS li fermava (la RLS non copre TRUNCATE).
revoke all on all tables in schema public from anon, authenticated;
grant select on
  public.operators, public.feeds, public.stops, public.routes, public.trips,
  public.stop_times, public.service_calendars, public.calendar_exceptions,
  public.shapes, public.vehicle_positions, public.trip_updates, public.service_alerts
to anon, authenticated;
-- import_runs (diario interno degli import, con gli errori): solo le due colonne lette da overview_stats().
grant select (status, finished_at) on public.import_runs to anon, authenticated;
grant select, insert, update, delete on public.user_favorites to authenticated;

-- 2. Le tabelle future nascono chiuse: ogni migrazione concede ciò che serve.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;

-- 3. Preferiti: il proprietario è sempre chi è connesso. Il sito non invia user_id,
--    quindi senza valore predefinito ogni salvataggio falliva.
alter table public.user_favorites alter column user_id set default auth.uid();

-- 4. Limiti, perché un account non possa riempire il database (500 MB in tutto).
alter table public.user_favorites
  add constraint user_favorites_label_size check (label is null or char_length(label) <= 500),
  add constraint user_favorites_payload_size check (payload is null or octet_length(payload::text) <= 100000);

create or replace function public.user_favorites_limit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (select count(*) from public.user_favorites where user_id = new.user_id) >= 200 then
    raise exception 'Hai raggiunto il numero massimo di preferiti (200).' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function public.user_favorites_limit() from public, anon, authenticated;

create trigger user_favorites_limit before insert on public.user_favorites
  for each row execute function public.user_favorites_limit();
