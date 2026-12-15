-- =====================================================================
-- Trasportu e sardigna — ottimizzazione spazio (budget 300 MB)
-- Migrazione 4: elimina l'indice ridondante su stop_times.
-- Il vincolo unique (trip_id, stop_sequence) copre già le ricerche
-- per corsa: l'indice separato stop_times_trip_idx è duplicato e pesa
-- decine di MB sui feed di grandi dimensioni.
-- =====================================================================

drop index if exists public.stop_times_trip_idx;
