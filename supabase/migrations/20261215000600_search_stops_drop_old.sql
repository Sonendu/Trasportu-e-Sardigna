-- =====================================================================
-- Trasportu e sardigna — search_stops: rimuove la firma vecchia
-- La 20261215000300 ha creato search_stops(text,integer,text[]) ma la
-- create or replace con firma diversa lascia in vita anche la
-- search_stops(text,integer): PostgREST non risolve l'overload
-- (PGRST203). Si elimina la firma a due parametri.
-- =====================================================================

drop function if exists public.search_stops(text, integer);
