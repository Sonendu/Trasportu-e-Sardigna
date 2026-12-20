"""Elenco compatto di vie, località e luoghi da OpenStreetMap per i suggerimenti.

Serve ai campi «Partenza/Destinazione»: il sito cerca in questo file *nel browser*,
con tolleranza agli errori di battitura e completamento mentre si scrive, come
le app di mappe. Il testo digitato non lascia il dispositivo; Nominatim resta solo
per il numero civico esatto o se qui non si trova nulla.

Dati: OpenStreetMap (© contributori di OpenStreetMap, licenza ODbL) tramite
l'API Overpass, una query per area che scorre i comuni uno per uno (così ogni
via porta il nome del suo comune senza scaricare i confini).

Uso (workflow places-index: estratto Geofabrik ritagliato e filtrato con osmium):
  python importer/build_places_index.py --area sardegna --pbf sardegna.osm.pbf
Uso con Overpass (lento su una regione intera, una richiesta per comune):
  python importer/build_places_index.py --area sardegna [--out app/public/geo/sardegna.json]
  python importer/build_places_index.py --area roma --from-json risposta_overpass.json   (test)

Formato di uscita (JSON):
  {"v":1, "area":..., "built":..., "attribution":..., "towns":[nomi comuni],
   "cats":[etichette categoria], "items":[[nome, tipo, comune, lat*1e5, lon*1e5, cat, alias]]}
  tipo: 0 comune/città, 1 frazione o quartiere, 2 via/piazza, 3 luogo (con cat)
  alias: altri nomi separati da «|» (es. nome in sardo), o "" se assenti
"""
import argparse
import json
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]

# elenco dei comuni dell'area (una richiesta leggera)
AREAS = {
    # Regione Sardegna (ISO 3166-2 IT-88)
    "sardegna": 'area["ISO3166-2"="IT-88"]["admin_level"="4"]->.reg;'
                'rel(area.reg)["boundary"="administrative"]["admin_level"="8"];out ids tags;',
    # Roma e comuni vicini
    "roma": 'rel["boundary"="administrative"]["admin_level"="8"](41.70,12.20,42.12,12.85);out ids tags;',
    # Torino e Milano: usati solo con --pbf (estratto Geofabrik nord-ovest)
    "torino": 'rel["boundary"="administrative"]["admin_level"="8"](44.95,7.50,45.20,7.85);out ids tags;',
    "milano": 'rel["boundary"="administrative"]["admin_level"="8"](45.35,9.00,45.60,9.35);out ids tags;',
    # Berlino (solo --pbf): città-stato, il confine «comunale» è di livello 4
    "berlino": 'rel["boundary"="administrative"]["admin_level"="4"]["name"="Berlin"];out ids tags;',
}
# livelli amministrativi usati come «comune» (di solito 8; Berlino è una città-stato)
TOWN_LEVELS = {"berlino": {"4", "8"}}

# contenuto di un comune (area.ca): una richiesta per comune, così Overpass
# risponde in pochi secondi invece di andare in timeout su una regione intera
BODY = """
way["highway"]["name"]["highway"!~"^(motorway|motorway_link|trunk_link|primary_link|secondary_link|proposed|construction|platform|elevator|corridor|bus_stop|raceway|abandoned)$"](area.ca);
  out center tags qt;
  (
    node["place"~"^(city|town|village|hamlet|suburb|quarter|neighbourhood|locality|isolated_dwelling|square|island)$"]["name"](area.ca);
    nwr["amenity"~"^(hospital|clinic|university|college|school|townhall|library|theatre|cinema|police|post_office|courthouse|ferry_terminal|bus_station|marketplace|arts_centre|community_centre)$"]["name"](area.ca);
    nwr["tourism"~"^(attraction|museum|hotel|camp_site|viewpoint|zoo|theme_park|gallery|hostel)$"]["name"](area.ca);
    nwr["leisure"~"^(park|stadium|sports_centre|marina|water_park|garden)$"]["name"](area.ca);
    nwr["natural"~"^(beach|peak|bay|cape|cave_entrance)$"]["name"](area.ca);
    nwr["aeroway"="aerodrome"]["name"](area.ca);
    nwr["railway"~"^(station|halt)$"]["name"](area.ca);
    nwr["shop"~"^(mall|department_store)$"]["name"](area.ca);
    nwr["historic"~"^(archaeological_site|castle|monument|ruins|tower|church|fort)$"]["name"](area.ca);
    nwr["building"~"^(cathedral|church|basilica)$"]["name"](area.ca);
  );
  out center tags qt;
"""

