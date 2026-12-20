"""Costruisce l'indice orari compatto di una città di «Viaggia in continente».

Il GTFS di Roma (milioni di orari) non entra nel budget del database. Come per
CTM, l'orario resta fuori dal DB: questo script lo riduce a un indice binario
basato su «percorsi» (linea, direzione, destinazione, sequenza di fermate) e
«profili orari» (tempi relativi lungo un percorso). Ogni corsa diventa
(profilo, ora di partenza, servizio): qualche MB invece di centinaia.

Il calendario copre una finestra di DAYS giorni a partire da ieri (ora di
Roma): l'indice va ricostruito ogni notte (workflow continente-index).

Uso:
  python importer/build_city_index.py --city roma [--zip percorso.zip] [--out file]

Formato (little endian):
  'CIX1' | u32 lunghezza intestazione | intestazione JSON (utf-8) | pad a 8 |
  sezioni allineate a 8 byte, descritte in header["sections"]:
    {nome: {"type": "u8|u16|u32|i32|f32|json", "offset": byte, "count": n}}
  Le stringhe stanno nella sezione json "strings"; le altre sezioni ne
  contengono gli indici.
"""
import argparse
import csv
import gzip
import io
import json
import re
import struct
import sys
import urllib.request
import zipfile
from array import array
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
DAYS = 31
NO_COLOR = 0xFFFFFFFF


def log(msg):
    print(msg, flush=True)


def parse_time(value):
    value = (value or "").strip()
    if not value:
        return None
    parts = value.split(":")
    if len(parts) != 3:
        return None
    try:
        h, m, s = (int(p) for p in parts)
    except ValueError:
        return None
    return h * 3600 + m * 60 + s


def parse_date(value):
    value = (value or "").strip()
    return date(int(value[:4]), int(value[4:6]), int(value[6:8]))


def parse_color(value):
    value = (value or "").strip().lstrip("#")
    if len(value) != 6:
        return NO_COLOR
    try:
        return int(value, 16)
    except ValueError:
        return NO_COLOR


def open_csv(zf, name, required=True):
    names = {Path(n).name: n for n in zf.namelist()}
    if name not in names:
        if required:
            raise SystemExit(f"File mancante nel GTFS: {name}")
        return None
    raw = zf.open(names[name])
    text = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
    return csv.DictReader(text)


class Strings:
    def __init__(self):
        self.items = []
        self.index = {}

    def __call__(self, value):
        value = value or ""
        idx = self.index.get(value)
        if idx is None:
            idx = len(self.items)
            self.items.append(value)
            self.index[value] = idx
        return idx


def interpolate(times):
    """Riempie gli orari mancanti (fermate non «timepoint») linearmente."""
    known = [i for i, t in enumerate(times) if t is not None]
    if not known:
        return None
    first, last = known[0], known[-1]
    for i in range(first):
        times[i] = times[first]
    for i in range(last + 1, len(times)):
        times[i] = times[last]
    for a, b in zip(known, known[1:]):
        if b - a > 1:
            ta, tb = times[a], times[b]
            for i in range(a + 1, b):
                times[i] = ta + (tb - ta) * (i - a) // (b - a)
    return times


def nice_name(value):
    """«ROMA TERMINI» → «Roma Termini» (i nomi delle stazioni Trenitalia sono in maiuscolo)."""
    value = (value or "").strip()
    if value and value.upper() == value:
        small = {"di", "del", "della", "dei", "delle", "e", "in", "a", "da", "al", "sul"}
        words = []
        for i, w in enumerate(value.lower().split(" ")):
            w = "-".join(p[:1].upper() + p[1:] if (i == 0 or p not in small) else p for p in w.split("-"))
            words.append(w.replace("S.", "S.").replace("'", "'"))
        value = " ".join(words)
        value = value.replace("Ll", "LL").replace("Uir", "UIR")
    return value


ROMAN = re.compile(r"^(?=[ivxlc]+$)c{0,3}(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$")
SMALL = {"di", "del", "della", "dei", "delle", "degli", "e", "in", "a", "da", "al", "alla", "sul", "per", "con"}


