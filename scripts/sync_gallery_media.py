#!/usr/bin/env python3
"""Incremental, Sanger-independent gallery media, ColorChecker LUT, and life-stage sync.

Runs in `update_data.yml` (GitHub Actions) or locally:
  1. Discovers unique non-`_todelete` gallery Drive IDs from `public/data/{collection,
     insectary,crispr,photo_lookup}.json`.
  2. Rebuilds metadata-sourced entries in `public/data/photo_lifestage.json` from
     `insectary.json` while preserving existing model and string-form tags intact.
  3. When R2 credentials (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`)
     are configured (or `--output-dir` is passed), processes ONLY Drive IDs missing
     `v1/roi/<id>.webp` or `v1/thumb/<id>.webp` (tab-visible photos first, deterministic
     by Drive ID, capped by `--max-photos` and `--time-budget-sec`):
       - Detects X-Rite ColorChecker 6-step neutral ramp (`patch6x3_u8_b64`, 18 bytes)
         BEFORE uploading to R2 so interrupted/failed runs never orphan missing LUTs,
         and checkpoints `public/data/color_luts.json` atomically every 25 photos.
       - Encodes sharp Dual-Q WebP (`bg q=70`, raw sharp wings `q=92`, `method=6`,
         2000 px long edge, EXIF-upright before 4%-dilated + 16%-body-bridged + 22 px
         outward-feathered mask from `wing_outlines.json`; unblurred WebP `q=92
         method=6` when no valid mask exists) + companion 400 px `q=82` WebP thumb.
       - Uploads WebPs and ensures `v1/health.webp` exists via S3 API (`boto3`).
  4. Exits 0 gracefully when R2 credentials are unset.
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures
import io
import json
import os
import re
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any

# Canonical X-Rite ColorChecker Classic/Passport 6-step neutral CIE Y reflectance
# and exact IEC 61966-2-1 sRGB targets (matching src/utils/colorCalibration.js).
CC_REF_Y = [0.900, 0.591, 0.362, 0.198, 0.090, 0.031]
CC_REF_SRGB = [0.954109, 0.792914, 0.636818, 0.483051, 0.333404, 0.192746]

FLAG_CLIPPED_252 = 1
FLAG_TOP_CROPPED = 2
FLAG_TOP_PATCH_OOB = 4

LIFESTAGE_SCHEMA = "wings-gallery-photo-lifestage/1"
DEFAULT_R2_BUCKET = "wings-gallery-media"
LUT_CHECKPOINT_EVERY = 25

IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"
HEALTH_CACHE_CONTROL = "public, max-age=86400"

_HEIF_REGISTERED = False
_HAS_HEIF = False


class MalformedArtifactError(RuntimeError):
    """Raised when an existing writable JSON artifact is corrupt or has an invalid schema."""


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


# --- Pure filename / URL / JSON helpers ---------------------------------------


def extract_drive_file_id(url: Any) -> str | None:
    """Extract Google Drive file ID (mirrors src/utils/imageProxy.js extractGoogleDriveFileId)."""
    if not url or not isinstance(url, str):
        return None
    target = url
    if "wsrv.nl" in target:
        try:
            inner = urllib.parse.parse_qs(urllib.parse.urlparse(target).query).get("url", [None])[0]
            if inner:
                target = inner
        except Exception:
            pass
    for pat in (
        r"/v1/(?:roi|thumb)/([a-zA-Z0-9_-]+)\.webp(?:$|\?)",
        r"drive\.google\.com/uc\?.*id=([a-zA-Z0-9_-]+)",
        r"drive\.google\.com/file/d/([a-zA-Z0-9_-]+)",
        r"drive\.usercontent\.google\.com/.*id=([a-zA-Z0-9_-]+)",
        r"lh3\.googleusercontent\.com/d/([a-zA-Z0-9_-]+)",
        r"drive\.google\.com/thumbnail\?.*id=([a-zA-Z0-9_-]+)",
    ):
        m = re.search(pat, target)
        if m:
            return m.group(1)
    return None


def box_key_from_name(name: Any) -> str | None:
    """Derive canonical photo stem key (mirrors src/composables/useCurationData.js boxKeyFromName)."""
    if not name or not isinstance(name, str):
        return None
    dot = name.rfind(".")
    stem = name if dot == -1 else name[:dot]
    return re.sub(r"\s+\((\d+)\)$", r"_\1", stem)


def is_heic_name(name: Any) -> bool:
    return bool(re.search(r"\.hei[cf]$", str(name or "").strip(), re.IGNORECASE))


def is_todelete_name(name: Any) -> bool:
    return "_todelete" in str(name or "").lower()


def _iter_row_photos(row: dict[str, Any]) -> list[dict[str, str]]:
    photos = row.get("all_photos")
    if isinstance(photos, list) and photos:
        return [
            {"URL_to_view": str(p["URL_to_view"]), "Name": str(p.get("Name") or "")}
            for p in photos
            if isinstance(p, dict) and p.get("URL_to_view")
        ]
    specimen = str(row.get("CAM_ID") or "")
    out: list[dict[str, str]] = []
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


def _read_json_artifact(path: Path, *, expected_map_key: str | None = None) -> dict[str, Any] | None:
    """Load an existing writable JSON artifact; fail loudly rather than overwriting corrupt data."""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except (OSError, UnicodeDecodeError) as exc:
        raise MalformedArtifactError(f"Cannot read existing artifact {path}: {exc}") from exc
    try:
        doc = json.loads(text)
    except json.JSONDecodeError as exc:
        raise MalformedArtifactError(f"Malformed JSON in existing artifact {path}: {exc}") from exc
    if not isinstance(doc, dict):
        raise MalformedArtifactError(f"Expected JSON object in {path}, got {type(doc).__name__}")
    if expected_map_key is not None and expected_map_key in doc and not isinstance(doc[expected_map_key], dict):
        raise MalformedArtifactError(f"Expected object at '{expected_map_key}' in {path}")
    return doc


def _write_json_atomic(path: Path, payload: Any, *, compact: bool = True) -> bool:
    """Write JSON atomically only if content differs from the existing file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    text = (
        json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
        if compact
        else json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    )
    if path.is_file():
        try:
            if path.read_text(encoding="utf-8") == text:
                return False
        except OSError:
            pass
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)
    return True


