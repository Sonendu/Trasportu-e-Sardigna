# Suggerimenti di vie e luoghi tolleranti agli errori (20/12/2026)

Come nelle app di mappe: mentre si scrive, i campi Partenza/Destinazione (Sardegna e Roma) suggeriscono vie, località e luoghi anche con lettere sbagliate, mancanti, in più o scambiate, e completano l'ultima parola.

## Pezzi

| Pezzo | Dove | Cosa fa |
|---|---|---|
| Elenco | `app/public/geo/sardegna.json`, `app/public/geo/roma.json` | Vie (per comune), città, frazioni/quartieri, luoghi (ospedali, stazioni, spiagge, musei…) da OpenStreetMap. Formato in testa a `importer/build_places_index.py`. |
| Generatore | `importer/build_places_index.py` | Una query Overpass per area che scorre i comuni (`foreach` + `map_to_area`): ogni elemento porta il suo comune senza scaricare i confini. Nomi alternativi (`name:sc`, `alt_name`…) come alias. |
| Workflow | `.github/workflows/places-index.yml` | Il 3 di ogni mese (o a mano): rigenera gli elenchi, li salva su `main` se cambiati e avvia `deploy-site` (una push col GITHUB_TOKEN non avvia altri workflow). Sugli altri rami lascia solo l'artefatto `geo`. Soglie minime (`--min-items`) per non sovrascrivere con un elenco monco. |
| Ricerca | `app/src/placeindex.js` | Nel browser. Parole raggruppate per lettera iniziale (e seconda, per gli errori sulla prima); Damerau-Levenshtein con 1 errore (≥4 lettere) o 2 (≥8); ultima parola a completamento, anche con 1 errore. Parole generiche (via, piazza, di…) pesano poco; «via …» preferisce le strade; il nome del comune scritto («via roma quartu») porta in alto quel comune. |
| Collegamento | `localGeo()` in `app/src/api.js` | `geocodePlaces` (Sardegna) e `geocodeInCity(…, 'roma')` cercano prima nell'elenco: se il primo risultato ha punteggio ≥ 0,55 si usano quelli, altrimenti si va su Nominatim come prima (e se Nominatim non trova nulla si mostrano i suggerimenti incerti). Con il numero civico, una sola richiesta Nominatim (stessa coda, 1/s, attesa 350 ms) con il nome già corretto per il punto esatto; se il civico non c'è resta il punto sulla via («civico non in mappa»). |
| Fermate Roma | `searchStops` in `supabase/functions/continente/core.ts` | Se le corrispondenze esatte sono meno di 5, ricerca con errori sui nomi delle fermate (stesso algoritmo). Richiede di ridistribuire l'Edge `continente`. |
| Fermate Sardegna | migrazione `20261220013000_search_stops_fuzzy.sql` | Funzione `search_stops_fuzzy` (pg_trgm `word_similarity` ≥ 0,45), chiamata da `searchAllStops` solo se `search_stops` trova meno di 3 fermate. Senza la migrazione il sito resta alla ricerca esatta (la chiamata fallisce in silenzio). |

## Privacy

Il testo digitato non lascia il dispositivo per i suggerimenti dall'elenco; Nominatim solo per il civico o se nell'elenco non c'è nulla. Privacy §2.5 e note legali (attribuzione ODbL degli elenchi) aggiornate.

## Esempi provati (elenco di prova)

«viladossola», «villads», «colloseo», «aeroporto fiumicno», «ospedale brozu», «poeto», «piazza yene», «via roma quartu». Fermate Roma (indice vero dei treni): «termni», «roma tibrtina», «fiumicno», «frascatti», «ostinse».
