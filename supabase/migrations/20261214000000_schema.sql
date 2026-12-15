-- =====================================================================
-- Sardegna Transit — schema iniziale (GTFS statico + live + preferiti)
-- Migrazione 1: tabelle, PostGIS, indici, RLS
-- =====================================================================

-- PostGIS fuori da public: lo schema extensions non è esposto all'API REST
-- (v. migrazione 20261214001100 e KB Supabase su spatial_ref_sys).
create schema if not exists extensions;
create extension if not exists postgis with schema extensions;

-- ---------------------------------------------------------------------
-- Operatori e feed
-- ---------------------------------------------------------------------

create table public.operators (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  website text,
  created_at timestamptz not null default now()
);

create table public.feeds (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id) on delete cascade,
  source_url text not null,
  feed_type text not null default 'gtfs_static',
  valid_from date,
  valid_until date,
  feed_version text,
  last_downloaded_at timestamptz,
  last_imported_at timestamptz,
  status text not null default 'pending',
  last_error text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Fermate (stops.txt)
-- ---------------------------------------------------------------------

create table public.stops (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id) on delete cascade,
  gtfs_stop_id text not null,
  stop_code text,
  name text not null,
  latitude double precision,
  longitude double precision,
  location geography(point, 4326),
  location_type integer,
  parent_station text,
  wheelchair_boarding boolean,
  created_at timestamptz not null default now(),
  unique (operator_id, gtfs_stop_id)
);

create index stops_location_gix on public.stops using gist (location);
create index stops_name_idx on public.stops (lower(name));
create index stops_operator_idx on public.stops (operator_id);

-- ---------------------------------------------------------------------
-- Linee (routes.txt)
-- ---------------------------------------------------------------------

create table public.routes (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id) on delete cascade,
  gtfs_route_id text not null,
  short_name text,
  long_name text,
  route_type integer not null,
  color text,
  text_color text,
  created_at timestamptz not null default now(),
  unique (operator_id, gtfs_route_id)
);

create index routes_operator_idx on public.routes (operator_id);

-- ---------------------------------------------------------------------
-- Calendari di servizio (calendar.txt / calendar_dates.txt)
-- ---------------------------------------------------------------------

create table public.service_calendars (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id) on delete cascade,
  gtfs_service_id text not null,
  monday boolean not null default false,
  tuesday boolean not null default false,
  wednesday boolean not null default false,
  thursday boolean not null default false,
  friday boolean not null default false,
  saturday boolean not null default false,
  sunday boolean not null default false,
  start_date date not null,
  end_date date not null,
  created_at timestamptz not null default now(),
  unique (operator_id, gtfs_service_id)
);

create table public.calendar_exceptions (
  id bigint generated always as identity primary key,
  operator_id uuid not null references public.operators(id) on delete cascade,
  gtfs_service_id text not null,
  service_date date not null,
  exception_type integer not null, -- 1 = aggiunta, 2 = rimozione
  unique (operator_id, gtfs_service_id, service_date)
);

create index calendar_exceptions_date_idx
  on public.calendar_exceptions (service_date);

-- ---------------------------------------------------------------------
-- Corse (trips.txt)
-- ---------------------------------------------------------------------

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id) on delete cascade,
  route_id uuid not null references public.routes(id) on delete cascade,
  gtfs_trip_id text not null,
  gtfs_service_id text not null,
  headsign text,
  direction_id integer,
  shape_id text,
  wheelchair_accessible boolean,
  created_at timestamptz not null default now(),
  unique (operator_id, gtfs_trip_id)
);

create index trips_route_idx on public.trips (route_id);
create index trips_service_idx on public.trips (operator_id, gtfs_service_id);

-- ---------------------------------------------------------------------
-- Orari di corsa (stop_times.txt)
-- Secondi dalla mezzanotte del giorno di servizio: valori > 86400
-- indicano servizio oltre la mezzanotte e NON vanno troncati.
-- ---------------------------------------------------------------------

create table public.stop_times (
  id bigint generated always as identity primary key,
  operator_id uuid not null references public.operators(id) on delete cascade,
  trip_id uuid not null references public.trips(id) on delete cascade,
  stop_id uuid not null references public.stops(id) on delete cascade,
  stop_sequence integer not null,
  arrival_seconds integer,
  departure_seconds integer,
  stop_headsign text,
  pickup_type integer,
  drop_off_type integer,
  timepoint boolean,
  unique (trip_id, stop_sequence)
);

create index stop_times_stop_idx on public.stop_times (stop_id, departure_seconds);
create index stop_times_trip_idx on public.stop_times (trip_id, stop_sequence);

-- ---------------------------------------------------------------------
-- Tracciati (shapes.txt)
-- ---------------------------------------------------------------------

