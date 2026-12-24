#!/usr/bin/env python3
"""Find the paper envelope in gallery photos that have no envelope box yet.

Runs every week in `update_data.yml`, after the photo lists are refreshed. The first 12,173 boxes of
public/data/envelope_boxes.json came from one reading of the archive in October 2026
(scripts/export-envelope-boxes.py); this script keeps the file complete for photos added since, with the
same detector and the same crop rule (`envelope_det.onnx`, src/lib/ocr/envelope.ts of the Rename Photos app).

  1. Lists the gallery photos (Drive file IDs) that have no box and were not looked at before.
  2. Looks at them, newest first, on Drive's 1600 px copy.
  3. Adds the boxes to envelope_boxes.json. Photos with no envelope go to envelope_checked.json, so they
     are not downloaded again every week.

A photo that cannot be downloaded is tried again next time. Boxes already in the file are never changed
while their photo is still the one in the gallery. What was found is saved every 50 photos, so a run cut short
keeps it; a file that cannot be read, or a detector that cannot be downloaded, leaves both files as they were.

    pip install -r scripts/requirements.txt onnxruntime
    python scripts/sync_envelope_boxes.py [--max-photos 400] [--time-budget-sec 240] [--dry-run]
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import math
import os
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync_gallery_media as media  # noqa: E402

# The detector (Ultralytics YOLO, AGPL-3.0) stays in its own repository: fetched at one commit, checked by hash.
MODEL_URL = (
    "https://raw.githubusercontent.com/Fr4nzz/rename_photos_AI/"
    "21cb918c6d7dd4a4e8ac4540ca62b060f8312d55/web-app/public/models/envelope_det.onnx"
)
MODEL_SHA256 = "81f1c17b47275ba5ec904f2fdb420bcb0f051bc4c2568dec8d7b2b7e4a2ff22e"

WORK_SIDE = 1600      # the detector was trained on photos with this long side
CONFIDENCE = 0.25     # the Rename Photos app's threshold
SAME_BOX_IOU = 0.7
CHECKPOINT_EVERY = 50

BOXES_FILE = "envelope_boxes.json"
CHECKED_FILE = "envelope_checked.json"


# --- the detector --------------------------------------------------------------


def load_model_bytes(path: Path | None = None, *, get: Callable[..., Any] = media._http_get_bytes) -> bytes:
    """The detector's file, from `path` or its repository; never one with another hash."""
    if path is not None:
        data = Path(path).read_bytes()
    else:
        status, _, data = get(MODEL_URL, timeout=60)
        if status != 200:
            raise RuntimeError(f"envelope detector: HTTP {status}")
    digest = hashlib.sha256(data).hexdigest()
    if digest != MODEL_SHA256:
        raise RuntimeError(f"envelope detector: unexpected file {digest[:12]}")
    return data


def letterbox(rgb, side: int):
    """Fit inside side x side keeping the proportions, grey 114 around, RGB 0..1, NCHW."""
    cv2, np, _, _ = media._require_imaging_deps()
    h, w = rgb.shape[:2]
    scale = min(side / w, side / h)
    nw, nh = round(w * scale), round(h * scale)
    pad_x, pad_y = round((side - nw) / 2 - 0.1), round((side - nh) / 2 - 0.1)
    canvas = np.full((side, side, 3), 114, dtype=np.uint8)
    canvas[pad_y : pad_y + nh, pad_x : pad_x + nw] = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_LINEAR)
    return (canvas.astype(np.float32) / 255).transpose(2, 0, 1)[None], scale, pad_x, pad_y


def _iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def decode_boxes(output, scale: float, pad_x: int, pad_y: int, width: int, height: int) -> list[tuple[tuple, float]]:
    """[(x0, y0, x1, y1), score] of each envelope, surest first, from the model's [1, 37, N] output."""
    found = []
    for cx, cy, w, h, score in output[0, :5].T.tolist():
        if score < CONFIDENCE:
            continue
        box = (
            max(0.0, (cx - w / 2 - pad_x) / scale), max(0.0, (cy - h / 2 - pad_y) / scale),
            min(float(width), (cx + w / 2 - pad_x) / scale), min(float(height), (cy + h / 2 - pad_y) / scale),
        )
        if box[0] < box[2] and box[1] < box[3]:
            found.append((box, score))
    found.sort(key=lambda f: -f[1])
    kept: list[tuple[tuple, float]] = []
    for f in found:
        if all(_iou(k[0], f[0]) < SAME_BOX_IOU for k in kept):
            kept.append(f)
    return kept


