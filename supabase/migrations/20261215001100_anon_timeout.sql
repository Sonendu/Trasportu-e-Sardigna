-- =====================================================================
-- Trasportu e sardigna — statement timeout più ampio per il routing
-- PostgREST limita ogni chiamata a ~3 s (statement_timeout del ruolo):
-- il motore di ricerca percorsi anche ottimizzato oscilla intorno ai 3-5 s
-- su coppie con coincidenze. Le query sono già limitate da finestre
-- temporali e limiti di righe: si porta il budget del ruolo anonimo a
-- 15 s (restano protetti i limiti di riga/finestre e l'autenticazione).
-- =====================================================================

alter role anon set statement_timeout = '15s';
alter role authenticated set statement_timeout = '15s';
