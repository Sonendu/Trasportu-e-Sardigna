"""Costruisce l'indice binario compatto del feed CTM Cagliari.

Il feed CTM completo (3M di orari, ~500 MB nel database) non rientra nel
budget del database. Come da progetto, l'indice viene costruito qui e
pubblicato come file statico su Cloudflare Pages (app/public/):
l'Edge Function ctm-cache lo scarica a pezzi su richiesta e lo tiene in
cache in memoria, senza usare il database.

Formato binario (little endian):
  magic 'TCI1' | version u32 | built_at i64 |
  n_stops, n_routes, n_services, n_trips, n_stop_entries, n_trip_entries,
  n_exceptions u32 |
  strings: count u32, poi per stringa: len u16 + utf8 |
  stops: name_str u32, gtfsid_str u32, lat f32, lon f32 |
  routes: short_str u32, long_str u32, color_str u32, type u8 (pad 3) |
  services: name_str u32, weekday_mask u8 (pad 3), start u32, end u32 |
  exceptions: service_idx u32, date u32, ex_type u8 (pad 3) |
  trips: route_idx u32, service_idx u32, headsign_str u32, gtfs_tripid_str u32 |
  stop_entries: n_stops x (offset u32, count u32) |
  entries: dep u32, trip_idx u32 |
  trip_entries: n_trips x (offset u32, count u32) |
  entries2: stop_idx u32, dep u32, seq u16 (pad 2)
"""
import struct
import zipfile
from pathlib import Path

import common
from common import DATA_DIR, log, parse_gtfs_time

OUT = Path(__file__).resolve().parent.parent / "app" / "public" / "ctm-index.bin.gz"
ZIP = DATA_DIR / "ctm_cagliari_gtfs.zip"


class Blob:
    def __init__(self):
        self.strings = []
        self.index = {}

    def s(self, value):
        value = value or ""
        if value not in self.index:
            self.index[value] = len(self.strings)
            self.strings.append(value)
        return self.index[value]


def read_rows(zf, name):
    import csv
    import io

    for member in zf.namelist():
        if member.split("/")[-1] == name:
            with zf.open(member) as fh:
                for row in csv.DictReader(io.StringIO(fh.read().decode("utf-8-sig"))):
                    yield {k: (v.strip() if isinstance(v, str) else v) for k, v in row.items()}
            return
    raise FileNotFoundError(name)


