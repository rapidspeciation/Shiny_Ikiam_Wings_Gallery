#!/usr/bin/env python3
"""Incremental, Sanger-independent gallery media, ColorChecker LUT, and life-stage sync.

Designed for ongoing `update_data.yml` runs on GitHub Actions as well as local backfills:
  1. Discovers unique non-`_todelete` gallery Drive IDs from `public/data/{collection,
     insectary,crispr,photo_lookup}.json`.
  2. When R2 credentials (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`) are
     configured (or `--output-dir` is given), finds ONLY Drive IDs missing from R2
     (`v1/roi/<id>.webp` / `v1/thumb/<id>.webp`), downloads each new photo once, and:
       - Encodes sharp Dual-Q WebP (`bg q=70`, raw sharp wings `q=92`, `method=6`,
         2000 px long edge, 4%-dilated + 16%-body-bridged + 22 px outward-feathered
         mask from `wing_outlines.json`, EXIF-transposed upright BEFORE mask
         rasterization; falls back to unblurred standard WebP `q=92 method=6` when no
         valid wing mask exists).
       - Encodes companion 400 px WebP thumbnail (`q=82`, `method=6`).
       - Extracts X-Rite ColorChecker 6-step neutral ramp (`patch6x3_u8_b64`, 18 bytes)
         into `public/data/color_luts.json` (preserving all existing entries).
       - Uploads `v1/roi/<id>.webp`, `v1/thumb/<id>.webp`, and ensures `v1/health.webp`
         exists on Cloudflare R2 via S3 API (`boto3`).
  3. Always refreshes `public/data/photo_lifestage.json` with explicit Insectary
     `LIFESTAGE` metadata overrides (`*larva*`/`*instar*` -> `l`, `*pupa*` -> `p`) and
     optional `photo_lifestage_app.json` readings without ever overwriting existing
     Sanger/model tags.
  4. Exits 0 gracefully if R2 credentials are unset so `update_data.yml` never breaks.
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures
import io
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

# Canonical X-Rite ColorChecker Classic/Passport 6-step neutral CIE Y reflectance
# and IEC 61966-2-1 sRGB targets (Munsell N9.5 white -> N2 black).
CC_REF_Y = [0.900, 0.591, 0.362, 0.198, 0.090, 0.031]
CC_REF_SRGB = [0.9541, 0.7929, 0.6368, 0.4831, 0.3334, 0.1927]

FLAG_CLIPPED_252 = 1
FLAG_TOP_CROPPED = 2
FLAG_TOP_PATCH_OOB = 4

LIFESTAGE_SCHEMA = "wings-gallery-photo-lifestage/1"
DEFAULT_LIFESTAGE_MODEL = "lifestage-cs6t-20261014"
DEFAULT_R2_BUCKET = "wings-gallery-media"

IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"
HEALTH_CACHE_CONTROL = "public, max-age=86400"

_HEIF_REGISTERED = False
_HAS_HEIF = False


def _ensure_heif_registered() -> bool:
    global _HEIF_REGISTERED, _HAS_HEIF
    if not _HEIF_REGISTERED:
        _HEIF_REGISTERED = True
        try:
            import pillow_heif  # type: ignore

            pillow_heif.register_heif_opener()
            _HAS_HEIF = True
        except Exception:
            _HAS_HEIF = False
    return _HAS_HEIF


def _require_imaging_deps():
    import cv2  # type: ignore
    import numpy as np  # type: ignore
    from PIL import Image, ImageOps  # type: ignore

    return cv2, np, Image, ImageOps


# --- Pure filename / URL / metadata helpers -----------------------------------


def extract_drive_file_id(url: Any) -> str | None:
    """Extract Google Drive file ID from gallery URLs (matching src/utils/imageProxy.js)."""
    if not url or not isinstance(url, str):
        return None
    target = url.strip()
    if not target:
        return None

    if "wsrv.nl" in target:
        try:
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(target).query)
            inner = qs.get("url", [None])[0]
            if inner:
                target = inner
        except Exception:
            pass

    for pat in (
        r"/v1/(?:roi|thumb)/([a-zA-Z0-9_-]+)\.webp(?:$|\?)",
        r"drive\.google\.com/uc\?.*?\bid=([a-zA-Z0-9_-]+)",
        r"drive\.google\.com/file/d/([a-zA-Z0-9_-]+)",
        r"drive\.usercontent\.google\.com/.*?\bid=([a-zA-Z0-9_-]+)",
        r"lh3\.googleusercontent\.com/d/([a-zA-Z0-9_-]+)",
        r"drive\.google\.com/thumbnail\?.*?\bid=([a-zA-Z0-9_-]+)",
        r"[?&]id=([a-zA-Z0-9_-]+)",
    ):
        m = re.search(pat, target)
        if m:
            return m.group(1)
    return None


def box_key_from_name(name: Any) -> str | None:
    """Derive canonical photo stem key matching src/composables/useCurationData.js."""
    if not name or not isinstance(name, str):
        return None
    cleaned = name.strip()
    if not cleaned:
        return None
    dot = cleaned.rfind(".")
    stem = cleaned if dot == -1 else cleaned[:dot]
    return re.sub(r"\s+\((\d+)\)$", r"_\1", stem)


def is_heic_name(name: Any) -> bool:
    return bool(re.search(r"\.hei[cf]$", str(name or "").strip(), re.IGNORECASE))


def is_todelete_name(name: Any) -> bool:
    return "_todelete" in str(name or "").lower()


def _iter_row_photos(row: dict[str, Any]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    photos = row.get("all_photos")
    if isinstance(photos, list) and photos:
        for p in photos:
            if isinstance(p, dict) and p.get("URL_to_view"):
                out.append(
                    {
                        "URL_to_view": str(p["URL_to_view"]),
                        "Name": str(p.get("Name") or ""),
                    }
                )
        return out
    specimen = str(row.get("CAM_ID") or "")
    if row.get("URLd"):
        out.append({"URL_to_view": str(row["URLd"]), "Name": f"{specimen}d.JPG" if specimen else ""})
    if row.get("URLv"):
        out.append({"URL_to_view": str(row["URLv"]), "Name": f"{specimen}v.JPG" if specimen else ""})
    return out


def _read_json_optional(path: Path) -> Any:
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _write_json_atomic(path: Path, payload: Any, *, compact: bool = True) -> bool:
    """Write JSON atomically only if content differs from the existing file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if compact:
        text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    else:
        text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    if path.is_file():
        try:
            if path.read_text(encoding="utf-8") == text:
                return False
        except Exception:
            pass
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)
    return True


