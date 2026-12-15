-- =====================================================================
-- Trasportu e sardigna — ricerca fermate v2
-- Match parola per parola (qualsiasi ordine) + filtro operatori.
-- =====================================================================
--
-- Problema precedente: lower(name) like '%<termine>%' richiedeva che tutta la
-- stringa digitata (es. «piazza matteotti cagliari») comparisse, nello stesso
-- ordine, dentro il nome della fermata: ricerche in stile mappa («nome, paese»)
-- restituivano zero risultati.
--
-- Ora ogni parola digitata deve comparire (in qualsiasi ordine) nel nome della
-- fermata OPPURE nel nome dell'operatore (così «cagliari» trova anche le
-- fermate CTM, il cui nome non contiene il comune). p_operators (opzionale,
-- lista di codici operatore) filtra per servizio: null o lista vuota = tutti.

create or replace function public.search_stops(
  p_term text,
  p_limit integer default 12,
  p_operators text[] default null
)
returns table (
  id uuid,
  gtfs_stop_id text,
  name text,
  latitude double precision,
  longitude double precision,
  operator_code text,
  operator_name text
)
language sql stable
as $$
  select
    s.id,
    s.gtfs_stop_id,
    s.name,
    s.latitude,
    s.longitude,
    o.code as operator_code,
    o.name as operator_name
  from public.stops s
  join public.operators o on o.id = s.operator_id
  where s.latitude is not null
    and (p_operators is null or cardinality(p_operators) = 0 or o.code = any (p_operators))
    and (
      select bool_and(
        position(lower(w) in lower(s.name || ' ' || o.name || ' ' || coalesce(s.stop_code, ''))) > 0
      )
      from unnest(regexp_split_to_array(trim(p_term), '\s+')) as w
    )
  order by
    (
      select min(nullif(position(lower(w) in lower(s.name)), 0))
      from unnest(regexp_split_to_array(trim(p_term), '\s+')) as w
    ) nulls last,
    length(s.name),
    s.name
  limit least(p_limit, 30)
$$;

grant execute on function public.search_stops(text, integer, text[]) to anon, authenticated;
