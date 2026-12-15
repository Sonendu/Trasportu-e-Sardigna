create or replace function public._dbg_count_pi()
returns bigint language plpgsql volatile as $$
declare n bigint;
begin
  execute $q$select count(*) into n from ( with
    orig as (
      select s2.id as stop_id,
             round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'ea5cf696-8965-4599-a6ed-bd703200eeb0'
    ),
    dest as (
      select s2.id as stop_id,
             round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5'
    ),
    -- Il cambio d'operatore avviene a piedi (<= 350 m) e ha senso solo vicino
    -- all'origine o alla destinazione: le fermate di coincidenza si
    -- limitano a 25 km da uno dei due capi. Senza questo vincolo il calcolo
    -- di «tutte le fermate da cui si raggiunge la destinazione» spazia su
    -- intere reti urbane e sfora il timeout REST.
    near_ends as materialized (
      select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on
        st_dwithin(s2.location, s1.location, 25000)
      where s1.id in ('ea5cf696-8965-4599-a6ed-bd703200eeb0', '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5')
    ),
    conn_stops as materialized (
      -- dest-first: parte dal cluster destinazione (indice su stop_id)
      select distinct c.stop_id
      from dest dt
      join public.stop_times e on e.stop_id = dt.stop_id
      join public.stop_times c
        on c.trip_id = e.trip_id and c.stop_sequence < e.stop_sequence
      join near_ends ne on ne.stop_id = c.stop_id
      join public.trips t2 on t2.id = e.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids('2026-12-15'::date))
    ),
    conn_area as materialized (
      select distinct s2.id as stop_id
      from conn_stops cs
      join public.stops s1 on s1.id = cs.stop_id
      join public.stops s2 on st_dwithin(s2.location, s1.location, 350)
    ),
    candidates as (
      select
        a.trip_id as trip_id,
        a.stop_id as from_stop_id,
        asn.name as from_stop_name,
        a.departure_seconds as from_seconds,
        b.stop_id as to_stop_id,
        bsn.name as to_stop_name,
        b.arrival_seconds as to_seconds,
        coalesce(b.stop_headsign, t1.headsign) as headsign,
        org.walk as walk,
        opc.code as op_code, opc.name as op_name,
        r1.short_name as route_short, r1.long_name as route_long,
        r1.route_type as route_type,
        t1.gtfs_trip_id as gtfs_trip_id
      from public.stop_times a
      join orig org on org.stop_id = a.stop_id
      join public.stop_times b on b.trip_id = a.trip_id and b.stop_sequence > a.stop_sequence
      join conn_area ca on ca.stop_id = b.stop_id
      join public.trips t1 on t1.id = a.trip_id
      join public.routes r1 on r1.id = t1.route_id
      join public.operators opc on opc.id = t1.operator_id
      join public.stops asn on asn.id = a.stop_id
      join public.stops bsn on bsn.id = b.stop_id
      where a.departure_seconds >= 36000
        and a.departure_seconds <= 36000 + 21600
        and (t1.operator_id, t1.gtfs_service_id)
            in (select * from public.active_service_ids('2026-12-15'::date))
      order by a.departure_seconds
      limit 150
    )
    select coalesce(jsonb_agg(leg_order), '[]'::jsonb) 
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
        'legs', jsonb_build_array(
          jsonb_build_object(
            'operator_code', l1.op_code,
            'operator_name', l1.op_name,
            'route_short_name', l1.route_short,
            'route_long_name', l1.route_long,
            'route_type', l1.route_type,
            'gtfs_trip_id', l1.gtfs_trip_id,
            'headsign', l1.headsign,
            'from_stop_id', l1.from_stop_id,
            'from_stop_name', l1.from_stop_name,
            'from_seconds', l1.from_seconds,
            'to_stop_id', l1.to_stop_id,
            'to_stop_name', l1.to_stop_name,
            'to_seconds', l1.to_seconds
          ),
          jsonb_build_object(
            'operator_code', l2.op_code,
            'operator_name', l2.op_name,
            'route_short_name', l2.route_short,
            'route_long_name', l2.route_long,
            'route_type', l2.route_type,
            'gtfs_trip_id', l2.gtfs_trip_id,
            'headsign', l2.headsign,
            'from_stop_id', l2.from_stop_id,
            'from_stop_name', l2.from_stop_name,
            'from_seconds', l2.from_seconds,
            'to_stop_id', l2.to_stop_id,
            'to_stop_name', l2.to_stop_name,
            'to_seconds', l2.to_seconds
          )
        )
      ) as leg_order
      from candidates l1
      join lateral (
        select
          c.trip_id as trip_id,
          c.stop_id as from_stop_id,
          csn.name as from_stop_name,
          c.departure_seconds as from_seconds,
          e.stop_id as to_stop_id,
          esn.name as to_stop_name,
          e.arrival_seconds as to_seconds,
          coalesce(e.stop_headsign, t2.headsign) as headsign,
          dt.walk as walk,
          round(st_distance(cs.location, ct.location)::numeric) as transfer_walk,
          oc2.code as op_code, oc2.name as op_name,
          r2.short_name as route_short, r2.long_name as route_long,
          r2.route_type as route_type,
          t2.gtfs_trip_id as gtfs_trip_id
        from public.stops ct
        join public.stops cs on st_dwithin(cs.location, ct.location, 350)
        join conn_area ca2 on ca2.stop_id = cs.id
        join public.stop_times c on c.stop_id = cs.id
        join public.stop_times e on e.trip_id = c.trip_id and e.stop_sequence > c.stop_sequence
        join dest dt on dt.stop_id = e.stop_id
        join public.trips t2 on t2.id = c.trip_id
        join public.routes r2 on r2.id = t2.route_id
        join public.operators oc2 on oc2.id = t2.operator_id
        join public.stops csn on csn.id = c.stop_id
        join public.stops esn on esn.id = e.stop_id
        where ct.id = l1.to_stop_id
          and c.stop_id <> 'ea5cf696-8965-4599-a6ed-bd703200eeb0'
          and c.stop_id <> l1.from_stop_id
          and c.departure_seconds >= l1.to_seconds + 180
              + (st_distance(cs.location, ct.location) / 1.35)::integer
          and c.departure_seconds <= l1.to_seconds + 5400
          and (t2.operator_id, t2.gtfs_service_id)
              in (select * from public.active_service_ids('2026-12-15'::date))
        order by c.departure_seconds
        limit 1
      ) l2 on true
      where l1.to_stop_id <> '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5'
      order by l1.from_seconds
      limit 10
    ) transfer_rows ) x;$q$;
  return n;
end
$$;
