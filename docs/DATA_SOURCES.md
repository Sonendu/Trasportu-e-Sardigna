# Sorgenti dati GTFS — stato delle licenze e delle finestre di servizio

Stato verificato al **15/12/2026** (guida v2 §1.3/§7.2). La configurazione
macchina è `importer/feeds.json`: modificare gli URL solo lì.

## Feed

| id | URL sorgente | Licenza | Finestra di servizio |
|---|---|---|---|
| `trenitalia_gtfs` | https://www.sardegnamobilita.it/opendata/R_SARDEGTRASP_00008_1_dati_trenitalia.zip | CC BY 4.0 | 20261213 → 20270612 |
| `arst_cagliari_gtfs` | https://www.arstspa.info/arst-cagliari-it.zip | CC BY 4.0 | fino al 20261231 |
| `atp_sassari_gtfs` | https://atpsassari.it/media/files/atpss-gtfs.zip | CC BY 4.0 | fino al 20261231 |
| `atp_nuoro_gtfs` | https://www.atpnuoro.it/media/files/dati_atpnu.zip | CC BY 4.0 | fino al 20261231 |
| `aspo_olbia_gtfs` | https://www.aspo.it/wp-content/uploads/open_data.zip | DA VERIFICARE SUL SITO ASPO (`DA_VERIFICARE_SUL_SITO_ASPO`) | fino al 20261231 |
| `linee_contributate_gtfs` | https://www.sardegnamobilita.it/opendata/R_SARDEGTRASP_00007_1_dati_privati.zip | CC BY 4.0 | fino al 20270630 |
| `ctm_cagliari_gtfs` | https://www.ctmcagliari.it/open_data/GTFS.zip | termini open data CTM (https://www.ctmcagliari.it/opendata/) | fino al 20270113 |

Licenza CC BY 4.0 (testo italiano): https://creativecommons.org/licenses/by/4.0/deed.it

Nota Trenitalia: la versione regionale `GTFS passa per Sardegna_20261204_201114`
vale dal 13/12/2026 al 12/06/2027 e **supera** il controllo esterno Transitland
citato nella guida v2 §1.3 (che riportava un feed non aggiornato).

## Controllo automatico della scadenza

`importer/validate_gtfs.py` calcola l'ultima data di servizio del feed (massimo
tra `feed_info.feed_end_date`, `calendar.end_date` e `calendar_dates.date`,
formato GTFS `AAAAMMGG`) e la confronta con oggi (Europe/Rome):

- data **precedente a oggi** → **errore**: l'import non parte (exit code 1);
  override manuale consapevole con `--allow-expired`, che declassa a warning;
- data **entro 14 giorni** → warning «feed in scadenza».

ARST, ATP Sassari, ATP Nuoro, ASPO e linee contributate chiudono il 31/12/2026:
il controllo di scadenza resta attivo e li bloccherà dal 01/01/2027 finché gli
operatori non pubblicano il feed del nuovo orario.

## Perché il feed CTM non entra nel database

`ctm_cagliari_gtfs` ha `"skip_import": true`: la pipeline lo scarica e lo valida,
ma `import_gtfs.py` salta l'importazione (log «importazione saltata
(skip_import)»). Mai importare `stop_times.txt`/`trips.txt` CTM (~3M di orari,
oltre il budget di 300 MB). Il feed serve solo a:

- `importer/import_ctm_stops.py` → solo le fermate (`public.stops`);
- `importer/build_ctm_index.py` → indice binario dell'Edge Function `ctm-cache`.

Mai mettere segreti o credenziali nel repository: le credenziali del database
vivono solo nei secret di GitHub Actions.