def parse_gallery_photos(data_dir: str | Path) -> dict[str, dict[str, Any]]:
    """Discover all unique non-`_todelete` gallery Drive IDs from public/data JSONs."""
    root = Path(data_dir)
    photos_by_id: dict[str, dict[str, Any]] = {}
    todelete_ids: set[str] = set()
    for tab_name, filename in (
        ("collection", "collection.json"),
        ("insectary", "insectary.json"),
        ("crispr", "crispr.json"),
        ("photo_lookup", "photo_lookup.json"),
    ):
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
                    photos_by_id[did] = {
                        "drive_id": did,
                        "name": name,
                        "stem": box_key_from_name(name),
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
    entry = outlines_photos.get(stem) or outlines_photos.get(stem.upper()) or outlines_photos.get(stem.lower())
    if not isinstance(entry, dict) or not isinstance(entry.get("w"), list):
        return None
    entry_file = entry.get("file")
    if drive_id and entry_file and entry_file != drive_id:
        return None
    return entry


# --- SVG outline rasterizer & sharp Dual-Q WebP encoder -----------------------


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
    """Rasterize wing_outlines.json entries (`fw`/`hw` SVG paths on 0..1000 grid) to uint8 mask."""
    cv2, np, _, _ = _require_imaging_deps()
    mask = np.zeros((height, width), dtype=np.uint8)
    if wing_polys is None:
        return mask
    items = wing_polys.get("w", []) if isinstance(wing_polys, dict) else wing_polys
    if not items:
        return mask

    def _fill_svg(d: str) -> None:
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
            _fill_svg(item)
        elif isinstance(item, (list, tuple)) and len(item) >= 3 and item[0] in ("fw", "hw") and isinstance(item[2], str):
            _fill_svg(item[2])
    return mask


def build_sharp_roi_alpha(
    wing_mask,
    dilate_frac: float = 0.04,
    bridge_span_frac: float = 0.16,
    feather_px: float = 22.0,
):
    """Build 4%-dilated + 16%-body-bridged + outward-feathered ROI alpha mask in [0, 1]."""
    cv2, np, _, _ = _require_imaging_deps()
    H, W = wing_mask.shape[:2]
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

    dil_r = max(3, int(round(min(H, W) * dilate_frac * scale)))
    k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * dil_r + 1, 2 * dil_r + 1))
    dilated = cv2.dilate(bridged, k_dil)

    feather_s = max(2.0, feather_px * scale)
    dist_out = cv2.distanceTransform((1 - dilated).astype(np.uint8), cv2.DIST_L2, 5)
    alpha_small = np.exp(-0.5 * (dist_out / feather_s) ** 2).astype(np.float32)
    alpha_small[dilated > 0] = 1.0
    alpha_small[alpha_small < 0.005] = 0.0

    alpha = cv2.resize(alpha_small, (W, H), interpolation=cv2.INTER_LINEAR)
    core_full = cv2.resize(dilated, (W, H), interpolation=cv2.INTER_NEAREST)
    return np.where(core_full > 0, 1.0, alpha).astype(np.float32), core_full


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
        return np.asarray(ImageOps.exif_transpose(source).convert("RGB"), dtype=np.uint8)
    opener = io.BytesIO(source) if isinstance(source, (bytes, bytearray, memoryview)) else Path(source)
    with Image.open(opener) as im:
        return np.asarray(ImageOps.exif_transpose(im).convert("RGB"), dtype=np.uint8)