def parse_gallery_photos(data_dir: str | Path) -> dict[str, dict[str, Any]]:
    """Discover all unique non-`_todelete` gallery Drive IDs from public/data JSONs.

    Returns a dict keyed by Google Drive file ID with:
      drive_id, name, stem, url, is_heic, tabs (sorted list of source names).
    """
    root = Path(data_dir)
    sources = (
        ("collection", "collection.json"),
        ("insectary", "insectary.json"),
        ("crispr", "crispr.json"),
        ("photo_lookup", "photo_lookup.json"),
    )
    photos_by_id: dict[str, dict[str, Any]] = {}
    todelete_ids: set[str] = set()

    for tab_name, filename in sources:
        rows = _read_json_optional(root / filename)
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            for p in _iter_row_photos(row):
                did = extract_drive_file_id(p.get("URL_to_view"))
                if not did:
                    continue
                name = p.get("Name", "")
                if is_todelete_name(name):
                    todelete_ids.add(did)
                    continue
                rec = photos_by_id.get(did)
                if rec is None:
                    stem = box_key_from_name(name)
                    photos_by_id[did] = {
                        "drive_id": did,
                        "name": name,
                        "stem": stem,
                        "url": p["URL_to_view"],
                        "is_heic": is_heic_name(name),
                        "tabs": [tab_name],
                    }
                else:
                    if not rec["name"] and name:
                        rec["name"] = name
                        rec["stem"] = box_key_from_name(name)
                        rec["is_heic"] = is_heic_name(name)
                    if tab_name not in rec["tabs"]:
                        rec["tabs"].append(tab_name)

    for did in todelete_ids:
        photos_by_id.pop(did, None)

    for rec in photos_by_id.values():
        rec["tabs"].sort()
    return photos_by_id


def lookup_wing_outline_entry(
    outlines_photos: dict[str, Any] | None,
    stem: str | None,
    drive_id: str | None = None,
) -> dict[str, Any] | None:
    """Look up a photo's wing outline entry, enforcing same-file parity (matching wingBoxes.js)."""
    if not outlines_photos or not stem:
        return None
    entry = (
        outlines_photos.get(stem)
        or outlines_photos.get(stem.upper())
        or outlines_photos.get(stem.lower())
    )
    if not isinstance(entry, dict) or not isinstance(entry.get("w"), list):
        return None
    entry_file = entry.get("file")
    if drive_id and entry_file and entry_file != drive_id:
        return None
    return entry


# --- Exact SVG outline rasterizer & sharp Dual-Q WebP encoder -----------------


def parse_svg_path(d: str) -> list[tuple[int, int]]:
    """Parse absolute (`M ... Z`) or relative (`m x y l dx dy ... z`) 0..1000 SVG outline paths."""
    pts: list[tuple[int, int]] = []
    if not isinstance(d, str) or not d:
        return pts
    if d.startswith("m"):
        m = re.match(r"^m(-?\d+)\s+(-?\d+)l(.+)z$", d)
        if not m:
            return pts
        x, y = int(m.group(1)), int(m.group(2))
        pts.append((x, y))
        nums = [int(t) for t in re.findall(r"-?\d+", m.group(3))]
        for i in range(0, len(nums) - 1, 2):
            x += nums[i]
            y += nums[i + 1]
            pts.append((x, y))
    else:
        nums = [int(t) for t in re.findall(r"-?\d+", d)]
        for i in range(0, len(nums) - 1, 2):
            pts.append((nums[i], nums[i + 1]))
    return pts


def rasterize_wing_polys(wing_polys: Any, width: int, height: int):
    """Rasterize wing outlines/polygons onto a (height, width) uint8 mask (0 or 1).

    Accepts:
      - None / empty -> all-zero mask
      - wing_outlines.json photo dict `{"w": [["fw"|"hw", half, svg_d], ...]}` (skips kind "x")
      - list of wing_outlines entries `[["fw", "l", svg_d], ...]`
      - list of SVG path strings `["m...z", "M...Z"]` (0..1000 grid)
      - list of polygon point sequences `[[(x, y), ...], ...]` (normalized [0..1] floats or pixel coords)
    """
    cv2, np, _, _ = _require_imaging_deps()
    mask = np.zeros((height, width), dtype=np.uint8)
    if wing_polys is None:
        return mask

    items = wing_polys.get("w", []) if isinstance(wing_polys, dict) else wing_polys
    if not items:
        return mask

    def _fill_svg_1000(d: str) -> None:
        pts = parse_svg_path(d)
        if len(pts) < 3:
            return
        poly = np.array(
            [[int(round(px / 1000.0 * width)), int(round(py / 1000.0 * height))] for px, py in pts],
            dtype=np.int32,
        )
        cv2.fillPoly(mask, [poly], 1)

    for item in items:
        if isinstance(item, str):
            _fill_svg_1000(item)
            continue
        if isinstance(item, (list, tuple)) and len(item) >= 3 and isinstance(item[0], str) and isinstance(item[2], str):
            if item[0] in ("fw", "hw"):
                _fill_svg_1000(item[2])
            continue
        # Raw polygon sequence of (x, y) points
        try:
            arr = np.asarray(item, dtype=np.float64)
            if arr.ndim == 2 and arr.shape[0] >= 3 and arr.shape[1] == 2:
                if float(arr.max()) <= 1.0 and float(arr.min()) >= 0.0:
                    poly = np.column_stack(
                        [np.rint(arr[:, 0] * width), np.rint(arr[:, 1] * height)]
                    ).astype(np.int32)
                else:
                    poly = np.rint(arr).astype(np.int32)
                cv2.fillPoly(mask, [poly], 1)
        except Exception:
            continue

    return mask


