-- =====================================================================
-- Sardegna Transit — correzioni funzioni
-- Migrazione 3: stop_departures parte dall'ora corrente (non +1h)
-- =====================================================================

create or replace function public.stop_departures(
  p_stop_id uuid,
  p_service_date date default current_date,
  p_from_seconds integer default null,
  p_limit integer default 20
)
returns table (
  trip_id uuid,
  gtfs_trip_id text,
  headsign text,
  route_short_name text,
  route_long_name text,
  route_type integer,
  route_color text,
  operator_code text,
  operator_name text,
  departure_seconds integer,
  is_after_midnight boolean
)
language sql stable
as $$
  select
    t.id as trip_id,
    t.gtfs_trip_id,
    coalesce(st.stop_headsign, t.headsign) as headsign,
    r.short_name as route_short_name,
    r.long_name as route_long_name,
    r.route_type,
    r.color as route_color,
    o.code as operator_code,
    o.name as operator_name,
    st.departure_seconds,
    (st.departure_seconds >= 86400) as is_after_midnight
  from public.stop_times st
  join public.trips t on t.id = st.trip_id
  join public.routes r on r.id = t.route_id
  join public.operators o on o.id = t.operator_id
  where st.stop_id = p_stop_id
    and st.departure_seconds is not null
    and st.pickup_type is distinct from 1
    and (t.operator_id, t.gtfs_service_id)
        in (select * from public.active_service_ids(p_service_date))
    and st.departure_seconds >= coalesce(
      p_from_seconds,
      (extract(epoch from now()::time))::integer
    )
  order by st.departure_seconds
  limit least(p_limit, 100)
$$;
