"""Scarica i feed GTFS configurati in feeds.json e registra il download.

Uso:
    python3 download_feeds.py [--feed FEED_ID] [--all]
"""
import argparse
import zipfile
from pathlib import Path

import requests

from common import DATA_DIR, iter_feed_entries, load_env, log

DATA_DIR.mkdir(parents=True, exist_ok=True)
USER_AGENT = "SardegnaTransit-Importer/1.0 (open data pipeline)"


def download(feed):
    dest = DATA_DIR / f"{feed['id']}.zip"
    log(f"  download {feed['source_url']} ...")
    response = requests.get(feed["source_url"], timeout=180, headers={"User-Agent": USER_AGENT})
    response.raise_for_status()
    dest.write_bytes(response.content)
    # verifica leggibilità dello ZIP
    with zipfile.ZipFile(dest) as zf:
        bad = zf.testzip()
        if bad is not None:
            raise RuntimeError(f"ZIP corrotto, membro non valido: {bad}")
        names = zf.namelist()
    log(f"  salvato {dest} ({len(response.content) / 1e6:.1f} MB), {len(names)} file")
    return dest


def register_download(feed_id):
    from common import db_connection

    with db_connection() as conn, conn.cursor() as cur:
        cur.execute(
            "update public.feeds set last_downloaded_at = now(), status = 'downloaded' "
            "where id::text = %s or source_url = (select source_url from public.feeds where id::text = %s)",
            (feed_id, feed_id),
        )
        conn.commit()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--feed", help="ID del feed da scaricare (default: tutti)")
    parser.add_argument("--all", action="store_true", help="Scarica tutti i feed")
    args = parser.parse_args()

    load_env()
    targets = []
    for operator, feed in iter_feed_entries():
        if args.feed and feed["id"] != args.feed:
            continue
        targets.append((operator, feed))

    if not targets:
        log("Nessun feed corrisponde al filtro.")

    for operator, feed in targets:
        log(f"[{operator['code']}] feed {feed['id']}")
        try:
            download(feed)
        except Exception as exc:  # noqa: BLE001
            log(f"  ERRORE download: {exc}")


if __name__ == "__main__":
    main()