def _resize_long_edge(arr_rgb, max_edge: int):
    _, np, Image, _ = _require_imaging_deps()
    h, w = arr_rgb.shape[:2]
    long_edge = max(h, w)
    if max_edge <= 0 or long_edge <= max_edge:
        return arr_rgb
    scale = max_edge / float(long_edge)
    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    return np.asarray(Image.fromarray(arr_rgb).resize((nw, nh), Image.Resampling.LANCZOS), dtype=np.uint8)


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
    """Encode non-blurry Dual-Q WebP (`bg q=70`, raw sharp wings `q=92`, `method=6`).

    Transposes EXIF orientation upright BEFORE mask rasterization. Falls back to
    unblurred standard WebP (`quality=wing_q, method=method`) if no wing mask exists.
    """
    _, np, Image, _ = _require_imaging_deps()
    arr = _resize_long_edge(load_upright_rgb(img_rgb), max_edge)
    H, W = arr.shape[:2]
    wing_mask = rasterize_wing_polys(wing_polys, W, H)
    if not np.any(wing_mask):
        return _encode_webp_bytes(arr, quality=wing_q, method=method)

    alpha, _ = build_sharp_roi_alpha(
        wing_mask, dilate_frac=dilate_frac, bridge_span_frac=bridge_span_frac, feather_px=feather_px
    )
    bg_bytes = _encode_webp_bytes(arr, quality=bg_q, method=method)
    with Image.open(io.BytesIO(bg_bytes)) as bg_im:
        bg_dec = np.asarray(bg_im.convert("RGB"), dtype=np.uint8)
    a3 = alpha[:, :, None]
    comp = np.clip(
        np.rint(a3 * arr.astype(np.float32) + (1.0 - a3) * bg_dec.astype(np.float32)), 0, 255
    ).astype(np.uint8)
    return _encode_webp_bytes(comp, quality=wing_q, method=method)


def make_thumb_webp(img_rgb: Any, max_edge: int = 400, q: int = 82, *, method: int = 6) -> bytes:
    """Encode companion 400 px WebP thumbnail (`q=82`, `method=6`)."""
    return _encode_webp_bytes(_resize_long_edge(load_upright_rgb(img_rgb), max_edge), quality=q, method=method)


def make_health_webp() -> bytes:
    """Build a deterministic 1x1 WebP image for `/v1/health.webp`."""
    _, _, Image, _ = _require_imaging_deps()
    buf = io.BytesIO()
    Image.new("RGB", (1, 1), (0, 0, 0)).save(buf, format="WEBP", quality=80, method=6)
    return buf.getvalue()


# --- ColorChecker 6-step neutral ramp detector & wire encoder -----------------


