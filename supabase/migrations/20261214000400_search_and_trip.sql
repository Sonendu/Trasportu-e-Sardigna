-- =====================================================================
-- Trasportu e sardigna — ricerca migliorata e dettaglio corsa
-- Migrazione 5: search_stops (ranking prefisso), trip_stop_times
-- =====================================================================

-- Ricerca fermate per nome (paese, via, fermata) con ranking:
-- prima le corrispondenze a inizio nome, poi le più corte.
create or replace function public.search_stops(
  p_term text,
  p_limit integer default 12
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
    and lower(s.name) like '%' || lower(trim(p_term)) || '%'
  order by
    position(lower(trim(p_term)) in lower(s.name)),
    length(s.name),
    s.name
  limit least(p_limit, 30)
$$;

-- Dettaglio di una corsa: tutte le fermate in ordine con orari,
-- per rispondere a "che percorso fa".
create or replace function public.trip_stop_times(
  p_trip_id uuid
)
returns table (
  stop_sequence integer,
  stop_id uuid,
  stop_name text,
  latitude double precision,
  longitude double precision,
  arrival_seconds integer,
  departure_seconds integer
)
language sql stable
as $$
  select
    st.stop_sequence,
    s.id as stop_id,
    s.name as stop_name,
    s.latitude,
    s.longitude,
    st.arrival_seconds,
    st.departure_seconds
  from public.stop_times st
  join public.stops s on s.id = st.stop_id
  where st.trip_id = p_trip_id
  order by st.stop_sequence
$$;
