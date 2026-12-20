# Viaggia in continente

Sezione del sito (`#continente`) per le città fuori dalla Sardegna. Per ora: **Roma**
(ATAC, Roma TPL, metro) con i dati aperti di Roma Servizi per la Mobilità.

## Come funziona

| Pezzo | Dove | Cosa fa |
|---|---|---|
| Configurazione città | `importer/continente.json` | URL del GTFS statico e dei tre feed GTFS-Realtime |
| Indice orari | `importer/build_city_index.py` | riduce il GTFS a percorsi + profili orari (qualche MB); finestra di 31 giorni da ieri |
| Pubblicazione indice | `.github/workflows/continente-index.yml` | ogni notte 03:20 UTC; asset `roma-index.bin.gz` della release `continente-roma` (serve repo pubblico) |
| Edge Function | `supabase/functions/continente/` | carica l'indice in memoria, legge il realtime (cache 20 s), espone `?city=roma&op=…` |
| Calcolo viaggio | `supabase/functions/continente/router.ts` | RAPTOR da A a B (`op=plan&from=lat,lon&to=lat,lon[&time=epoch]`), fino a 3 cambi, a piedi ≤ 900 m verso le fermate e ≤ 350 m nei cambi |
| Interfaccia | `app/src/continente.js`, `continente-api.js`, sezione `screen-continente` in `index.html` | scheda Viaggio (A→B), fermate, tabellone, corsa, linee, mappa mezzi, avvisi |

**Niente dati nel database** (budget 300 MB): l'orario di Roma vive nell'indice, il tempo
reale arriva direttamente dal gestore.

## Regole sugli orari (tutto il sito, stile Probus)

- **verde** (`--time-live`, icona onde) = previsione in tempo reale del gestore;
- **grigio** (`--time-sched`) = orario programmato;
- rosso barrato = corsa soppressa / fermata saltata.
- Il live vale solo se il feed TripUpdates ha meno di 5 minuti; altrimenti stato `stale`
  e si mostra l'orario. Mai inventare previsioni.
- Ritardo propagato dall'ultima fermata aggiornata; se il gestore aggiorna solo fermate
  successive, il mezzo è già passato e la corsa sparisce dal tabellone.
- Affollamento: `occupancy_status` (VehiclePositions o StopTimeUpdate), mostrato solo se
  il gestore lo invia. Livelli 1-3 (verde, arancio, rosso).

## Comandi

```bash
# indice in locale (scarica il GTFS)
python importer/build_city_index.py --city roma
# deploy Edge Function
npx supabase functions deploy continente --project-ref jayhcjuufgmtxrtpxwop
# indice a mano: Actions → continente-index → Run workflow
```

## Aggiungere una città

1. voce in `importer/continente.json` (id, URL statico e realtime);
2. id nella `matrix.city` del workflow e in `CITIES` di `supabase/functions/continente/index.ts`;
3. voce in `CITIES` di `app/src/continente-api.js`.

## Da sapere