def detect_colorchecker_6grey_rgb(
    img_rgb: Any,
    max_side: int = 1600,
    max_sat: float = 34.0,
) -> dict[str, Any]:
    """Detect X-Rite ColorChecker 6-step neutral ramp and return per-channel median RGB."""
    cv2, np, _, _ = _require_imaging_deps()
    im_rgb = load_upright_rgb(img_rgb)
    orig_h, orig_w = im_rgb.shape[:2]
    if max(orig_h, orig_w) > max_side:
        scale = max_side / float(max(orig_h, orig_w))
        work = cv2.resize(
            im_rgb, (int(round(orig_w * scale)), int(round(orig_h * scale))), interpolation=cv2.INTER_AREA
        )
    else:
        work = im_rgb

    h, w, _ = work.shape
    for side, x0, x1 in [("right", int(w * 0.65), w), ("left", 0, int(w * 0.35))]:
        roi = work[: int(h * 0.88), x0:x1]
        if roi.size == 0:
            continue
        sat = roi.max(axis=2).astype(np.int16) - roi.min(axis=2).astype(np.int16)
        sat_mask = cv2.morphologyEx(
            (sat > 38).astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9))
        )
        n, _, st, cen = cv2.connectedComponentsWithStats(sat_mask, 8)
        min_s, max_s = max(14, int(min(h, w) * 0.028)), int(min(h, w) * 0.17)
        sq = []
        for i in range(1, n):
            x, y, bw, bh, area = st[i]
            if min_s <= bw <= max_s and min_s <= bh <= max_s:
                if 0.60 <= bw / max(1, bh) <= 1.65 and area / max(1, bw * bh) >= 0.58:
                    sq.append((x, y, bw, bh, float(cen[i][0]), float(cen[i][1])))
        if len(sq) < 4:
            continue

        sq.sort(key=lambda t: t[4])
        cols: list[list[tuple]] = []
        for s in sq:
            for c in cols:
                if abs(s[4] - np.mean([z[4] for z in c])) < s[2] * 0.65:
                    c.append(s)
                    break
            else:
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
            dx = float(np.mean([z[4] for z in good_cols[1]]) - np.mean([z[4] for z in good_cols[0]]))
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
            r = max(5, int(min(med_bw, med_bh) * 0.20))
            for z in c0:
                for idx in range(6):
                    y0 = z[5] - idx * pitch_y
                    if y0 < -0.48 * pitch_y or y0 + 5 * pitch_y > roi.shape[0] - 6:
                        continue
                    lums, sats, rgbs = [], [], []
                    ok_all = True
                    for k in range(6):
                        yy = int(round(y0 + k * pitch_y))
                        yc = max(5, min(roi.shape[0] - 6, yy)) if yy >= 0 else max(5, int(round(y0 + 0.35 * med_bh)))
                        ry = min(r, yc, roi.shape[0] - 1 - yc)
                        rx = min(r, gx_i, roi.shape[1] - 1 - gx_i)
                        if ry < 3 or rx < 3:
                            ok_all = False
                            break
                        med = np.median(roi[yc - ry : yc + ry + 1, gx_i - rx : gx_i + rx + 1].reshape(-1, 3), axis=0)
                        rgbs.append([round(float(v), 2) for v in med])
                        lums.append(float(0.2126 * med[0] + 0.7152 * med[1] + 0.0722 * med[2]))
                        sats.append(float(med.max() - med.min()))
                    if not ok_all:
                        continue

                    if lums[0] < lums[-1]:
                        lums_o, rgbs_o, sats_o = lums[::-1], rgbs[::-1], sats[::-1]
                        top_y_white, white_at_top = y0 + 5 * pitch_y, False
                    else:
                        lums_o, rgbs_o, sats_o = lums, rgbs, sats
                        top_y_white, white_at_top = y0, True

                    diffs = [lums_o[k] - lums_o[k + 1] for k in range(5)]
                    ch_ok = all(
                        not any(rgb_c[k] - rgb_c[k + 1] < 2.0 for k in range(1, 5)) and rgb_c[0] - rgb_c[1] >= -1.0
                        for rgb_c in ([rgb[c] for rgb in rgbs_o] for c in range(3))
                    )
                    if ch_ok and all(d >= 6.0 for d in diffs) and max(sats_o) < max_sat and (lums_o[0] - lums_o[-1]) >= 85.0:
                        c_match = sum(
                            1 for zz in c0 if min(abs(zz[5] - (y0 + k * pitch_y)) for k in range(6)) < 0.26 * pitch_y
                        )
                        score = c_match * 100.0 + (lums_o[0] - lums_o[-1]) - max(sats_o) * 2.0
                        cand = (score, lums_o, rgbs_o, sats_o, side, bool(y0 < 12.0), bool(white_at_top and top_y_white < 0.0))
                        if best_res is None or score > best_res[0]:
                            best_res = cand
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
    raw = bytes(max(0, min(255, int(round(float(val))))) for row in rows for val in row)
    return base64.b64encode(raw).decode("ascii")


def pack_color_lut_entry(det: dict[str, Any]) -> str | list[Any] | None:
    """Pack a ColorChecker detection into the wire format expected by src/utils/colorCalibration.js."""
    if not det or not det.get("found"):
        return None
    b64 = encode_patch6x3_b64(det["rgbs"])
    flags = (
        (FLAG_CLIPPED_252 if det.get("white_clipped_252") or det.get("white_patch_clipped_252") else 0)
        | (FLAG_TOP_CROPPED if det.get("top_cropped") else 0)
        | (FLAG_TOP_PATCH_OOB if det.get("top_patch_oob") else 0)
    )
    return b64 if flags == 0 else [b64, flags]


def normalize_color_luts_doc(existing: dict[str, Any] | None) -> dict[str, Any]:
    """Ensure canonical `{ v: 1, enc: 'patch6x3_u8_b64', ..., p: {...} }` envelope."""
    photos_map = dict(existing["p"]) if isinstance(existing, dict) and isinstance(existing.get("p"), dict) else {}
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


# --- Life-stage metadata reconciliation ---------------------------------------


def _metadata_lifestage_code(raw_lifestage: Any) -> str | None:
    raw = str(raw_lifestage or "").strip().lower()
    if not raw:
        return None
    if re.search(r"larv|instar", raw):
        return "l"
    if re.search(r"pupa", raw):
        return "p"
    return None


def _tag_entry_code(val: Any) -> str | None:
    raw = val[0] if isinstance(val, list) and val else (val if isinstance(val, str) else None)
    s = str(raw or "").strip().lower()
    if s in ("l", "larva"):
        return "l"
    if s in ("p", "pupa"):
        return "p"
    return None


