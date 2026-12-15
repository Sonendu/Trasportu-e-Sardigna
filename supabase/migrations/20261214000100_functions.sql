-- =====================================================================
-- Sardegna Transit — funzioni di interrogazione
-- Migrazione 2: nearby_stops, stops_in_bbox, stop_departures, search_itineraries
-- =====================================================================

-- ----------------------------------------------------------------------
-- Servizi attivi in una data (calendar + eccezioni)
-- Restituisce gli operator_id/service attivi per la data richiesta.
-- ----------------------------------------------------------------------
create or replace function public.active_service_ids(p_date date)
returns table (operator_id uuid, gtfs_service_id text)
language sql stable
as $$
  -- servizi da calendar.txt attivi per giorno della settimana
  select sc.operator_id, sc.gtfs_service_id
  from public.service_calendars sc
  where p_date between sc.start_date and sc.end_date
    and case extract(isodow from p_date)
          when 1 then sc.monday
          when 2 then sc.tuesday
          when 3 then sc.wednesday
          when 4 then sc.thursday
          when 5 then sc.friday
          when 6 then sc.saturday
          when 7 then sc.sunday
        end
  union
  -- eccezioni di tipo 1 (aggiunte)
  select ce.operator_id, ce.gtfs_service_id
  from public.calendar_exceptions ce
  where ce.service_date = p_date and ce.exception_type = 1
  except
  -- eccezioni di tipo 2 (rimozioni)
  select ce.operator_id, ce.gtfs_service_id
  from public.calendar_exceptions ce
  where ce.service_date = p_date and ce.exception_type = 2
$$;

-- ----------------------------------------------------------------------
-- Fermate vicine a un punto
-- ----------------------------------------------------------------------
create or replace function public.nearby_stops(
  p_latitude double precision,
  p_longitude double precision,
  p_radius_m integer default 800,
  p_limit integer default 30
)
returns table (
  id uuid,
  operator_code text,
  operator_name text,
  gtfs_stop_id text,
  name text,
  latitude double precision,
  longitude double precision,
  distance_meters double precision
)
language sql stable
as $$
  select
    s.id,
    o.code as operator_code,
    o.name as operator_name,
    s.gtfs_stop_id,
    s.name,
    s.latitude,
    s.longitude,
    st_distance(s.location, st_setsrid(st_makepoint(p_longitude, p_latitude), 4326)::geography)::double precision as distance_meters
  from public.stops s
  join public.operators o on o.id = s.operator_id
  where s.location is not null
    and st_dwithin(
      s.location,
      st_setsrid(st_makepoint(p_longitude, p_latitude), 4326)::geography,
      p_radius_m
    )
  order by distance_meters
  limit least(p_limit, 100)
$$;

-- ----------------------------------------------------------------------
-- Fermate all'interno di un bounding box (per la mappa)
-- ----------------------------------------------------------------------
create or replace function public.stops_in_bbox(
  p_min_lat double precision,
  p_min_lon double precision,
  p_max_lat double precision,
  p_max_lon double precision,
  p_limit integer default 500
)
returns table (
  id uuid,
  operator_code text,
  gtfs_stop_id text,
  name text,
  latitude double precision,
  longitude double precision
)
language sql stable
as $$
  select
    s.id,
    o.code as operator_code,
    s.gtfs_stop_id,
    s.name,
    s.latitude,
    s.longitude
  from public.stops s
  join public.operators o on o.id = s.operator_id
  where s.latitude between p_min_lat and p_max_lat
    and s.longitude between p_min_lon and p_max_lon
  order by s.name
  limit least(p_limit, 2000)
$$;

-- ----------------------------------------------------------------------
-- Prossime partenze da una fermata in una data
-- p_from_seconds: secondi dalla mezzanotte del giorno di servizio;
-- se null usa l'ora corrente. Gli orari > 86400 appartengono ancora
-- al giorno di servizio precedente.
-- ----------------------------------------------------------------------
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
      (extract(epoch from now()::time) + 3600)::integer
    )
  order by st.departure_seconds
  limit least(p_limit, 100)
$$;

-- ----------------------------------------------------------------------
-- Ricerca itinerari — MVP (guide §8.3):
--   1. corse dirette origine -> destinazione
--   2. coincidenze con un cambio
-- Limiti dichiarati: nessun calcolo pedonale, nessuna rete ciclabile,
-- non è un pianificatore completo equivalente a quello regionale.
-- ----------------------------------------------------------------------
create or replace function public.search_itineraries(
  p_origin_stop_id uuid,
  p_destination_stop_id uuid,
  p_service_date date default current_date,
  p_depart_after_seconds integer default null,
  p_limit integer default 20
)
returns jsonb
language plpgsql stable
as $$
declare
  v_depart integer default coalesce(
    p_depart_after_seconds,
    (extract(epoch from now()::time) + 0)::integer
  );
  v_direct jsonb;
  v_transfer jsonb;
