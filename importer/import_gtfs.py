"""Importa gli archivi GTFS validati nel database Supabase.

Uso:
    python3 import_gtfs.py --feed trenitalia_gtfs
    python3 import_gtfs.py --all

Politica di sicurezza (guide §6.2):
  - ogni feed viene importato in UNA transazione: se un controllo fallisce,
    il rollback lascia intatti i dati esistenti (versione precedente);
  - ogni importazione è registrata in import_runs con conteggi ed errori;
  - gli ID GTFS restano stringhe, associati all'operatore.
"""
import argparse
import uuid
import zipfile
from datetime import date
from pathlib import Path

from common import (
    DATA_DIR,
    db_connection,
    iter_feed_entries,
    load_env,
    log,
    parse_gtfs_date,
    parse_gtfs_time,
)
from validate_gtfs import validate_zip


def read_feed_rows(zip_path):
    import csv
    import io

    rows = {}
    with zipfile.ZipFile(zip_path) as zf:
        wanted = [
            "agency.txt", "stops.txt", "routes.txt", "trips.txt", "stop_times.txt",
            "calendar.txt", "calendar_dates.txt", "shapes.txt", "feed_info.txt",
        ]
        for member in zf.namelist():
            name = member.split("/")[-1]
            if name in wanted:
                with zf.open(member) as fh:
                    rows[name] = list(csv.DictReader(io.StringIO(fh.read().decode("utf-8-sig"))))
    return rows


def ensure_operator_and_feed(cur, operator, feed):
    cur.execute(
        "insert into public.operators (code, name, website) values (%s, %s, %s) "
        "on conflict (code) do update set name = excluded.name "
        "returning id",
        (operator["code"], operator["name"], operator.get("website")),
    )
    operator_id = cur.fetchone()[0]
    cur.execute(
        "insert into public.feeds (operator_id, source_url, feed_type) values (%s, %s, %s) "
        "on conflict do nothing",
        (operator_id, feed["source_url"], "gtfs_static"),
    )
    cur.execute("select id from public.feeds where operator_id = %s and source_url = %s",
                (operator_id, feed["source_url"]))
    feed_id = cur.fetchone()[0]
    cur.execute(
        "update public.feeds set last_downloaded_at = coalesce(last_downloaded_at, now()) where id = %s",
        (feed_id,),
    )
    return operator_id, feed_id