def sync_lifestage_metadata(
    insectary_rows: list[dict[str, Any]] | None,
    existing_doc: dict[str, Any] | None = None,
    gallery_unique_drive_ids: int | None = None,
) -> dict[str, Any]:
    """Reconcile sparse `photo_lifestage.json` from Insectary metadata while preserving model tags.

    Rules:
      1. Preserve existing non-metadata tags in both array form (`["p", 0.985, "model"]`)
         and string form (`"l"` / `"p"`).
      2. Drop prior `src == "metadata"` entries on reload so Insectary corrections
         (e.g. `Larva` -> `Adult`) remove stale metadata tags cleanly.
      3. Apply current Insectary immature `LIFESTAGE` tags via `setdefault` so existing
         model or string-form tags are never overwritten.
      4. Omit `model` / `head_sha256` on freshly created files with zero model tags.
    """
    base = {k: v for k, v in existing_doc.items() if k not in ("tags", "summary")} if isinstance(existing_doc, dict) else {}
    tags: dict[str, Any] = {}
    if isinstance(existing_doc, dict) and isinstance(existing_doc.get("tags"), dict):
        for did, val in existing_doc["tags"].items():
            if not isinstance(did, str) or not did:
                continue
            if isinstance(val, str) and _tag_entry_code(val) is not None:
                tags[did] = val
            elif isinstance(val, list) and _tag_entry_code(val) is not None:
                if len(val) >= 3 and val[2] == "metadata":
                    continue  # Rebuild metadata-sourced entries fresh from insectary.json
                tags[did] = list(val)

    metadata_applied = 0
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
                if did not in tags:
                    tags[did] = [code, 1.0, "metadata"]
                    metadata_applied += 1

    prev_summary = (
        dict(existing_doc["summary"])
        if isinstance(existing_doc, dict) and isinstance(existing_doc.get("summary"), dict)
        else {}
    )
    tagged_larva = sum(1 for v in tags.values() if _tag_entry_code(v) == "l")
    tagged_pupa = sum(1 for v in tags.values() if _tag_entry_code(v) == "p")
    tagged_metadata = sum(1 for v in tags.values() if isinstance(v, list) and len(v) >= 3 and v[2] == "metadata")
    tagged_model = sum(1 for v in tags.values() if isinstance(v, list) and len(v) >= 3 and v[2] == "model")

    summary = dict(prev_summary)
    if gallery_unique_drive_ids is not None:
        summary["gallery_unique_drive_ids"] = int(gallery_unique_drive_ids)
    summary["tagged_larva"] = tagged_larva
    summary["tagged_pupa"] = tagged_pupa
    summary["tagged_metadata"] = tagged_metadata
    summary["tagged_model"] = tagged_model
    summary["metadata_overrides_applied"] = metadata_applied

    out: dict[str, Any] = {"schema": base.get("schema") or LIFESTAGE_SCHEMA}
    for k, v in base.items():
        if k not in ("schema", "lp_threshold", "codes"):
            out[k] = v
    out["lp_threshold"] = base.get("lp_threshold", 0.8)
    out["codes"] = base.get("codes") or {"l": "larva", "p": "pupa"}
    out["summary"] = summary
    out["tags"] = dict(sorted(tags.items()))
    return out


# --- Remote fetch & Cloudflare R2 S3 storage ----------------------------------


def _safe_local_name(value: Any) -> str | None:
    """Allow only a single plain filename component (no separators, drive roots, or '..')."""
    if not isinstance(value, str) or not value or "/" in value or "\\" in value:
        return None
    if value in (".", "..") or ".." in value:
        return None
    p = Path(value)
    if p.is_absolute() or p.name != value:
        return None
    return value


def _http_get_bytes(url: str, *, timeout: int = 30, session: Any = None) -> tuple[int, str, bytes]:
    headers = {"User-Agent": "shiny-wings-gallery-sync/1.0"}
    if session is None:
        import requests  # type: ignore

        resp = requests.get(url, headers=headers, timeout=timeout, allow_redirects=True)
    else:
        resp = session.get(url, headers=headers, timeout=timeout, allow_redirects=True)
    return resp.status_code, resp.headers.get("Content-Type", ""), resp.content