def build_sharp_roi_alpha(
    wing_mask,
    dilate_frac: float = 0.04,
    bridge_span_frac: float = 0.16,
    feather_px: float = 22.0,
):
    """Build 4%-dilated + 16%-body-bridged + outward-feathered ROI alpha mask in [0, 1].

    Inside the dilated core (wings + hair pencils + 4% buffer), alpha == 1.000 strictly
    so wing pixels receive zero pre-encode modification.
    """
    cv2, np, _, _ = _require_imaging_deps()
    H, W = wing_mask.shape[:2]
    short_side = min(H, W)
    scale = min(1.0, 1000.0 / max(H, W))
    sw, sh = max(1, int(round(W * scale))), max(1, int(round(H * scale)))
    m_small = cv2.resize(wing_mask.astype(np.uint8), (sw, sh), interpolation=cv2.INTER_NEAREST)

    ys, xs = np.where(m_small > 0)
    if len(xs) > 0:
        span = max(int(xs.max() - xs.min()), int(ys.max() - ys.min()))
        bridge_r = max(4, int(round(span * bridge_span_frac)))
        k_bridge = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * bridge_r + 1, 2 * bridge_r + 1))
        bridged = cv2.morphologyEx(m_small, cv2.MORPH_CLOSE, k_bridge)
    else:
        bridged = m_small.copy()

    dil_r = max(3, int(round(short_side * dilate_frac * scale)))
    k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * dil_r + 1, 2 * dil_r + 1))
    dilated = cv2.dilate(bridged, k_dil)

    feather_s = max(2.0, feather_px * scale)
    dist_out = cv2.distanceTransform((1 - dilated).astype(np.uint8), cv2.DIST_L2, 5)
    alpha_small = np.exp(-0.5 * (dist_out / feather_s) ** 2).astype(np.float32)
    alpha_small[dilated > 0] = 1.0
    alpha_small[alpha_small < 0.005] = 0.0

    alpha = cv2.resize(alpha_small, (W, H), interpolation=cv2.INTER_LINEAR)
    core_full = cv2.resize(dilated, (W, H), interpolation=cv2.INTER_NEAREST)
    alpha = np.where(core_full > 0, 1.0, alpha).astype(np.float32)
    return alpha, core_full


def load_upright_rgb(source: Any):
    """Load bytes / file path / PIL Image / ndarray as an EXIF-transposed upright uint8 RGB ndarray."""
    _, np, Image, ImageOps = _require_imaging_deps()
    _ensure_heif_registered()

    if isinstance(source, np.ndarray):
        arr = np.asarray(source, dtype=np.uint8)
        if arr.ndim == 2:
            arr = np.stack([arr, arr, arr], axis=-1)
        elif arr.ndim == 3 and arr.shape[2] == 4:
            arr = arr[:, :, :3]
        if arr.ndim != 3 or arr.shape[2] != 3:
            raise ValueError(f"Expected RGB ndarray (H, W, 3), got shape {arr.shape}")
        return arr

    if isinstance(source, Image.Image):
        upright = ImageOps.exif_transpose(source).convert("RGB")
        return np.asarray(upright, dtype=np.uint8)

    if isinstance(source, (bytes, bytearray, memoryview)):
        with Image.open(io.BytesIO(source)) as im:
            upright = ImageOps.exif_transpose(im).convert("RGB")
            return np.asarray(upright, dtype=np.uint8)

    with Image.open(Path(source)) as im:
        upright = ImageOps.exif_transpose(im).convert("RGB")
        return np.asarray(upright, dtype=np.uint8)


def _resize_long_edge(arr_rgb, max_edge: int):
    _, np, Image, _ = _require_imaging_deps()
    h, w = arr_rgb.shape[:2]
    long_edge = max(h, w)
    if max_edge <= 0 or long_edge <= max_edge:
        return arr_rgb
    scale = max_edge / float(long_edge)
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    im = Image.fromarray(arr_rgb).resize((nw, nh), Image.Resampling.LANCZOS)
    return np.asarray(im, dtype=np.uint8)


def _encode_webp_bytes(arr_rgb, *, quality: int, method: int = 6) -> bytes:
    _, _, Image, _ = _require_imaging_deps()
    buf = io.BytesIO()
    Image.fromarray(arr_rgb).save(buf, format="WEBP", quality=int(quality), method=int(method))
    return buf.getvalue()


def build_dual_q_webp(
    img_rgb: Any,
    wing_polys: Any = None,
    bg_q: int = 70,
    wing_q: int = 92,
    max_edge: int = 2000,
    *,
    method: int = 6,
    dilate_frac: float = 0.04,
    bridge_span_frac: float = 0.16,
    feather_px: float = 22.0,
) -> bytes:
    """Encode a non-blurry Dual-Q WebP (`bg q=70`, raw sharp wings `q=92`, `method=6`).

    EXIF orientation is transposed upright BEFORE mask rasterization when a PIL Image,
    raw bytes, or file path is passed. If `wing_polys` is absent or empty, encodes an
    unblurred standard WebP at `quality=wing_q, method=method`.
    """
    _, np, Image, _ = _require_imaging_deps()
    upright = load_upright_rgb(img_rgb)
    arr = _resize_long_edge(upright, max_edge)
    H, W = arr.shape[:2]

    wing_mask = rasterize_wing_polys(wing_polys, W, H)
    if not np.any(wing_mask):
        return _encode_webp_bytes(arr, quality=wing_q, method=method)

    alpha, _ = build_sharp_roi_alpha(
        wing_mask,
        dilate_frac=dilate_frac,
        bridge_span_frac=bridge_span_frac,
        feather_px=feather_px,
    )
    bg_bytes = _encode_webp_bytes(arr, quality=bg_q, method=4)
    with Image.open(io.BytesIO(bg_bytes)) as bg_im:
        bg_dec = np.asarray(bg_im.convert("RGB"), dtype=np.uint8)

    a3 = alpha[:, :, None]
    comp = np.clip(
        np.rint(a3 * arr.astype(np.float32) + (1.0 - a3) * bg_dec.astype(np.float32)),
        0,
        255,
    ).astype(np.uint8)
    return _encode_webp_bytes(comp, quality=wing_q, method=method)


def make_thumb_webp(
    img_rgb: Any,
    max_edge: int = 400,
    q: int = 82,
    *,
    method: int = 6,
) -> bytes:
    """Encode companion 400 px WebP thumbnail (`q=82`, `method=6`)."""
    upright = load_upright_rgb(img_rgb)
    arr = _resize_long_edge(upright, max_edge)
    return _encode_webp_bytes(arr, quality=q, method=method)