create table public.shapes (
  id bigint generated always as identity primary key,
  operator_id uuid not null references public.operators(id) on delete cascade,
  gtfs_shape_id text not null,
  pt_sequence integer not null,
  latitude double precision not null,
  longitude double precision not null,
  unique (operator_id, gtfs_shape_id, pt_sequence)
);

create index shapes_id_idx on public.shapes (operator_id, gtfs_shape_id, pt_sequence);

-- ---------------------------------------------------------------------
-- Dati in tempo reale (solo da feed ufficiali GTFS-RT)
-- ---------------------------------------------------------------------

create table public.vehicle_positions (
  id bigint generated always as identity primary key,
  operator_id uuid not null references public.operators(id) on delete cascade,
  vehicle_id text,
  gtfs_trip_id text,
  gtfs_route_id text,
  latitude double precision not null,
  longitude double precision not null,
  bearing double precision,
  position_timestamp timestamptz,
  acquired_at timestamptz not null default now(),
  source text not null default 'gtfs-rt'
);

create index vehicle_positions_trip_idx on public.vehicle_positions (gtfs_trip_id);
create index vehicle_positions_acquired_idx on public.vehicle_positions (acquired_at desc);

create table public.trip_updates (
  id bigint generated always as identity primary key,
  operator_id uuid not null references public.operators(id) on delete cascade,
  gtfs_trip_id text,
  gtfs_route_id text,
  gtfs_stop_id text,
  delay_seconds integer,
  update_timestamp timestamptz,
  acquired_at timestamptz not null default now(),
  source text not null default 'gtfs-rt'
);

create index trip_updates_trip_idx on public.trip_updates (gtfs_trip_id);

create table public.service_alerts (
  id bigint generated always as identity primary key,
  operator_id uuid not null references public.operators(id) on delete cascade,
  external_id text,
  header_text text not null,
  description_text text,
  severity text,
  active_from timestamptz,
  active_until timestamptz,
  raw jsonb,
  acquired_at timestamptz not null default now(),
  source text not null default 'gtfs-rt'
);

-- ---------------------------------------------------------------------
-- Preferiti degli utenti (dati personali: RLS attivo)
-- ---------------------------------------------------------------------

create table public.user_favorites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  favorite_type text not null check (favorite_type in ('stop', 'route', 'itinerary')),
  target_id uuid,
  label text,
  payload jsonb,
  created_at timestamptz not null default now(),
  unique (user_id, favorite_type, target_id)
);

alter table public.user_favorites enable row level security;

create policy "Users read their own favorites"
  on public.user_favorites for select
  using (auth.uid() = user_id);

create policy "Users add their own favorites"
  on public.user_favorites for insert
  with check (auth.uid() = user_id);

create policy "Users update their own favorites"
  on public.user_favorites for update
  using (auth.uid() = user_id);

create policy "Users delete their own favorites"
  on public.user_favorites for delete
  using (auth.uid() = user_id);

-- ---------------------------------------------------------------------
-- Storico importazioni
-- ---------------------------------------------------------------------

create table public.import_runs (
  id uuid primary key default gen_random_uuid(),
  feed_id uuid references public.feeds(id),
  operator_id uuid references public.operators(id),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running', -- running | success | failed
  stops_count integer default 0,
  routes_count integer default 0,
  trips_count integer default 0,
  stop_times_count integer default 0,
  shapes_count integer default 0,
  errors jsonb
);

-- ---------------------------------------------------------------------
-- Accesso in lettura anonimo ai dati pubblici
-- ---------------------------------------------------------------------

alter table public.operators enable row level security;
create policy "Public read operators" on public.operators
  for select using (true);

alter table public.feeds enable row level security;
create policy "Public read feeds" on public.feeds
  for select using (true);

alter table public.stops enable row level security;
create policy "Public read stops" on public.stops
  for select using (true);

alter table public.routes enable row level security;
create policy "Public read routes" on public.routes
  for select using (true);

alter table public.trips enable row level security;
create policy "Public read trips" on public.trips
  for select using (true);

alter table public.stop_times enable row level security;
create policy "Public read stop_times" on public.stop_times
  for select using (true);

alter table public.service_calendars enable row level security;
create policy "Public read calendars" on public.service_calendars
  for select using (true);

alter table public.calendar_exceptions enable row level security;
create policy "Public read calendar exceptions" on public.calendar_exceptions
  for select using (true);

alter table public.shapes enable row level security;
create policy "Public read shapes" on public.shapes
  for select using (true);

alter table public.vehicle_positions enable row level security;
create policy "Public read vehicle positions" on public.vehicle_positions
  for select using (true);

alter table public.trip_updates enable row level security;
create policy "Public read trip updates" on public.trip_updates
  for select using (true);

alter table public.service_alerts enable row level security;
create policy "Public read service alerts" on public.service_alerts
  for select using (true);

alter table public.import_runs enable row level security;
create policy "Public read import runs" on public.import_runs
  for select using (true);
