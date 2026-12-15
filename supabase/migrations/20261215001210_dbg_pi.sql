create or replace function public._dbg_pi(p_stage integer)
returns jsonb language plpgsql volatile as $$
declare t timestamptz; n bigint; r jsonb := '{}';
begin
  t := clock_timestamp();
  if p_stage = 1 then
    with dest as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5'), near_ends as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 25000)
      where s1.id in ('ea5cf696-8965-4599-a6ed-bd703200eeb0', '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5')) select count(*) into n from (select distinct c.stop_id
      from dest dt
      join public.stop_times e on e.stop_id = dt.stop_id
      join public.stop_times c on c.trip_id = e.trip_id and c.stop_sequence < e.stop_sequence
      join near_ends ne on ne.stop_id = c.stop_id
      join public.trips t2 on t2.id = e.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids('2026-12-15'::date))) x;
    r := jsonb_set(r, '{ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
    r := jsonb_set(r, '{conn_n}', to_jsonb(n));
  elsif p_stage = 2 then
    with dest as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5'), near_ends as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 25000)
      where s1.id in ('ea5cf696-8965-4599-a6ed-bd703200eeb0', '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5')), conn_stops as (select distinct c.stop_id
      from dest dt
      join public.stop_times e on e.stop_id = dt.stop_id
      join public.stop_times c on c.trip_id = e.trip_id and c.stop_sequence < e.stop_sequence
      join near_ends ne on ne.stop_id = c.stop_id
      join public.trips t2 on t2.id = e.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids('2026-12-15'::date))) select count(*) into n from (select distinct s2.id as stop_id
      from conn_stops cs
      join public.stops s1 on s1.id = cs.stop_id
      join public.stops s2 on st_dwithin(s2.location, s1.location, 350)) x;
    r := jsonb_set(r, '{ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
    r := jsonb_set(r, '{area_n}', to_jsonb(n));
  elsif p_stage = 3 then
    with orig as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'ea5cf696-8965-4599-a6ed-bd703200eeb0'), dest as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5'), near_ends as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 25000)
      where s1.id in ('ea5cf696-8965-4599-a6ed-bd703200eeb0', '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5')), conn_stops as (select distinct c.stop_id
      from dest dt
      join public.stop_times e on e.stop_id = dt.stop_id
      join public.stop_times c on c.trip_id = e.trip_id and c.stop_sequence < e.stop_sequence
      join near_ends ne on ne.stop_id = c.stop_id
      join public.trips t2 on t2.id = e.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids('2026-12-15'::date))), conn_area as (select distinct s2.id as stop_id
      from conn_stops cs
      join public.stops s1 on s1.id = cs.stop_id
      join public.stops s2 on st_dwithin(s2.location, s1.location, 350))
      select count(*) into n from (select a.trip_id, a.stop_id as from_stop_id, a.departure_seconds as from_seconds,
        b.stop_id as to_stop_id, b.arrival_seconds as to_seconds
      from public.stop_times a
      join orig org on org.stop_id = a.stop_id
      join public.stop_times b on b.trip_id = a.trip_id and b.stop_sequence > a.stop_sequence
      join conn_area ca on ca.stop_id = b.stop_id
      join public.trips t1 on t1.id = a.trip_id
      where a.departure_seconds >= 36000 and a.departure_seconds <= 36000 + 21600
        and (t1.operator_id, t1.gtfs_service_id) in (select * from public.active_service_ids('2026-12-15'::date))
      order by a.departure_seconds
      limit 150) x;
    r := jsonb_set(r, '{ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
    r := jsonb_set(r, '{cand_n}', to_jsonb(n));
  elsif p_stage = 4 then
    with orig as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = 'ea5cf696-8965-4599-a6ed-bd703200eeb0'), dest as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 2000)
      where s1.id = '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5'), near_ends as (select s2.id as stop_id
      from public.stops s1
      join public.stops s2 on st_dwithin(s2.location, s1.location, 25000)
      where s1.id in ('ea5cf696-8965-4599-a6ed-bd703200eeb0', '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5')), conn_stops as (select distinct c.stop_id
      from dest dt
      join public.stop_times e on e.stop_id = dt.stop_id
      join public.stop_times c on c.trip_id = e.trip_id and c.stop_sequence < e.stop_sequence
      join near_ends ne on ne.stop_id = c.stop_id
      join public.trips t2 on t2.id = e.trip_id
      where (t2.operator_id, t2.gtfs_service_id)
          in (select * from public.active_service_ids('2026-12-15'::date))), conn_area as (select distinct s2.id as stop_id
      from conn_stops cs
      join public.stops s1 on s1.id = cs.stop_id
      join public.stops s2 on st_dwithin(s2.location, s1.location, 350)),
         candidates as (select a.trip_id, a.stop_id as from_stop_id, a.departure_seconds as from_seconds,
        b.stop_id as to_stop_id, b.arrival_seconds as to_seconds
      from public.stop_times a
      join orig org on org.stop_id = a.stop_id
      join public.stop_times b on b.trip_id = a.trip_id and b.stop_sequence > a.stop_sequence
      join conn_area ca on ca.stop_id = b.stop_id
      join public.trips t1 on t1.id = a.trip_id
      where a.departure_seconds >= 36000 and a.departure_seconds <= 36000 + 21600
        and (t1.operator_id, t1.gtfs_service_id) in (select * from public.active_service_ids('2026-12-15'::date))
      order by a.departure_seconds
      limit 150)
      select count(*) into n from (select count(*)
      from candidates l1
      join lateral (
        select c.departure_seconds
        from public.stops ct
        join public.stops cs on st_dwithin(cs.location, ct.location, 350)
        join conn_area ca2 on ca2.stop_id = cs.id
        join public.stop_times c on c.stop_id = cs.id
        join public.stop_times e on e.trip_id = c.trip_id and e.stop_sequence > c.stop_sequence
        join dest dt on dt.stop_id = e.stop_id
        join public.trips t2 on t2.id = c.trip_id
        where ct.id = l1.to_stop_id
          and c.stop_id <> 'ea5cf696-8965-4599-a6ed-bd703200eeb0'
          and c.stop_id <> l1.from_stop_id
          and c.departure_seconds >= l1.to_seconds + 180
              + (st_distance(cs.location, ct.location) / 1.35)::integer
          and c.departure_seconds <= l1.to_seconds + 5400
          and (t2.operator_id, t2.gtfs_service_id) in (select * from public.active_service_ids('2026-12-15'::date))
        limit 1
      ) l2 on true
      where l1.to_stop_id <> '4af7ba69-4b9a-438d-8d9b-9f6e7bc9eaf5') x;
    r := jsonb_set(r, '{ms}', to_jsonb((extract(epoch from clock_timestamp()-t)*1000)::int));
    r := jsonb_set(r, '{pairs_n}', to_jsonb(n));
  else
    r := '{}';
  end if;
  return r;
end
$$;