def make_health_webp() -> bytes:
    """Build a deterministic 1x1 WebP image for `/v1/health.webp`."""
    _, _, Image, _ = _require_imaging_deps()
    buf = io.BytesIO()
    Image.new("RGB", (1, 1), (0, 0, 0)).save(buf, format="WEBP", quality=80, method=6)
    return buf.getvalue()


# --- Exact ColorChecker 6-step neutral ramp detector & wire encoder -----------


def detect_colorchecker_6grey_rgb(
    img_rgb: Any,
    max_side: int = 1600,
    max_sat: float = 34.0,
) -> dict[str, Any]:
    """Detect X-Rite ColorChecker 6-step neutral ramp and return per-channel median RGB.

    Matches `colorchecker_lut.py` / `extract_sanger_color_luts.py` identically.
    """
    cv2, np, _, _ = _require_imaging_deps()
    im_rgb = load_upright_rgb(img_rgb)

    orig_h, orig_w = im_rgb.shape[:2]
    if max(orig_h, orig_w) > max_side:
        scale = max_side / float(max(orig_h, orig_w))
        work = cv2.resize(
            im_rgb,
            (int(round(orig_w * scale)), int(round(orig_h * scale))),
            interpolation=cv2.INTER_AREA,
        )
    else:
        work = im_rgb

    h, w, _ = work.shape
    for side, x0, x1 in [("right", int(w * 0.65), w), ("left", 0, int(w * 0.35))]:
        y_end = int(h * 0.88)
        roi = work[:y_end, x0:x1]
        if roi.size == 0:
            continue
        sat = roi.max(axis=2).astype(np.int16) - roi.min(axis=2).astype(np.int16)
        sat_mask = (sat > 38).astype(np.uint8)
        sat_mask = cv2.morphologyEx(
            sat_mask,
            cv2.MORPH_OPEN,
            cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9)),
        )
        n, _, st, cen = cv2.connectedComponentsWithStats(sat_mask, 8)
        min_s = max(14, int(min(h, w) * 0.028))
        max_s = int(min(h, w) * 0.17)
        sq = []
        for i in range(1, n):
            x, y, bw, bh, area = st[i]
            if min_s <= bw <= max_s and min_s <= bh <= max_s:
                ar = bw / max(1, bh)
                fill = area / max(1, bw * bh)
                if 0.60 <= ar <= 1.65 and fill >= 0.58:
                    sq.append((x, y, bw, bh, float(cen[i][0]), float(cen[i][1])))
        if len(sq) < 4:
            continue

        sq.sort(key=lambda t: t[4])
        cols: list[list[tuple]] = []
        for s in sq:
            placed = False
            for c in cols:
                if abs(s[4] - np.mean([z[4] for z in c])) < s[2] * 0.65:
                    c.append(s)
                    placed = True
                    break
            if not placed:
                cols.append([s])
        good_cols = [c for c in cols if len(c) >= 4]
        if not good_cols:
            continue

        good_cols.sort(key=lambda c: np.mean([z[4] for z in c]))
        c0 = sorted(good_cols[0], key=lambda z: z[5])
        med_bw = float(np.median([z[2] for z in c0]))
        med_bh = float(np.median([z[3] for z in c0]))
        dys = [c0[k + 1][5] - c0[k][5] for k in range(len(c0) - 1)]
        valid_dys = [d for d in dys if 1.05 * med_bh <= d <= 1.68 * med_bh]
        pitch_y = float(np.median(valid_dys)) if valid_dys else med_bh * 1.28
        if len(good_cols) >= 2:
            dx = float(
                np.mean([z[4] for z in good_cols[1]])
                - np.mean([z[4] for z in good_cols[0]])
            )
            pitch_x = dx if 1.05 * med_bw <= dx <= 1.68 * med_bw else pitch_y
        else:
            pitch_x = pitch_y

        cand_gxs = [
            float(np.mean([z[4] for z in c0])) - pitch_x,
            float(np.mean([z[4] for z in good_cols[-1]])) + pitch_x,
        ]

        for gx in cand_gxs:
            if gx < 10 or gx >= roi.shape[1] - 10:
                continue
            best_res = None
            gx_i = int(round(gx))
            for z in c0:
                for idx in range(6):
                    y0 = z[5] - idx * pitch_y
                    if y0 < -0.48 * pitch_y or y0 + 5 * pitch_y > roi.shape[0] - 6:
                        continue
                    r = max(5, int(min(med_bw, med_bh) * 0.20))
                    lums, sats, rgbs = [], [], []
                    ok_all = True
                    for k in range(6):
                        yy = int(round(y0 + k * pitch_y))
                        yc = (
                            max(5, min(roi.shape[0] - 6, yy))
                            if yy >= 0
                            else max(5, int(round(y0 + 0.35 * med_bh)))
                        )
                        ry = min(r, yc, roi.shape[0] - 1 - yc)
                        rx = min(r, gx_i, roi.shape[1] - 1 - gx_i)
                        if ry < 3 or rx < 3:
                            ok_all = False
                            break
                        sub = roi[yc - ry : yc + ry + 1, gx_i - rx : gx_i + rx + 1]
                        med = np.median(sub.reshape(-1, 3), axis=0)
                        rgbs.append([round(float(v), 2) for v in med])
                        lums.append(float(0.2126 * med[0] + 0.7152 * med[1] + 0.0722 * med[2]))
                        sats.append(float(med.max() - med.min()))
                    if not ok_all:
                        continue

                    if lums[0] < lums[-1]:
                        lums_o, rgbs_o, sats_o = lums[::-1], rgbs[::-1], sats[::-1]
                        top_y_white = y0 + 5 * pitch_y
                        white_at_top = False
                    else:
                        lums_o, rgbs_o, sats_o = lums, rgbs, sats
                        top_y_white = y0
                        white_at_top = True

                    diffs = [lums_o[k] - lums_o[k + 1] for k in range(5)]
                    ch_ok = True
                    for c in range(3):
                        ch_vals = [rgb[c] for rgb in rgbs_o]
                        if any(ch_vals[k] - ch_vals[k + 1] < 2.0 for k in range(1, 5)):
                            ch_ok = False
                            break
                        if ch_vals[0] - ch_vals[1] < -1.0:
                            ch_ok = False
                            break

                    if (
                        ch_ok
                        and all(d >= 6.0 for d in diffs)
                        and max(sats_o) < max_sat
                        and (lums_o[0] - lums_o[-1]) >= 85.0
                    ):
                        c_match = sum(
                            1
                            for zz in c0
                            if min(abs(zz[5] - (y0 + k * pitch_y)) for k in range(6))
                            < 0.26 * pitch_y
                        )
                        score = c_match * 100.0 + (lums_o[0] - lums_o[-1]) - max(sats_o) * 2.0
                        top_crop = bool(y0 < 12.0)
                        top_oob = bool(white_at_top and top_y_white < 0.0)
                        if best_res is None or score > best_res[0]:
                            best_res = (score, lums_o, rgbs_o, sats_o, side, top_crop, top_oob)
            if best_res is not None:
                score, lums_o, rgbs_o, sats_o, s_name, top_crop, top_oob = best_res
                clipped_252 = bool(any(v >= 252.0 for v in rgbs_o[0]))
                return {
                    "found": True,
                    "side": s_name,
                    "top_cropped": top_crop,
                    "top_patch_oob": top_oob,
                    "rgbs": rgbs_o,
                    "lums": [round(v, 2) for v in lums_o],
                    "sats": [round(v, 2) for v in sats_o],
                    "max_sat": round(max(sats_o), 2),
                    "white_clipped_252": clipped_252,
                    "white_patch_clipped_252": clipped_252,
                    "score": round(float(score), 2),
                }
    return {"found": False}


