-- Ricerca fermate tollerante agli errori di battitura («stazone», «poeto»).
-- Solo aggiunte: estensione pg_trgm e una funzione nuova, usata dal sito quando
-- search_stops (corrispondenza esatta delle parole) trova meno di 3 fermate.
-- Nessun indice: le fermate sono poche migliaia, la scansione è immediata.
create extension if not exists pg_trgm with schema extensions;

create or replace function public.search_stops_fuzzy(p_term text, p_limit integer default 8, p_operators text[] default null)
returns table(id uuid, gtfs_stop_id text, name text, latitude double precision, longitude double precision, operator_code text, operator_name text)
language sql
stable
set search_path = public, extensions
as $$
  select s.id, s.gtfs_stop_id, s.name, s.latitude, s.longitude, o.code as operator_code, o.name as operator_name
  from public.stops s
  join public.operators o on o.id = s.operator_id
  where s.latitude is not null
    and length(trim(p_term)) >= 3
    and (p_operators is null or cardinality(p_operators) = 0 or o.code = any (p_operators))
    and extensions.word_similarity(lower(trim(p_term)), lower(s.name)) >= 0.45
  order by extensions.word_similarity(lower(trim(p_term)), lower(s.name)) desc, length(s.name), s.name
  limit least(p_limit, 15)
$$;

grant execute on function public.search_stops_fuzzy(text, integer, text[]) to anon, authenticated;
