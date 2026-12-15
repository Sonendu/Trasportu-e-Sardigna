# Sardegna Transit
## Guida tecnica per realizzare un'applicazione web di trasporto pubblico con Supabase

**Obiettivo:** trasformare il prototipo Sardegna Transit in un'applicazione web utilizzabile per consultare fermate, linee, orari e itinerari di autobus e treni in Sardegna, aggiungendo il monitoraggio in tempo reale dove esistono feed ufficiali accessibili.

**Architettura consigliata:** frontend web + Supabase (PostgreSQL, Auth, Realtime, Edge Functions e Cron) + pipeline di importazione GTFS + motore di routing.

---

## 1. Cosa deve fare l'applicazione

L'applicazione dovrebbe avere cinque sezioni principali:

1. **Panoramica:** mappa della Sardegna, fermate vicine, linee e avvisi di servizio.
2. **Cerca percorso:** itinerari tra due località, combinando autobus e treni e mostrando cambi, tempi di attesa e tratti a piedi.
3. **Partenze:** partenze programmate da una fermata, ordinate per orario.
4. **Mappa:** visualizzazione delle fermate e dei percorsi delle linee; posizione dei mezzi solo quando è disponibile un dato live attendibile.
5. **Preferiti:** fermate, linee e percorsi salvati dall'utente.

### Distinzione fondamentale: orari e dati live

- **GTFS statico** descrive fermate, linee, corse, calendari e orari programmati.
- **GTFS-Realtime (GTFS-RT)** può contenere aggiornamenti delle corse, posizioni dei veicoli e avvisi di servizio.
- Un dataset GTFS statico non permette, da solo, di conoscere la posizione corrente di un autobus o un ritardo reale.

L'interfaccia deve indicare chiaramente se un'informazione è programmata, aggiornata da un feed live o non disponibile. Non mostrare mai posizioni o ritardi simulati come se fossero reali.

---

## 2. Architettura raccomandata

```text
                    FONTI UFFICIALI
       Sardegna Mobilità / operatori / feed GTFS-RT
                         |
                         v
              PIPELINE DI IMPORTAZIONE
       download -> verifica -> parsing -> normalizzazione
                         |
             +-----------+-----------+
             |                       |
             v                       v
       GTFS statico             GTFS-Realtime
             |                       |
             v                       v
       PostgreSQL              Edge Function /
       con PostGIS             servizio di ingestione
             |                       |
             +-----------+-----------+
                         |
                         v
                    SUPABASE
        Database / Auth / Storage / Realtime / Cron
                         |
                         v
                 API e motore itinerari
                         |
                         v
                FRONTEND SARDegna TRANSIT
           Mappa / Partenze / Ricerca / Preferiti
```

### Componenti

| Componente | Responsabilità |
|---|---|
| Frontend React + Vite o Next.js | Interfaccia desktop e mobile |
| Supabase Database | Dati normalizzati di fermate, linee e orari |
| PostGIS | Coordinate e interrogazioni geografiche |
| Supabase Auth | Account e preferiti degli utenti |
| Supabase Realtime | Aggiornamenti ai client per avvisi e dati live |
| Supabase Edge Functions | API leggere, integrazioni e operazioni pianificate |
| Supabase Cron | Avvio periodico delle sincronizzazioni |
| Importatore GTFS | Scaricamento e caricamento dei file GTFS |
| Motore di routing | Calcolo degli itinerari e delle coincidenze |
| OpenStreetMap + Leaflet/MapLibre | Cartografia e visualizzazione delle linee |

**Nota:** Supabase è il backend e il database, non è automaticamente un motore di calcolo degli itinerari. Per un routing multimodale affidabile è preferibile integrare un motore dedicato, ad esempio OpenTripPlanner, oppure sviluppare un servizio specifico. Una semplice query SQL non è sufficiente per gestire bene coincidenze, calendari, trasferimenti e tempi di percorrenza.

---

## 3. Prima fase: preparare Supabase

### 3.1 Collegare il progetto