def encode_patch6x3_b64(rgbs: Any) -> str:
    """Encode 6x3 neutral-ramp RGB medians (N9.5 -> N2) to a 24-char ASCII base64 string."""
    rows = rgbs.tolist() if hasattr(rgbs, "tolist") else list(rgbs)
    if len(rows) != 6 or any(len(row) != 3 for row in rows):
        raise ValueError(f"Expected 6x3 RGB rows, got {len(rows)} rows")
    raw = bytearray(18)
    idx = 0
    for row in rows:
        for val in row:
            iv = int(round(float(val)))
            raw[idx] = 0 if iv < 0 else (255 if iv > 255 else iv)
            idx += 1
    return base64.b64encode(bytes(raw)).decode("ascii")


def pack_color_lut_entry(det: dict[str, Any]) -> str | list[Any] | None:
    """Pack a `detect_colorchecker_6grey_rgb` result into the wire format expected by colorCalibration.js."""
    if not det or not det.get("found"):
        return None
    b64 = encode_patch6x3_b64(det["rgbs"])
    flags = (
        (FLAG_CLIPPED_252 if det.get("white_clipped_252") or det.get("white_patch_clipped_252") else 0)
        | (FLAG_TOP_CROPPED if det.get("top_cropped") else 0)
        | (FLAG_TOP_PATCH_OOB if det.get("top_patch_oob") else 0)
    )
    return b64 if flags == 0 else [b64, flags]


def normalize_color_luts_doc(existing: Any) -> dict[str, Any]:
    """Ensure canonical `{ v: 1, enc: 'patch6x3_u8_b64', ..., p: {...} }` envelope."""
    photos_map: dict[str, Any] = {}
    if isinstance(existing, dict) and isinstance(existing.get("p"), dict):
        photos_map = dict(existing["p"])
    return {
        "v": 1,
        "enc": "patch6x3_u8_b64",
        "ref_y": CC_REF_Y,
        "ref_srgb": CC_REF_SRGB,
        "flags_bits": {
            "clipped_252": FLAG_CLIPPED_252,
            "top_cropped": FLAG_TOP_CROPPED,
            "top_oob": FLAG_TOP_PATCH_OOB,
        },
        "p": photos_map,
    }


# --- Life-stage metadata & optional app-readings sync -------------------------


def _metadata_lifestage_code(raw_lifestage: Any) -> str | None:
    raw = str(raw_lifestage or "").strip().lower()
    if not raw:
        return None
    if re.search(r"larv|instar", raw):
        return "l"
    if re.search(r"pupa", raw):
        return "p"
    return None


def _normalize_lifestage_tag_entry(entry: Any, default_source: str = "app") -> list[Any] | None:
    if isinstance(entry, str):
        code_raw, conf_raw, src_raw = entry, 1.0, default_source
    elif isinstance(entry, (list, tuple)) and len(entry) >= 1:
        code_raw = entry[0]
        conf_raw = entry[1] if len(entry) >= 2 else 1.0
        src_raw = entry[2] if len(entry) >= 3 else default_source
    else:
        return None

    code_s = str(code_raw or "").strip().lower()
    if code_s in ("l", "larva"):
        code = "l"
    elif code_s in ("p", "pupa"):
        code = "p"
    else:
        return None

    try:
        conf = float(conf_raw)
    except Exception:
        return None
    if not math.isfinite(conf) or conf < 0.0 or conf > 1.0:
        return None
    src = str(src_raw or default_source).strip() or default_source
    return [code, round(conf, 4), src]