def crop_bounds(box, width: int, height: int) -> list[int]:
    """The envelope with the 8 % margin (at least 12 px) the archive's boxes have."""
    x0, y0, x1, y1 = box
    m = max(12, math.floor(max(x1 - x0, y1 - y0) * 0.08 + 0.5))
    return [max(0, math.floor(x0 - m)), max(0, math.floor(y0 - m)),
            min(width, math.ceil(x1 + m)), min(height, math.ceil(y1 + m))]


class EnvelopeDetector:
    def __init__(self, model: bytes, threads: int = 2):
        import onnxruntime as ort  # type: ignore

        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        self.session = ort.InferenceSession(model, options, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0]

    def _look(self, rgb) -> tuple[tuple, float] | None:
        h, w = rgb.shape[:2]
        data, scale, pad_x, pad_y = letterbox(rgb, int(self.input.shape[2]))
        output = self.session.run(None, {self.input.name: data})[0]
        found = decode_boxes(output, scale, pad_x, pad_y, w, h)
        return max(found, key=lambda f: (f[0][2] - f[0][0]) * (f[0][3] - f[0][1])) if found else None

    def find(self, rgb) -> dict[str, Any] | None:
        """{ box: [x0, y0, x1, y1] px, size: [W, H], score } of the largest envelope, or None.

        A photo where none is found is looked at once more, mirrored: small dim wings beside the envelope
        (Ithomia) are what hides it, in the first look only.
        """
        _, np, _, _ = media._require_imaging_deps()
        h, w = rgb.shape[:2]
        found = self._look(rgb)
        if not found:
            mirrored = self._look(np.ascontiguousarray(rgb[:, ::-1]))
            if not mirrored:
                return None
            (x0, y0, x1, y1), score = mirrored
            found = ((w - x1, y0, w - x0, y1), score)
        box, score = found
        return {"box": crop_bounds(box, w, h), "size": [w, h], "score": round(score, 4)}


# --- photos ----------------------------------------------------------------------


def fetch_work_rgb(drive_id: str, *, is_heic: bool = False, timeout: int = 30):
    """The photo upright, long side at most 1600 px: Drive's resized copy, else the whole file."""
    try:
        status, kind, raw = media._http_get_bytes(
            f"https://lh3.googleusercontent.com/d/{drive_id}=s{WORK_SIDE}", timeout=timeout)
        if status != 200:
            raise RuntimeError(f"HTTP {status}")
        rgb = media._decode_image_bytes(raw, kind)
    except Exception:
        rgb = media.fetch_photo_rgb(drive_id, is_heic=is_heic, timeout=timeout)
    return media._resize_long_edge(rgb, WORK_SIDE)


# --- the two files ---------------------------------------------------------------


def load_boxes(path: Path) -> dict[str, Any]:
    doc = media._read_json_artifact(path, expected_map_key="photos")
    if doc is None:
        return {"version": 1, "sizes": [], "photos": {}}
    if not isinstance(doc.get("photos"), dict) or not isinstance(doc.get("sizes"), list):
        raise media.MalformedArtifactError(f"Expected 'sizes' and 'photos' in {path}")
    return doc


def load_checked(path: Path) -> set[str]:
    """File IDs of photos without an envelope, as this same detector saw them."""
    doc = media._read_json_artifact(path)
    if not doc or doc.get("detector") != MODEL_SHA256 or not isinstance(doc.get("none"), list):
        return set()
    return {i for i in doc["none"] if isinstance(i, str)}


def add_box(doc: dict[str, Any], key: str, file_id: str, found: dict[str, Any]) -> None:
    """One row in the format src/composables/useEnvelopeCrop.js reads."""
    w, h = found["size"]
    x0, y0, x1, y1 = found["box"]
    box = [round(x0 / w, 4), round(y0 / h, 4), round(x1 / w, 4), round(y1 / h, 4)]
    if not (0 <= box[0] < box[2] <= 1 and 0 <= box[1] < box[3] <= 1):
        raise ValueError(f"unusable box for {key}")
    if [w, h] not in doc["sizes"]:
        doc["sizes"].append([w, h])
    doc["photos"][key] = [file_id, *box, doc["sizes"].index([w, h])]


def pending_photos(photos: dict[str, dict[str, Any]], doc: dict[str, Any], checked: set[str]) -> list[dict[str, Any]]:
    """Photos to look at: those on a tab first, then the newest names.

    The file has one row per photo name. When two files carry one name, the one with a box keeps it;
    a row whose file left the gallery (a replaced photo) is free for the new file.
    """
    held = {str(k).upper(): row[0] for k, row in doc["photos"].items() if isinstance(row, list) and row}
    out, names = [], set()
    ordered = sorted(photos.values(), key=lambda r: str(r["drive_id"]))
    ordered.sort(key=lambda r: str(r.get("stem") or "").upper(), reverse=True)
    ordered.sort(key=lambda r: r["tabs"] == ["photo_lookup"])
    for rec in ordered:
        name = str(rec.get("stem") or "").upper()
        if not name or rec["drive_id"] in checked or name in names:
            continue
        holder = held.get(name)
        if holder and (holder == rec["drive_id"] or
                       (holder in photos and str(photos[holder].get("stem") or "").upper() == name)):
            continue
        names.add(name)
        out.append(rec)
    return out


