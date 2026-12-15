-- GTFS-RT TripUpdate.ScheduleRelationship: abilita lo stato "corsa cancellata".
-- La colonna resta NULL finché non esiste un feed GTFS-RT autorizzato:
-- nessun dato visibile cambia finché non arriva una fonte reale.

alter table public.trip_updates add column if not exists schedule_relationship text;

comment on column public.trip_updates.schedule_relationship is 'GTFS-RT TripUpdate.ScheduleRelationship: SCHEDULED, ADDED, CANCELED, MODIFIED. Null = SCHEDULED. Fonte: feed GTFS-RT autorizzato, MAI valorizzato a mano.';
