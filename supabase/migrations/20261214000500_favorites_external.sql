-- =====================================================================
-- Trasportu e sardigna — preferiti per fermate esterne (CTM)
-- Migrazione 6: le fermate servite in streaming (CTM) non hanno una
-- riga nella tabella stops: target_id diventa nullable e i dati della
-- fermata vanno nel campo payload.
-- =====================================================================

alter table public.user_favorites alter column target_id drop not null;