CATS = [
    ("amenity", "hospital", "Ospedale"), ("amenity", "clinic", "Clinica"), ("amenity", "university", "Università"),
    ("amenity", "college", "Istituto"), ("amenity", "school", "Scuola"), ("amenity", "townhall", "Municipio"),
    ("amenity", "library", "Biblioteca"), ("amenity", "theatre", "Teatro"), ("amenity", "cinema", "Cinema"),
    ("amenity", "police", "Polizia"), ("amenity", "post_office", "Ufficio postale"), ("amenity", "courthouse", "Tribunale"),
    ("amenity", "ferry_terminal", "Porto"), ("amenity", "bus_station", "Autostazione"), ("amenity", "marketplace", "Mercato"),
    ("amenity", "arts_centre", "Centro culturale"), ("amenity", "community_centre", "Centro civico"),
    ("tourism", "attraction", "Attrazione"), ("tourism", "museum", "Museo"), ("tourism", "hotel", "Hotel"),
    ("tourism", "hostel", "Ostello"), ("tourism", "camp_site", "Campeggio"), ("tourism", "viewpoint", "Panorama"),
    ("tourism", "zoo", "Zoo"), ("tourism", "theme_park", "Parco divertimenti"), ("tourism", "gallery", "Galleria"),
    ("leisure", "park", "Parco"), ("leisure", "garden", "Giardino"), ("leisure", "stadium", "Stadio"),
    ("leisure", "sports_centre", "Centro sportivo"), ("leisure", "marina", "Porto turistico"), ("leisure", "water_park", "Parco acquatico"),
    ("natural", "beach", "Spiaggia"), ("natural", "peak", "Monte"), ("natural", "bay", "Baia"), ("natural", "cape", "Capo"),
    ("natural", "cave_entrance", "Grotta"), ("aeroway", "aerodrome", "Aeroporto"), ("railway", "station", "Stazione"),
    ("railway", "halt", "Stazione"), ("shop", "mall", "Centro commerciale"), ("shop", "department_store", "Grande magazzino"),
    ("historic", "archaeological_site", "Sito archeologico"), ("historic", "castle", "Castello"), ("historic", "monument", "Monumento"),
    ("historic", "ruins", "Rovine"), ("historic", "tower", "Torre"), ("historic", "church", "Chiesa"), ("historic", "fort", "Forte"),
    ("building", "cathedral", "Cattedrale"), ("building", "church", "Chiesa"), ("building", "basilica", "Basilica"),
]
TOWN_PLACES = {"city", "town", "village"}
SUB_PLACES = {"hamlet", "suburb", "quarter", "neighbourhood", "locality", "isolated_dwelling", "island"}
ALIAS_KEYS = ("name:sc", "name:it", "alt_name", "old_name", "short_name", "official_name", "loc_name")


def log(msg):
    print(msg, flush=True)


def norm(value):
    value = unicodedata.normalize("NFD", str(value or "").lower())
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    out = []
    for ch in value:
        out.append(ch if ch.isalnum() else " ")
    return " ".join("".join(out).split())


