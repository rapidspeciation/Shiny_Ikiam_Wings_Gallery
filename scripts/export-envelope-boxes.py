#!/usr/bin/env python3
"""Export public/data/envelope_boxes.json from the Database Manager's envelope readings.

Read-only. The rows come from table `envelope_readings` of the deployed ithomiini_database,
opened with SQLite `mode=ro` over ssh. Only four columns are read (photo name, Drive file ID,
box, frame size) plus `turned`; the transcribed handwriting never leaves the server.

    python3 scripts/export-envelope-boxes.py [--host claudeclaw] [--out public/data/envelope_boxes.json]
    python3 scripts/export-envelope-boxes.py --rows rows.json     # replay a saved dump, no ssh

Those readings stop at the photos of October 2026. scripts/sync_envelope_boxes.py finds the envelope of
every photo added since (weekly, update_data.yml); its boxes are kept here (keep_found).

A box is exported only when
  * bbox_json is four finite numbers, x0 < x1 and y0 < y1, inside the frame of size_json,
  * the photo is one the Gallery already lists, under the same Drive file ID (a replaced photo
    has another file ID, so its old box is dropped, never guessed).

Output (compact, 4 decimals), keys as wing_boxes_app.json:
    {"version": 1, "sizes": [[1600,1200], ...],
     "photos": {"<photo>": ["<file id>", left, top, right, bottom, size index, turn?]}}
The size index lets the page check that the decoded photo still has the shape the box was read on.
`turn` (180, clockwise, display only) is there for the few photos checked by eye, see VERIFIED_TURNED.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

DB = "/home/ubuntu/ithomiini/shared/database.sqlite"
ROOT = Path(__file__).resolve().parent.parent
DATASETS = ("collection", "insectary", "crispr", "photo_lookup")

# `turned` = 180 records how the reader found a photo, not how the photo is now. All 33 such rows were
# compared with the copies the Gallery serves (23 Dec 2026; 32 have one). The stored box framed the
# envelope as it is in 32 of 32, so boxes are never moved. The writing was already upright in 25, which
# a blind turn would flip; it is upside down in these 7, the only ones whose crop is shown turned.
VERIFIED_TURNED = frozenset({
    "1tiQ1y9FRZhftUOAxWzcqr_RGqAJzAjQW", "11NvAKeVO8s1eC9O2_64kuoxxlmHxMDFv",
    "11Mzv22ZRLsk7tRwHcaUu33l2FVPPQjge", "11Nn4XK72KifGtqVHUTLCzMKGPgDcsoTd",
    "1ShY-4sLYSx_lkksNikrL26a6qi0_sPLe", "1w-DZ6DlL045E5XZEadCnvJTWIw1k-DVG",
    "1-wA4LgbH-fWFS93ELosfyWYFJCdGTm4D",
})

REMOTE = f"""
import json, sqlite3, sys
db = sqlite3.connect("file:{DB}?mode=ro", uri=True)
rows = db.execute("SELECT name, file_id, bbox_json, size_json, turned FROM envelope_readings ORDER BY name").fetchall()
json.dump(rows, sys.stdout)
"""


def fetch_rows(host: str) -> list:
    done = subprocess.run(["ssh", host, "python3 -"], input=REMOTE, capture_output=True, text=True, check=True)
    return json.loads(done.stdout)


def drive_id(url) -> str | None:
    """Same rule as driveFileId() in src/utils/wingBoxes.js."""
    m = re.search(r"[?&]id=([^&#]+)", url or "") or re.search(r"/file/d/([^/?#]+)", url or "")
    return m.group(1) if m else None


def box_key(name: str) -> str:
    """Same rule as boxKeyFromName() in src/composables/useCurationData.js."""
    return re.sub(r"\s+\((\d+)\)$", r"_\1", re.sub(r"\.[^.]*$", "", name))


def gallery_files(data_dir: Path) -> dict[str, set[str]]:
    """{photo key: Drive file IDs the Gallery shows it from}."""
    files: dict[str, set[str]] = {}

    def add(name, url):
        fid = drive_id(url)
        if name and fid:
            files.setdefault(box_key(str(name)).upper(), set()).add(fid)

    def walk(node):
        if isinstance(node, dict):
            if "Name" in node and "URL_to_view" in node:
                add(node["Name"], node["URL_to_view"])
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    for dataset in DATASETS:
        path = data_dir / f"{dataset}.json"
        if path.exists():
            walk(json.loads(path.read_text()))
    return files


def normalise(bbox_json, size_json):
    """(left, top, right, bottom), (W, H) with the box in 0..1, or None when either is unusable."""
    try:
        box, size = json.loads(bbox_json), json.loads(size_json)
    except (TypeError, ValueError):
        return None
    numbers = lambda v, n: isinstance(v, list) and len(v) == n and all(
        isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in v)
    if not numbers(box, 4) or not numbers(size, 2):
        return None
    (x0, y0, x1, y1), (w, h) = box, size
    if w <= 0 or h <= 0 or not (0 <= x0 < x1 <= w and 0 <= y0 < y1 <= h):
        return None
    out = tuple(round(v, 4) for v in (x0 / w, y0 / h, x1 / w, y1 / h))
    return (out, (int(w), int(h))) if out[0] < out[2] and out[1] < out[3] else None


def build(rows: list, files: dict[str, set[str]]):
    stats, sizes, photos = Counter(rows=len(rows)), [], {}
    for name, file_id, bbox_json, size_json, turned in rows:
        if bbox_json is None:
            stats["no_box"] += 1
            continue
        got = normalise(bbox_json, size_json)
        if not got:
            stats["invalid_geometry"] += 1
            continue
        stats["valid_box"] += 1
        shown = files.get(box_key(name).upper())
        if not shown:
            stats["photo_not_in_gallery"] += 1
            continue
        if file_id not in shown:
            stats["other_file_or_no_file_id"] += 1
            continue
        box, size = got
        if size not in sizes:
            sizes.append(size)
        turn = [180] if turned == 180 and file_id in VERIFIED_TURNED else []
        photos[box_key(name)] = [file_id, *box, sizes.index(size), *turn]
        stats["exported"] += 1
        stats["reader_turned_180"] += turned == 180
        stats["shown_turned_180"] += bool(turn)
    return {"version": 1, "sizes": [list(s) for s in sizes], "photos": photos}, stats


def keep_found(doc: dict, current: dict, files: dict[str, set[str]]) -> int:
    """Carry over the current file's boxes of photos the Database Manager has none for; returns how many."""
    kept, have = 0, {k.upper() for k in doc["photos"]}
    for key, row in current.get("photos", {}).items():
        if key.upper() in have or row[0] not in files.get(key.upper(), ()):
            continue
        size = current["sizes"][row[5]]
        if size not in doc["sizes"]:
            doc["sizes"].append(size)
        doc["photos"][key] = [*row[:5], doc["sizes"].index(size), *row[6:]]
        kept += 1
    return kept


