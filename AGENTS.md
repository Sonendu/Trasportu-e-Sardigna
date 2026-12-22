# AGENTS.md — Trasportu e Sardigna · LEGGERE SEMPRE (risparmio token)

Progetto: pianificatore mobilità Sardegna — trasportuesardigna.it (in produzione).
Regola d'oro: **questo file + `CONTESTO.md` valgono come memoria del progetto.**
Leggi questo file PER INTERO; apri `CONTESTO.md` solo le sezioni che servono
(grep per intestazione `## N.`), non tutto.

## Percorsi
- **Repo codice**: `/Users/alessio/Desktop/RIPREA-REDESIGN/PROGETTO/trasportu-e-sardigna`
  (git, remote GitHub `Sonendu/Trasportu-e-Sardigna`, PUBBLICO: mai segreti nei commit; branch main).
- **Memoria/documenti**: `/Users/alessio/Documents/Sardegna Transit/CONTESTO.md`
  (storia completa per sezioni numerate: §1 info, §5 regole design, §7-17 aggiornamenti).
- Guide alla riscrittura: `RIADATTAMENTO/` in Sardegna Transit (v2 è quella attiva).

## Politica di risparmio token (OBBLIGATORIA)
1. **Tre modelli** (dettagli in `docs/AGENT_POLICY.md` del repo): coordinatore
   GLM alto = pianifica e verifica; esecutore DeepSeek Flash basso = un solo
   compito autosufficiente per sessione (prompt con file+righe+criteri);
   controllore GLM = rivede SOLO il diff (file:riga+gravità, verdetto), max
   1 giro di fix, poi interviene il coordinatore.
2. **Non leggere mai i file interi**: `grep -n` per trovare, poi
   `sed -n 'N,Mp'`/`awk 'NR==N'` con `cut -c1-200` (main.js ha righe
   lunghissime). Prima di ogni output greppato pensa: mi servono davvero?
3. **L'esecutore non legge le guide**: il coordinatore estrae solo i requisiti
   del compito e li incolla nel prompt.
4. **Verifiche meccaniche via shell** (build, grep, curl) NON col modello.
5. **Aggiorna `CONTESTO.md` (nuova sezione `## N.`) a fine lavoro**: è la
   continuità tra sessioni — senza, il lavoro dopo riparte da zero.
6. Output sintetici; niente recaps non richiesti.

## Fatti del progetto (non riscoprirli)
- Frontend: Vite + JS vanilla (NO framework), Leaflet, CSS inline in
  `app/index.html`; `app/src/main.js` (UI, righe lunghe) + `app/src/api.js`
  (adattatore Supabase/edge/Nominatim).
- Dati: Supabase Postgres/PostGIS (ref `jayhcjuufgmtxrtpxwop`). 7 feed GTFS
  importati daily da GitHub Actions `import-feeds` (ore 05:00 CET) con gate
  scaricamenti + validazione + controllo finestra validità (feed scaduto
  scartato da solo, override `--allow-expired`).
- **CTM è completa nel DB e nel routing** (stop_id GTFS vs db_stop_id uuid:
  in api.js `dbStop`/`resolvePointForRouting`); tabellone partenze CTM resta
  via Edge `ctm-cache` (test di parità da fare).
- Realtime: tabelle vuote, NESSUN feed GTFS-RT ufficiale. MAI inventare live
  (stati: programmato/live/stale/cancellata già cablati; `derived_estimate`
  solo con fonte autorizzata). BusOne Proxy: NON attivare senza accordo.
- **Viaggia in continente** (`#continente`, Roma): indice orari fuori DB (release
  GitHub `continente-roma`, workflow `continente-index`) + Edge `continente` con
  GTFS-RT di Roma Mobilità; viaggio A→B con `op=plan` (`router.ts`). Dettagli: `docs/CONTINENTE.md`. Colori orari su tutto
  il sito: verde = live, grigio = programmato (variabili `--time-live/--time-sched`).
- **Grafica 19/12** (online dal 19/12, `main`): interruttore Sardegna/Continente (20/12: il tasto «Roma» è diventato «Continente», valore interno `tes:scope`='roma' invariato; la città si sceglie nella riga «Città» in cima alla sezione, pillole da `CITIES` in `continente-api.js`, per ora solo Roma + «Altre città · in arrivo»)
  nell'intestazione (`data-scope`, `localStorage tes:scope`); lo stesso menu apre le
  sezioni dell'area scelta (`go()`/`CT_TAB` in main.js, `continente.tab()`); barra
  mobile Viaggia/Fermate/Linee/Mappa/Profilo; CSS nel blocco «Nuova grafica» in fondo a
  `<style>`. Bozza: tela Design https://claude.ai/artifact/ERSmwEyYqNFdebHLp5RrQN
- Account: recupero password e link dalle email (`consumeAuthRedirect` in api.js,
  `?token_hash=&type=` o `#access_token=&type=`). Modelli email in
  `supabase/templates/`, istruzioni in `docs/EMAIL_SUPABASE.md` (NON `config push`).
