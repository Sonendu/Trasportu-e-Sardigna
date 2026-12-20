"""Lingue del sito: estrazione dei testi italiani e montaggio dei dizionari.

Uso:
  python3 importer/i18n_build.py extract OUT_DIR
      → OUT_DIR/items.json  {"id": "testo italiano"} con SOLO i testi non ancora
        tradotti in tutte le lingue (da far tradurre, stesso formato).
  python3 importer/i18n_build.py build OUT_DIR
      → legge OUT_DIR/items.json e OUT_DIR/out/<lingua>.json {"id": "traduzione"},
        controlla i segnaposto {0} {1}… e unisce in app/src/i18n/<lingua>.json.
  python3 importer/i18n_build.py check
      → per lingua: testi dell'interfaccia ancora senza traduzione.
Il sito (app/src/i18n.js) traduce al volo nodi di testo e attributi: i testi
con ${…} nel codice diventano modelli {0} {1}.
"""
import html, json, re, sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / 'app'
DICT = APP / 'src' / 'i18n'
LANGS = ['en', 'es', 'fr', 'de', 'pt', 'zh']
JS = ['main.js', 'continente.js', 'continente-api.js', 'timetable.js', 'maptools.js', 'geo.js',
      'favcolors.js', 'linemenu.js', 'api.js', 'placeindex.js']
WS = re.compile(r'\s+')
NOISE = re.compile(r'^(ArrowDown|ArrowUp|ArrowLeft|ArrowRight|Escape|Enter|ResizeObserver|Firefox|Chrome|Safari|Edge)$')


def norm(s):
    return WS.sub(' ', html.unescape(s)).strip()


def good(s):
    if not s or len(s) < 2 or not re.search(r'[A-Za-zÀ-ÿ]{2,}', s) or NOISE.match(s):
        return False
    if re.fullmatch(r'[a-z0-9_:\-./#?=&%]+', s) or re.match(r'^(https?:|mailto:|data:|/|#|\.|\[|@media)', s):
        return False
    if any(t in s for t in ('querySelector', '=>', 'function', 'px;', 'rgba(', 'var(--', 'http://', 'https://', 'getElementById')):
        return False
    if re.fullmatch(r'[a-z]+([A-Z][a-z]+)+', s) or re.fullmatch(r'[A-Z_]{2,}', s):
        return False
    if s.startswith('M') and re.fullmatch(r'[MmLlHhVvCcSsQqTtAaZz0-9 .,\-]+', s):
        return False
    return True


def extract_all():
    strings, templates = set(), set()

    class P(HTMLParser):
        skip = 0

        def handle_starttag(self, tag, attrs):
            if tag in ('script', 'style', 'svg'):
                self.skip += 1
            for k, v in attrs:
                if k in ('placeholder', 'aria-label', 'title', 'alt') and v and good(norm(v)):
                    strings.add(norm(v))

        def handle_endtag(self, tag):
            if tag in ('script', 'style', 'svg'):
                self.skip = max(0, self.skip - 1)

        def handle_data(self, d):
            t = norm(d)
            if not self.skip and good(t):
                strings.add(t)

    P().feed((APP / 'index.html').read_text())
    for f in JS:
        src = re.sub(r'^\s*//.*$', '', (APP / 'src' / f).read_text(), flags=re.M)
        for m in re.finditer(r"'((?:[^'\\\n]|\\.)*)'|\"((?:[^\"\\\n]|\\.)*)\"", src):
            s = m.group(1) if m.group(1) is not None else m.group(2)
            s = s.replace("\\'", "'").replace('\\"', '"').replace('\\n', ' ')
            for part in re.split(r'<[^>]*>', s):
                t = norm(part)
                if good(t) and '${' not in t:
                    strings.add(t)
        for m in re.finditer(r'`((?:[^`\\]|\\.)*)`', src, flags=re.S):
            s, out, i, n = m.group(1), '', 0, 0
            while i < len(s):
                if s.startswith('${', i):
                    j, d = i + 2, 1
                    while j < len(s) and d:
                        d += {'{': 1, '}': -1}.get(s[j], 0)
                        j += 1
                    for q in re.findall(r"'([^'\n]{3,})'", s[i + 2:j - 1]):
                        if good(norm(q)) and '<' not in q:
                            strings.add(norm(q))
                    out += '{%d}' % n
                    n += 1
                    i = j
                else:
                    out += s[i]
                    i += 1
            for t in (norm(x) for x in re.split(r'<[^>]*>', out)):
                stat = norm(re.sub(r'\{\d+\}', '', t))
                if not t or not good(stat) or not re.search(r'[A-Za-zÀ-ÿ]{3,}', stat):
                    continue
                if '{' in t:
                    k = iter(range(99))
                    t = re.sub(r'\{\d+\}', lambda _: '{%d}' % next(k), t)
                    if re.match(r'^[\w-]+\{\d\}[\w-]*$', t) or re.match(r'^(rotate|translate)', t):
                        continue
                    templates.add(t)
                else:
                    strings.add(t)
    return sorted(s for s in strings | templates if len(s) < 600)


def load_dict(lang):
    p = DICT / f'{lang}.json'
    return json.loads(p.read_text()) if p.exists() else {'s': {}, 'p': []}


def known(d):
    return set(d['s']) | {a for a, _ in d['p']}


def placeholders(s):
    return sorted(re.findall(r'\{\d+\}', s))


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'check'
    items = extract_all()
    if cmd == 'extract':
        out = Path(sys.argv[2])
        out.mkdir(parents=True, exist_ok=True)
        have = [known(load_dict(l)) for l in LANGS]
        todo = [s for s in items if not all(s in h for h in have)]
        (out / 'items.json').write_text(json.dumps({str(i): s for i, s in enumerate(todo)}, ensure_ascii=False, indent=0))
        print(f'{len(todo)} testi da tradurre → {out / "items.json"}')
    elif cmd == 'build':
        src_dir = Path(sys.argv[2])
        src = json.loads((src_dir / 'items.json').read_text())
        DICT.mkdir(parents=True, exist_ok=True)
        for lang in LANGS:
            f = src_dir / 'out' / f'{lang}.json'
            if not f.exists():
                print(f'{lang}: manca {f}')
                continue
            tr = json.loads(f.read_text())
            d = load_dict(lang)
            s, p = dict(d['s']), dict(d['p'])
            bad = []
            for k, it in src.items():
                v = tr.get(k)
                if not isinstance(v, str) or not v.strip() or placeholders(v) != placeholders(it):
                    bad.append(k)
                    continue
                if '{0}' in it:
                    p[it] = v
                elif v != it:
                    s[it] = v
            (DICT / f'{lang}.json').write_text(json.dumps({'s': dict(sorted(s.items())), 'p': sorted(p.items())}, ensure_ascii=False, separators=(',', ':')))
            print(f'{lang}: {len(s)} testi + {len(p)} modelli · scartati {len(bad)}{" " + ",".join(bad[:15]) if bad else ""}')
    else:
        for lang in LANGS:
            h = known(load_dict(lang))
            miss = [s for s in items if s not in h]
            print(f'{lang}: {len(miss)} senza traduzione (testi uguali in tutte le lingue compresi)')


if __name__ == '__main__':
    main()
