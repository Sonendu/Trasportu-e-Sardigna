# Pipeline feed GTFS — feed statici nel database Supabase (`.github/workflows/import-feeds.yml`).

## Cosa fa

1. `importer/download_feeds.py --all` — scarica in `importer/data/` tutti i feed di
   `importer/feeds.json`; il gate **Verifica scaricamenti** esige poi che esista ogni
   `importer/data/{id}.zip` e altrimenti fallisce con «Feed non scaricato: <id>» (lo script
   di download esce sempre 0, quindi senza gate un feed mancante passerebbe in silenzio).
2. `importer/validate_gtfs.py` — valida ogni archivio (ZIP, file e colonne obbligatorie,
   riferimenti, orari, calendari); esce con codice 1 se un feed è invalido.
3. `importer/import_gtfs.py --all` — importa nel database i feed scaricati; **gira solo
   se la validazione è passata**.

## Quando e come lanciarla

Ogni giorno alle 04:00 UTC (05:00 ora italiana); a mano: **Actions** → **import-feeds** →
**Run workflow**.

## Risultati

Negli **Actions → import-feeds → run**: log degli step e riepilogo **Report** (data/ora,
feed, esito). Nel database: `feeds` (stato, `last_error`) e `import_runs`.

## Aggiungere un feed

Aggiungi operatore o feed (`id`, `type`, `source_url`, `source_page`) in
`importer/feeds.json` e committa: la pipeline successiva lo scarica, valida e importa.
Per escludere i tracciati usare `skip_shapes` come per ARST.

## Segreto necessario

Solo `SUPABASE_DB_URL`, già configurato come secret: il workflow lo scrive in un `.env`
senza mai stamparlo, quindi non appare in log o report.

## Limiti attuali

- Import **diretto**, senza staging: la pubblicazione atomica (fase 4) è lavoro futuro.
- Se la validazione o il gate scaricamenti falliscono l'import non parte.
- Feed oltre il budget del database (es. CTM Cagliari) sono esclusi da `feeds.json`.