def clean_stop_name(value):
    """Nomi delle fermate leggibili per le città con "clean_names": tolto «Fermata 252 - »
    (Torino), maiuscole/minuscole sistemate se il nome è tutto maiuscolo o tutto minuscolo
    («duomo m1 m3» → «Duomo M1 M3», «PORTA NUOVA» → «Porta Nuova»)."""
    v = re.sub(r"^\s*fermata\s+\d+\s*[-–]\s*", "", (value or "").strip(), flags=re.I)
    if not v or (v.upper() != v and v.lower() != v):
        return v
    out = []
    for i, w in enumerate(v.lower().split()):
        if re.fullmatch(r"m\d|s\d{1,2}|fs|fnm|rfi|atm|gtt|sfm\d?", w) or ROMAN.match(w):
            out.append(w.upper())
        elif i and w in SMALL:
            out.append(w)
        else:
            parts = []
            for part in w.split("-"):
                qs = part.split("'")
                # «dell'innovazione» → «dell'Innovazione» (articolo eliso minuscolo dopo la prima parola)
                parts.append("'".join(q if (j == 0 and len(qs) > 1 and i and q in {"dell", "dall", "nell", "sull", "all", "l", "d"}) else q[:1].upper() + q[1:] for j, q in enumerate(qs)))
            out.append("-".join(parts))
    return " ".join(out)