def coverage(doc: dict, data_dir: Path) -> dict:
    """How much of the Collection gets an envelope."""
    keys = {k.upper(): v[0] for k, v in doc["photos"].items()}
    rows = json.loads((data_dir / "collection.json").read_text())
    photos = matched = with_photo = with_box = 0
    for row in rows:
        shown = row.get("all_photos") or []
        hits = sum(keys.get(box_key(str(p.get("Name"))).upper()) == drive_id(p.get("URL_to_view")) for p in shown)
        photos += len(shown)
        matched += hits
        with_photo += bool(shown)
        with_box += bool(hits)
    return {"collection_photos": photos, "photos_with_envelope": matched,
            "specimens_with_photos": with_photo, "specimens_with_envelope": with_box}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="claudeclaw")
    ap.add_argument("--rows", type=Path, help="saved JSON dump of the query instead of ssh")
    ap.add_argument("--data", type=Path, default=ROOT / "public" / "data")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    out = args.out or args.data / "envelope_boxes.json"

    rows = json.loads(args.rows.read_text()) if args.rows else fetch_rows(args.host)
    files = gallery_files(args.data)
    doc, stats = build(rows, files)
    if not doc["photos"]:
        print("no usable envelope boxes: the current file is kept", file=sys.stderr)
        return 1
    if out.exists():
        stats["kept_from_current_file"] = keep_found(doc, json.loads(out.read_text()), files)
    tmp = out.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, separators=(",", ":")) + "\n")
    os.replace(tmp, out)
    print(json.dumps({**stats, **coverage(doc, args.data), "bytes": out.stat().st_size}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