- Viaggio A→B: fino a 6 soluzioni (stile Maps): partenze successive (fino a 8 ricerche, +61 s dopo l'uscita della precedente) + 2 ricerche «alternative» che escludono le linee della soluzione migliore; prima la migliore di ogni combinazione di linee, poi le altre; pulsante «Soluzioni successive» nel sito (`time` = ultima partenza + 60 s). Budget 1,2 s di calcolo.
- Si parte dall'orario programmato; per le corse seguite dal gestore il
  calcolo usa già i ritardi/anticipi live (una coincidenza persa per un anticipo non
  viene proposta). Le tratte con previsione live sono in verde.
- Orario della linea (Sardegna e Roma): componente `app/src/timetable.js` (fermata, giorno, partenze per ora, lettere per le corse con altra destinazione). Roma: `op=timetable&id=&dir=&stop=&date=AAAAMMGG` (`lineTimetable` in `core.ts`). Sardegna: `lineTimetable` in `api.js` (trips + stop_times via REST a blocchi di 12 corse, nessuna migrazione).
- Numeri civici (Sardegna e Roma): `splitHouseNumber` in `api.js`; se OpenStreetMap non ha il civico si usa la via e la voce dice «civico non in mappa, punto sulla via».
- Indirizzi nella scheda Viaggio: `geocodeInCity` in `app/src/api.js` (Nominatim, stessa
  coda da 1 richiesta/s di `geocodePlaces`, riquadro della città); le fermate si cercano
  nell'indice (`op=search`).
- Il feed di Roma non contiene Roma-Lido, ferrovie regionali né linee FL: il calcolo non
  le usa finché non arriva una fonte che le includa.
- Il feed TripUpdates di Roma è stato verificato dal vivo (previsioni e affollamento
  presenti; feed Alerts a volte vuoto).

## Preferiti e mappe (19/12/2026 sera)

- **Fermate e linee preferite** di ogni città restano solo sul dispositivo: `ct-fav-<città>` (fermate, max 12) e `ct-favline-<città>` (linee, max 20: `id`, `short`, `long`, `mode`, colori). «Salva linea» è nel dettaglio linea (`#ctLineFav`), «Le tue linee» in cima alla scheda Linee (`#ctLineFavs`).
- `initContinente()` espone `localFavorites()`, `openStop(f)`, `openLine(id)`: la pagina Profilo del sito (`renderFavorites` in `main.js`) mostra i preferiti di Roma nel gruppo «Roma · su questo dispositivo» e li apre passando a Roma. Ogni modifica emette l'evento `tes:favorites` su `window`.
- Le mappe usano i controlli comuni di `maptools.js` (vedi `docs/MAPPE.md`); `near` = 40 km dal centro della città.

## Treni regionali Trenitalia a Roma (20/12/2026)

- Il feed di Roma Mobilità non ha i treni FL: si aggiungono con `extra_feeds` in `importer/continente.json`.
- Fonte: orari ufficiali Trenitalia (NeTEx livello 1) pubblicati sul Punto di accesso nazionale (NAP, CCISS/MIT), nella **conversione GTFS di Clément Desouche** (`github.com/deryclem/trenitalia-gtfs`, CC BY 4.0, aggiornata ogni lunedì, non affiliata a Trenitalia). Attribuzione obbligatoria: riga «Treni: …» sotto la sezione (`extraSources` in `continente-api.js`, e `extra_sources` dalla `meta` dell'Edge), note legali e privacy.
- `build_city_index.py` tiene solo: stazioni nel riquadro `bbox` `[lat min, lon min, lat max, lon max]` (oggi 41,60–42,30 / 12,10–13,00: 96 stazioni), categorie `REG` e `RV` (valide con Metrebus; Frecce e Intercity esclusi). Ogni relazione diventa una linea («R Roma Termini – Albano Laziale»), con destinazione = capolinea della corsa intera anche fuori area. `renames`: RV Termini ↔ Fiumicino = «LEO Leonardo Express».
- Id: fermate `trenitalia:<codice stazione>`, corse `trenitalia:<numero treno>#n`, linee `trenitalia:<cat>:<origine>-<destinazione>`. Tipo 2 → modo `treno` (badge blu, filtro «Treni» nelle Linee, righe con la relazione scritta).
- **Niente tempo reale** per i treni (il GTFS-RT di Roma non li contiene): solo orari programmati, in grigio.
- Se il download del feed aggiuntivo fallisce, l'indice si costruisce lo stesso senza treni (avviso nel log del workflow).
- Test (20/12): GTFS di Roma finto + Trenitalia vero, Edge eseguita in Node: tabellone di Roma Termini con RV, LEO, R; viaggio Termini → Fiumicino = Leonardo Express ogni 15 min; Tiburtina → Frascati = RV + R. +60 KB all'indice.
- Alternativa più robusta (da fare se la conversione di terzi smette di aggiornarsi): scaricare dal NAP il NeTEx Trenitalia del Lazio e convertirlo nel nostro workflow (lo script `generate.py` del progetto citato è CC BY 4.0).