1. Crea un progetto su [Supabase](https://supabase.com/), oppure collega il progetto già esistente.
2. Apri il Dashboard del progetto.
3. Verifica di poter accedere a **Database**, **SQL Editor**, **Authentication**, **Edge Functions** e **Logs**.
4. Conserva in un file `.env` locale le credenziali pubbliche necessarie al frontend.
5. Non inserire mai nel codice frontend la `service_role key`, una chiave segreta o la password del database.

Se utilizzi l'integrazione Supabase di ChatGPT, collegala dall'interfaccia ufficiale. Non incollare password o chiavi segrete nella conversazione.

### 3.2 Abilitare PostGIS

Nel Dashboard Supabase, apri **Database → Extensions**, cerca `postgis` e abilitala.

PostGIS permette di:
- cercare le fermate vicine a una posizione;
- ordinare le fermate per distanza;
- gestire geometrie e percorsi;
- interrogare dati geografici in modo efficiente.

### 3.3 Struttura del progetto locale

Una possibile organizzazione:

```text
sardegna-transit/
├── app/
│   ├── src/
│   │   ├── components/
│   │   ├── pages/
│   │   ├── maps/
│   │   ├── services/
│   │   └── styles/
│   └── package.json
├── importer/
│   ├── download_feeds.py
│   ├── validate_gtfs.py
│   ├── import_gtfs.py
│   └── requirements.txt
├── supabase/
│   ├── migrations/
│   └── functions/
│       ├── feed-status/
│       ├── ingest-realtime/
│       └── nearby-stops/
├── docs/
└── .env.example
```

Il frontend, l'importatore e le funzioni Supabase devono rimanere separati: così un problema nell'importazione degli orari non blocca l'interfaccia.

---

## 4. Seconda fase: recuperare i dati ufficiali

### 4.1 Portale regionale

Il punto di partenza è la sezione Open Data di Sardegna Mobilità:

- [Open Data ARST](https://www.sardegnamobilita.it/open-data/arst)
- [Open Data Trenitalia](https://www.sardegnamobilita.it/open-data/trenitalia)
- [Open Data fermate e percorsi](https://www.sardegnamobilita.it/open-data/fermate)
- [Quadri orari](https://www.sardegnamobilita.it/open-data/quadri-orari)
- [Open Data linee contributate](https://www.sardegnamobilita.it/open-data/linee-contributate)

Tra i dataset pubblicati dal portale figurano quadri orari GTFS per diversi operatori, tra cui ARST, CTM, ASPO, ATP Sassari, ATP Nuoro, Trenitalia e linee contributate. La presenza di un dataset nella pagina non garantisce che ogni feed sia sempre aggiornato o valido: controlla sempre data di inizio e fine validità, data di modifica e file effettivamente scaricabile.

### 4.2 Cosa contiene un archivio GTFS

Un archivio GTFS statico è normalmente un file ZIP con file CSV testuali:

| File | Contenuto |
|---|---|
| `agency.txt` | Aziende e operatori |
| `stops.txt` | Fermate e coordinate |
| `routes.txt` | Linee |
| `trips.txt` | Corse |
| `stop_times.txt` | Orari di passaggio alle fermate |
| `calendar.txt` | Giorni di servizio |
| `calendar_dates.txt` | Eccezioni e variazioni del calendario |
| `shapes.txt` | Geometria del percorso, se fornita |
| `feed_info.txt` | Informazioni e validità del feed, se fornite |
| `transfers.txt` | Regole di trasferimento, se fornite |

Non tutti i feed contengono necessariamente tutti i file opzionali.

### 4.3 Registro dei feed

Prima di importare i dati, crea un registro degli operatori e dei feed. Per ogni feed conserva:

- nome operatore;
- URL ufficiale di origine;
- formato;
- data e ora dell'ultimo download;
- data di validità del feed;
- esito dell'ultima validazione;
- numero di fermate, linee, corse e orari importati;
- eventuale errore.

Non codificare gli URL dei dataset in più punti del programma: mantienili in un'unica configurazione amministrabile.

### 4.4 Controlli prima dell'importazione

Ogni archivio deve essere controllato prima di modificare i dati pubblicati:

1. verifica che il download sia riuscito;
2. verifica che il file ZIP sia leggibile;
3. controlla la presenza di `stops.txt`, `routes.txt`, `trips.txt` e `stop_times.txt`;
4. controlla le colonne obbligatorie e i riferimenti tra file;
5. verifica coordinate e orari;
6. controlla la validità temporale;
7. registra un rapporto di importazione.

Se un feed non supera i controlli, conserva la versione precedente e registra l'errore. Non cancellare i dati funzionanti per sostituirli con un archivio incompleto.

---

## 5. Terza fase: progettare il database

La struttura seguente è una base di partenza. I dati GTFS devono mantenere gli identificativi originali, associati all'operatore, perché due aziende possono utilizzare lo stesso ID per entità diverse.

### 5.1 Tabelle principali

| Tabella | Scopo |
|---|---|
| `operators` | Aziende di trasporto |
| `feeds` | URL, validità e stato dei feed |
| `stops` | Fermate e stazioni |
| `routes` | Linee |
| `trips` | Corse |
| `stop_times` | Orari di ogni corsa alle fermate |
| `service_calendars` | Giorni di servizio |
| `calendar_exceptions` | Eccezioni ai calendari |
| `shapes` | Tracciati delle linee |
| `vehicle_positions` | Posizioni dei mezzi ricevute da feed live |
| `trip_updates` | Aggiornamenti e ritardi |
| `service_alerts` | Avvisi di servizio |
| `user_favorites` | Preferiti degli utenti |
| `import_runs` | Storico delle importazioni |

### 5.2 Regole di progettazione

- Usa una chiave primaria interna (`id`) e conserva gli ID GTFS originali in campi dedicati.
- Associa ogni entità al relativo operatore o feed.
- Crea indici su `stop_id`, `route_id`, `trip_id`, `service_id` e sugli orari utilizzati nelle ricerche.
- Usa `timestamptz` per gli istanti assoluti e conserva correttamente il fuso orario del servizio.
- Gli orari GTFS possono superare `24:00:00`: non convertirli ingenuamente in un orario di orologio senza considerare la data di servizio.
- Per le coordinate usa PostGIS (`geography(Point, 4326)` o una rappresentazione geometrica adeguata).
- Evita di memorizzare più volte gli stessi dati statici per ogni utente.

### 5.3 SQL iniziale di esempio

Questo SQL crea alcune tabelle fondamentali. È uno schema iniziale, non ancora l'intero modello GTFS.

```sql
create extension if not exists postgis;

create table public.operators (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  website text,
  created_at timestamptz not null default now()
);

create table public.feeds (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id),
  source_url text not null,
  feed_type text not null default 'gtfs_static',
  valid_from date,
  valid_until date,
  last_downloaded_at timestamptz,
  last_imported_at timestamptz,
  status text not null default 'pending',
  last_error text,
  created_at timestamptz not null default now()
);

create table public.stops (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id),
  gtfs_stop_id text not null,
  name text not null,
  latitude double precision,
  longitude double precision,
  location geography(point, 4326),
  created_at timestamptz not null default now(),
  unique (operator_id, gtfs_stop_id)
);

create index stops_location_gix
  on public.stops using gist (location);

create index stops_name_idx
  on public.stops (name);

create table public.routes (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id),
  gtfs_route_id text not null,
  short_name text,
  long_name text,
  route_type integer,
  unique (operator_id, gtfs_route_id)
);

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid not null references public.operators(id),
  route_id uuid not null references public.routes(id),
  gtfs_trip_id text not null,
  service_id text not null,
  headsign text,
  direction_id integer,
  unique (operator_id, gtfs_trip_id)
);

create table public.stop_times (
  id bigint generated always as identity primary key,
  trip_id uuid not null references public.trips(id) on delete cascade,
  stop_id uuid not null references public.stops(id),
  stop_sequence integer not null,
  arrival_seconds integer,
  departure_seconds integer,
  pickup_type integer,
  drop_off_type integer,
  unique (trip_id, stop_sequence)
);

create index stop_times_stop_idx
  on public.stop_times (stop_id);

create index stop_times_trip_idx
  on public.stop_times (trip_id, stop_sequence);

create table public.user_favorites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  favorite_type text not null,
  target_id uuid not null,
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

create policy "Users delete their own favorites"
on public.user_favorites for delete
using (auth.uid() = user_id);
```

**Attenzione:** prima di eseguire questo SQL su un progetto Supabase già utilizzato, verifica che non esistano tabelle o policy con gli stessi nomi. Applica le modifiche con migrazioni versionate e testale prima in un ambiente di sviluppo.

Per completare il modello occorre aggiungere calendari, eccezioni, shapes, aggiornamenti live, avvisi e una gestione robusta delle versioni dei feed. È preferibile farlo con migrazioni successive, non con un unico script enorme.

---

## 6. Quarta fase: importare i GTFS

### 6.1 Perché serve un importatore separato

I file GTFS possono contenere moltissime righe, soprattutto in `stop_times.txt`. Non è opportuno scaricare e caricare interi archivi dal browser o inviare migliaia di richieste singole a Supabase.

La soluzione consigliata è un importatore Python eseguito come processo server-side o job dedicato:

1. scarica il file ZIP;
2. lo valida;
3. lo estrae in un'area temporanea;
4. legge i CSV in streaming o a blocchi;
5. associa gli ID GTFS alle chiavi interne;
6. importa i dati in batch;
7. verifica il risultato;
8. rende attiva la nuova versione del feed.

Per grandi volumi, valuta `COPY` verso PostgreSQL o una pipeline di staging. Evita un singolo `INSERT` per ogni riga.

### 6.2 Importazione sicura con staging

Non aggiornare direttamente le tabelle pubbliche mentre stai ancora elaborando il feed.

Usa una procedura a versioni:

- crea una nuova esecuzione in `import_runs`;
- carica i dati in tabelle di staging o in una nuova versione;
- valida conteggi e relazioni;
- attiva la versione soltanto se tutti i controlli passano;
- conserva temporaneamente la versione precedente per poter tornare indietro.

### 6.3 Ordine di importazione

Un ordine tipico è:

1. `agency.txt`;
2. `stops.txt`;
3. `routes.txt`;
4. `calendar.txt` e `calendar_dates.txt`;
5. `trips.txt`;
6. `stop_times.txt`;
7. `shapes.txt`;
8. `transfers.txt` e altri file opzionali.

L'importatore deve gestire gli ID come stringhe, non come numeri, perché possono contenere lettere, zeri iniziali o caratteri speciali.

### 6.4 Calendari e orari

Questa parte è essenziale per la correttezza degli itinerari.

- `calendar.txt` definisce i giorni ordinari di servizio.
- `calendar_dates.txt` aggiunge o rimuove singole date.
- `stop_times.txt` definisce arrivi e partenze lungo una corsa.
- Un orario come `25:10:00` significa un servizio oltre la mezzanotte rispetto alla data di servizio, non le 01:10 di una data scelta a caso.

L'applicazione deve calcolare le corse attive nella data richiesta, applicando le eccezioni al calendario.

---

## 7. Quinta fase: partenze da una fermata

La schermata Partenze deve consentire di:

1. cercare una fermata per nome;
2. selezionarla da una mappa;
3. usare la posizione dell'utente, se autorizzata;
4. visualizzare le prossime partenze;
5. filtrare per autobus o treno e per operatore;
6. distinguere l'orario programmato dall'eventuale aggiornamento live.

Per ottenere le partenze:
- individua le corse che servono la fermata;
- verifica che il calendario sia attivo nella data richiesta;
- confronta l'orario con l'ora locale;
- ordina per orario di partenza;
- restituisci un numero limitato di risultati.

Per la ricerca delle fermate vicine usa PostGIS. Esempio concettuale:

```sql
select
  id,
  name,
  latitude,
  longitude,
  st_distance(
    location,
    st_setsrid(st_makepoint(:longitude, :latitude), 4326)::geography
  ) as distance_meters
from public.stops
where location is not null
order by location <-> st_setsrid(
  st_makepoint(:longitude, :latitude), 4326
)::geography
limit 30;
```

Adatta la query e gli indici al tipo geografico effettivamente scelto e verifica il piano di esecuzione con dati reali.

---

## 8. Sesta fase: ricerca degli itinerari

### 8.1 Funzioni richieste

La ricerca dovrebbe accettare:
- origine;
- destinazione;
- data;
- ora di partenza oppure di arrivo;
- preferenza per meno cambi o per minor durata;
- eventuali preferenze di accessibilità, quando i dati sono disponibili.

Ogni risultato dovrebbe mostrare:
- ora di partenza e arrivo;
- fermate di salita e discesa;
- operatore e linea;
- durata di ogni tratta;
- cambi e tempi di attesa;
- tratti a piedi;
- fonte e aggiornamento dei dati.

### 8.2 Motore di routing

**Scelta consigliata per una prima versione evoluta: OpenTripPlanner (OTP).**

OTP è un motore open source progettato per calcolare itinerari multimodali usando dati di trasporto pubblico e rete pedonale/ciclabile, tipicamente GTFS e OpenStreetMap. Prima di adottarlo, verifica la compatibilità con i feed effettivamente disponibili e la configurazione necessaria per la Sardegna.

Architettura suggerita:

```text
GTFS + OpenStreetMap
        |
        v
OpenTripPlanner
        |
        v
API itinerari
        |
        v
Frontend Sardegna Transit
```

Supabase continua a gestire utenti, preferiti, dati importati, stato dei feed e informazioni live. OTP si occupa del calcolo dei percorsi.

### 8.3 MVP alternativo

Se vuoi partire rapidamente, puoi realizzare inizialmente una ricerca limitata:
- partenze dirette tra fermate;
- coincidenze semplici;
- un numero ristretto di cambi.

Dichiara chiaramente i limiti. Non presentare un motore parziale come un pianificatore completo equivalente a quello regionale.

---

## 9. Settima fase: dati in tempo reale

### 9.1 Cosa cercare presso gli operatori

Per ogni operatore verifica se esiste un endpoint o un feed ufficiale per:
- Vehicle Positions;
- Trip Updates;
- Service Alerts.

La disponibilità va accertata singolarmente. Non dedurre l'esistenza di un feed live dal fatto che l'operatore pubblichi un GTFS statico.

### 9.2 Flusso di aggiornamento

```text
Feed live ufficiale
       |
       v
Edge Function / worker
       |
       v
Validazione e normalizzazione
       |
       v
Tabelle vehicle_positions,
trip_updates, service_alerts
       |
       v
Supabase Realtime
       |
       v
Mappa e schermate dell'app
```

Conserva almeno:
- operatore;
- identificativo veicolo, se fornito;
- corsa associata, se identificabile;
- latitudine e longitudine;
- timestamp della posizione;
- ritardo o aggiornamento della corsa;
- timestamp di acquisizione;
- fonte del dato.

### 9.3 Dati scaduti

Una posizione non deve restare visualizzata indefinitamente. Definisci una soglia di freschezza per ogni fonte e mostra:
- dato aggiornato;
- dato non recente;
- posizione non disponibile.

La soglia dipende dalla frequenza del feed: non usare un valore universale senza misurare gli aggiornamenti reali.

### 9.4 Uso di Realtime

Supabase Realtime può distribuire ai browser gli aggiornamenti già acquisiti e salvati nel database. Non sostituisce il feed dell'operatore e non crea da solo la posizione GPS del mezzo.

Per non sovraccaricare il database e i client:
- limita la frequenza degli aggiornamenti;
- invia solo i campi necessari;
- valuta una tabella con lo stato corrente separata dallo storico;
- conserva lo storico solo se serve davvero.

---

## 10. Ottava fase: Edge Functions e Cron

Usa le Edge Functions per attività brevi e controllate, ad esempio:
- verificare lo stato di un feed;
- esporre un endpoint per le fermate vicine;
- acquisire un feed live di dimensioni contenute;
- normalizzare un avviso;
- fornire un endpoint protetto al frontend.

Usa Cron per avviare attività periodiche, come il controllo dei feed e l'acquisizione dei dati live.

Per l'importazione di grandi archivi GTFS, preferisci un worker Python o un job dedicato: le Edge Functions non sono la scelta ideale per processi lunghi o importazioni massive. Progetta ogni processo in modo idempotente, così una ripetizione non duplica i dati.

---

## 11. Nona fase: frontend

### 11.1 Tecnologie

- **React + Vite** per una SPA leggera, oppure Next.js se servono rendering server-side e pagine indicizzabili.
- **Supabase JavaScript client** per autenticazione e accesso ai dati.
- **Leaflet** o **MapLibre** per la mappa.
- **OpenStreetMap** come possibile fonte cartografica, rispettando attribuzione, policy e limiti del provider di tile.
- CSS responsive per smartphone, tablet e desktop.

### 11.2 Schermate

**Panoramica**
- mappa;
- ricerca rapida;
- fermate vicine;
- avvisi;
- stato dei dati.

**Cerca percorso**
- campi Da e A;
- selezione data e ora;
- risultati ordinati;
- dettagli delle coincidenze.

**Partenze**
- ricerca fermata;
- elenco partenze;
- indicazione dell'operatore;
- badge testuale “programmato” o “live”, con orario dell'ultimo aggiornamento.

**Mappa**
- fermate;
- linee;
- selettore autobus/treno;
- posizione mezzi soltanto se il dato è disponibile e sufficientemente recente.

**Preferiti**
- fermate;
- linee;
- percorsi;
- accesso con account.

### 11.3 Regola per la mappa

Non caricare tutte le geometrie e tutte le fermate contemporaneamente su dispositivi mobili. Usa:
- caricamento per area visibile;
- clustering delle fermate;
- semplificazione delle geometrie;
- filtri per operatore e modalità;
- cache delle risposte.

---

## 12. Decima fase: autenticazione e sicurezza

### Dati pubblici
Fermate, linee e orari possono essere consultabili senza account, se la licenza e le condizioni dei dataset lo consentono.

### Dati personali
Preferiti e impostazioni devono essere associati all'utente autenticato.

### Row Level Security (RLS)
Abilita RLS sulle tabelle che contengono dati personali. Le policy devono garantire che un utente possa leggere e modificare soltanto i propri preferiti.

### Chiavi e segreti
- La chiave pubblica/publishable può essere usata dal frontend secondo le policy RLS.
- La `service_role` e le chiavi segrete devono rimanere server-side.
- Le credenziali dei feed privati, se esistono, vanno conservate nei secrets del backend.
- Non committare `.env` nel repository.

### Protezione degli endpoint
Applica autenticazione dove necessaria, limiti di frequenza e validazione degli input. Non consentire al browser di avviare importazioni massive o operazioni amministrative.

---

## 13. Undicesima fase: test e controllo qualità

Prima di pubblicare, esegui test per:

- fermate duplicate tra operatori;
- corse senza fermate;
- orari oltre mezzanotte;
- calendari e festività;
- date di inizio/fine validità;
- coincidenze troppo brevi o impossibili;
- feed non aggiornati;
- posizioni GPS obsolete;
- operatori senza dati live;
- errori di rete;
- uso da smartphone;
- permessi RLS.

### Test funzionali minimi

1. Cercare una fermata per nome.
2. Visualizzare le prossime partenze in una data con servizio.
3. Visualizzare correttamente una corsa che supera la mezzanotte.
4. Cercare un itinerario con un cambio.
5. Visualizzare un avviso di servizio.
6. Verificare che un utente non possa leggere i preferiti di un altro.
7. Simulare l'indisponibilità di un feed e controllare che resti visibile l'ultima versione valida, con un'indicazione di aggiornamento non riuscito.

---

## 14. Piano di sviluppo consigliato

### Fase 1 — Fondamenta
- collegamento Supabase;
- repository e struttura del progetto;
- schema database;
- registrazione degli operatori e dei feed.

**Risultato:** backend pronto a ricevere i dati.

### Fase 2 — Dati statici
- download dei GTFS;
- validazione;
- importazione;
- ricerca fermate;
- partenze programmate.

**Risultato:** consultazione affidabile di fermate, linee e orari.

### Fase 3 — Interfaccia
- mappa;
- schermate Partenze e Cerca percorso;
- filtri per operatore;
- responsive mobile.

**Risultato:** prima versione utilizzabile dell'app.

### Fase 4 — Itinerari
- integrazione OpenTripPlanner o motore equivalente;
- rete pedonale;
- coincidenze;
- risultati multimodali.

**Risultato:** pianificatore di viaggio.

### Fase 5 — Live
- verifica feed GTFS-RT/API per ogni operatore;
- acquisizione periodica;
- aggiornamento del database;
- visualizzazione di ritardi, avvisi e posizioni disponibili.

**Risultato:** monitoraggio live limitato agli operatori coperti da fonti effettive.

### Fase 6 — Account e pubblicazione
- autenticazione;
- preferiti;
- policy RLS;
- test;
- hosting frontend;
- monitoraggio errori e aggiornamenti.

**Risultato:** versione pubblicabile.

---

## 15. Cosa serve per passare dal prototipo alla versione reale

Prima di sviluppare tutte le funzioni, occorre verificare quattro elementi:

1. **Accesso al progetto Supabase:** progetto collegato e permessi sufficienti.
2. **Feed GTFS:** URL e file aggiornati per ogni operatore, con validità verificata.
3. **Feed live:** elenco degli operatori per cui esiste una fonte ufficiale accessibile.
4. **Hosting:** un servizio per pubblicare il frontend e, se necessario, un worker per importazioni e routing.

La prima versione non deve necessariamente monitorare ogni mezzo in tempo reale. È più utile pubblicare prima dati statici corretti, partenze e percorsi affidabili, aggiungendo il live progressivamente.

---

## 16. Fonti e documentazione

### Fonti dati Sardegna

- [Sardegna Mobilità — Open Data ARST](https://www.sardegnamobilita.it/open-data/arst)
- [Sardegna Mobilità — Open Data Trenitalia](https://www.sardegnamobilita.it/open-data/trenitalia)
- [Sardegna Mobilità — Fermate e percorsi](https://www.sardegnamobilita.it/open-data/fermate)
- [Sardegna Mobilità — Quadri orari](https://www.sardegnamobilita.it/open-data/quadri-orari)
- [Sardegna Mobilità — Linee contributate](https://www.sardegnamobilita.it/open-data/linee-contributate)

### Specifiche e strumenti

- [GTFS Schedule — Reference](https://gtfs.org/documentation/schedule/reference/)
- [GTFS Realtime — Reference](https://gtfs.org/documentation/realtime/reference/)
- [Supabase — Database](https://supabase.com/docs/guides/database/overview)
- [Supabase — Edge Functions](https://supabase.com/docs/guides/functions)
- [Supabase — Cron](https://supabase.com/docs/guides/cron)
- [Supabase — Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security)
- [OpenTripPlanner — Documentazione](https://docs.opentripplanner.org/)
- [PostGIS — Documentazione](https://postgis.net/documentation/)
- [Leaflet — Documentazione](https://leafletjs.com/reference.html)
- [MapLibre GL JS — Documentazione](https://maplibre.org/maplibre-gl-js/docs/)

---

## 17. Raccomandazione finale

La strada più solida è costruire Sardegna Transit in questo ordine:

1. **Supabase come archivio centrale** per fermate, linee, orari, utenti e preferiti.
2. **Importatore GTFS separato** per acquisire e aggiornare i dati ufficiali senza appesantire il browser.
3. **Frontend React** con mappa, partenze e ricerca.
4. **OpenTripPlanner** per gli itinerari multimodali, dopo aver verificato i feed e la copertura della rete.
5. **Integrazione GTFS-Realtime/API** solo per gli operatori che offrono dati live accessibili.

Questa architettura permette di partire con una versione concreta e progressivamente ampliare la copertura, senza legare il funzionamento dell'app a dati che potrebbero non essere disponibili per tutti gli operatori.