def fetch(query, tries=6, timeout=180, quiet=False):
    data = urllib.parse.urlencode({"data": query}).encode()
    last = None
    for attempt in range(tries):
        url = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            if not quiet or attempt:
                log(f"Overpass: {url} (tentativo {attempt + 1})")
            req = urllib.request.Request(url, data=data, headers={
                "User-Agent": "trasportuesardigna.it/1.0 (indice luoghi; bentuesonu@gmail.com)",
                "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as res:
                body = res.read()
            try:
                return json.loads(body)
            except ValueError:
                raise RuntimeError(f"risposta non JSON: {body[:160]!r}")
        except Exception as exc:  # rete o sovraccarico: si riprova con pazienza
            last = exc
            log(f"  errore: {exc}")
            time.sleep(min(120, 15 * (attempt + 1)))
    raise RuntimeError(f"Overpass non disponibile: {last}")


def fetch_area(area):
    comuni = fetch(f"[out:json][timeout:120];{AREAS[area]}", timeout=200).get("elements", [])
    comuni = [c for c in comuni if c.get("type") == "relation"]
    log(f"comuni da scaricare: {len(comuni)}")
    elements, failed = [], []
    for n, c in enumerate(comuni, 1):
        name = (c.get("tags") or {}).get("name", c["id"])
        q = f"[out:json][timeout:90];area(id:{3600000000 + c['id']})->.ca;{BODY}"
        try:
            part = fetch(q, tries=4, timeout=120, quiet=True).get("elements", [])
        except RuntimeError as exc:
            log(f"  {name}: saltato ({exc})")
            failed.append(name)
            continue
        elements.append({"type": "relation", "id": c["id"], "tags": c.get("tags") or {}})
        elements.extend(part)
        if n % 25 == 0 or n == len(comuni):
            log(f"  {n}/{len(comuni)} comuni · ultimo: {name} ({len(part)} elementi)")
        time.sleep(1.2)
    if failed:
        log(f"ATTENZIONE: comuni non scaricati ({len(failed)}): {', '.join(map(str, failed[:30]))}")
    if len(failed) > max(3, len(comuni) // 20):
        raise SystemExit("Troppi comuni non scaricati: non sovrascrivo l'elenco")
    return elements


def center(el):
    if "lat" in el and "lon" in el:
        return el["lat"], el["lon"]
    c = el.get("center")
    if c:
        return c["lat"], c["lon"]
    return None


def build(area, elements):
    towns, town_idx = [], {}
    cats, cat_idx = [], {}
    streets = {}  # (norm nome, comune) -> [nome, [punti], alias]
    others = {}   # (norm nome, comune, tipo, cat) -> item
    current = None

    def town_of(name):
        if name not in town_idx:
            town_idx[name] = len(towns)
            towns.append(name)
        return town_idx[name]

    def cat_of(label):
        if label not in cat_idx:
            cat_idx[label] = len(cats)
            cats.append(label)
        return cat_idx[label]

    for el in elements:
        tags = el.get("tags") or {}
        if el.get("type") == "relation" and tags.get("boundary") == "administrative":
            current = town_of(tags.get("name:it") or tags.get("name") or "")
            continue
        if current is None:
            continue
        name = (tags.get("name") or "").strip()
        pt = center(el)
        if not name or not pt:
            continue
        aliases = sorted({tags[k].strip() for k in ALIAS_KEYS if tags.get(k) and tags[k].strip() != name})
        alias = "|".join(aliases)
        if "highway" in tags and el.get("type") == "way":
            key = (norm(name), current)
            s = streets.setdefault(key, [name, [], set()])
            s[1].append(pt)
            s[2].update(aliases)
            continue
        place = tags.get("place")
        if place in TOWN_PLACES:
            kind, cat = 0, -1
        elif place in SUB_PLACES or place == "square":
            kind, cat = (2, -1) if place == "square" else (1, -1)
        else:
            label = next((lab for k, v, lab in CATS if tags.get(k) == v), None)
            if not label:
                continue
            kind, cat = 3, cat_of(label)
        key = (norm(name), current, kind, cat)
        if key not in others:
            others[key] = [name, kind, current, round(pt[0] * 1e5), round(pt[1] * 1e5), cat, alias]

    items = list(others.values())
    for (n, t), (name, pts, aliases) in streets.items():
        # punto della via: il centro di tratto più vicino alla media (sta sulla via)
        my = sum(p[0] for p in pts) / len(pts)
        mx = sum(p[1] for p in pts) / len(pts)
        lat, lon = min(pts, key=lambda p: (p[0] - my) ** 2 + (p[1] - mx) ** 2)
        if (n, t, 2, -1) in others:
            continue
        items.append([name, 2, t, round(lat * 1e5), round(lon * 1e5), -1, "|".join(sorted(aliases))])
    items.sort(key=lambda it: (it[1], norm(it[0])))
    return {
        "v": 1,
        "area": area,
        "built": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "attribution": "© contributori di OpenStreetMap (ODbL)",
        "towns": towns,
        "cats": cats,
        "items": items,
    }


# --- alternativa a Overpass: estratto Geofabrik (.osm.pbf) elaborato in locale ---
# Richiede pyosmium e shapely (pip install osmium shapely). Ritaglio dell'area:
#   osmium extract -b <bbox> regione.osm.pbf -o area.osm.pbf
BBOX = {"sardegna": (8.05, 38.80, 9.90, 41.35), "roma": (12.20, 41.70, 12.85, 42.12),
        "torino": (7.50, 44.95, 7.85, 45.20), "milano": (9.00, 45.35, 9.35, 45.60),
        "berlino": (13.08, 52.33, 13.77, 52.68)}
POI_KEYS = ("amenity", "tourism", "leisure", "natural", "aeroway", "railway", "shop", "historic", "building")


def elements_from_pbf(path, area):
    import osmium
    from shapely import wkb
    from shapely.strtree import STRtree
    from shapely.geometry import Point
    from shapely.validation import make_valid

    wkbf = osmium.geom.WKBFactory()
    minx, miny, maxx, maxy = BBOX[area]
    comuni, feats = [], []
    cat_pairs = {(k, v) for k, v, _ in CATS}
    excluded = {"motorway", "motorway_link", "trunk_link", "primary_link", "secondary_link", "proposed", "construction",
                "platform", "elevator", "corridor", "bus_stop", "raceway", "abandoned"}

    def tagdict(o):
        return {t.k: t.v for t in o.tags}

    def wanted_poi(tags):
        if tags.get("place") in TOWN_PLACES | SUB_PLACES | {"square"}:
            return True
        return any((k, tags.get(k)) in cat_pairs for k in POI_KEYS)

    class H(osmium.SimpleHandler):
        def node(self, n):
            if "name" not in n.tags:
                return
            tags = tagdict(n)
            if wanted_poi(tags):
                feats.append(("node", n.location.lat, n.location.lon, tags))

        def way(self, w):
            if "name" not in w.tags:
                return
            tags = tagdict(w)
            is_street = "highway" in tags and tags["highway"] not in excluded
            if not is_street and not wanted_poi(tags):
                return
            try:
                pts = [(nd.location.lat, nd.location.lon) for nd in w.nodes if nd.location.valid()]
            except osmium.InvalidLocationError:
                return
            if not pts:
                return
            lat = pts[len(pts) // 2][0] if is_street else sum(p[0] for p in pts) / len(pts)
            lon = pts[len(pts) // 2][1] if is_street else sum(p[1] for p in pts) / len(pts)
            feats.append(("way" if is_street else "poi", lat, lon, tags))

        def area(self, a):
            if a.tags.get("boundary") == "administrative" and a.tags.get("admin_level") in TOWN_LEVELS.get(area, {"8"}) and not a.from_way():
                try:
                    geom = wkb.loads(wkbf.create_multipolygon(a), hex=True)
                except Exception as exc:
                    log(f"  confine non costruito: {a.tags.get('name')} ({exc})")
                    return
                if not geom.is_valid:
                    geom = make_valid(geom)
                comuni.append((a.tags.get("name:it") or a.tags.get("name") or "", geom))

    H().apply_file(str(path), locations=True, idx="flex_mem")
    log(f"pbf: {len(comuni)} comuni, {len(feats)} elementi con nome")
    tree = STRtree([g for _, g in comuni])
    by_town = {}
    lost = 0
    for kind, lat, lon, tags in feats:
        if not (minx <= lon <= maxx and miny <= lat <= maxy):
            continue
        hits = tree.query(Point(lon, lat), predicate="within")
        if len(hits) > 1:  # confini annidati (es. stato e comune): il più piccolo
            hits = sorted(hits, key=lambda h: comuni[int(h)][1].area)
        if len(hits) == 0:
            # sul bordo o in un buco della geometria: il comune più vicino entro ~1 km
            near = tree.query_nearest(Point(lon, lat), max_distance=0.01)
            if len(near) == 0:
                lost += 1
                continue
            hits = near
        name = comuni[int(hits[0])][0]
        el = {"type": "way" if kind == "way" else "node", "lat": lat, "lon": lon, "tags": tags}
        if kind == "way":
            el = {"type": "way", "center": {"lat": lat, "lon": lon}, "tags": tags}
        by_town.setdefault(name, []).append(el)
    top = sorted(((len(v), k) for k, v in by_town.items()), reverse=True)[:8]
    log(f"pbf: senza comune {lost} · più elementi: " + ", ".join(f"{k} {n}" for n, k in top))
    elements = []
    for name, els in by_town.items():
        elements.append({"type": "relation", "tags": {"boundary": "administrative", "name": name}})
        elements.extend(els)
    return elements


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--area", required=True, choices=sorted(AREAS))
    ap.add_argument("--out", help="file di uscita (default app/public/geo/<area>.json)")
    ap.add_argument("--from-json", help="risposta Overpass già scaricata (test)")
    ap.add_argument("--pbf", help="estratto OpenStreetMap .osm.pbf già ritagliato sull'area (al posto di Overpass)")
    ap.add_argument("--min-items", type=int, default=0, help="errore se gli elementi sono meno di così")
    args = ap.parse_args()
    if args.from_json:
        elements = json.loads(Path(args.from_json).read_text(encoding="utf-8")).get("elements", [])
    elif args.pbf:
        elements = elements_from_pbf(args.pbf, args.area)
    else:
        elements = fetch_area(args.area)
    out_data = build(args.area, elements)
    counts = {k: sum(1 for it in out_data["items"] if it[1] == k) for k in range(4)}
    log(f"comuni: {len(out_data['towns'])} · città {counts[0]} · frazioni {counts[1]} · vie {counts[2]} · luoghi {counts[3]}")
    if len(out_data["items"]) < args.min_items:
        raise SystemExit(f"Troppo pochi elementi ({len(out_data['items'])}): non sovrascrivo il file")
    out = Path(args.out) if args.out else ROOT.parent / "app" / "public" / "geo" / f"{args.area}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(out_data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    log(f"scritto {out} · {out.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    sys.exit(main())
