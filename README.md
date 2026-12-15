# Trasportu e sardigna

**trasportuesardigna.it** — applicazione web per consultare fermate, linee e orari di
autobus e treni in Sardegna, basata sui dataset GTFS ufficiali pubblicati da
[Sardegna Mobilità](https://www.sardegnamobilita.it/open-data) e dagli operatori
(Trenitalia, ARST Cagliari, CTM Cagliari, ATP Sassari).

## Architettura

```
app/        frontend React + Vite + Leaflet (Panoramica, Cerca percorso,
            Partenze, Mappa, Preferiti)
importer/   pipeline GTFS in Python (download -> validazione -> importazione)
supabase/   migrazioni SQL e Edge Functions
.env        credenziali locali (non committare)
```

- **Supabase**: PostgreSQL + PostGIS, Auth, storage degli orari e dei preferiti.
- **Importatore separato**: processa gli archivi GTFS lato server; il browser non
  scarica mai i dataset né avvia importazioni.
- **Importazione transazionale**: ogni feed viene sostituito in un'unica
  transazione; se un controllo fallisce, resta la versione precedente e l'errore
  viene registrato in `import_runs` e `feeds.last_error`.

## Setup

1. **Database**: le migrazioni sono già applicate al progetto Supabase
   `jmnwhdshmcfhhvitktjq` (trasportu-e-sardigna). Per applicarle a un nuovo progetto:

   ```bash
   npx supabase link --project-ref <ref>
   npx supabase db push --remote
   ```

2. **Importare i dati**:

   ```bash
   cd importer
   pip install -r requirements.txt
   python3 download_feeds.py --all    # scarica i feed da importer/feeds.json
   python3 validate_gtfs.py            # controlli prima dell'importazione
   python3 import_gtfs.py --all        # importazione transazionale
   ```

3. **Frontend**:

   ```bash
   cd app
   cp .env.example .env                # VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY
   npm install
   npm run dev                         # http://localhost:5173
   ```

4. **Pubblicazione (già attiva su Cloudflare Pages)**:

   ```bash
   cd app
   npm run build
   printf '/* /index.html 200\n' > dist/_redirects
   npx wrangler pages deploy dist --project-name trasportu-e-sardigna --branch main
   ```

   Sito in produzione: **https://trasportu-e-sardigna.pages.dev** (HTTPS, CDN e
   protezione DDoS di Cloudflare). Il dominio trasportuesardigna.it si collega
   aggiungendo il sito nell'account Cloudflare (dashboard → Add a site, piano
   Free), impostando i nameserver assegnati presso il registrar e poi
   associando il dominio al progetto Pages. In Supabase il dominio è già
   autorizzato (`site_url` e `uri_allow_list`).

## Operatori coperti

Nel database (budget 300 MB, ~160 MB usati):
- **Trenitalia** (treni regionali, dati da Sardegna Mobilità)
- **ARST Cagliari** (dati da arstspa.info, l'open data ufficiale ARST)
- **ATP Sassari**, **ASPO Olbia**, **ATP Nuoro**
- **Linee contributate** (47 operatori locali, dati da Sardegna Mobilità)

In streaming, senza usare il database (cache temporanea in memoria):
- **CTM Cagliari** (3M di orari): l'importatore costruisce un indice binario
  compresso (~25 MB) pubblicato come file statico; l'Edge Function
  `ctm-cache` lo serve su richiesta e lo tiene in cache nell'isolato.
  Aggiornamento: rieseguire `importer/build_ctm_index.py` (dopo
  `download_feeds.py`) e pubblicare di nuovo il frontend.

Nota: ARST non pubblica un GTFS unico regionale: esiste solo il feed
dell'ambito di Cagliari (importato).

## Struttura dei dati

Schema completo GTFS in `supabase/migrations/`: `operators`, `feeds`, `stops`,
`routes`, `service_calendars`, `calendar_exceptions`, `trips`, `stop_times`,
`shapes`, tabelle live (`vehicle_positions`, `trip_updates`, `service_alerts`),
`user_favorites` (RLS attivo) e `import_runs`.

Funzioni RPC: `nearby_stops`, `stops_in_bbox`, `stop_departures` (con logica dei
calendari e degli orari oltre mezzanotte), `search_itineraries`, `overview_stats`.

Edge Functions pubblicate: `feed-status`, `nearby-stops`.

## Limiti dichiarati

- Gli orari sono **programmati** (GTFS statico). Nessun operatore coperto
  fornisce un feed veicolare pubblico: posizioni e ritardi non sono mostrati e
  non vengono mai simulati.
- La ricerca itinerari è un MVP: corse dirette e coincidenze con un cambio,
  senza percorsi a piedi. Per un pianificatore completo è prevista l'integrazione
  di OpenTripPlanner (vedi la guida tecnica in `docs/`).
- Le tabelle live esistono ma sono vuote finché un feed GTFS-RT ufficiale
  accessibile non verrà integrato.

## Fonti dati

- https://www.sardegnamobilita.it/open-data/trenitalia
- https://atpsassari.it (GTFS ATP Sassari)
- https://flashnetctm.miz.it/download/gtfs/estrazione_gtfs.zip (CTM Cagliari)
- https://www.arstspa.info/arst-cagliari-it.zip (ARST Cagliari)

Gli URL sono gestiti in un unico punto: `importer/feeds.json`.