def sync_lifestage_metadata(
    insectary_rows: list[dict[str, Any]] | None,
    existing_doc: dict[str, Any] | None = None,
    app_lifestage_doc: dict[str, Any] | None = None,
    gallery_unique_drive_ids: int | None = None,
) -> dict[str, Any]:
    """Update sparse `photo_lifestage.json` while preserving existing model/Sanger tags.

    Rules:
      1. Keep every existing tag in `existing_doc["tags"]` intact.
      2. Merge optional Database Manager readings (`app_lifestage_doc`) only for Drive IDs
         not already present in `tags` (zero failure if absent or malformed).
      3. Apply explicit Insectary `LIFESTAGE` metadata overrides (`*larva*`/`*instar*` ->
         `["l", 1.0, "metadata"]`, `*pupa*`/`*pre-pupa*` -> `["p", 1.0, "metadata"]`)
         for every non-`_todelete` photo attached to an immature-labelled Insectary row.
    """
    base: dict[str, Any] = {}
    if isinstance(existing_doc, dict):
        base = {k: v for k, v in existing_doc.items() if k not in ("tags", "summary")}

    tags: dict[str, list[Any]] = {}
    if isinstance(existing_doc, dict) and isinstance(existing_doc.get("tags"), dict):
        for did, val in existing_doc["tags"].items():
            if isinstance(did, str) and did and isinstance(val, list) and len(val) >= 1:
                tags[did] = list(val)

    # 2. Optional app readings merge (never overwrites existing tags)
    if isinstance(app_lifestage_doc, dict):
        app_tags = (
            app_lifestage_doc.get("tags")
            if isinstance(app_lifestage_doc.get("tags"), dict)
            else app_lifestage_doc
        )
        if isinstance(app_tags, dict):
            for did, raw_val in app_tags.items():
                if not isinstance(did, str) or not did or did in tags:
                    continue
                norm = _normalize_lifestage_tag_entry(raw_val, default_source="app")
                if norm is not None:
                    tags[did] = norm

    # 3. Explicit Insectary LIFESTAGE metadata overrides
    metadata_overrides = 0
    if isinstance(insectary_rows, list):
        for row in insectary_rows:
            if not isinstance(row, dict):
                continue
            code = _metadata_lifestage_code(row.get("LIFESTAGE"))
            if not code:
                continue
            for p in _iter_row_photos(row):
                if is_todelete_name(p.get("Name")):
                    continue
                did = extract_drive_file_id(p.get("URL_to_view"))
                if not did:
                    continue
                tags[did] = [code, 1.0, "metadata"]
                metadata_overrides += 1

    prev_summary = (
        dict(existing_doc.get("summary", {}))
        if isinstance(existing_doc, dict) and isinstance(existing_doc.get("summary"), dict)
        else {}
    )
    tagged_larva = sum(1 for v in tags.values() if v and v[0] == "l")
    tagged_pupa = sum(1 for v in tags.values() if v and v[0] == "p")
    tagged_metadata = sum(1 for v in tags.values() if len(v) >= 3 and v[2] == "metadata")
    tagged_model = sum(1 for v in tags.values() if len(v) >= 3 and v[2] == "model")

    summary = dict(prev_summary)
    if gallery_unique_drive_ids is not None:
        summary["gallery_unique_drive_ids"] = int(gallery_unique_drive_ids)
    summary["tagged_larva"] = tagged_larva
    summary["tagged_pupa"] = tagged_pupa
    summary["tagged_metadata"] = tagged_metadata
    summary["tagged_model"] = tagged_model
    summary["metadata_overrides_applied"] = metadata_overrides

    out: dict[str, Any] = {
        "schema": base.get("schema") or LIFESTAGE_SCHEMA,
        "model": base.get("model") or DEFAULT_LIFESTAGE_MODEL,
        **{k: v for k, v in base.items() if k not in ("schema", "model", "lp_threshold", "codes")},
        "lp_threshold": base.get("lp_threshold", 0.8),
        "codes": base.get("codes") or {"l": "larva", "p": "pupa"},
        "summary": summary,
        "tags": dict(sorted(tags.items())),
    }
    return out


# --- Remote fetch & Cloudflare R2 S3 storage helpers --------------------------


def _http_get_bytes(url: str, *, timeout: int = 30, session: Any = None) -> tuple[int, str, bytes]:
    headers = {"User-Agent": "shiny-wings-gallery-sync/1.0"}
    if session is not None:
        resp = session.get(url, headers=headers, timeout=timeout, allow_redirects=True)
        return resp.status_code, resp.headers.get("Content-Type", ""), resp.content
    try:
        import requests  # type: ignore

        resp = requests.get(url, headers=headers, timeout=timeout, allow_redirects=True)
        return resp.status_code, resp.headers.get("Content-Type", ""), resp.content
    except ImportError:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return int(resp.status), str(resp.headers.get("Content-Type", "")), resp.read()


def _decode_image_bytes(raw: bytes, content_type: str = ""):
    if not raw or len(raw) < 32:
        raise ValueError("Empty or tiny response")
    ct = (content_type or "").lower()
    if "text/html" in ct or raw[:15].lstrip().lower().startswith((b"<!doctype", b"<html")):
        raise ValueError("Received HTML instead of image data")
    return load_upright_rgb(raw)


def fetch_photo_rgb(
    drive_id: str,
    *,
    is_heic: bool = False,
    source_dir: Path | None = None,
    stem: str | None = None,
    timeout: int = 30,
    session: Any = None,
):
    """Load an upright RGB ndarray for `drive_id` from `--source-dir` or Google Drive/wsrv."""
    if source_dir is not None:
        for base in [drive_id] + ([stem] if stem else []):
            for ext in ("", ".jpg", ".JPG", ".jpeg", ".JPEG", ".webp", ".png", ".heic", ".HEIC", ".jfif"):
                cand = source_dir / f"{base}{ext}"
                if cand.is_file():
                    return load_upright_rgb(cand)
        raise FileNotFoundError(f"Local source image not found for {drive_id} in {source_dir}")

    drive_uc = f"https://drive.google.com/uc?export=download&id={drive_id}"
    lh3_url = f"https://lh3.googleusercontent.com/d/{drive_id}=w2400"
    wsrv_url = (
        "https://wsrv.nl/?url="
        + urllib.parse.quote(f"https://drive.google.com/uc?id={drive_id}", safe="")
        + "&w=2400&q=95&output=webp"
    )

    if is_heic:
        urls = [drive_uc, wsrv_url] if _ensure_heif_registered() else [wsrv_url]
    else:
        urls = [drive_uc, lh3_url, wsrv_url]

    last_err: Exception | None = None
    for url in urls:
        try:
            status, ct, raw = _http_get_bytes(url, timeout=timeout, session=session)
            if status != 200:
                last_err = RuntimeError(f"HTTP {status} from {url}")
                continue
            return _decode_image_bytes(raw, ct)
        except Exception as exc:
            last_err = exc
    raise RuntimeError(f"Failed to fetch/decode {drive_id}: {last_err}")


