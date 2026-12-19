-- Routing v3: coincidenze «meet in the middle» con 1 e 2 cambi.
--
-- Test del 19/12/2026 su 50 coppie di indirizzi in tutta la Sardegna: solo
-- 19 percorsi trovati. Cause nel ramo «un cambio» precedente:
--   * timeout (57014, 15 s) sulle lunghe distanze (13 casi su 50);
--   * fermata di cambio obbligatoriamente entro 25 km da origine o
--     destinazione (es. Pula -> Villacidro cambia a Cagliari, ~30/50 km);
--   * solo le prime 150 partenze dal cluster di origine (in città finiscono
--     in pochi minuti, tutte nella direzione sbagliata);
--   * attesa al cambio massimo 90 min (le linee rurali passano di rado);
--   * nessun percorso con 2 cambi (paese -> centro -> centro -> paese);
--   * con anche una sola corsa diretta (magari a tarda sera) le coincidenze
--     non venivano nemmeno cercate.
--
-- Nuovo metodo (stesso contratto JSON, più il tipo «two_transfer»):
--   fwd = tutte le fermate raggiungibili con UNA corsa partendo dal cluster
--         di origine (2 km) entro 6 h; bwd = tutte le fermate da cui UNA
--         corsa porta al cluster di destinazione. Il cambio è una coppia di
--         fermate fwd/bwd entro 350 m. Nessun limite di distanza dagli
--         estremi. Due cambi: corsa intermedia fra le fermate vicine a fwd
--         e quelle vicine a bwd. Le soluzioni dominate (parte prima e arriva
--         dopo di un'altra) vengono scartate.
-- Tempi misurati in sola lettura sul DB (cache calda): 0,5-1 s (1 cambio),
-- 0,7-2,5 s (2 cambi); a DB freddo il primo colpo può arrivare a ~9 s.

create or replace function public._itinerary_leg(
  p_trip_id uuid,
  p_from_stop uuid,
  p_from_seconds integer,
  p_to_stop uuid,
  p_to_seconds integer
)
returns jsonb
language sql stable
as $$
  select jsonb_build_object(
    'operator_code', opc.code,
    'operator_name', opc.name,
    'route_short_name', r.short_name,
    'route_long_name', r.long_name,
    'route_type', r.route_type,
    'gtfs_trip_id', t.gtfs_trip_id,
    'headsign', t.headsign,
    'from_stop_id', p_from_stop,
    'from_stop_name', fs.name,
    'from_seconds', p_from_seconds,
    'to_stop_id', p_to_stop,
    'to_stop_name', ts.name,
    'to_seconds', p_to_seconds
  )
  from public.trips t
  join public.routes r on r.id = t.route_id
  join public.operators opc on opc.id = t.operator_id
  join public.stops fs on fs.id = p_from_stop
  join public.stops ts on ts.id = p_to_stop
  where t.id = p_trip_id
$$;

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
  v_two jsonb;
  v_direct_n integer;
begin
  -- Corse dirette (invariato rispetto a 20261216120000) -----------------
  with
  orig as materialized (
    select s2.id as stop_id,
           round(extensions.st_distance(s2.location, s1.location)::numeric) as walk
    from public.stops s1
    join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 2000)
    where s1.id = p_origin_stop_id
  ),
  dest as materialized (
    select s2.id as stop_id,
           round(extensions.st_distance(s2.location, s1.location)::numeric) as walk
    from public.stops s1
    join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 2000)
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
    limit least(p_limit, 50)
  ) direct_rows;

  v_direct_n := jsonb_array_length(coalesce(v_direct, '[]'::jsonb));

  -- Un cambio: cercato anche quando le dirette sono poche (< 4), così chi
  -- ha una sola corsa diretta a tarda sera vede anche le alternative. -----
  if v_direct_n < 4 then
    with
    act as materialized (
      select operator_id, gtfs_service_id
      from public.active_service_ids(p_service_date)
    ),
    orig as materialized (
      select s2.id as stop_id,
             round(extensions.st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 2000)
      where s1.id = p_origin_stop_id
    ),
    dest as materialized (
      select s2.id as stop_id,
             round(extensions.st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 2000)
      where s1.id = p_destination_stop_id
    ),
    board as materialized (
      select distinct on (a.trip_id)
        a.trip_id, a.stop_id, a.stop_sequence, a.departure_seconds, o.walk
      from orig o
      join public.stop_times a
        on a.stop_id = o.stop_id
       and a.departure_seconds between v_depart and v_depart + 21600
      join public.trips t on t.id = a.trip_id
      join act on act.operator_id = t.operator_id
              and act.gtfs_service_id = t.gtfs_service_id
      order by a.trip_id, a.departure_seconds desc
    ),
    fwd as materialized (
      select bd.trip_id, bd.stop_id as from_stop, bd.departure_seconds as dep1,
             bd.walk as walk1, b.stop_id, b.arrival_seconds as arr1
      from board bd
      join public.stop_times b
        on b.trip_id = bd.trip_id and b.stop_sequence > bd.stop_sequence
      where not exists (select 1 from orig o where o.stop_id = b.stop_id)
    ),
    alight as materialized (
      select distinct on (e.trip_id)
        e.trip_id, e.stop_id, e.stop_sequence, e.arrival_seconds, d.walk
      from dest d
      join public.stop_times e
        on e.stop_id = d.stop_id
       and e.arrival_seconds between v_depart and v_depart + 64800
      join public.trips t on t.id = e.trip_id
      join act on act.operator_id = t.operator_id
              and act.gtfs_service_id = t.gtfs_service_id
      order by e.trip_id, e.arrival_seconds
    ),
    bwd as materialized (
      select al.trip_id, c.stop_id, c.departure_seconds as dep2,
             al.stop_id as to_stop, al.arrival_seconds as arr2, al.walk as walk2
      from alight al
      join public.stop_times c
        on c.trip_id = al.trip_id and c.stop_sequence < al.stop_sequence
      where not exists (select 1 from dest d where d.stop_id = c.stop_id)
    ),
    fs as materialized (select distinct stop_id from fwd),
    bs as materialized (select distinct stop_id from bwd),
    pairs as materialized (
      select fs.stop_id as x, s2.id as y,
             round(extensions.st_distance(s1.location, s2.location)::numeric) as dist
      from fs
      join public.stops s1 on s1.id = fs.stop_id
      join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 350)
      join bs on bs.stop_id = s2.id
    ),
    -- solo le righe di fwd/bwd che toccano una fermata di cambio (vedi qy
    -- nel ramo a due cambi: evita nested loop su CTE grandi)
    fwd_x as materialized (
      select f.* from fwd f where f.stop_id in (select x from pairs)
    ),
    bwd_y as materialized (
      select b.* from bwd b where b.stop_id in (select y from pairs)
    ),
    combos as materialized (
      select distinct on (f.trip_id)
        f.trip_id as t1, f.from_stop, f.dep1, f.walk1, f.stop_id as x, f.arr1,
        b.trip_id as t2, b.stop_id as y, b.dep2, b.to_stop, b.arr2, b.walk2,
        p.dist
      from fwd_x f
      join pairs p on p.x = f.stop_id
      join bwd_y b on b.stop_id = p.y
      where b.trip_id <> f.trip_id
        and b.dep2 >= f.arr1 + 180 + (p.dist / 1.35)::integer
        and b.dep2 <= f.arr1 + 10800
      order by f.trip_id, b.arr2, p.dist, b.dep2 desc
    ),
    pareto as (
      select c.* from combos c
      where not exists (
        select 1 from combos o
        where o.dep1 >= c.dep1 and o.arr2 <= c.arr2
          and (o.dep1 > c.dep1 or o.arr2 < c.arr2)
      )
      -- non proporre coincidenze peggiori di una corsa diretta
      and not exists (
        select 1 from jsonb_array_elements(coalesce(v_direct, '[]'::jsonb)) dj
        where (dj->>'depart_seconds')::integer >= c.dep1
          and (dj->>'arrive_seconds')::integer <= c.arr2
      )
    )
    select coalesce(jsonb_agg(obj order by dep1), '[]'::jsonb) into v_transfer
    from (
      select p.dep1, jsonb_build_object(
        'type', 'one_transfer',
        'depart_seconds', p.dep1,
        'arrive_seconds', p.arr2,
        'duration_seconds', p.arr2 - p.dep1,
        'transfer_stop_id', p.x,
        'transfer_stop_name', (select name from public.stops where id = p.x),
        'transfer_walk_meters', p.dist,
        'transfer_walks', jsonb_build_array(p.dist),
        'transfer_wait_seconds', p.dep2 - p.arr1,
        'origin_walk_meters', p.walk1,
        'dest_walk_meters', p.walk2,
        'legs', jsonb_build_array(
          public._itinerary_leg(p.t1, p.from_stop, p.dep1, p.x, p.arr1),
          public._itinerary_leg(p.t2, p.y, p.dep2, p.to_stop, p.arr2)
        )
      ) as obj
      from pareto p
      order by p.dep1
      limit least(p_limit, 30)
    ) transfer_rows;
  end if;

  -- Due cambi: solo se nessuna diretta e nessuna coincidenza singola. ----
  if v_direct_n = 0 and jsonb_array_length(coalesce(v_transfer, '[]'::jsonb)) = 0 then
    with
    act as materialized (
      select operator_id, gtfs_service_id
      from public.active_service_ids(p_service_date)
    ),
    orig as materialized (
      select s2.id as stop_id,
             round(extensions.st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 2000)
      where s1.id = p_origin_stop_id
    ),
    dest as materialized (
      select s2.id as stop_id,
             round(extensions.st_distance(s2.location, s1.location)::numeric) as walk
      from public.stops s1
      join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 2000)
      where s1.id = p_destination_stop_id
    ),
    board as materialized (
      select distinct on (a.trip_id)
        a.trip_id, a.stop_id, a.stop_sequence, a.departure_seconds, o.walk
      from orig o
      join public.stop_times a
        on a.stop_id = o.stop_id
       and a.departure_seconds between v_depart and v_depart + 21600
      join public.trips t on t.id = a.trip_id
      join act on act.operator_id = t.operator_id
              and act.gtfs_service_id = t.gtfs_service_id
      order by a.trip_id, a.departure_seconds desc
    ),
    fwd as materialized (
      select bd.trip_id, bd.stop_id as from_stop, bd.departure_seconds as dep1,
             bd.walk as walk1, b.stop_id, b.arrival_seconds as arr1
      from board bd
      join public.stop_times b
        on b.trip_id = bd.trip_id and b.stop_sequence > bd.stop_sequence
      where not exists (select 1 from orig o where o.stop_id = b.stop_id)
    ),
    alight as materialized (
      select distinct on (e.trip_id)
        e.trip_id, e.stop_id, e.stop_sequence, e.arrival_seconds, d.walk
      from dest d
      join public.stop_times e
        on e.stop_id = d.stop_id
       and e.arrival_seconds between v_depart and v_depart + 64800
      join public.trips t on t.id = e.trip_id
      join act on act.operator_id = t.operator_id
              and act.gtfs_service_id = t.gtfs_service_id
      order by e.trip_id, e.arrival_seconds
    ),
    bwd as materialized (
      select al.trip_id, c.stop_id, c.departure_seconds as dep2,
             al.stop_id as to_stop, al.arrival_seconds as arr2, al.walk as walk2
      from alight al
      join public.stop_times c
        on c.trip_id = al.trip_id and c.stop_sequence < al.stop_sequence
      where not exists (select 1 from dest d where d.stop_id = c.stop_id)
    ),
    bs as materialized (select distinct stop_id from bwd),
    -- arrivo più presto a ogni fermata raggiungibile con la prima corsa
    ea as materialized (
      select distinct on (f.stop_id) f.stop_id, f.arr1, f.trip_id, f.from_stop,
             f.dep1, f.walk1
      from fwd f
      order by f.stop_id, f.arr1, f.dep1 desc
    ),
    -- fermate di salita della corsa intermedia (entro 350 m) e ora minima
    ready as materialized (
      select distinct on (s2.id)
        s2.id as p, ea.stop_id as x,
        round(extensions.st_distance(s1.location, s2.location)::numeric) as d1,
        ea.arr1 + 180 + (extensions.st_distance(s1.location, s2.location) / 1.35)::integer as t_ready
      from ea
      join public.stops s1 on s1.id = ea.stop_id
      join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 350)
      order by s2.id, ea.arr1 + 180 + (extensions.st_distance(s1.location, s2.location) / 1.35)::integer
    ),
    qset as materialized (
      select distinct s2.id as q
      from bs
      join public.stops s1 on s1.id = bs.stop_id
      join public.stops s2 on extensions.st_dwithin(s2.location, s1.location, 350)
    ),
    mid as materialized (
      select distinct on (m1.trip_id, m2.stop_id)
        m1.trip_id as tm, m1.stop_id as p, m1.departure_seconds as depm,
        m2.stop_id as q, m2.arrival_seconds as arrm
      from ready r
      join public.stop_times m1
        on m1.stop_id = r.p
       and m1.departure_seconds between r.t_ready and r.t_ready + 10800
      join public.trips t on t.id = m1.trip_id
      join act on act.operator_id = t.operator_id
              and act.gtfs_service_id = t.gtfs_service_id
      join public.stop_times m2
        on m2.trip_id = m1.trip_id and m2.stop_sequence > m1.stop_sequence
      join qset on qset.q = m2.stop_id
      order by m1.trip_id, m2.stop_id, m1.departure_seconds desc
    ),
    -- coppie (discesa corsa intermedia q -> salita ultima corsa y) calcolate
    -- una sola volta sulle fermate distinte: unire direttamente mid x stops x
    -- bwd faceva scegliere al planner un nested loop su bwd (34k righe verso
    -- Cagliari): 45 s per Bitti -> Cagliari, ora ~1 s.
    qy as materialized (
      select mq.q, sy.id as y,
             round(extensions.st_distance(sq.location, sy.location)::numeric) as d2
      from (select distinct q from mid) mq
      join public.stops sq on sq.id = mq.q
      join public.stops sy on extensions.st_dwithin(sy.location, sq.location, 350)
      join bs on bs.stop_id = sy.id
    ),
    bwd_y as materialized (
      select b.* from bwd b where b.stop_id in (select y from qy)
    ),
    fin as materialized (
      select distinct on (m.tm)
        m.tm, m.p, m.depm, m.q, m.arrm,
        b.trip_id as t3, b.stop_id as y, b.dep2, b.arr2, b.to_stop, b.walk2,
        qy.d2
      from mid m
      join qy on qy.q = m.q
      join bwd_y b on b.stop_id = qy.y
      where b.trip_id <> m.tm
        and b.dep2 >= m.arrm + 180 + (qy.d2 / 1.35)::integer
        and b.dep2 <= m.arrm + 10800
      order by m.tm, b.arr2, b.dep2 desc
    ),
    full_rows as materialized (
      select fin.*, r.x, r.d1, ea.trip_id as t1, ea.from_stop, ea.dep1,
             ea.walk1, ea.arr1
      from fin
      join ready r on r.p = fin.p
      join ea on ea.stop_id = r.x
      where fin.tm <> ea.trip_id and fin.t3 <> ea.trip_id
    ),
    pareto as (
      select c.* from full_rows c
      where not exists (
        select 1 from full_rows o
        where o.dep1 >= c.dep1 and o.arr2 <= c.arr2
          and (o.dep1 > c.dep1 or o.arr2 < c.arr2)
      )
    )
    select coalesce(jsonb_agg(obj order by dep1), '[]'::jsonb) into v_two
    from (
      select distinct on (p.dep1, p.arr2) p.dep1, jsonb_build_object(
        'type', 'two_transfer',
        'depart_seconds', p.dep1,
        'arrive_seconds', p.arr2,
        'duration_seconds', p.arr2 - p.dep1,
        'transfer_stop_id', p.x,
        'transfer_stop_name', (select name from public.stops where id = p.x),
        'transfer_walk_meters', p.d1,
        'transfer_walks', jsonb_build_array(p.d1, p.d2),
        'origin_walk_meters', p.walk1,
        'dest_walk_meters', p.walk2,
        'legs', jsonb_build_array(
          public._itinerary_leg(p.t1, p.from_stop, p.dep1, p.x, p.arr1),
          public._itinerary_leg(p.tm, p.p, p.depm, p.q, p.arrm),
          public._itinerary_leg(p.t3, p.y, p.dep2, p.to_stop, p.arr2)
        )
      ) as obj
      from pareto p
      order by p.dep1, p.arr2
      limit least(p_limit, 10)
    ) two_rows;
  end if;

  return jsonb_build_object(
    'date', p_service_date,
    'itineraries', coalesce(v_direct, '[]'::jsonb)
                   || coalesce(v_transfer, '[]'::jsonb)
                   || coalesce(v_two, '[]'::jsonb)
  );
end;
$$;

grant execute on function public.search_itineraries(uuid, uuid, date, integer, integer) to anon, authenticated;
grant execute on function public._itinerary_leg(uuid, uuid, integer, uuid, integer) to anon, authenticated;