- **Mappe** (19/12 sera): tutti i controlli in `app/src/maptools.js` (`enhanceMap`:
  posizione continua con punto blu e «segui», zoom Ctrl+rotella, schermo intero,
  scala, «Aggiorno…», vista in `tes:map:<key>`). Guida: `docs/MAPPE.md`.
- **Linee preferite**: Sardegna = `user_favorites` tipo `route` (già nello schema,
  serve account), stella nell'elenco e «Le tue linee»; Roma = `ct-favline-<città>`
  locale. Profilo raggruppa Fermate/Linee/Viaggi + «Roma · su questo dispositivo».
- **Estero e stati** (20/12): `country` in `CITIES` (`ITALIA`, `GERMANIA`…), scelta città raggruppata per stato; `geocodeInCity(…, country)` passa `countrycodes`. **Berlino** = VBB GTFS (CC BY 4.0) ritagliato con `bbox` della città (opzione nuova del generatore: tiene solo le linee con corse nel riquadro) + GTFS-RT `production.gtfsrt.vbb.de/data`; elenco vie da Geofabrik `berlin` (confine di livello 4, `TOWN_LEVELS`). Parigi (PRIM IDFM) e Barcellona (TMB) richiedono chiavi gratuite: vanno nei GitHub Secrets, MAI in chat.
- **Colori** (20/12): città con `colors {bg, fg}` in `CITIES` (stemmi: Roma amaranto/oro, Torino azzurro/oro, Milano rosso/bianco); colore a scelta dei preferiti in `app/src/favcolors.js` (`attachFavColor`, chiave locale `tes:favcolors`, solo sul dispositivo). Cambio città = ricarica sulla stessa scheda (`ct-tab-reload` in sessionStorage).
- **Menu della linea e collegamenti** (20/12): toccare una linea (elenco, «Le tue linee», Profilo, «Linee che passano qui» e numeri di linea nel tabellone della fermata; Sardegna e Continente) apre `askLineView` (`app/src/linemenu.js`, `<dialog>` a foglio su telefono): «Mostra percorso» / «Fermate della linea» / «Orari di partenza»; nel dettaglio interruttore `mountModeSwitch` e `data-mode=route|stops|times`. Dalla fermata la linea si apre con `ctx {stopId, stopName}`: direzione che serve la fermata, fermata evidenziata (★ / «La tua fermata»), orario che parte da lì. Fermata nell'elenco o nel popup della mappa → tabellone della fermata (Sardegna: `stopById` in api.js, stesso formato della ricerca); «Orari» accanto alla fermata → orario della linea da lì. Linea da una partenza sarda: `lineFromTrip`. Roma senza shape: tracciato tra le fermate. `initContinente({onTab})` tiene allineata la barra in basso.
- **Lingue** (20/12): it (base) + en, es, fr, de, pt (pt-BR), zh (zh-CN). `app/src/i18n.js` traduce al volo nel DOM (nodi di testo + placeholder/aria-label/title/alt, anche creati dopo, MutationObserver attivo solo se lingua ≠ it); dizionari `app/src/i18n/<lingua>.json` `{s:{it:trad}, p:[[modello {0}, trad]]}` caricati a richiesta; testi `${…}` = modelli; «A · B» tradotto a pezzi. Lingua: `tes:lang`, altrimenti lingua del browser. Selettori: globo nell'intestazione (computer), «Lingua · Language» in Profilo, Impostazioni e piè di pagina. **Testi nuovi dell'interfaccia**: `python3 importer/i18n_build.py extract DIR` → tradurre `DIR/items.json` in `DIR/out/<lingua>.json` (stessi id, segnaposto uguali) → `python3 importer/i18n_build.py build DIR`. Escludere un elemento: `translate="no"`. Documenti legali solo in italiano.
- **Linee dalle tappe del viaggio** (21/12): in Viaggia (Sardegna e Continente) ogni tappa in mezzo ha il numero di linea cliccabile e il pulsante «Linea X: percorso, fermate e orari» → stesso menu della linea, aperto dalla fermata di salita (`start_stop_id` / `l.from.id`); le fermate della tappa («Mostra le fermate») aprono il tabellone (`openTripStop` + `stopByGtfs` in Sardegna; in Continente servono gli `id` delle fermate nelle tappe, aggiunti in `router.ts`, Edge da ripubblicare).
- **Ordine dei preferiti** (21/12): `app/src/favsort.js` — «Più vicini» / «Nome» / «Più recenti», scelta unica per tutti gli elenchi (Profilo, «Le tue linee», «Le mie fermate» e linee di Continente) in `tes:favsort`. Posizione letta senza chiedere solo se il permesso è già concesso (anche quando viene concesso dopo: `permissions.onchange`), altrimenti dal gesto (scelta o pulsante «Usa la mia posizione»); aggiornata ogni 2 min. Distanza = fermata / partenza del viaggio / fermata più vicina della linea (punti caricati una volta per sessione: `apiLineDetail`, `api.line`, `api.board`). Data di inserimento: `savedAt` (Sardegna) e `t` (Continente) dai nuovi salvataggi; i vecchi seguono l'ordine dell'elenco.
- Ogni nuova chiave locale o uso della posizione va riportato in privacy §2.4/§11 e
  cookie §2/§4 (`app/public/documenti-legali/pagine/`).