class R2MediaStore:
    """Thin S3 client wrapper for Cloudflare R2 media objects."""

    def __init__(self, *, access_key: str, secret_key: str, endpoint: str, bucket: str):
        import boto3  # type: ignore
        from botocore.config import Config  # type: ignore

        self.bucket = bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=endpoint,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            region_name="auto",
            config=Config(signature_version="s3v4", retries={"max_attempts": 3, "mode": "standard"}),
        )

    def list_webp_ids(self, prefix: str) -> set[str]:
        ids: set[str] = set()
        paginator = self.client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=self.bucket, Prefix=prefix):
            for obj in page.get("Contents", []):
                key = obj.get("Key", "")
                if key.startswith(prefix) and key.endswith(".webp"):
                    ids.add(key[len(prefix) : -5])
        return ids

    def object_exists(self, key: str) -> bool:
        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
            return True
        except Exception:
            return False

    def put_webp(self, key: str, data: bytes, *, cache_control: str = IMMUTABLE_CACHE_CONTROL) -> None:
        self.client.put_object(
            Bucket=self.bucket,
            Key=key,
            Body=data,
            ContentType="image/webp",
            CacheControl=cache_control,
        )

    def ensure_health_probe(self) -> bool:
        if self.object_exists("v1/health.webp"):
            return False
        self.put_webp("v1/health.webp", make_health_webp(), cache_control=HEALTH_CACHE_CONTROL)
        return True


class LocalMediaStore:
    """Local filesystem mirror of the R2 key layout (`v1/roi`, `v1/thumb`, `v1/health.webp`)."""

    def __init__(self, root: Path):
        self.root = Path(root)

    def list_webp_ids(self, prefix: str) -> set[str]:
        target_dir = self.root / prefix.rstrip("/")
        if not target_dir.is_dir():
            return set()
        return {p.stem for p in target_dir.glob("*.webp") if p.is_file()}

    def put_webp(self, key: str, data: bytes, *, cache_control: str = IMMUTABLE_CACHE_CONTROL) -> None:
        del cache_control
        dest = self.root / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(f".{dest.name}.tmp.{os.getpid()}")
        tmp.write_bytes(data)
        os.replace(tmp, dest)

    def ensure_health_probe(self) -> bool:
        dest = self.root / "v1/health.webp"
        if dest.is_file():
            return False
        self.put_webp("v1/health.webp", make_health_webp(), cache_control=HEALTH_CACHE_CONTROL)
        return True


def _resolve_r2_config(bucket_arg: str | None = None) -> dict[str, str] | None:
    access_key = (os.environ.get("R2_ACCESS_KEY_ID") or "").strip()
    secret_key = (os.environ.get("R2_SECRET_ACCESS_KEY") or "").strip()
    endpoint = (os.environ.get("R2_ENDPOINT") or "").strip()
    bucket = (bucket_arg or os.environ.get("R2_BUCKET") or DEFAULT_R2_BUCKET).strip() or DEFAULT_R2_BUCKET
    if not (access_key and secret_key and endpoint):
        return None
    return {
        "access_key": access_key,
        "secret_key": secret_key,
        "endpoint": endpoint,
        "bucket": bucket,
    }


# --- Orchestration ------------------------------------------------------------