def run(
    *,
    data_dir: Path,
    detector: Any = None,
    model_path: Path | None = None,
    fetch: Callable[..., Any] = fetch_work_rgb,
    max_photos: int = 400,
    time_budget_sec: float = 240.0,
    workers: int = 4,
    dry_run: bool = False,
    on_result: Callable[[dict[str, Any], dict[str, Any] | None], None] | None = None,
) -> dict[str, Any]:
    t0 = time.monotonic()
    boxes_path, checked_path = data_dir / BOXES_FILE, data_dir / CHECKED_FILE
    doc, checked = load_boxes(boxes_path), load_checked(checked_path)
    photos = media.parse_gallery_photos(data_dir)
    checked &= photos.keys()
    pending = pending_photos(photos, doc, checked)
    todo = pending[:max_photos] if max_photos > 0 else pending
    summary = {"gallery_photos": len(photos), "pending": len(pending), "looked_at": 0, "added": 0,
               "without_envelope": 0, "failed": 0, "stopped_by_time_budget": False}
    if dry_run or not todo:
        return summary
    detector = detector or EnvelopeDetector(load_model_bytes(model_path))

    def save() -> None:
        # The list of empty photos first: a stop between the two writes only repeats some work
        media._write_json_atomic(checked_path, {"version": 1, "detector": MODEL_SHA256, "none": sorted(checked)})
        media._write_json_atomic(boxes_path, doc)

    def over_budget() -> bool:
        return time_budget_sec > 0 and time.monotonic() - t0 >= time_budget_sec

    queue = iter(todo)
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers))
    in_flight: dict[concurrent.futures.Future, dict[str, Any]] = {}

    def refill() -> None:
        while len(in_flight) < 2 * max(1, workers):
            if over_budget():
                if not summary["stopped_by_time_budget"] and (summary["added"] or summary["without_envelope"]):
                    save()  # the downloads still running may outlast the workflow's limit
                summary["stopped_by_time_budget"] = True
                return
            rec = next(queue, None)
            if rec is None:
                return
            in_flight[pool.submit(fetch, rec["drive_id"], is_heic=bool(rec.get("is_heic")))] = rec

    try:
        refill()
        while in_flight:
            done, _ = concurrent.futures.wait(in_flight, timeout=100, return_when=concurrent.futures.FIRST_COMPLETED)
            if not done:
                summary["stopped_by_time_budget"] = True
                break
            for future in done:
                rec = in_flight.pop(future)
                summary["looked_at"] += 1
                try:
                    found = detector.find(future.result())
                    if found:
                        add_box(doc, rec["stem"], rec["drive_id"], found)
                except Exception as exc:
                    summary["failed"] += 1
                    print(f"[sync_envelope_boxes] warn: {rec['stem']}: {exc}", file=sys.stderr, flush=True)
                    continue
                if found:
                    summary["added"] += 1
                else:
                    checked.add(rec["drive_id"])
                    summary["without_envelope"] += 1
                if on_result:
                    on_result(rec, found)
                if (summary["added"] + summary["without_envelope"]) % CHECKPOINT_EVERY == 0:
                    save()
            refill()
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
        if summary["added"] or summary["without_envelope"]:
            save()
    summary["elapsed_sec"] = round(time.monotonic() - t0, 1)
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", type=Path, default=Path("public/data"))
    ap.add_argument("--model", type=Path, help="a local copy of the detector (same hash) instead of the download")
    ap.add_argument("--max-photos", type=int, default=400, help="0 = all")
    ap.add_argument("--time-budget-sec", type=float, default=240.0, help="0 = no limit")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--dry-run", action="store_true", help="only count the photos to look at")
    args = ap.parse_args(argv)
    try:
        summary = run(data_dir=args.data_dir, model_path=args.model, max_photos=args.max_photos,
                      time_budget_sec=args.time_budget_sec, workers=args.workers, dry_run=args.dry_run)
    except Exception as exc:
        print(f"[sync_envelope_boxes] not updated: {exc}", file=sys.stderr, flush=True)
        return 1
    print(json.dumps(summary), flush=True)
    return 0


if __name__ == "__main__":
    code = main()
    sys.stdout.flush()
    os._exit(code)  # a download still hanging must not hold the weekly update