def _decode_image_bytes(raw: bytes, content_type: str = ""):
    if not raw or len(raw) < 32:
        raise ValueError("Empty or tiny response")
    if "text/html" in (content_type or "").lower() or raw[:15].lstrip().lower().startswith((b"<!doctype", b"<html")):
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
        safe_id = _safe_local_name(drive_id)
        if safe_id is None:
            raise ValueError(f"Unsafe local source identifier: {drive_id!r}")
        root_resolved = Path(source_dir).resolve()
        bases = [safe_id]
        safe_stem = _safe_local_name(stem)
        if safe_stem and safe_stem != safe_id:
            bases.append(safe_stem)
        for base in bases:
            for ext in ("", ".jpg", ".JPG", ".jpeg", ".JPEG", ".webp", ".png", ".heic", ".HEIC", ".jfif"):
                cand = (root_resolved / f"{base}{ext}").resolve()
                if cand.is_relative_to(root_resolved) and cand.is_file():
                    return load_upright_rgb(cand)
        raise FileNotFoundError(f"Local source image not found for {safe_id} in {source_dir}")

    drive_uc = f"https://drive.google.com/uc?export=download&id={drive_id}"
    lh3_url = f"https://lh3.googleusercontent.com/d/{drive_id}=w2400"
    wsrv_url = (
        "https://wsrv.nl/?url="
        + urllib.parse.quote(f"https://drive.google.com/uc?id={drive_id}", safe="")
        + "&w=2400&q=95&output=webp"
    )
    urls = ([drive_uc, wsrv_url] if _ensure_heif_registered() else [wsrv_url]) if is_heic else [drive_uc, lh3_url, wsrv_url]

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


def build_r2_s3_config(config_cls: Any = None) -> Any:
    """Build botocore Config compatible with Cloudflare R2 on boto3 >= 1.36 (disables auto CRC32)."""
    if config_cls is None:
        from botocore.config import Config as config_cls  # type: ignore

    base = {
        "signature_version": "s3v4",
        "connect_timeout": 10,
        "read_timeout": 25,
        "retries": {"max_attempts": 2, "mode": "standard"},
    }
    try:
        return config_cls(
            **base,
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        )
    except TypeError:
        return config_cls(**base)


class R2MediaStore:
    """Thin S3 client wrapper for Cloudflare R2 media objects."""

    def __init__(self, *, access_key: str, secret_key: str, endpoint: str, bucket: str):
        import boto3  # type: ignore

        self.bucket = bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=endpoint,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            region_name="auto",
            config=build_r2_s3_config(),
        )

    def list_webp_ids(self, prefix: str) -> set[str]:
        ids: set[str] = set()
        for page in self.client.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix):
            for obj in page.get("Contents", []):
                key = obj.get("Key", "")
                if key.startswith(prefix) and key.endswith(".webp"):
                    ids.add(key[len(prefix) : -5])
        return ids

    def put_webp(self, key: str, data: bytes, *, cache_control: str = IMMUTABLE_CACHE_CONTROL) -> None:
        self.client.put_object(
            Bucket=self.bucket, Key=key, Body=data, ContentType="image/webp", CacheControl=cache_control
        )

    def ensure_health_probe(self) -> bool:
        try:
            self.client.head_object(Bucket=self.bucket, Key="v1/health.webp")
            return False
        except Exception:
            self.put_webp("v1/health.webp", make_health_webp(), cache_control=HEALTH_CACHE_CONTROL)
            return True


class LocalMediaStore:
    """Local filesystem mirror of the R2 key layout (`v1/roi`, `v1/thumb`, `v1/health.webp`)."""

    def __init__(self, root: Path):
        self.root = Path(root)

    def list_webp_ids(self, prefix: str) -> set[str]:
        target_dir = self.root / prefix.rstrip("/")
        return {p.stem for p in target_dir.glob("*.webp") if p.is_file()} if target_dir.is_dir() else set()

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
    return {"access_key": access_key, "secret_key": secret_key, "endpoint": endpoint, "bucket": bucket}


# --- Orchestration ------------------------------------------------------------