def build(city, zip_path, today=None, extras=()):
    """extras: [(percorso_zip, cfg)] con cfg = voce di city["extra_feeds"]."""
    tz = ZoneInfo("Europe/Rome")
    today = today or datetime.now(tz).date()
    base = today - timedelta(days=1)
    S = Strings()
    feeds = [(zip_path, None)] + list(extras)
    routes = {}
    r_id, r_short, r_long, r_agency, r_type, r_color, r_text = (
        array("I"), array("I"), array("I"), array("I"), array("H"), array("I"), array("I"))
    s_id, s_code, s_name, s_wheel = array("I"), array("I"), array("I"), array("B")
    s_lat, s_lon = array("f"), array("f")
    svc_mask = array("I")
    trips = {}
    freqs = {}
    times = {}
    extra_ends = {}  # corsa dei feed aggiuntivi -> (categoria, origine, destinazione)

    for zip_path, extra in feeds:
      pfx = f"{extra['id']}:" if extra else ""
      with zipfile.ZipFile(zip_path) as zf:
        # --- agenzie e linee -------------------------------------------------
        agencies = {}
        rows = open_csv(zf, "agency.txt", required=False)
        for r in rows or []:
            agencies[r.get("agency_id", "") or ""] = r.get("agency_name", "")
        default_agency = next(iter(agencies.values()), "")

        feed_routes = {}  # feed aggiuntivo: route_id -> categoria (es. REG)
        # feed principale ritagliato su un riquadro (es. Berlino dentro VBB Berlino-Brandeburgo):
        # si tengono solo le linee con almeno una corsa che tocca 2 fermate nel riquadro
        keep_routes = None
        if not extra and city.get("bbox"):
            b = city["bbox"]
            inside = set()
            for r in open_csv(zf, "stops.txt"):
                try:
                    if b[0] <= float(r["stop_lat"]) <= b[2] and b[1] <= float(r["stop_lon"]) <= b[3]:
                        inside.add(r["stop_id"])
                except (KeyError, ValueError):
                    pass
            hits = {}
            for r in open_csv(zf, "stop_times.txt"):
                if r["stop_id"] in inside:
                    hits[r["trip_id"]] = hits.get(r["trip_id"], 0) + 1
            keep_routes = {r["route_id"] for r in open_csv(zf, "trips.txt") if hits.get(r["trip_id"], 0) >= 2}
            log(f"riquadro {b}: fermate {len(inside)}, linee tenute {len(keep_routes)}")
            del hits
        for r in open_csv(zf, "routes.txt"):
            if extra:
                cat = (r.get("route_short_name") or "").strip()
                if cat in extra.get("categories", []):
                    feed_routes[r["route_id"]] = cat
                continue
            rid = r["route_id"]
            if keep_routes is not None and rid not in keep_routes:
                continue
            routes[rid] = len(r_id)
            r_id.append(S(rid))
            short = (r.get("route_short_name") or "").strip()
            if city.get("metro_prefix") and int(r.get("route_type") or 3) == 1 and short.isdigit():
                short = city["metro_prefix"] + short
            r_short.append(S(short))
            r_long.append(S(r.get("route_long_name", "")))
            r_agency.append(S(agencies.get(r.get("agency_id", ""), default_agency)))
            try:
                r_type.append(int(r.get("route_type") or 3) % 65536)
            except ValueError:
                r_type.append(3)
            r_color.append(parse_color(r.get("route_color")))
            r_text.append(parse_color(r.get("route_text_color")))
        log(f"{pfx or 'principale:'} linee: {len(feed_routes) if extra else len(r_id)}")

        # --- fermate ----------------------------------------------------------
        stops = {}
        all_names = {}  # feed aggiuntivo: anche le stazioni fuori area (capolinea)
        bbox = extra.get("bbox") if extra else city.get("bbox")
        for r in open_csv(zf, "stops.txt"):
            if extra:
                all_names[r["stop_id"]] = nice_name(r.get("stop_name", ""))
            if (r.get("location_type") or "0").strip() not in ("", "0"):
                continue
            try:
                lat, lon = float(r["stop_lat"]), float(r["stop_lon"])
            except (KeyError, ValueError):
                continue
            if bbox and not (bbox[0] <= lat <= bbox[2] and bbox[1] <= lon <= bbox[3]):
                continue
            stops[r["stop_id"]] = len(s_id)
            s_id.append(S(pfx + r["stop_id"] if not extra else f"{pfx}{r.get('stop_code') or r['stop_id']}"))
            s_code.append(S("" if extra else r.get("stop_code", "")))
            raw_name = r.get("stop_name", "")
            s_name.append(S(nice_name(raw_name) if extra else clean_stop_name(raw_name) if city.get("clean_names") else raw_name))
            s_lat.append(lat)
            s_lon.append(lon)
            try:
                s_wheel.append(int(r.get("wheelchair_boarding") or 0) % 256)
            except ValueError:
                s_wheel.append(0)
        log(f"{pfx or 'principale:'} fermate: {len(stops)}")

        # --- calendario: maschera di DAYS bit a partire da «base» ------------
        masks = {}
        rows = open_csv(zf, "calendar.txt", required=False)
        wd_cols = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
        for r in rows or []:
            start, end = parse_date(r["start_date"]), parse_date(r["end_date"])
            m = 0
            for i in range(DAYS):
                d = base + timedelta(days=i)
                if start <= d <= end and r.get(wd_cols[d.weekday()], "0").strip() == "1":
                    m |= 1 << i
            masks[r["service_id"]] = m
        rows = open_csv(zf, "calendar_dates.txt", required=False)
        for r in rows or []:
            i = (parse_date(r["date"]) - base).days
            if not 0 <= i < DAYS:
                masks.setdefault(r["service_id"], 0)
                continue
            m = masks.get(r["service_id"], 0)
            if r.get("exception_type", "").strip() == "1":
                m |= 1 << i
            else:
                m &= ~(1 << i)
            masks[r["service_id"]] = m
        services = {}
        for sid, m in masks.items():
            if m:
                services[sid] = len(svc_mask)
                svc_mask.append(m)
        log(f"{pfx or 'principale:'} servizi attivi nella finestra: {len(services)}")

        # --- corse ------------------------------------------------------------
        n_trips = 0
        for r in open_csv(zf, "trips.txt"):
            svc = services.get(r["service_id"])
            if extra:
                cat = feed_routes.get(r["route_id"])
                if svc is None or cat is None:
                    continue
                n_trips += 1
                tid = f"{pfx}{r.get('trip_short_name') or n_trips}#{n_trips}"
                trips[pfx + r["trip_id"]] = [None, 0, "", svc, tid]
                extra_ends[pfx + r["trip_id"]] = [cat, None, None, r.get("trip_short_name", "")]
                continue
            route = routes.get(r["route_id"])
            if svc is None or route is None:
                continue
            try:
                direction = int(r.get("direction_id") or 0) % 2
            except ValueError:
                direction = 0
            n_trips += 1
            head = r.get("trip_headsign", "") or ""
            if city.get("clean_names") and not extra:
                head = clean_stop_name(head)
            trips[r["trip_id"]] = [route, direction, head, svc, r["trip_id"]]
        log(f"{pfx or 'principale:'} corse nella finestra: {n_trips}")

        rows = open_csv(zf, "frequencies.txt", required=False)
        for r in rows or []:
            if not extra and r["trip_id"] in trips:
                a, b = parse_time(r["start_time"]), parse_time(r["end_time"])
                try:
                    h = int(r["headway_secs"])
                except (KeyError, ValueError):
                    continue
                if a is not None and b is not None and h > 0:
                    freqs.setdefault(r["trip_id"], []).append((a, b, h))

        # --- orari: raggruppati per corsa -------------------------------------
        n_rows = 0
        for r in open_csv(zf, "stop_times.txt"):
            tid = pfx + r["trip_id"]
            if tid not in trips:
                continue
            try:
                seq = int(r["stop_sequence"])
            except (KeyError, ValueError):
                continue
            if extra:
                # capolinea della corsa intera, anche fuori area, per il nome della relazione
                ends = extra_ends[tid]
                name = all_names.get(r["stop_id"], "")
                if ends[1] is None or seq < ends[1][0]:
                    ends[1] = (seq, name)
                if ends[2] is None or seq > ends[2][0]:
                    ends[2] = (seq, name)
            stop = stops.get(r["stop_id"])
            if stop is None:
                continue
            times.setdefault(tid, []).append(
                (seq, stop, parse_time(r.get("arrival_time")), parse_time(r.get("departure_time"))))
            n_rows += 1
        log(f"{pfx or 'principale:'} orari letti: {n_rows}")

      # feed aggiuntivo: una «linea» per categoria e relazione (es. «R Roma Termini – Albano Laziale»)
      if extra:
        labels = extra.get("labels", {})
        for tid, ends in extra_ends.items():
            if tid not in times:
                continue
            cat, first, last, _num = ends
            origin, dest = (first or (0, ""))[1], (last or (0, ""))[1]
            short, long_name = labels.get(cat, cat), f"{origin} – {dest}"
            for rn in extra.get("renames", []):
                if rn.get("cat") == cat and {origin, dest} == set(rn.get("ends", [])):
                    short, long_name = rn.get("short", short), f"{rn.get('long', '')} · {origin} – {dest}"
            key = (pfx, cat, origin, dest)
            route = routes.get(key)
            if route is None:
                route = len(r_id)
                routes[key] = route
                r_id.append(S(f"{pfx}{cat}:{origin}-{dest}"))
                r_short.append(S(short))
                r_long.append(S(long_name))
                r_agency.append(S(extra.get("agency", "")))
                r_type.append(2)
                r_color.append(parse_color(extra.get("color")))
                r_text.append(parse_color(extra.get("text_color")))
            t = trips[tid]
            t[0], t[2] = route, dest
        extra_ends.clear()

    # --- percorsi e profili orari --------------------------------------------
    # percorso = (linea, direzione, destinazione, sequenza fermate)
    # profilo  = tempi relativi (s dalla partenza) lungo un percorso
    # corsa    = (profilo, ora di partenza, servizio)
    spats = {}
    sp_rows = []  # (route, dir, head, stops)
    profs = {}
    pr_rows = []  # (spat, times)
    trip_rows = []  # (profile, start, svc, trip_id_str)
    for tid, rows in times.items():
        if len(rows) < 2:
            continue
        rows.sort()
        arr = interpolate([r[2] if r[2] is not None else r[3] for r in rows])
        dep = interpolate([r[3] if r[3] is not None else r[2] for r in rows])
        if arr is None or dep is None:
            continue
        start = dep[0]
        route, direction, head, svc, tid_str = trips[tid]
        # partenza da ogni fermata, arrivo al capolinea
        rel = tuple(d - start for d in dep[:-1]) + (arr[-1] - start,)
        skey = (route, direction, head, tuple(r[1] for r in rows))
        sp = spats.get(skey)
        if sp is None:
            sp = len(sp_rows)
            spats[skey] = sp
            sp_rows.append(skey)
        pkey = (sp, rel)
        pr = profs.get(pkey)
        if pr is None:
            pr = len(pr_rows)
            profs[pkey] = pr
            pr_rows.append(pkey)
        if tid in freqs:
            for a, b, h in freqs[tid]:
                t = a
                while t < b:
                    trip_rows.append((pr, t, svc, S(f"{tid_str}@{t}")))
                    t += h
        else:
            trip_rows.append((pr, start, svc, S(tid_str)))
    del times
    # profili ordinati per percorso, corse per (profilo, partenza)
    order = sorted(range(len(pr_rows)), key=lambda i: (pr_rows[i][0], i))
    remap = {old: new for new, old in enumerate(order)}
    pr_rows = [pr_rows[i] for i in order]
    trip_rows = sorted((remap[p], st, sv, sid) for p, st, sv, sid in trip_rows)
    log(f"percorsi: {len(sp_rows)} · profili: {len(pr_rows)} · corse: {len(trip_rows)}")

    sp_route, sp_dir, sp_head = array("I"), array("B"), array("I")
    sp_soff, sp_scount, sp_poff, sp_pcount = array("I"), array("I"), array("I"), array("I")
    sp_stop = array("I")
    for route, direction, head, st in sp_rows:
        sp_route.append(route)
        sp_dir.append(direction)
        sp_head.append(S(head))
        sp_soff.append(len(sp_stop))
        sp_scount.append(len(st))
        sp_stop.extend(st)
        sp_poff.append(0)
        sp_pcount.append(0)
    pr_toff, pr_tripoff, pr_tripcount = array("I"), array("I"), array("I")
    pr_time = array("i")
    for i, (sp, rel) in enumerate(pr_rows):
        if sp_pcount[sp] == 0:
            sp_poff[sp] = i
        sp_pcount[sp] += 1
        pr_toff.append(len(pr_time))
        pr_time.extend(rel)
        pr_tripoff.append(0)
        pr_tripcount.append(0)
    t_start, t_svc, t_id = array("i"), array("I"), array("I")
    for i, (p, start, svc, sid) in enumerate(trip_rows):
        if pr_tripcount[p] == 0:
            pr_tripoff[p] = i
        pr_tripcount[p] += 1
        t_start.append(start)
        t_svc.append(svc)
        t_id.append(sid)

    sections = [
        ("stop_id", "u32", s_id), ("stop_code", "u32", s_code), ("stop_name", "u32", s_name),
        ("stop_lat", "f32", s_lat), ("stop_lon", "f32", s_lon), ("stop_wheel", "u8", s_wheel),
        ("route_id", "u32", r_id), ("route_short", "u32", r_short), ("route_long", "u32", r_long),
        ("route_agency", "u32", r_agency), ("route_type", "u16", r_type),
        ("route_color", "u32", r_color), ("route_text", "u32", r_text),
        ("svc_mask", "u32", svc_mask),
        ("sp_route", "u32", sp_route), ("sp_dir", "u8", sp_dir), ("sp_head", "u32", sp_head),
        ("sp_soff", "u32", sp_soff), ("sp_scount", "u32", sp_scount),
        ("sp_poff", "u32", sp_poff), ("sp_pcount", "u32", sp_pcount), ("sp_stop", "u32", sp_stop),
        ("pr_toff", "u32", pr_toff), ("pr_tripoff", "u32", pr_tripoff),
        ("pr_tripcount", "u32", pr_tripcount), ("pr_time", "i32", pr_time),
        ("trip_start", "i32", t_start), ("trip_svc", "u32", t_svc), ("trip_id", "u32", t_id),
    ]
    header = {
        "version": 2,
        "city": city["id"],
        "name": city["name"],
        "region": city.get("region", ""),
        "center": city.get("center"),
        "operators": city.get("operators", ""),
        "built_at": datetime.now(tz).isoformat(timespec="seconds"),
        "base_date": base.strftime("%Y%m%d"),
        "days": DAYS,
        "tz": "Europe/Rome",
        "rt": city.get("rt", {}),
        "source_name": city.get("source_name", ""),
        "source_page": city.get("source_page", ""),
        "license_url": city.get("license_url", ""),
        "extra_sources": [{k: e.get(k, "") for k in ("id", "source_name", "source_page", "license_url", "attribution")}
                          for _z, e in extras],
        "counts": {"stops": len(s_id), "routes": len(r_id), "stop_patterns": len(sp_rows),
                   "time_profiles": len(pr_rows), "trips": len(trip_rows), "profile_times": len(pr_time)},
        "sections": {},
    }
    blobs = []
    offset = 0
    strings_blob = json.dumps(S.items, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    for name, typ, arr in sections + [("strings", "json", None)]:
        data = strings_blob if typ == "json" else arr.tobytes()
        if sys.byteorder != "little" and typ != "json":
            a = array(arr.typecode, arr)
            a.byteswap()
            data = a.tobytes()
        header["sections"][name] = {"type": typ, "offset": offset,
                                     "count": len(data) if typ == "json" else len(arr)}
        blobs.append(data)
        pad = (-len(data)) % 8
        if pad:
            blobs.append(b"\0" * pad)
        offset += len(data) + pad
    head = json.dumps(header, ensure_ascii=False).encode("utf-8")
    head += b" " * ((-(8 + len(head))) % 8)
    # gli offset delle sezioni sono relativi alla fine dell'intestazione
    return b"CIX1" + struct.pack("<I", len(head)) + head + b"".join(blobs), header


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--city", required=True)
    ap.add_argument("--zip", help="GTFS già scaricato (altrimenti lo scarica)")
    ap.add_argument("--out", help="file di uscita (default dist/continente/<city>-index.bin.gz)")
    ap.add_argument("--today", help="data di riferimento YYYY-MM-DD (test)")
    ap.add_argument("--extra-dir", help="cartella con i feed aggiuntivi già scaricati (<id>.zip)")
    args = ap.parse_args()

    cfg = json.loads((ROOT / "continente.json").read_text(encoding="utf-8"))
    city = next((c for c in cfg["cities"] if c["id"] == args.city), None)
    if not city:
        raise SystemExit(f"Città sconosciuta: {args.city}")
    zip_path = args.zip
    if not zip_path:
        zip_path = ROOT / "data" / f"continente_{city['id']}.zip"
        zip_path.parent.mkdir(parents=True, exist_ok=True)
        log(f"scarico {city['static_url']}")
        req = urllib.request.Request(city["static_url"], headers={"User-Agent": "trasportuesardigna.it"})
        with urllib.request.urlopen(req, timeout=300) as res, open(zip_path, "wb") as fh:
            while chunk := res.read(1 << 20):
                fh.write(chunk)
    today = date.fromisoformat(args.today) if args.today else None
    extras = []
    for extra in city.get("extra_feeds", []):
        path = Path(args.extra_dir) / f"{extra['id']}.zip" if args.extra_dir else ROOT / "data" / f"continente_{city['id']}_{extra['id']}.zip"
        if not path.exists():
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                log(f"scarico {extra['url']}")
                req = urllib.request.Request(extra["url"], headers={"User-Agent": "trasportuesardigna.it"})
                with urllib.request.urlopen(req, timeout=300) as res, open(path, "wb") as fh:
                    while chunk := res.read(1 << 20):
                        fh.write(chunk)
                zipfile.ZipFile(path).close()
            except Exception as exc:  # il feed aggiuntivo non deve bloccare la città
                log(f"ATTENZIONE: feed aggiuntivo {extra['id']} saltato: {exc}")
                path.unlink(missing_ok=True)
                continue
        extras.append((path, extra))
    blob, header = build(city, zip_path, today, extras)
    out = Path(args.out) if args.out else ROOT.parent / "dist" / "continente" / f"{city['id']}-index.bin.gz"
    out.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(out, "wb", compresslevel=9) as fh:
        fh.write(blob)
    log(f"scritto {out} · {out.stat().st_size / 1e6:.2f} MB (non compresso {len(blob) / 1e6:.2f} MB)")
    log(json.dumps(header["counts"]))
    if header["counts"]["trips"] == 0 or header["counts"]["stops"] == 0:
        raise SystemExit("Indice vuoto: feed scaduto o non valido")


if __name__ == "__main__":
    main()
