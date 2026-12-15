create or replace function public._dbg_src()
returns text language plpgsql volatile as $$
declare s text;
begin
  select prosrc into s from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname='public' and p.proname='search_itineraries';
  return s;
end $$;