def run_sync(
    *,
    data_dir: Path,
    dry_run: bool = False,
    skip_r2: bool = False,
    max_photos: int = 250,
    workers: int = 4,
    time_budget_sec: float = 0.0,
    output_dir: Path | None = None,
    source_dir: Path | None = None,
    bucket: str | None = None,
    bg_q: int = 70,
    wing_q: int = 92,
    max_edge: int = 2000,
    thumb_edge: int = 400,
    thumb_q: int = 82,
    store: Any = None,
) -> dict[str, Any]:
    t0 = time.monotonic()
    photos_by_id = parse_gallery_photos(data_dir)
    n_total = len(photos_by_id)

    # Validate existing writable artifacts upfront so malformed JSON is never silently overwritten
    lifestage_path = data_dir / "photo_lifestage.json"
    color_luts_path = data_dir / "color_luts.json"
    existing_ls = _read_json_artifact(lifestage_path, expected_map_key="tags")
    existing_luts = _read_json_artifact(color_luts_path, expected_map_key="p")

    # 1. Refresh photo_lifestage.json from Insectary metadata ONLY when insectary.json loaded cleanly.
    # If insectary.json is missing or unreadable, preserve existing metadata & model tags untouched.
    insectary_rows = _read_json_optional(data_dir / "insectary.json")
    lifestage_written = False
    if isinstance(insectary_rows, list):
        updated_ls = sync_lifestage_metadata(
            insectary_rows,
            existing_doc=existing_ls,
            gallery_unique_drive_ids=n_total,
        )
        if (bool(updated_ls.get("tags")) or lifestage_path.is_file()) and not dry_run:
            lifestage_written = _write_json_atomic(lifestage_path, updated_ls, compact=False)
        lifestage_tag_count = len(updated_ls.get("tags", {}))
    else:
        existing_tags = existing_ls.get("tags", {}) if isinstance(existing_ls, dict) else {}
        lifestage_tag_count = len(existing_tags) if isinstance(existing_tags, dict) else 0

    # 2. Choose media storage backend
    backend = "custom" if store is not None else "none"
    if store is None:
        if output_dir is not None:
            store, backend = LocalMediaStore(output_dir), "local"
        elif not skip_r2:
            cfg = _resolve_r2_config(bucket)
            if cfg is not None:
                store, backend = R2MediaStore(**cfg), "r2"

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
        "stopped_by_time_budget": False,
        "health_probe_created": False,
        "color_luts_written": False,
        "lifestage_written": lifestage_written,
        "lifestage_tags": lifestage_tag_count,
    }

    if store is None:
        reason = "--skip-r2 specified" if skip_r2 else "R2 credentials not configured"
        print(
            f"[sync_gallery_media] {reason}; skipped media sync "
            f"(gallery={n_total}, lifestage_tags={summary['lifestage_tags']}, lifestage_written={lifestage_written}).",
            flush=True,
        )
        summary["elapsed_sec"] = round(time.monotonic() - t0, 2)
        return summary

    # 3. Incremental diff against existing v1/roi/ and v1/thumb/ keys
    existing_roi = store.list_webp_ids("v1/roi/")
    existing_thumb = store.list_webp_ids("v1/thumb/")
    summary["already_synced"] = len((existing_roi & existing_thumb) & photos_by_id.keys())

    # Backlog order: tab-visible photos first, deterministic by Drive ID
    pending_ids = sorted(
        (did for did in photos_by_id if did not in existing_roi or did not in existing_thumb),
        key=lambda did: (1 if photos_by_id[did]["tabs"] == ["photo_lookup"] else 0, did),
    )
    summary["pending_total"] = len(pending_ids)
    target_successes = max(0, int(max_photos)) if max_photos > 0 else len(pending_ids)
    # Allow up to 2x target_successes attempts so permanently broken Drive files never starve new photos
    max_attempts = min(len(pending_ids), target_successes * 2) if max_photos > 0 else len(pending_ids)
    batch_ids = pending_ids[:max_attempts]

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

    # 4. Load outlines and color_luts.json once; persist detected LUT BEFORE final v1/roi upload
    cv2, _, _, _ = _require_imaging_deps()
    cv2.setNumThreads(1)
    import threading

    outlines_doc = _read_json_optional(data_dir / "wing_outlines.json")
    outlines_photos = outlines_doc.get("photos", {}) if isinstance(outlines_doc, dict) else {}
    color_luts_doc = normalize_color_luts_doc(existing_luts)
    luts_map = color_luts_doc["p"]
    luts_lock = threading.Lock()
    luts_dirty = False

    def _persist_lut_now(stem: str, lut_entry: Any) -> bool:
        nonlocal luts_dirty
        with luts_lock:
            is_new = stem not in luts_map
            luts_map[stem] = lut_entry
            color_luts_doc["p"] = dict(sorted(luts_map.items()))
            if _write_json_atomic(color_luts_path, color_luts_doc, compact=True):
                summary["color_luts_written"] = True
            luts_dirty = False
            return is_new

    def _flush_luts() -> None:
        nonlocal luts_dirty
        with luts_lock:
            if not luts_dirty:
                return
            color_luts_doc["p"] = dict(sorted(luts_map.items()))
            if _write_json_atomic(color_luts_path, color_luts_doc, compact=True):
                summary["color_luts_written"] = True
            luts_dirty = False

    def _budget_exceeded() -> bool:
        return time_budget_sec > 0 and (time.monotonic() - t0) >= time_budget_sec

    def _process_one(did: str) -> dict[str, Any]:
        rec = photos_by_id[did]
        need_roi = did not in existing_roi
        need_thumb = did not in existing_thumb
        stem = rec.get("stem")
        with luts_lock:
            need_lut = bool(stem and stem not in luts_map)
        try:
            rgb = fetch_photo_rgb(did, is_heic=bool(rec.get("is_heic")), source_dir=source_dir, stem=stem)
            # Detect ColorChecker BEFORE any upload
            lut_entry = pack_color_lut_entry(detect_colorchecker_6grey_rgb(rgb)) if need_lut else None
            roi_bytes = (
                build_dual_q_webp(
                    rgb, lookup_wing_outline_entry(outlines_photos, stem, did),
                    bg_q=bg_q, wing_q=wing_q, max_edge=max_edge,
                )
                if need_roi
                else None
            )
            thumb_bytes = make_thumb_webp(rgb, max_edge=thumb_edge, q=thumb_q) if need_thumb else None

            # Upload thumb first (if needed), then durably persist LUT BEFORE publishing final v1/roi object.
            # Even if the final PUT loses its ack after storing, color_luts.json already holds the LUT.
            if thumb_bytes is not None:
                store.put_webp(f"v1/thumb/{did}.webp", thumb_bytes, cache_control=IMMUTABLE_CACHE_CONTROL)
            lut_saved = False
            if lut_entry is not None and stem:
                lut_saved = _persist_lut_now(stem, lut_entry)
            if roi_bytes is not None:
                store.put_webp(f"v1/roi/{did}.webp", roi_bytes, cache_control=IMMUTABLE_CACHE_CONTROL)
            return {
                "ok": True,
                "did": did,
                "stem": stem,
                "roi_written": roi_bytes is not None,
                "thumb_written": thumb_bytes is not None,
                "lut_saved": lut_saved,
            }
        except Exception as exc:
            return {"ok": False, "did": did, "error": str(exc)}

    n_workers = max(1, min(int(workers), len(batch_ids)))
    pending_iter = iter(batch_ids)
    in_flight: set[concurrent.futures.Future] = set()
    succeeded = 0
    hard_deadline = (t0 + time_budget_sec + 90.0) if time_budget_sec > 0 else None

    pool = concurrent.futures.ThreadPoolExecutor(max_workers=n_workers)
    timed_out_hard = False
    try:
        def _refill() -> None:
            while len(in_flight) < n_workers:
                if max_photos > 0 and (succeeded + len(in_flight)) >= target_successes:
                    return
                if _budget_exceeded():
                    summary["stopped_by_time_budget"] = True
                    return
                nxt = next(pending_iter, None)
                if nxt is None:
                    return
                in_flight.add(pool.submit(_process_one, nxt))

        _refill()
        while in_flight:
            wait_timeout = max(0.1, hard_deadline - time.monotonic()) if hard_deadline is not None else None
            done, in_flight = concurrent.futures.wait(
                in_flight, timeout=wait_timeout, return_when=concurrent.futures.FIRST_COMPLETED
            )
            if not done:
                summary["stopped_by_time_budget"] = True
                timed_out_hard = True
                break
            for fut in done:
                res = fut.result()
                summary["attempted"] += 1
                if not res["ok"]:
                    summary["failed"] += 1
                    print(f"[sync_gallery_media] warn: {res['did']}: {res['error']}", file=sys.stderr, flush=True)
                else:
                    succeeded += 1
                    if res["roi_written"]:
                        summary["uploaded_roi"] += 1
                    if res["thumb_written"]:
                        summary["uploaded_thumb"] += 1
                    if res["lut_saved"]:
                        summary["lut_detected"] += 1
            if not summary["stopped_by_time_budget"]:
                _refill()
    finally:
        pool.shutdown(wait=not timed_out_hard, cancel_futures=timed_out_hard)

    _flush_luts()
    summary["elapsed_sec"] = round(time.monotonic() - t0, 2)
    print(
        f"[sync_gallery_media] backend={backend} gallery={n_total} already_synced={summary['already_synced']} "
        f"attempted={summary['attempted']} roi={summary['uploaded_roi']} thumb={summary['uploaded_thumb']} "
        f"luts={summary['lut_detected']} failed={summary['failed']} "
        f"budget_stop={summary['stopped_by_time_budget']} elapsed={summary['elapsed_sec']}s",
        flush=True,
    )
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="Incremental Sanger-independent sync of gallery WebP media, ColorChecker LUTs, and life-stage metadata."
    )
    ap.add_argument("--data-dir", type=Path, default=Path("public/data"))
    ap.add_argument("--output-dir", type=Path, default=None)
    ap.add_argument("--source-dir", type=Path, default=None)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-r2", action="store_true")
    ap.add_argument("--max-photos", type=int, default=250)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--time-budget-sec", type=float, default=540.0, help="Graceful time budget in seconds (0 = unlimited).")
    ap.add_argument("--bucket", type=str, default=None)
    ap.add_argument("--json-summary", action="store_true")
    args = ap.parse_args(argv)

    try:
        summary = run_sync(
            data_dir=args.data_dir,
            dry_run=args.dry_run,
            skip_r2=args.skip_r2,
            max_photos=args.max_photos,
            workers=args.workers,
            time_budget_sec=args.time_budget_sec,
            output_dir=args.output_dir,
            source_dir=args.source_dir,
            bucket=args.bucket,
        )
    except MalformedArtifactError as exc:
        print(f"[sync_gallery_media] error: {exc}", file=sys.stderr, flush=True)
        return 1
    if args.json_summary:
        print(json.dumps(summary, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