begin
  -- Corse dirette -------------------------------------------------------
  select coalesce(jsonb_agg(leg_order), '[]'::jsonb) into v_direct
  from (
    select jsonb_build_object(
      'type', 'direct',
      'depart_seconds', o.departure_seconds,
      'arrive_seconds', d.arrival_seconds,
      'duration_seconds', d.arrival_seconds - o.departure_seconds,
      'legs', jsonb_build_array(jsonb_build_object(
        'operator_code', opc.code,
        'operator_name', opc.name,
        'route_short_name', r.short_name,
        'route_long_name', r.long_name,
        'route_type', r.route_type,
        'gtfs_trip_id', t.gtfs_trip_id,
        'headsign', coalesce(d.stop_headsign, t.headsign),
        'from_stop_id', o.stop_id,
        'from_stop_name', osn.name,
        'from_seconds', o.departure_seconds,
        'to_stop_id', d.stop_id,
        'to_stop_name', dsn.name,
        'to_seconds', d.arrival_seconds
      ))
    ) as leg_order
    from public.stop_times o
    join public.stop_times d
      on d.trip_id = o.trip_id and d.stop_sequence > o.stop_sequence
    join public.trips t on t.id = o.trip_id
    join public.routes r on r.id = t.route_id
    join public.operators opc on opc.id = t.operator_id
    join public.stops osn on osn.id = o.stop_id
    join public.stops dsn on dsn.id = d.stop_id
    where o.stop_id = p_origin_stop_id
      and d.stop_id = p_destination_stop_id
      and o.departure_seconds is not null
      and d.arrival_seconds is not null
      and o.departure_seconds >= v_depart
      and (t.operator_id, t.gtfs_service_id)
          in (select * from public.active_service_ids(p_service_date))
    order by o.departure_seconds
    limit least(p_limit, 100)
  ) direct_rows;

  -- Coincidenze con un cambio ------------------------------------------
  select coalesce(jsonb_agg(leg_order), '[]'::jsonb) into v_transfer
  from (
    select jsonb_build_object(
      'type', 'one_transfer',
      'depart_seconds', l1.from_seconds,
      'arrive_seconds', l2.to_seconds,
      'duration_seconds', l2.to_seconds - l1.from_seconds,
      'transfer_stop_id', l1.to_stop_id,
      'transfer_stop_name', l1.to_stop_name,
      'transfer_wait_seconds', l2.from_seconds - l1.to_seconds,
      'legs', jsonb_build_array(l1.leg, l2.leg)
    ) as leg_order
    from (
      select
        a.stop_id as from_stop_id,
        asn.name as from_stop_name,
        a.departure_seconds as from_seconds,
        b.stop_id as to_stop_id,
        bsn.name as to_stop_name,
        b.arrival_seconds as to_seconds,
        jsonb_build_object(
          'operator_code', oc1.code,
          'operator_name', oc1.name,
          'route_short_name', r1.short_name,
          'route_long_name', r1.long_name,
          'route_type', r1.route_type,
          'gtfs_trip_id', t1.gtfs_trip_id,
          'headsign', coalesce(b.stop_headsign, t1.headsign),
          'from_stop_id', a.stop_id,
          'from_stop_name', asn.name,
          'from_seconds', a.departure_seconds,
          'to_stop_id', b.stop_id,
          'to_stop_name', bsn.name,
          'to_seconds', b.arrival_seconds
        ) as leg
      from public.stop_times a
      join public.stop_times b on b.trip_id = a.trip_id and b.stop_sequence > a.stop_sequence
      join public.trips t1 on t1.id = a.trip_id
      join public.routes r1 on r1.id = t1.route_id
      join public.operators oc1 on oc1.id = t1.operator_id
      join public.stops asn on asn.id = a.stop_id
      join public.stops bsn on bsn.id = b.stop_id
      where a.stop_id = p_origin_stop_id
        and a.departure_seconds >= v_depart
        and (t1.operator_id, t1.gtfs_service_id)
            in (select * from public.active_service_ids(p_service_date))
    ) l1
    join lateral (
      select
        c.stop_id as from_stop_id,
        csn.name as from_stop_name,
        c.departure_seconds as from_seconds,
        e.stop_id as to_stop_id,
        esn.name as to_stop_name,
        e.arrival_seconds as to_seconds,
        jsonb_build_object(
          'operator_code', oc2.code,
          'operator_name', oc2.name,
          'route_short_name', r2.short_name,
          'route_long_name', r2.long_name,
          'route_type', r2.route_type,
          'gtfs_trip_id', t2.gtfs_trip_id,
          'headsign', coalesce(e.stop_headsign, t2.headsign),
          'from_stop_id', c.stop_id,
          'from_stop_name', csn.name,
          'from_seconds', c.departure_seconds,
          'to_stop_id', e.stop_id,
          'to_stop_name', esn.name,
          'to_seconds', e.arrival_seconds
        ) as leg
      from public.stop_times c
      join public.stop_times e on e.trip_id = c.trip_id and e.stop_sequence > c.stop_sequence
      join public.trips t2 on t2.id = c.trip_id
      join public.routes r2 on r2.id = t2.route_id
      join public.operators oc2 on oc2.id = t2.operator_id
      join public.stops csn on csn.id = c.stop_id
      join public.stops esn on esn.id = e.stop_id
      where c.stop_id = l1.to_stop_id
        and e.stop_id = p_destination_stop_id
        and c.stop_id <> p_origin_stop_id
        and c.departure_seconds >= l1.to_seconds + 180
        and c.departure_seconds <= l1.to_seconds + 5400
        and (t2.operator_id, t2.gtfs_service_id)
            in (select * from public.active_service_ids(p_service_date))
      order by c.departure_seconds
      limit 1
    ) l2 on true
    where l1.to_stop_id <> p_destination_stop_id
    order by l1.from_seconds
    limit least(p_limit, 100)
  ) transfer_rows;

  return jsonb_build_object(
    'date', p_service_date,
    'itineraries', (v_direct || v_transfer)
  );
end
$$;

-- ----------------------------------------------------------------------
-- Statistiche generali per la panoramica
-- ----------------------------------------------------------------------
create or replace function public.overview_stats()
returns jsonb
language sql stable
as $$
  select jsonb_build_object(
    'operators', (select count(*) from public.operators),
    'stops', (select count(*) from public.stops where location is not null),
    'routes', (select count(*) from public.routes),
    'trips', (select count(*) from public.trips),
    'last_import', (select max(finished_at) from public.import_runs where status = 'success')
  )
$$;
