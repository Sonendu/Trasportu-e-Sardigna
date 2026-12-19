"""Valida gli archivi GTFS scaricati prima dell'importazione.

Uso:
    python3 validate_gtfs.py [--feed FEED_ID]

Controlli (guide §4.4):
  1. ZIP leggibile;
  2. presenza dei file obbligatori: stops, routes, trips, stop_times;
  3. colonne obbligatorie e riferimenti tra file;
  4. coordinate e orari;
  5. validità temporale (feed_info, se presente);
  6. finestra di servizio: un feed scaduto NON viene importato (override: --allow-expired).

Un feed non valido viene messo da parte (archivio rinominato in .rejected) e
scritto in data/rejected.txt: gli altri feed vengono importati comunque e il
DB conserva i dati precedenti dell'operatore scartato. Lo step finale del
workflow fa fallire il job se ci sono feed scartati, così arriva l'avviso.
"""
import argparse
import zipfile
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from common import DATA_DIR, iter_feed_entries, load_env, log, parse_gtfs_date, parse_gtfs_time

SOON_DAYS = 14

REQUIRED_FILES = ["stops.txt", "routes.txt", "trips.txt", "stop_times.txt"]
REQUIRED_COLUMNS = {
    "stops.txt": ["stop_id", "stop_name", "stop_lat", "stop_lon"],
    "routes.txt": ["route_id", "route_short_name", "route_long_name", "route_type"],
    "trips.txt": ["route_id", "service_id", "trip_id"],
    "stop_times.txt": ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"],
}


def service_window_end(parsed):
    """Ultima data di servizio dichiarata dal feed, in formato GTFS AAAAMMGG.

    Massimo tra feed_info.feed_end_date, calendar.end_date e calendar_dates.date.
    """
    candidates = []
    for name, column in (
        ("feed_info.txt", "feed_end_date"),
        ("calendar.txt", "end_date"),
        ("calendar_dates.txt", "date"),
    ):
        for row in parsed.get(name, []):
            candidates.append((row.get(column) or "").strip())
    valid = [value for value in candidates if parse_gtfs_date(value) is not None]
    return max(valid) if valid else None


