-- search_itineraries è plpgsql: dopo 5 chiamate sulla stessa connessione
-- Postgres passa al piano GENERICO (parametri sconosciuti) e la ricerca con
-- coincidenze passa da ~0,7 s a 10-50 s (misurato 19/12: chiamate 1-5 ≈0,7 s,
-- dalla 6ª 11-23 s). PostgREST riusa le connessioni, quindi dal sito si
-- finiva quasi sempre in timeout (57014). Forziamo il piano su misura.
alter function public.search_itineraries(uuid, uuid, date, integer, integer)
  set plan_cache_mode = force_custom_plan;