def main():
    blob = Blob()
    with zipfile.ZipFile(ZIP) as zf:
        # ---- fermate -----------------------------------------------------
        stops = []  # (gtfs_id, name, lat, lon)
        for r in read_rows(zf, "stops.txt"):
            try:
                lat, lon = float(r["stop_lat"]), float(r["stop_lon"])
            except (ValueError, KeyError):
                continue
            stops.append((r["stop_id"], r["stop_name"], lat, lon))
        stop_idx = {s[0]: i for i, s in enumerate(stops)}
        log(f"fermate: {len(stops)}")

        # ---- linee -------------------------------------------------------
        routes = []
        route_idx = {}
        for r in read_rows(zf, "routes.txt"):
            route_idx[r["route_id"]] = len(routes)
            routes.append((r["route_id"], r.get("route_short_name") or "",
                          r.get("route_long_name") or "", r.get("route_color") or "",
                          int(r.get("route_type") or 3)))
        log(f"linee: {len(routes)}")

        # ---- calendari ---------------------------------------------------
        services = []
        service_idx = {}
        in_calendar = set()

        def svc(name):
            if name not in service_idx:
                service_idx[name] = len(services)
                services.append([name, 0, 0, 0])
            return service_idx[name]

        for r in read_rows(zf, "calendar.txt"):
            i = svc(r["service_id"])
            in_calendar.add(i)
            mask = 0
            for bit, day in enumerate(["monday", "tuesday", "wednesday", "thursday",
                                       "friday", "saturday", "sunday"]):
                if r.get(day) == "1":
                    mask |= 1 << bit
            services[i][1] = mask
            services[i][2] = int(r["start_date"])
            services[i][3] = int(r["end_date"])
        # feed solo con calendar_dates: copri tutto l'anno
        exceptions = []
        for r in read_rows(zf, "calendar_dates.txt"):
            i = svc(r["service_id"])
            exceptions.append((i, int(r["date"]), int(r["exception_type"])))
        for i, s in enumerate(services):
            if i not in in_calendar:
                s[2] = 20200101
                s[3] = 20991231
        log(f"servizi: {len(services)}, eccezioni: {len(exceptions)}")

        # ---- corse -------------------------------------------------------
        trips = []
        trip_idx = {}
        for r in read_rows(zf, "trips.txt"):
            if r["route_id"] not in route_idx:
                continue
            tkey = r["trip_id"]
            trip_idx[tkey] = len(trips)
            trips.append((route_idx[r["route_id"]], service_idx[r["service_id"]],
                          r.get("trip_headsign") or "", r.get("trip_id")))
        log(f"corse: {len(trips)}")

        # ---- orari: indice per fermata e per corsa ------------------------
        per_stop = {i: [] for i in range(len(stops))}
        per_trip = {i: [] for i in range(len(trips))}
        n = 0
        for r in read_rows(zf, "stop_times.txt"):
            dep = parse_gtfs_time(r.get("departure_time"))
            if dep is None:
                continue
            si = stop_idx.get(r["stop_id"])
            ti = trip_idx.get(r["trip_id"])
            if si is None or ti is None:
                continue
            seq = int(r["stop_sequence"]) if r.get("stop_sequence", "").isdigit() else 0
            per_stop[si].append((dep, ti))
            per_trip[ti].append((si, dep, seq))
            n += 1
        log(f"orari: {n}")

    # ordina le partenze per fermata
    for si in per_stop:
        per_stop[si].sort()
    for ti in per_trip:
        per_trip[ti].sort(key=lambda x: x[2])

    # ---- serializzazione -------------------------------------------------
    # prima costruisce le sezioni (popolando la tabella delle stringhe),
    # poi scrive header + stringhe + sezioni
    stops_bytes = b"".join(
        struct.pack("<2Iff", blob.s(name), blob.s(gtfs_id), lat, lon)
        for gtfs_id, name, lat, lon in stops
    )
    routes_bytes = b"".join(
        struct.pack("<3IB", blob.s(short), blob.s(long), blob.s(color), rtype) + b"\0\0\0"
        for rid, short, long, color, rtype in routes
    )
    services_bytes = b"".join(
        struct.pack("<IB3xII", blob.s(name), mask, start, end)
        for name, mask, start, end in services
    )
    exceptions_bytes = b"".join(
        struct.pack("<IIB3x", svc_i, date, ext) for svc_i, date, ext in exceptions
    )
    trips_bytes = b"".join(
        struct.pack("<4I", ridx, sidx, blob.s(headsign), blob.s(tid))
        for ridx, sidx, headsign, tid in trips
    )

    out = bytearray()
    out += b"TCI1"
    out += struct.pack("<Iq", 1, __import__("time").time_ns() // 1_000_000)
    n_stop_entries = sum(len(v) for v in per_stop.values())
    n_trip_entries = sum(len(v) for v in per_trip.values())
    out += struct.pack("<7I", len(stops), len(routes), len(services), len(trips),
                       n_stop_entries, n_trip_entries, len(exceptions))

    out += struct.pack("<I", len(blob.strings))
    for s in blob.strings:
        b = s.encode("utf-8")
        out += struct.pack("<H", len(b)) + b

    out += stops_bytes
    out += routes_bytes
    out += services_bytes
    out += exceptions_bytes
    out += trips_bytes

    # per fermata
    offset = 0
    for si in range(len(stops)):
        entries = per_stop[si]
        out += struct.pack("<2I", offset, len(entries))
        offset += len(entries)
    for si in range(len(stops)):
        for dep, ti in per_stop[si]:
            out += struct.pack("<2I", dep, ti)

    # per corsa
    offset = 0
    for ti in range(len(trips)):
        entries = per_trip[ti]
        out += struct.pack("<2I", offset, len(entries))
        offset += len(entries)
    for ti in range(len(trips)):
        for si, dep, seq in per_trip[ti]:
            out += struct.pack("<IIH2x", si, dep, seq)

    import gzip
    OUT.parent.mkdir(parents=True, exist_ok=True)
    raw = bytes(out)
    OUT.write_bytes(gzip.compress(raw, 6))
    log(f"indice: {len(raw) / 1e6:.1f} MB raw -> {OUT.stat().st_size / 1e6:.1f} MB gzip -> {OUT}")


if __name__ == "__main__":
    main()
