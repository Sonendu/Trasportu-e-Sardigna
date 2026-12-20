"""Elenco compatto di vie, località e luoghi da OpenStreetMap per i suggerimenti.

Serve ai campi «Partenza/Destinazione»: il sito cerca in questo file *nel browser*,
con tolleranza agli errori di battitura e completamento mentre si scrive, come
le app di mappe. Il testo digitato non lascia il dispositivo; Nominatim resta solo
per il numero civico esatto o se qui non si trova nulla.

Dati: OpenStreetMap (© contributori di OpenStreetMap, licenza ODbL) tramite
l'API Overpass, una query per area che scorre i comuni uno per uno (così ogni
via porta il nome del suo comune senza scaricare i confini).

Uso:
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
ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]

AREAS = {
    # Regione Sardegna (ISO 3166-2 IT-88)
    "sardegna": 'area["ISO3166-2"="IT-88"]["admin_level"="4"]->.reg;'
                'rel(area.reg)["boundary"="administrative"]["admin_level"="8"]->.comuni;',
    # Roma e comuni vicini (stesso riquadro dei treni regionali dell'indice di Roma)
    "roma": 'rel["boundary"="administrative"]["admin_level"="8"](41.60,12.10,42.30,13.00)->.comuni;',
}

BODY = """
foreach.comuni->.c(
  .c out tags;
  .c map_to_area->.ca;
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
);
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


def fetch(query):
    data = urllib.parse.urlencode({"data": query}).encode()
    last = None
    for attempt in range(4):
        url = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            log(f"Overpass: {url} (tentativo {attempt + 1})")
            req = urllib.request.Request(url, data=data, headers={"User-Agent": "trasportuesardigna.it (indice luoghi)"})
            with urllib.request.urlopen(req, timeout=1300) as res:
                return json.loads(res.read())
        except Exception as exc:  # rete o sovraccarico: si riprova con pazienza
            last = exc
            log(f"  errore: {exc}")
            time.sleep(60 * (attempt + 1))
    raise SystemExit(f"Overpass non disponibile: {last}")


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--area", required=True, choices=sorted(AREAS))
    ap.add_argument("--out", help="file di uscita (default app/public/geo/<area>.json)")
    ap.add_argument("--from-json", help="risposta Overpass già scaricata (test)")
    ap.add_argument("--min-items", type=int, default=0, help="errore se gli elementi sono meno di così")
    args = ap.parse_args()
    if args.from_json:
        data = json.loads(Path(args.from_json).read_text(encoding="utf-8"))
    else:
        data = fetch(f"[out:json][timeout:1200][maxsize:2000000000];{AREAS[args.area]}{BODY}")
    out_data = build(args.area, data.get("elements", []))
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