def run_sync(
    *,
    data_dir: Path,
    dry_run: bool = False,
    skip_r2: bool = False,
    max_photos: int = 250,
    workers: int = 4,
    output_dir: Path | None = None,
    source_dir: Path | None = None,
    bucket: str | None = None,
    bg_q: int = 70,
    wing_q: int = 92,
    max_edge: int = 2000,
    thumb_edge: int = 400,
    thumb_q: int = 82,
) -> dict[str, Any]:
    t0 = time.monotonic()
    photos_by_id = parse_gallery_photos(data_dir)
    n_total = len(photos_by_id)

    # 1. Always refresh photo_lifestage.json from Insectary metadata + optional app readings
    insectary_rows = _read_json_optional(data_dir / "insectary.json")
    lifestage_path = data_dir / "photo_lifestage.json"
    existing_ls = _read_json_optional(lifestage_path)
    app_ls = _read_json_optional(data_dir / "photo_lifestage_app.json")
    updated_ls = sync_lifestage_metadata(
        insectary_rows if isinstance(insectary_rows, list) else [],
        existing_doc=existing_ls if isinstance(existing_ls, dict) else None,
        app_lifestage_doc=app_ls if isinstance(app_ls, dict) else None,
        gallery_unique_drive_ids=n_total,
    )
    lifestage_written = False
    should_write_ls = bool(updated_ls.get("tags")) or lifestage_path.is_file()
    if should_write_ls and not dry_run:
        lifestage_written = _write_json_atomic(lifestage_path, updated_ls, compact=False)

    # 2. Choose media storage backend (LocalMediaStore if --output-dir, else R2 if creds set)
    store: LocalMediaStore | R2MediaStore | None = None
    backend = "none"
    if output_dir is not None:
        store = LocalMediaStore(output_dir)
        backend = "local"
    elif not skip_r2:
        cfg = _resolve_r2_config(bucket)
        if cfg is not None:
            store = R2MediaStore(**cfg)
            backend = "r2"

    summary: dict[str, Any] = {
        "backend": backend,
        "dry_run": dry_run,
        "gallery_photos": n_total,
        "already_synced": 0,
        "pending_total": 0,
        "attempted": 0,
        "uploaded_roi": 0,
        "uploaded_thumb": 0,
        "lut_detected": 0,
        "failed": 0,
        "health_probe_created": False,
        "color_luts_written": False,
        "lifestage_written": lifestage_written,
        "lifestage_tags": len(updated_ls.get("tags", {})),
    }

    if store is None:
        reason = "--skip-r2 specified" if skip_r2 else "R2 credentials not configured"
        print(
            f"[sync_gallery_media] {reason}; skipped media sync "
            f"(gallery={n_total}, lifestage_tags={summary['lifestage_tags']}, "
            f"lifestage_written={lifestage_written}).",
            flush=True,
        )
        summary["elapsed_sec"] = round(time.monotonic() - t0, 2)
        return summary

    # 3. Incremental diff against existing v1/roi/ and v1/thumb/ keys
    existing_roi = store.list_webp_ids("v1/roi/")
    existing_thumb = store.list_webp_ids("v1/thumb/")
    synced_both = existing_roi & existing_thumb
    summary["already_synced"] = len(synced_both & photos_by_id.keys())

    # Prioritize tab-visible photos first, deterministic by drive_id
    pending_ids = sorted(
        (did for did in photos_by_id if did not in existing_roi or did not in existing_thumb),
        key=lambda did: (1 if photos_by_id[did]["tabs"] == ["photo_lookup"] else 0, did),
    )
    summary["pending_total"] = len(pending_ids)
    batch_ids = pending_ids[: max(0, int(max_photos))] if max_photos > 0 else pending_ids

    if not dry_run:
        summary["health_probe_created"] = store.ensure_health_probe()

    if dry_run or not batch_ids:
        summary["elapsed_sec"] = round(time.monotonic() - t0, 2)
        print(
            f"[sync_gallery_media] backend={backend} dry_run={dry_run} gallery={n_total} "
            f"already_synced={summary['already_synced']} pending={summary['pending_total']} "
            f"batch={len(batch_ids)} elapsed={summary['elapsed_sec']}s",
            flush=True,
        )
        return summary

    # 4. Load outlines and existing color_luts.json once
    cv2, _, _, _ = _require_imaging_deps()
    cv2.setNumThreads(1)

    outlines_doc = _read_json_optional(data_dir / "wing_outlines.json")
    outlines_photos = outlines_doc.get("photos", {}) if isinstance(outlines_doc, dict) else {}

    color_luts_path = data_dir / "color_luts.json"
    color_luts_doc = normalize_color_luts_doc(_read_json_optional(color_luts_path))
    luts_map = color_luts_doc["p"]
    luts_changed = False

    def _process_one(did: str) -> dict[str, Any]:
        rec = photos_by_id[did]
        need_roi = did not in existing_roi
        need_thumb = did not in existing_thumb
        stem = rec.get("stem")
        need_lut = bool(stem and stem not in luts_map)
        try:
            rgb = fetch_photo_rgb(
                did,
                is_heic=bool(rec.get("is_heic")),
                source_dir=source_dir,
                stem=stem,
            )
            roi_written = False
            thumb_written = False
            lut_entry = None

            if need_roi:
                wo_entry = lookup_wing_outline_entry(outlines_photos, stem, did)
                roi_bytes = build_dual_q_webp(
                    rgb,
                    wo_entry,
                    bg_q=bg_q,
                    wing_q=wing_q,
                    max_edge=max_edge,
                )
                store.put_webp(f"v1/roi/{did}.webp", roi_bytes, cache_control=IMMUTABLE_CACHE_CONTROL)
                roi_written = True

            if need_thumb:
                thumb_bytes = make_thumb_webp(rgb, max_edge=thumb_edge, q=thumb_q)
                store.put_webp(f"v1/thumb/{did}.webp", thumb_bytes, cache_control=IMMUTABLE_CACHE_CONTROL)
                thumb_written = True

            if need_lut:
                det = detect_colorchecker_6grey_rgb(rgb)
                lut_entry = pack_color_lut_entry(det)

            return {
                "ok": True,
                "did": did,
                "stem": stem,
                "roi_written": roi_written,
                "thumb_written": thumb_written,
                "lut_entry": lut_entry,
            }
        except Exception as exc:
            return {"ok": False, "did": did, "error": str(exc)}

    n_workers = max(1, min(int(workers), len(batch_ids)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=n_workers) as pool:
        for res in pool.map(_process_one, batch_ids):
            summary["attempted"] += 1
            if not res["ok"]:
                summary["failed"] += 1
                print(f"[sync_gallery_media] warn: {res['did']}: {res['error']}", file=sys.stderr, flush=True)
                continue
            if res["roi_written"]:
                summary["uploaded_roi"] += 1
            if res["thumb_written"]:
                summary["uploaded_thumb"] += 1
            if res["lut_entry"] is not None and res["stem"]:
                luts_map[res["stem"]] = res["lut_entry"]
                summary["lut_detected"] += 1
                luts_changed = True

    if luts_changed:
        color_luts_doc["p"] = dict(sorted(luts_map.items()))
        summary["color_luts_written"] = _write_json_atomic(color_luts_path, color_luts_doc, compact=True)

    summary["elapsed_sec"] = round(time.monotonic() - t0, 2)
    print(
        f"[sync_gallery_media] backend={backend} gallery={n_total} already_synced={summary['already_synced']} "
        f"attempted={summary['attempted']} roi={summary['uploaded_roi']} thumb={summary['uploaded_thumb']} "
        f"luts={summary['lut_detected']} failed={summary['failed']} "
        f"lifestage_tags={summary['lifestage_tags']} elapsed={summary['elapsed_sec']}s",
        flush=True,
    )
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Incremental Sanger-independent sync of gallery WebP media, ColorChecker LUTs, and life-stage metadata."
    )
    ap.add_argument("--data-dir", type=Path, default=Path("public/data"), help="Directory containing gallery JSON files.")
    ap.add_argument("--output-dir", type=Path, default=None, help="Optional local mirror directory instead of live R2.")
    ap.add_argument("--source-dir", type=Path, default=None, help="Optional local image directory (by Drive ID or stem) instead of fetching from Drive.")
    ap.add_argument("--dry-run", action="store_true", help="Report pending items without downloading, uploading, or writing JSON.")
    ap.add_argument("--skip-r2", action="store_true", help="Skip R2 media sync; still update life-stage metadata.")
    ap.add_argument("--max-photos", type=int, default=250, help="Maximum new photos to process per run (0 = unlimited).")
    ap.add_argument("--workers", type=int, default=4, help="Concurrent encode/upload worker threads.")
    ap.add_argument("--bucket", type=str, default=None, help=f"R2 bucket name (default env R2_BUCKET or {DEFAULT_R2_BUCKET}).")
    ap.add_argument("--json-summary", action="store_true", help="Print machine-readable JSON summary on stdout.")
    args = ap.parse_args(argv)

    summary = run_sync(
        data_dir=args.data_dir,
        dry_run=args.dry_run,
        skip_r2=args.skip_r2,
        max_photos=args.max_photos,
        workers=args.workers,
        output_dir=args.output_dir,
        source_dir=args.source_dir,
        bucket=args.bucket,
    )
    if args.json_summary:
        print(json.dumps(summary, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