- **Treni a Roma** (20/12): Trenitalia R/RV dell'area di Roma nell'indice `continente-roma`
- **Torino e Milano** (20/12): città in `importer/continente.json` (+ `CITIES` in `continente-api.js` e nell'Edge, matrice del workflow `continente-index`). Torino = GTT GTFS + GTFS-RT (`percorsieorari.gtt.to.it/das_gtfsrt/*.aspx`, URL da Transitland Atlas) + Trenitalia; **licenza GTT: citare «GTT S.p.A. – Gruppo Torinese Trasporti» con link, VIETATO uso commerciale (pubblicità, servizi a pagamento) senza autorizzazione scritta**. Milano = ATM via Comune di Milano (CC BY 4.0), **nessun tempo reale aperto** → `realtime: false`, solo orari grigi. Opzioni città: `clean_names` (nomi fermate/destinazioni leggibili), `metro_prefix` («3»→«M3»). Studio delle altre città e licenze: doc di progetto `claude/STUDIO-nuove-citta-continente.md`; Napoli ANM = IODL 2.0 (Transitland), richieste di licenza inviate ad ANM e Trenord il 20/12.
  via `extra_feeds` (conversione GTFS di terzi del NeTEx NAP, CC BY 4.0 → attribuzione
  obbligatoria). Nessun tempo reale per i treni. Dettagli: `docs/CONTINENTE.md`.
- **Suggerimenti tolleranti agli errori** (20/12): elenco vie/luoghi OSM in
  `app/public/geo/*.json` (workflow mensile `places-index`), ricerca nel browser
  (`placeindex.js`, `localGeo` in api.js) prima di Nominatim. Fermate Roma fuzzy nell'Edge;
  Sardegna con RPC `search_stops_fuzzy` (migrazione). Guida: `docs/RICERCA_LUOGHI.md`.
- **Sicurezza** (23/12): `docs/SICUREZZA.md`. CSP in `app/public/_headers` (niente script inline;
  nuovi servizi esterni da aggiungere lì), `esc()` nei popup/tooltip Leaflet, tabelle nuove con RLS + `grant` espliciti.
- Nominatim: cache/coda già conformi alla policy (max 1 req/s, viewbox
  Sardegna): NON aggiungere chiamate fuori da `geocodePlaces`, `geocodeInCity` e `localGeo` (stessa coda).
- Orari: Europe/Rome, mai troncare >24h (etichetta «+1»).
- Preferiti richiedono account (`saveGuard`).

## Comandi rapidi (verifica/deploy)
- Build: `cd .../trasportu-e-sardigna/app && npm run build`
- Deploy Cloudflare Pages: `npx wrangler pages deploy dist --project-name
  trasportu-e-sardigna --branch main --commit-dirty=true` (cache HTML: il
  dominio può servire il bundle vecchio per ~20 s dopo il deploy).
- Pipeline feed: tab Actions → import-feeds → Run workflow, oppure
  `gh workflow run import-feeds --repo Sonendu/Trasportu-e-Sardigna`.
- Migrazioni: `npx -y supabase db push --remote=jayhcjuufgmtxrtpxwop --yes`.
- Segreti: MAI in chat/repo. Sono in `.env` (repo, gitignorato) e nei GitHub
  Secrets (`SUPABASE_DB_URL`; NB `gh secret set` legge TUTTO lo stdin).
- DOMANDE vere di deploy/push/migrazioni remote: chiedi prima all'utente
  indicando blast radius in una riga.

## Gotcha noti
- `main.js`: righe singole lunghissime (grep con `cut -c1-N` per leggerle).
- Il dominio trasportuesardigna.it era bloccato (503/CNAME): RISOLTO il
  15/12/2026. Se rifa capolino: pannello DNS Cloudflare.
- Scadenze feed (log 18/12): ASPO Olbia 31/12/2026 (unico in scadenza),
  CTM 31/01/2027, Trenitalia 12/06/2027, ATP Nuoro 31/12/2027, ARST senza
  data fine. Dal §25 un feed scaduto viene SCARTATO da solo (gli altri si
  importano, job rosso + elenco nel Report): non blocca più tutta la pipeline.
- `ctm-cache` va testata DAL BROWSER (preflight CORS): curl non basta (§25).
- `import_ctm_stops.py` è uno strumento MANUALE legacy (il feed CTM è
  importato per intero dalla pipeline).
- OTP2: RIMANDATO (decisione salvata in `docs/OTP2_FUTURO.md` del repo).
- Redesign «home Transit» del 15/12: stato REVERTUTO su richiesta dell'utente
  (codice al commit 8627a0c se si vuole riprendere).
