"""Importa SOLO le fermate CTM nel modello canonico (public.stops).

Sorgente: importer/data/ctm_cagliari_gtfs.zip (feed GTFS CTM Cagliari scaricato
a mano, vedi build_ctm_index.py), file stops.txt.
Destinazione: public.stops con operatore code = 'ctm'.

Politica (guida §8.2):
  - nel database entrano SOLO le fermate: gli orari e la board restano serviti
    dall'Edge Function ctm-cache (indice binario). NON si importano mai
    stop_times.txt né trips.txt del feed CTM: il feed completo non entra nel
    budget del database;
  - l'importazione è idempotente: le fermate CTM precedenti vengono cancellate
    e reinserite in un'unica transazione;
  - il routing continua a escluderle (external: true lato app).

Uso:
    python3 import_ctm_stops.py
"""
import csv
import io
import zipfile

from common import DATA_DIR, db_connection, die, load_env, log

ZIP = DATA_DIR / "ctm_cagliari_gtfs.zip"
CHUNK = 500

INSERT_SQL = """insert into public.stops
    (operator_id, gtfs_stop_id, stop_code, name, latitude, longitude,
     location_type, parent_station, wheelchair_boarding, location)
    values %s"""
# lon prima di lat: ST_MakePoint(x, y) = (longitudine, latitudine)
INSERT_TEMPLATE = "(%s, %s, %s, %s, %s, %s, %s, %s, %s, ST_SetSRID(ST_MakePoint(%s, %s), 4326))"


def wheelchair_to_bool(value):
    """Codice GTFS wheelchair_boarding -> bool, con null per «sconosciuto»."""
    if value == "1":
        return True
    if value == "2":
        return False
    return None


def iter_stop_rows(zf, operator_id):
    """Genera le righe di insert per stops.txt (salta le fermate incomplete)."""
    name = next((n for n in zf.namelist() if n.endswith("stops.txt")), None)
    if not name:
        raise SystemExit("ERRORE: stops.txt assente nello zip del feed CTM.")
    with zf.open(name) as raw:
        reader = csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))
        for r in reader:
            stop_id = (r.get("stop_id") or "").strip()
            stop_name = (r.get("stop_name") or "").strip()
            try:
                lat = float((r.get("stop_lat") or "").strip())
                lon = float((r.get("stop_lon") or "").strip())
            except (TypeError, ValueError):
                yield None
                continue
            if not stop_id or not stop_name:
                yield None
                continue
            loc_type = (r.get("location_type") or "").strip()
            yield (
                operator_id,
                stop_id,
                (r.get("stop_code") or "").strip() or None,
                stop_name,
                lat,
                lon,
                int(loc_type) if loc_type.isdigit() else None,
                (r.get("parent_station") or "").strip() or None,
                wheelchair_to_bool((r.get("wheelchair_boarding") or "").strip()),
                lon,
                lat,
            )


def dump(cur, rows):
    from psycopg2.extras import execute_values

    execute_values(cur, INSERT_SQL, rows, template=INSERT_TEMPLATE, page_size=CHUNK)


def main():
    if not ZIP.exists():
        die(
            f"feed CTM non trovato: {ZIP}\n"
            "Scaricalo manualmente (vedi le istruzioni in importer/build_ctm_index.py) e riprova."
        )

    load_env()
    conn = db_connection()
    try:
        with conn, conn.cursor() as cur:
            cur.execute("select id from public.operators where code = 'ctm'")
            row = cur.fetchone()
            if not row:
                raise SystemExit(
                    "ERRORE: operatore 'ctm' assente in public.operators: esegui prima la "
                    "migrazione 20261215000100_ctm_operator.sql."
                )
            operator_id = row[0]

            # fermate CTM precedenti: rimosse nella stessa transazione
            cur.execute("delete from public.stops where operator_id = %s", (operator_id,))

            imported = 0
            skipped = 0
            batch = []
            with zipfile.ZipFile(ZIP) as zf:
                for stop_row in iter_stop_rows(zf, operator_id):
                    if stop_row is None:
                        skipped += 1
                        continue
                    batch.append(stop_row)
                    if len(batch) >= CHUNK:
                        dump(cur, batch)
                        imported += len(batch)
                        batch = []
            if batch:
                dump(cur, batch)
                imported += len(batch)

        log(f"  OK: {imported} fermate CTM importate, {skipped} saltate (dati incompleti).")
        log("  Orari e board CTM restano sull'Edge Function ctm-cache (non importati).")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