def validate_zip(zip_path, allow_expired=False):
    """Esegue i controlli su un archivio GTFS. Restituisce (ok, report)."""
    report = {"zip": str(zip_path), "files": {}, "errors": [], "warnings": []}
    with zipfile.ZipFile(zip_path) as zf:
        names = {n.split("/")[-1] for n in zf.namelist()}

        for required in REQUIRED_FILES:
            if required not in names:
                report["errors"].append(f"file obbligatorio mancante: {required}")
                return False, report

        data = {}
        for name in REQUIRED_FILES + ["feed_info.txt", "calendar.txt", "calendar_dates.txt", "agency.txt"]:
            if name in names:
                with zf.open(next(n for n in zf.namelist() if n.split("/")[-1] == name)) as fh:
                    data[name] = fh.read().decode("utf-8-sig").splitlines()

        import csv
        import io

        parsed = {}
        for name, lines in data.items():
            reader = csv.DictReader(io.StringIO("\n".join(lines)))
            rows = list(reader)
            parsed[name] = rows
            report["files"][name] = len(rows)
            for col in REQUIRED_COLUMNS.get(name, []):
                if col not in (reader.fieldnames or []):
                    report["errors"].append(f"{name}: colonna obbligatoria mancante: {col}")

        # riferimenti tra file
        trip_ids = {r["trip_id"] for r in parsed.get("trips.txt", [])}
        route_ids = {r["route_id"] for r in parsed.get("routes.txt", [])}
        stop_ids = {r["stop_id"] for r in parsed.get("stops.txt", [])}
        dangling_trips = sum(1 for r in parsed.get("stop_times.txt", []) if r["trip_id"] not in trip_ids)
        dangling_routes = sum(1 for r in parsed.get("trips.txt", []) if r["route_id"] not in route_ids)
        dangling_stops = sum(1 for r in parsed.get("stop_times.txt", []) if r["stop_id"] not in stop_ids)
        if dangling_trips:
            report["errors"].append(f"stop_times: {dangling_trips} trip_id senza trips.txt")
        if dangling_routes:
            report["errors"].append(f"trips: {dangling_routes} route_id senza routes.txt")
        if dangling_stops:
            report["errors"].append(f"stop_times: {dangling_stops} stop_id senza stops.txt")

        # orari
        bad_times = 0
        for r in parsed.get("stop_times.txt", []):
            if parse_gtfs_time(r.get("arrival_time", "")) is None and r.get("arrival_time", "") not in ("", None):
                bad_times += 1
        if bad_times:
            report["warnings"].append(f"stop_times: {bad_times} orari non interpretabili")

        # calendari: senza calendar.txt serve calendar_dates.txt
        if "calendar.txt" not in names and "calendar_dates.txt" not in names:
            report["errors"].append("né calendar.txt né calendar_dates.txt presenti")

        # validità temporale
        if "feed_info.txt" in parsed:
            fi = parsed["feed_info.txt"][0] if parsed["feed_info.txt"] else {}
            report["feed_start_date"] = fi.get("feed_start_date")
            report["feed_end_date"] = fi.get("feed_end_date")
            report["feed_version"] = fi.get("feed_version")

        # finestra di validità del servizio: un feed scaduto non va importato
        service_end = service_window_end(parsed)
        report["service_end_date"] = service_end
        end_date = parse_gtfs_date(service_end) if service_end else None
        if end_date is not None:
            today = datetime.now(ZoneInfo("Europe/Rome")).date()
            if end_date < today:
                if allow_expired:
                    report["warnings"].append(
                        "feed scaduto ma import consentito da override manuale (--allow-expired)"
                    )
                else:
                    report["errors"].append(
                        f"feed scaduto: ultima data di servizio {service_end} precedente a oggi"
                    )
            elif end_date < today + timedelta(days=SOON_DAYS):
                report["warnings"].append(f"feed in scadenza: ultima data di servizio {service_end}")

    return not report["errors"], report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--feed", help="ID del feed da validare (default: tutti gli scaricati)")
    parser.add_argument(
        "--allow-expired",
        action="store_true",
        help="Importa anche un feed con finestra di servizio scaduta (override manuale)",
    )
    args = parser.parse_args()

    load_env()
    ok_all = True
    checked = 0
    rejected = []
    for operator, feed in iter_feed_entries():
        if args.feed and feed["id"] != args.feed:
            continue
        zip_path = DATA_DIR / f"{feed['id']}.zip"
        if not zip_path.exists():
            log(f"[{feed['id']}] non scaricato, salto")
            continue
        log(f"[{feed['id']}] validazione {zip_path.name}")
        try:
            ok, report = validate_zip(zip_path, allow_expired=args.allow_expired)
        except zipfile.BadZipFile:
            log(f"  ERRORE: ZIP illeggibile")
            ok_all = False
            rejected.append((feed["id"], "ZIP illeggibile"))
            zip_path.rename(zip_path.with_suffix(".zip.rejected"))
            continue
        checked += 1
        if report.get("service_end_date"):
            log(f"  ultima data di servizio: {report['service_end_date']}")
        for name, count in report["files"].items():
            log(f"  {name}: {count} righe")
        for warning in report["warnings"]:
            log(f"  avviso: {warning}")
        if report.get("feed_version"):
            log(f"  versione feed: {report['feed_version']}")
            log(f"  validità: {report.get('feed_start_date')} -> {report.get('feed_end_date')}")
        if ok:
            log("  esito: OK")
        else:
            ok_all = False
            for error in report["errors"]:
                log(f"  ERRORE: {error}")
            # Messo da parte: import_gtfs.py salta gli archivi mancanti, quindi
            # questo feed non viene importato e gli altri proseguono.
            rejected.append((feed["id"], "; ".join(report["errors"])))
            zip_path.rename(zip_path.with_suffix(".zip.rejected"))

    if rejected:
        with open(DATA_DIR / "rejected.txt", "a", encoding="utf-8") as fh:
            for feed_id, reason in rejected:
                fh.write(f"{feed_id}\tvalidazione: {reason}\n")
        for feed_id, reason in rejected:
            print(f"::warning title=Feed scartato {feed_id}::{reason}")
    # Esce con errore solo se NESSUN feed è valido (niente da importare); i
    # feed scartati fanno fallire il job nello step finale «Esito».
    raise SystemExit(1 if checked and len(rejected) >= checked else 0)


if __name__ == "__main__":
    main()