def import_feed(conn, operator, feed, zip_path):
    counts = {"stops": 0, "routes": 0, "trips": 0, "stop_times": 0, "shapes": 0,
              "calendars": 0, "exceptions": 0}

    ok, report = validate_zip(zip_path)
    if not ok:
        raise RuntimeError(f"validazione fallita: {report['errors']}")

    rows = read_feed_rows(zip_path)

    with conn.cursor() as cur:
        operator_id, feed_id = ensure_operator_and_feed(cur, operator, feed)

        cur.execute(
            "insert into public.import_runs (feed_id, operator_id, status) values (%s, %s, 'running') returning id",
            (feed_id, operator_id),
        )
        run_id = cur.fetchone()[0]

        try:
            # dati precedenti dello stesso operatore: rimossi SOLO se tutto il
            # resto dell'importazione riuscirà (transazione unica)
            cur.execute("delete from public.stop_times where operator_id = %s", (operator_id,))
            cur.execute("delete from public.trips where operator_id = %s", (operator_id,))
            cur.execute("delete from public.routes where operator_id = %s", (operator_id,))
            cur.execute("delete from public.shapes where operator_id = %s", (operator_id,))
            cur.execute("delete from public.service_calendars where operator_id = %s", (operator_id,))
            cur.execute("delete from public.calendar_exceptions where operator_id = %s", (operator_id,))
            cur.execute("delete from public.stops where operator_id = %s", (operator_id,))

            # --- fermate -------------------------------------------------
            stop_map = {}
            stop_rows = []
            for r in rows.get("stops.txt", []):
                try:
                    lat, lon = float(r["stop_lat"]), float(r["stop_lon"])
                except (ValueError, KeyError):
                    continue
                internal = uuid.uuid4()
                stop_map[r["stop_id"]] = internal
                loc_type = r.get("location_type") or None
                stop_rows.append((
                    internal, operator_id, r["stop_id"], r.get("stop_code") or None,
                    r["stop_name"], lat, lon, loc_type or None,
                    r.get("parent_station") or None,
                    (r.get("stop_lat") and f"SRID=4326;POINT({lon} {lat})") or None,
                ))
            if stop_rows:
                from psycopg2.extras import execute_values

                execute_values(
                    cur,
                    """insert into public.stops
                       (id, operator_id, gtfs_stop_id, stop_code, name, latitude, longitude,
                        location_type, parent_station, location)
                       values %s""",
                    stop_rows, page_size=2000,
                )
            counts["stops"] = len(stop_rows)

            # --- calendari -----------------------------------------------
            from psycopg2.extras import execute_values

            cal_rows = []
            for r in rows.get("calendar.txt", []):
                start = parse_gtfs_date(r.get("start_date"))
                end = parse_gtfs_date(r.get("end_date"))
                if not start or not end:
                    continue
                cal_rows.append((
                    uuid.uuid4(), operator_id, r["service_id"],
                    r.get("monday") == "1", r.get("tuesday") == "1",
                    r.get("wednesday") == "1", r.get("thursday") == "1",
                    r.get("friday") == "1", r.get("saturday") == "1",
                    r.get("sunday") == "1", start, end,
                ))
            if cal_rows:
                execute_values(
                    cur,
                    """insert into public.service_calendars
                       (id, operator_id, gtfs_service_id, monday, tuesday, wednesday,
                        thursday, friday, saturday, sunday, start_date, end_date)
                       values %s""",
                    cal_rows, page_size=1000,
                )
            counts["calendars"] = len(cal_rows)

            exc_rows = []
            for r in rows.get("calendar_dates.txt", []):
                service_date = parse_gtfs_date(r.get("date"))
                if not service_date:
                    continue
                exc_rows.append((
                    operator_id, r["service_id"], service_date, int(r.get("exception_type") or 1),
                ))
            if exc_rows:
                execute_values(
                    cur,
                    "insert into public.calendar_exceptions (operator_id, gtfs_service_id, service_date, exception_type) values %s",
                    exc_rows, page_size=1000,
                )
            counts["exceptions"] = len(exc_rows)

            # --- linee ---------------------------------------------------
            route_map = {}
            route_rows = []
            for r in rows.get("routes.txt", []):
                internal = uuid.uuid4()
                route_map[r["route_id"]] = internal
                route_rows.append((
                    internal, operator_id, r["route_id"],
                    r.get("route_short_name") or None,
                    r.get("route_long_name") or None,
                    int(r["route_type"]) if r.get("route_type", "").isdigit() else 3,
                    r.get("route_color") or None,
                    r.get("route_text_color") or None,
                ))
            if route_rows:
                execute_values(
                    cur,
                    """insert into public.routes
                       (id, operator_id, gtfs_route_id, short_name, long_name, route_type, color, text_color)
                       values %s""",
                    route_rows, page_size=1000,
                )
            counts["routes"] = len(route_rows)

            # --- corse ---------------------------------------------------
            trip_map = {}
            trip_rows = []
            for r in rows.get("trips.txt", []):
                route_internal = route_map.get(r["route_id"])
                if not route_internal:
                    continue
                internal = uuid.uuid4()
                trip_map[r["trip_id"]] = internal
                trip_rows.append((
                    internal, operator_id, route_internal, r["trip_id"], r["service_id"],
                    r.get("trip_headsign") or None,
                    int(r["direction_id"]) if (r.get("direction_id") or "").isdigit() else None,
                    r.get("shape_id") or None,
                ))
            if trip_rows:
                execute_values(
                    cur,
                    """insert into public.trips
                       (id, operator_id, route_id, gtfs_trip_id, gtfs_service_id, headsign, direction_id, shape_id)
                       values %s""",
                    trip_rows, page_size=2000,
                )
            counts["trips"] = len(trip_rows)

            # --- orari di corsa ------------------------------------------
            st_rows = []
            for r in rows.get("stop_times.txt", []):
                trip_internal = trip_map.get(r["trip_id"])
                stop_internal = stop_map.get(r["stop_id"])
                if not trip_internal or not stop_internal:
                    continue
                seq = int(r["stop_sequence"]) if r.get("stop_sequence", "").isdigit() else None
                if seq is None:
                    continue
                st_rows.append((
                    operator_id, trip_internal, stop_internal, seq,
                    parse_gtfs_time(r.get("arrival_time")),
                    parse_gtfs_time(r.get("departure_time")),
                    r.get("stop_headsign") or None,
                    int(r["pickup_type"]) if (r.get("pickup_type") or "").isdigit() else None,
                    int(r.get("drop_off_type") or 0) if (r.get("drop_off_type") or "").isdigit() else None,
                    (r.get("timepoint") == "1") if r.get("timepoint") else None,
                ))
            if st_rows:
                execute_values(
                    cur,
                    """insert into public.stop_times
                       (operator_id, trip_id, stop_id, stop_sequence, arrival_seconds,
                        departure_seconds, stop_headsign, pickup_type, drop_off_type, timepoint)
                       values %s""",
                    st_rows, page_size=5000,
                )
            counts["stop_times"] = len(st_rows)

            # --- tracciati -----------------------------------------------
            # Per feed: skip_shapes = true evita di importare shapes.txt
            # (i tracciati completi di ARST sono ~1,5M di punti = centinaia
            # di MB, fuori budget: usare LineString semplificate in futuro).
            shape_rows = []
            if not feed.get("skip_shapes"):
                for r in rows.get("shapes.txt", []):
                    try:
                        lat, lon = float(r["shape_pt_lat"]), float(r["shape_pt_lon"])
                        seq = int(r["shape_pt_sequence"])
                    except (ValueError, KeyError):
                        continue
                    shape_rows.append((operator_id, r["shape_id"], seq, lat, lon))
            if shape_rows:
                execute_values(
                    cur,
                    "insert into public.shapes (operator_id, gtfs_shape_id, pt_sequence, latitude, longitude) values %s",
                    shape_rows, page_size=5000,
                )
            counts["shapes"] = len(shape_rows)

            # --- stato feed e import run ---------------------------------
            fi = (rows.get("feed_info.txt") or [{}])[0]
            cur.execute(
                """update public.feeds set
                     status = 'active',
                     valid_from = %s, valid_until = %s, feed_version = %s,
                     last_imported_at = now(), last_error = null
                   where id = %s""",
                (
                    parse_gtfs_date(fi.get("feed_start_date")),
                    parse_gtfs_date(fi.get("feed_end_date")),
                    fi.get("feed_version") or None,
                    feed_id,
                ),
            )
            cur.execute(
                """update public.import_runs set
                     status = 'success', finished_at = now(),
                     stops_count = %s, routes_count = %s, trips_count = %s,
                     stop_times_count = %s, shapes_count = %s
                   where id = %s""",
                (
                    counts["stops"], counts["routes"], counts["trips"],
                    counts["stop_times"], counts["shapes"], run_id,
                ),
            )
            conn.commit()
            log(
                f"  OK: {counts['stops']} fermate, {counts['routes']} linee, "
                f"{counts['trips']} corse, {counts['stop_times']} orari, {counts['shapes']} punti tracciato"
            )
        except Exception as exc:
            conn.rollback()
            try:
                with conn.cursor() as cur2:
                    cur2.execute(
                        "update public.import_runs set status = 'failed', finished_at = now(), "
                        "errors = to_jsonb(%s::text) where id = %s",
                        (str(exc), run_id),
                    )
                    cur2.execute(
                        "update public.feeds set status = 'error', last_error = %s where id = %s",
                        (str(exc), feed_id),
                    )
                    conn.commit()
            except Exception:
                conn.rollback()
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--feed", help="ID del feed da importare")
    parser.add_argument("--all", action="store_true", help="Importa tutti i feed scaricati")
    args = parser.parse_args()

    load_env()
    conn = db_connection()
    failed = []
    try:
        for operator, feed in iter_feed_entries():
            if args.feed and feed["id"] != args.feed:
                continue
            if feed.get("skip_import"):
                log(f"[{feed['id']}] importazione saltata (skip_import)")
                continue
            zip_path = DATA_DIR / f"{feed['id']}.zip"
            if not zip_path.exists():
                log(f"[{feed['id']}] archivio non scaricato, salto (esegui download_feeds.py)")
                continue
            log(f"[{operator['code']}] importazione feed {feed['id']}")
            try:
                import_feed(conn, operator, feed, zip_path)
            except Exception as exc:  # noqa: BLE001
                log(f"  ERRORE importazione: {exc}")
                failed.append((feed["id"], str(exc).splitlines()[0][:300] if str(exc) else type(exc).__name__))
    finally:
        conn.close()

    # Prima un errore di importazione veniva solo scritto nel log e il job
    # risultava verde: ora il feed fallito finisce in rejected.txt e lo step
    # finale del workflow segnala il problema (gli altri feed restano importati).
    if failed:
        with open(DATA_DIR / "rejected.txt", "a", encoding="utf-8") as fh:
            for feed_id, reason in failed:
                fh.write(f"{feed_id}\timportazione: {reason}\n")
        for feed_id, reason in failed:
            print(f"::warning title=Import fallito {feed_id}::{reason}")


if __name__ == "__main__":
    main()
