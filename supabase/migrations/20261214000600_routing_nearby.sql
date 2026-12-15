-- =====================================================================
-- Trasportu e sardigna — routing con fermate vicine + fuso orario
-- Migrazione 7:
--   1. search_itineraries considera le fermate entro RAGGIO_M metri da
--      origine e destinazione (trasferimenti a piedi realistici):
--      prima cercava coincidenze solo tra le due fermate esatte.
--   2. stop_departures usa l'ora italiana (Europe/Rome) come default
--      invece dell'ora UTC del server.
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
      (extract(epoch from (now() at time zone 'Europe/Rome')::time))::integer
    )
  order by st.departure_seconds
  limit least(p_limit, 100)
$$;

-- ---------------------------------------------------------------------
-- Routing con cluster di fermate vicine
-- ---------------------------------------------------------------------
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
    (extract(epoch from (now() at time zone 'Europe/Rome')::time))::integer
  );
  v_direct jsonb;
  v_transfer jsonb;
  v_origin_walk double precision;
  v_dest_walk double precision;
begin
  -- Corse dirette: origine/destinazione espandono alle fermate vicine ----
  select coalesce(jsonb_agg(leg_order), '[]'::jsonb) into v_direct
  from (
    select jsonb_build_object(
      'type', 'direct',
      'depart_seconds', o.departure_seconds,
      'arrive_seconds', d.arrival_seconds,
      'duration_seconds', d.arrival_seconds - o.departure_seconds,
      'origin_walk_meters', round(st_distance(osel.location, ostop.location)::numeric),
      'dest_walk_meters', round(st_distance(dsel.location, dstop.location)::numeric),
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
    join public.stops ostop on ostop.id = o.stop_id
    join public.stops dstop on dstop.id = d.stop_id
    join public.stops osel on osel.id = p_origin_stop_id
    join public.stops dsel on dsel.id = p_destination_stop_id
    where o.departure_seconds is not null
      and d.arrival_seconds is not null
      and o.departure_seconds >= v_depart
      and st_dwithin(ostop.location, osel.location, 1000)
      and st_dwithin(dstop.location, dsel.location, 1000)
      and (t.operator_id, t.gtfs_service_id)
          in (select * from public.active_service_ids(p_service_date))
    order by o.departure_seconds
    limit least(p_limit, 100)
  ) direct_rows;

  -- Coincidenze con un cambio (cluster su tutti i punti) ----------------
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
      'origin_walk_meters', l1.origin_walk_meters,
      'dest_walk_meters', l2.dest_walk_meters,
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
        round(st_distance(osel.location, ostop.location)::numeric) as origin_walk_meters,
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
      join public.stops ostop on ostop.id = a.stop_id
      join public.stops osel on osel.id = p_origin_stop_id
      where st_dwithin(ostop.location, osel.location, 1000)
        and a.departure_seconds >= v_depart
        and (t1.operator_id, t1.gtfs_service_id)
            in (select * from public.active_service_ids(p_service_date))
    ) l1
    join lateral (
      select
        c.stop_id as from_stop_id,
        c.departure_seconds as from_seconds,
        e.stop_id as to_stop_id,
        e.arrival_seconds as to_seconds,
        round(st_distance(dsel.location, estop.location)::numeric) as dest_walk_meters,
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
      join public.stops estop on estop.id = e.stop_id
      join public.stops dsel on dsel.id = p_destination_stop_id
      where st_dwithin(estop.location, dsel.location, 1000)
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
