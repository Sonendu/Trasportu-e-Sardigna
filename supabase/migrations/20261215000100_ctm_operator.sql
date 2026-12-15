-- =====================================================================
-- Sardegna Transit — operatore CTM Cagliari nel modello canonico
--
-- Scopo: portare le fermate CTM nel modello canonico (tabella public.stops)
-- così che compaiano nella ricerca, nella mappa «fermate vicine» e nelle RPC
-- geografiche. Gli ORARI e la board restano fuori dal DB: sono serviti
-- dall'Edge Function ctm-cache (indice binario), perché il feed completo non
-- entra nel budget del database (nessun stop_times/trips CTM).
--
-- Gli ID degli operatori sono stabili: riferimenti esterni (importer, app)
-- dipendono da code = 'ctm'. Migrazione additiva e idempotente.
-- =====================================================================

insert into public.operators (id, code, name, website)
values ('3f1a7c2e-5b49-4d8e-9a21-6c0d4f5b8e77', 'ctm', 'CTM Cagliari', 'https://ctm.cagliari.it')
on conflict (code) do nothing;
