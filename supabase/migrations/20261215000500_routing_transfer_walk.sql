-- =====================================================================
-- Trasportu e sardigna — routing: coincidenze cross-operatore (walk <= 350 m)
-- Migrazione: estende il ramo «one_transfer» di search_itineraries.
--
-- Problema: la coincidenza richiedeva che la seconda corsa partisse dallo
-- STESSO stop_id di arrivo della prima. Ogni operatore ha però le proprie
-- righe in stops (CTM/ARST/Trenitalia non condividono gli uuid nemmeno per
-- la stessa fermata fisica): nessun percorso combinato (CTM+ARST,
-- ARST+treno, ecc.) veniva mai proposto.
--
-- Fix: la seconda corsa può partire da una fermata entro 350 m a piedi
-- dall'arrivo della prima; il tempo di camminata (~1,35 m/s) viene
-- aggiunto all'attesa minima di coincidenza. Nuovo campo nell'itinerario:
-- transfer_walk_meters (metri del cambio a piedi), usato dal frontend per
-- disegnare la gamba «A piedi» fra le due corse.
-- =====================================================================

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
begin
  -- Corse dirette -------------------------------------------------------
  with
  orig as materialized (
    select s2.id as stop_id,
           round(st_distance(s2.location, s1.location)::numeric) as walk
    from public.stops s1
    join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
    where s1.id = p_origin_stop_id
  ),
  dest as materialized (
    select s2.id as stop_id,
           round(st_distance(s2.location, s1.location)::numeric) as walk
    from public.stops s1
    join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
    where s1.id = p_destination_stop_id
  ),
  o_times as materialized (
    select st.trip_id, st.stop_id, st.departure_seconds, st.stop_sequence,
           o.walk
    from public.stop_times st
    join orig o on o.stop_id = st.stop_id
    where st.departure_seconds is not null
      and st.departure_seconds >= v_depart
      and st.departure_seconds <= v_depart + 43200
  ),
  d_times as materialized (
    select st.trip_id, st.stop_id, st.arrival_seconds, st.stop_sequence,
           d.walk, st.stop_headsign
    from public.stop_times st
    join dest d on d.stop_id = st.stop_id
    where st.arrival_seconds is not null
      and st.arrival_seconds >= v_depart
  ),
  pairs as (
    select distinct on (o.trip_id)
      o.trip_id, o.stop_id as from_stop_id, d.stop_id as to_stop_id,
      o.departure_seconds as depart, d.arrival_seconds as arrive,
      o.walk as origin_walk, d.walk as dest_walk,
      d.stop_headsign
    from o_times o
    join d_times d
      on d.trip_id = o.trip_id and d.stop_sequence > o.stop_sequence
    join public.trips t on t.id = o.trip_id
    where (t.operator_id, t.gtfs_service_id)
        in (select * from public.active_service_ids(p_service_date))
    order by o.trip_id, o.walk, d.walk
  )
  select coalesce(jsonb_agg(leg_order), '[]'::jsonb) into v_direct
  from (
    select jsonb_build_object(
      'type', 'direct',
      'depart_seconds', p.depart,
      'arrive_seconds', p.arrive,
      'duration_seconds', p.arrive - p.depart,
      'origin_walk_meters', p.origin_walk,
      'dest_walk_meters', p.dest_walk,
      'legs', jsonb_build_array(jsonb_build_object(
        'operator_code', opc.code,
        'operator_name', opc.name,
        'route_short_name', r.short_name,
        'route_long_name', r.long_name,
        'route_type', r.route_type,
        'gtfs_trip_id', t.gtfs_trip_id,
        'headsign', coalesce(p.stop_headsign, t.headsign),
        'from_stop_id', p.from_stop_id,
        'from_stop_name', osn.name,
        'from_seconds', p.depart,
        'to_stop_id', p.to_stop_id,
        'to_stop_name', dsn.name,
        'to_seconds', p.arrive
      ))
    ) as leg_order
    from pairs p
    join public.trips t on t.id = p.trip_id
    join public.routes r on r.id = t.route_id
    join public.operators opc on opc.id = t.operator_id
    join public.stops osn on osn.id = p.from_stop_id
    join public.stops dsn on dsn.id = p.to_stop_id
    order by p.depart
    limit 50
  ) direct_rows;

  -- Coincidenze con un cambio: solo se non ci sono corse dirette ---------
  if jsonb_array_length(coalesce(v_direct, '[]'::jsonb)) = 0 then
    with
    orig as (
      select s2.id as stop_id,
             round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = p_origin_stop_id
    ),
    dest as (
      select s2.id as stop_id,
             round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = p_destination_stop_id
    ),
    conn_stops as materialized (
      select distinct c.stop_id
      from public.stop_times c
      join public.stop_times e
        on e.trip_id = c.trip_id and e.stop_sequence > c.stop_sequence
      join dest dt on dt.stop_id = e.stop_id
      join public.trips t2 on t2.id = c.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids(p_service_date))
    ),
    conn_area as materialized (
      select distinct s2.id as stop_id
      from conn_stops cs
      join public.stops s1 on s1.id = cs.stop_id
      join public.stops s2 on st_dwithin(s2.location, s1.location, 350)
    ),
    candidates as (
      select
        a.stop_id as from_stop_id,
        asn.name as from_stop_name,
        a.departure_seconds as from_seconds,
        b.stop_id as to_stop_id,
        bsn.name as to_stop_name,
        b.arrival_seconds as to_seconds,
        org.walk,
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
      join orig org on org.stop_id = a.stop_id
      join public.stop_times b on b.trip_id = a.trip_id and b.stop_sequence > a.stop_sequence
      join conn_area ca on ca.stop_id = b.stop_id
      join public.trips t1 on t1.id = a.trip_id
      join public.routes r1 on r1.id = t1.route_id
      join public.operators oc1 on oc1.id = t1.operator_id
      join public.stops asn on asn.id = a.stop_id
      join public.stops bsn on bsn.id = b.stop_id
      where a.departure_seconds >= v_depart
        and a.departure_seconds <= v_depart + 21600
        and (t1.operator_id, t1.gtfs_service_id)
            in (select * from public.active_service_ids(p_service_date))
      order by a.departure_seconds
      limit 300
    )
    select coalesce(jsonb_agg(leg_order), '[]'::jsonb) into v_transfer
    from (
      select jsonb_build_object(
        'type', 'one_transfer',
        'depart_seconds', l1.from_seconds,
        'arrive_seconds', l2.to_seconds,
        'duration_seconds', l2.to_seconds - l1.from_seconds,
        'transfer_stop_id', l1.to_stop_id,
        'transfer_stop_name', l1.to_stop_name,
        'transfer_walk_meters', l2.transfer_walk,
        'transfer_wait_seconds', l2.from_seconds - l1.to_seconds,
        'origin_walk_meters', l1.walk,
        'dest_walk_meters', l2.walk,
        'legs', jsonb_build_array(l1.leg, l2.leg)
      ) as leg_order
      from candidates l1
      join lateral (
        select
          c.departure_seconds as from_seconds,
          e.arrival_seconds as to_seconds,
          dt.walk,
          round(st_distance(cs.location, ct.location)::numeric) as transfer_walk,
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
        from public.stops ct
        join public.stops cs on st_dwithin(cs.location, ct.location, 350)
        join public.stop_times c on c.stop_id = cs.id
        join public.stop_times e on e.trip_id = c.trip_id and e.stop_sequence > c.stop_sequence
        join dest dt on dt.stop_id = e.stop_id
        join public.trips t2 on t2.id = c.trip_id
        join public.routes r2 on r2.id = t2.route_id
        join public.operators oc2 on oc2.id = t2.operator_id
        join public.stops csn on csn.id = c.stop_id
        join public.stops esn on esn.id = e.stop_id
        where ct.id = l1.to_stop_id
          and c.stop_id <> p_origin_stop_id
          and c.stop_id <> l1.from_stop_id
          and c.departure_seconds >= l1.to_seconds + 180
              + (st_distance(cs.location, ct.location) / 1.35)::integer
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
  end if;

  return jsonb_build_object(
    'date', p_service_date,
    'itineraries', (coalesce(v_direct, '[]'::jsonb) || coalesce(v_transfer, '[]'::jsonb))
  );
end
$$;
