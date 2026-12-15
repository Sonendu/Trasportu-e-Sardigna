"""Utilità condivise dell'importatore GTFS di Sardegna Transit."""
import csv
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(__file__).resolve().parent / "data"
FEEDS_FILE = Path(__file__).resolve().parent / "feeds.json"


def load_env():
    """Carica .env della radice del progetto nelle variabili d'ambiente."""
    env_path = ROOT / ".env"
    if not env_path.exists():
        raise SystemExit("File .env non trovato nella radice del progetto.")
    for line in env_path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip())


def db_connection():
    """Connessione diretta a PostgreSQL (solo server-side, mai dal browser)."""
    import psycopg2
    import psycopg2.extras

    psycopg2.extras.register_uuid()
    url = os.environ.get("SUPABASE_DB_URL")
    if not url:
        raise SystemExit(
            "SUPABASE_DB_URL non impostata nel .env.\n"
            "Esempio: postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres"
        )
    return psycopg2.connect(url)


def load_feeds():
    return json.loads(FEEDS_FILE.read_text())["operators"]


def iter_feed_entries():
    """Itera (operator, feed) definiti in feeds.json."""
    for operator in load_feeds():
        for feed in operator["feeds"]:
            yield operator, feed


def read_csv_rows(path):
    """Legge un file GTFS come dict, gestendo BOM e virgolette."""
    with open(path, encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            yield {k: (v.strip() if isinstance(v, str) else v) for k, v in row.items()}


def parse_gtfs_time(value):
    """'HH:MM:SS' -> secondi dalla mezzanotte del giorno di servizio.

    Supporta orari oltre le 24:00 (servizio post-mezzanotte): NON troncare.
    """
    if not value:
        return None
    parts = value.split(":")
    try:
        h, m, s = int(parts[0]), int(parts[1]), int(parts[2])
    except (ValueError, IndexError):
        return None
    return h * 3600 + m * 60 + s


def parse_gtfs_date(value):
    """'AAAAMMGG' -> date, oppure None."""
    if not value or len(value) != 8 or not value.isdigit():
        return None
    from datetime import date

    return date(int(value[:4]), int(value[4:6]), int(value[6:8]))


def log(msg):
    print(msg, flush=True)


def die(msg):
    print(f"ERRORE: {msg}", file=sys.stderr, flush=True)
    sys.exit(1)
