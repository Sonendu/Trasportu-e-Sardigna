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
| Interfaccia | `app/src/continente.js`, `continente-api.js`, sezione `screen-continente` in `index.html` | fermate, tabellone, corsa, linee, mappa mezzi, avvisi |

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

- La pianificazione del viaggio (da A a B) per Roma non c'è ancora: solo fermate, linee,
  mappa e avvisi.
- Il formato reale del feed TripUpdates di Roma non è stato verificato da questa
  sessione (rete bloccata): dopo il primo deploy controllare `?op=meta` (campo
  `realtime`) e un tabellone di una fermata centrale.
