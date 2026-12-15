create or replace function public._dbg_stages()
returns jsonb language plpgsql volatile as $$
declare t timestamptz; n bigint; r jsonb := '{}';
begin
  t := clock_timestamp();
  select count(*) into n from (select s2.id as stop_id, round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'd15f1b51-f18a-453a-8956-81dd4f97a3f6') x; select n into r->>'1';
  r := jsonb_set(r, '{orig_ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
  t := clock_timestamp();
  select count(*) into n from (select s2.id as stop_id, round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'a9c2675d-9edc-4fc9-bb58-a41fb604d7af') x;
  r := jsonb_set(r, '{dest_ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
  r := jsonb_set(r, '{dest_n}', to_jsonb(n));
  t := clock_timestamp();
  with dest as (select s2.id as stop_id, round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'a9c2675d-9edc-4fc9-bb58-a41fb604d7af') select count(*) into n from (select distinct c.stop_id
      from dest dt
      join public.stop_times e on e.stop_id = dt.stop_id
      join public.stop_times c
        on c.trip_id = e.trip_id and c.stop_sequence < e.stop_sequence
      join public.trips t2 on t2.id = e.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids('2026-12-15'::date))) x;
  r := jsonb_set(r, '{conn_ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
  r := jsonb_set(r, '{conn_n}', to_jsonb(n));
  t := clock_timestamp();
  with dest as (select s2.id as stop_id, round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'a9c2675d-9edc-4fc9-bb58-a41fb604d7af'), conn_stops as (select distinct c.stop_id
      from dest dt
      join public.stop_times e on e.stop_id = dt.stop_id
      join public.stop_times c
        on c.trip_id = e.trip_id and c.stop_sequence < e.stop_sequence
      join public.trips t2 on t2.id = e.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids('2026-12-15'::date))) select count(*) into n from (select distinct s2.id as stop_id
      from conn_stops cs
      join public.stops s1 on s1.id = cs.stop_id
      join public.stops s2 on st_dwithin(s2.location, s1.location, 350)) x;
  r := jsonb_set(r, '{area_ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
  r := jsonb_set(r, '{area_n}', to_jsonb(n));
  t := clock_timestamp();
  with orig as (select s2.id as stop_id, round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'd15f1b51-f18a-453a-8956-81dd4f97a3f6'), dest as (select s2.id as stop_id, round(st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'a9c2675d-9edc-4fc9-bb58-a41fb604d7af'), conn_stops as (select distinct c.stop_id
      from dest dt
      join public.stop_times e on e.stop_id = dt.stop_id
      join public.stop_times c
        on c.trip_id = e.trip_id and c.stop_sequence < e.stop_sequence
      join public.trips t2 on t2.id = e.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids('2026-12-15'::date))), conn_area as (select distinct s2.id as stop_id
      from conn_stops cs
      join public.stops s1 on s1.id = cs.stop_id
      join public.stops s2 on st_dwithin(s2.location, s1.location, 350))
    select count(*) into n from (select a.trip_id as trip_id
      from public.stop_times a
      join orig org on org.stop_id = a.stop_id
      join public.stop_times b on b.trip_id = a.trip_id and b.stop_sequence > a.stop_sequence
      join conn_area ca on ca.stop_id = b.stop_id
      where a.departure_seconds >= 36000
        and a.departure_seconds <= 36000 + 21600) x;
  r := jsonb_set(r, '{cand_ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
  r := jsonb_set(r, '{cand_n}', to_jsonb(n));
  return r;
end
$$;
