# Suggerimenti di vie e luoghi tolleranti agli errori (20/12/2026)

Come nelle app di mappe: mentre si scrive, i campi Partenza/Destinazione (Sardegna e Roma) suggeriscono vie, località e luoghi anche con lettere sbagliate, mancanti, in più o scambiate, e completano l'ultima parola.

## Pezzi

| Pezzo | Dove | Cosa fa |
|---|---|---|
| Elenco | `app/public/geo/sardegna.json`, `app/public/geo/roma.json` | Vie (per comune), città, frazioni/quartieri, luoghi (ospedali, stazioni, spiagge, musei…) da OpenStreetMap. Formato in testa a `importer/build_places_index.py`. |
| Generatore | `importer/build_places_index.py` | Con `--pbf`: legge un estratto OpenStreetMap (Geofabrik `isole` / `centro`, ritagliato e filtrato con `osmium`), assegna ogni elemento al suo comune con i confini `admin_level=8` (shapely; punti sul bordo al comune più vicino entro ~1 km). Senza `--pbf` resta la vecchia via Overpass (una richiesta per comune: troppo lenta per una regione intera, >75 min). Nomi alternativi (`name:sc`, `alt_name`…) come alias. |
| Workflow | `.github/workflows/places-index.yml` | Il 3 di ogni mese (o a mano), ~20 min: scarica gli estratti Geofabrik, rigenera gli elenchi e li salva nel ramo se cambiati; da `main` avvia anche `deploy-site` (una push col GITHUB_TOKEN non avvia altri workflow). Carica anche l'artefatto `geo`. Soglie minime (`--min-items`) per non sovrascrivere con un elenco monco. |
| Ricerca | `app/src/placeindex.js` | Nel browser. Parole raggruppate per lettera iniziale (e seconda, per gli errori sulla prima); Damerau-Levenshtein con 1 errore (≥4 lettere) o 2 (≥8); ultima parola a completamento, anche con 1 errore. Doppie ignorate («poeto» = Poetto). Parole generiche (via, piazza, di…) pesano poco; «via …» preferisce le strade; il nome del comune scritto («via roma quartu») vale per tutte le voci di quel comune e le porta in alto (non per parole deboli come «san», «monte»); il tipo di luogo si può cercare («stazione sassari», «ospedale nuoro») ma da solo non basta; a parità, centri più grandi prima; alberghi un po' più in basso. |
| Collegamento | `localGeo()` in `app/src/api.js` | `geocodePlaces` (Sardegna) e `geocodeInCity(…, 'roma')` cercano prima nell'elenco: se il primo risultato ha punteggio ≥ 0,55 si usano quelli, altrimenti si va su Nominatim come prima (e se Nominatim non trova nulla si mostrano i suggerimenti incerti). Con il numero civico, una sola richiesta Nominatim (stessa coda, 1/s, attesa 350 ms) con il nome già corretto per il punto esatto; se il civico non c'è resta il punto sulla via («civico non in mappa»). |
| Fermate Roma | `searchStops` in `supabase/functions/continente/core.ts` | Se le corrispondenze esatte sono meno di 5, ricerca con errori sui nomi delle fermate (stesso algoritmo). Richiede di ridistribuire l'Edge `continente`. |
| Fermate Sardegna | migrazione `20261220013000_search_stops_fuzzy.sql` | Funzione `search_stops_fuzzy` (pg_trgm `word_similarity` ≥ 0,45), chiamata da `searchAllStops` solo se `search_stops` trova meno di 3 fermate. Senza la migrazione il sito resta alla ricerca esatta (la chiamata fallisce in silenzio). |

## Privacy

Il testo digitato non lascia il dispositivo per i suggerimenti dall'elenco; Nominatim solo per il civico o se nell'elenco non c'è nulla. Privacy §2.5 e note legali (attribuzione ODbL degli elenchi) aggiornate.

## Dati veri (20/12/2026)

Sardegna: 377 comuni, 52.156 vie, 5.049 frazioni, 14.087 luoghi — 3,7 MB (1,0 MB compresso). Roma e dintorni: 51 comuni, 24.596 vie, 6.528 luoghi — 1,6 MB (0,46 MB). Caricamento e indicizzazione alla prima ricerca ~0,15 s; ogni ricerca pochi ms.

## Esempi provati (dati veri)

«via sonino cagliari», «poeto», «piaza yene», «via roma quartu», «stazione sasari», «aeroporto olbia», «oristan», «alghro», «pza d armi», «ospedale nuoro»; Roma: «via viladosola», «colloseo», «piazza venezzia», «aeroporto fiumicno», «frascatti», «via tuscolna». Fermate Roma (indice vero dei treni): «termni», «roma tibrtina», «fiumicno», «frascatti», «ostinse».
