import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  CC_REF_SRGB_DESC,
  FLAG_CLIPPED_252,
  decodeWireEntryToLuts,
  decodeWireEntryToSvgTables
} from '../src/utils/colorCalibration.js'
import { resolvePhotoStage, matchesStage } from '../src/utils/lifeStage.js'

const REPO_ROOT = resolve(new URL('..', import.meta.url).pathname)
const SCRIPT_PATH = join(REPO_ROOT, 'scripts', 'sync_gallery_media.py')

function findPython(requiredModules = []) {
  const candidates = [
    process.env.PYTHON,
    join(REPO_ROOT, '.venv', 'bin', 'python'),
    'python3',
    'python'
  ].filter(Boolean)
  const checkCode = requiredModules.length
    ? `import ${requiredModules.join(', ')}`
    : 'import sys; assert sys.version_info >= (3, 11)'
  for (const bin of candidates) {
    if (spawnSync(bin, ['-c', checkCode], { encoding: 'utf8' }).status === 0) return bin
  }
  return null
}

const BASIC_PY = findPython([])
const IMAGING_PY = findPython(['PIL', 'cv2', 'numpy'])

function runPy(pyBin, code, { env = process.env } = {}) {
  return execFileSync(pyBin, ['-'], {
    input: code,
    encoding: 'utf8',
    env: { ...env, PYTHONDONTWRITEBYTECODE: '1' },
    cwd: REPO_ROOT
  })
}

function makeFixtureDataDir(dir, { photos = [], insectaryRows = [], outlines = {}, existingLifestage = null } = {}) {
  mkdirSync(dir, { recursive: true })
  const coll = photos.map((p, idx) => ({
    CAM_ID: p.specimen || `SPEC${String(idx + 1).padStart(3, '0')}`,
    Species: 'Mechanitis polymnia',
    all_photos: [{ Name: p.name, URL_to_view: `https://drive.google.com/uc?id=${p.driveId}` }]
  }))
  writeFileSync(join(dir, 'collection.json'), JSON.stringify(coll))
  writeFileSync(join(dir, 'insectary.json'), JSON.stringify(insectaryRows))
  writeFileSync(join(dir, 'crispr.json'), JSON.stringify([]))
  writeFileSync(join(dir, 'photo_lookup.json'), JSON.stringify([]))
  writeFileSync(join(dir, 'wing_outlines.json'), JSON.stringify({ version: 2, photos: outlines }))
  if (existingLifestage !== null) {
    writeFileSync(
      join(dir, 'photo_lifestage.json'),
      typeof existingLifestage === 'string' ? existingLifestage : JSON.stringify(existingLifestage, null, 2)
    )
  }
}

test('update_data.yml and requirements.txt wire incremental sync with 30m job timeout and 540s budget', () => {
  const yml = readFileSync(join(REPO_ROOT, '.github/workflows/update_data.yml'), 'utf8')
  const reqs = readFileSync(join(REPO_ROOT, 'scripts/requirements.txt'), 'utf8')

  assert.match(yml, /timeout-minutes:\s*30/)
  assert.match(yml, /pip install -r scripts\/requirements\.txt/)
  assert.match(yml, /timeout -k 15 660 python scripts\/sync_gallery_media\.py --max-photos 200 --workers 4 --time-budget-sec 540/)
  assert.match(yml, /git diff --cached --quiet/)
  assert.match(yml, /R2_ACCESS_KEY_ID:\s*\$\{\{\s*secrets\.R2_ACCESS_KEY_ID\s*\}\}/)
  assert.match(yml, /R2_SECRET_ACCESS_KEY:\s*\$\{\{\s*secrets\.R2_SECRET_ACCESS_KEY\s*\}\}/)
  assert.match(yml, /R2_ENDPOINT:\s*\$\{\{\s*secrets\.R2_ENDPOINT\s*\}\}/)
  assert.match(yml, /R2_BUCKET:\s*\$\{\{\s*vars\.R2_BUCKET \|\| 'wings-gallery-media'\s*\}\}/)
  assert.match(yml, /git add public\/data\/\*\.json/)

  const fetchIdx = yml.indexOf('Download the Database Manager')
  const syncIdx = yml.indexOf('Sync new gallery media, color LUTs, and life-stage tags')
  const commitIdx = yml.indexOf('Commit and Push Changes')
  assert.ok(fetchIdx > 0 && syncIdx > fetchIdx && commitIdx > syncIdx)
  const syncBlock = yml.slice(syncIdx, commitIdx)
  assert.match(syncBlock, /continue-on-error:\s*true/)
  assert.match(syncBlock, /timeout-minutes:\s*12/)

  for (const pkg of ['pandas', 'requests', 'Pillow', 'opencv-python-headless', 'numpy', 'boto3', 'pillow-heif']) {
    assert.match(reqs, new RegExp(`^${pkg}\\b`, 'm'))
  }
  for (const rel of [
    'scripts/sync_gallery_media.py',
    'scripts/requirements.txt',
    '.github/workflows/update_data.yml',
    'tests/sync-gallery-media.test.mjs'
  ]) {
    assert.doesNotMatch(readFileSync(join(REPO_ROOT, rel), 'utf8'), /\bCAM\d{6}\b/, rel)
  }
})

test('life-stage reconciliation preserves model/string tags, drops stale metadata on Adult fix, omits model stamp when fresh, and handles missing R2 secrets', { skip: !BASIC_PY && 'python3 >= 3.11 unavailable' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'wings-sync-ls-'))
  try {
    const cleanEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
    delete cleanEnv.R2_ACCESS_KEY_ID
    delete cleanEnv.R2_SECRET_ACCESS_KEY
    delete cleanEnv.R2_ENDPOINT
    delete cleanEnv.R2_BUCKET

    // (A) Fresh metadata-only run omits model/head_sha256 stamps and exits 0 without R2 secrets
    const freshDir = join(work, 'fresh')
    makeFixtureDataDir(freshDir, {
      insectaryRows: [{
        CAM_ID: 'INS_F1',
        LIFESTAGE: '3rd instar larva',
        all_photos: [{ Name: 'INS_F1.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_fresh_larva' }]
      }]
    })
    const freshRun = spawnSync(BASIC_PY, [SCRIPT_PATH, '--data-dir', freshDir, '--json-summary'], { encoding: 'utf8', env: cleanEnv })
    assert.equal(freshRun.status, 0, freshRun.stderr)
    const freshDoc = JSON.parse(readFileSync(join(freshDir, 'photo_lifestage.json'), 'utf8'))
    assert.equal('model' in freshDoc, false, 'fresh metadata-only file must not stamp model')
    assert.equal('head_sha256' in freshDoc, false, 'fresh metadata-only file must not stamp head_sha256')
    assert.deepEqual(freshDoc.tags.drv_fresh_larva, ['l', 1.0, 'metadata'])

    // (B) Existing model + string-form tags preserved even when row has metadata; two-run Larva -> Adult removes stale metadata
    const dataDir = join(work, 'reconcile')
    makeFixtureDataDir(dataDir, {
      photos: [
        { specimen: 'SPEC001', name: 'SPEC001d.JPG', driveId: 'drv_adult_01' },
        { specimen: 'SPEC002', name: 'SPEC002d_todelete.JPG', driveId: 'drv_junk_01' }
      ],
      insectaryRows: [
        {
          CAM_ID: 'INS_L1',
          LIFESTAGE: '3rd instar larva',
          all_photos: [
            { Name: 'INS_L1_a.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_ins_larva_1' },
            // Same row carries a photo that ALREADY has a model tag -> model tag must NOT be overwritten
            { Name: 'INS_L1_b.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_model_pupa' },
            { Name: 'INS_L1_todelete.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_ins_del_1' }
          ]
        },
        {
          CAM_ID: 'INS_P1',
          LIFESTAGE: 'Pre-pupa',
          all_photos: [{ Name: 'INS_P1_a.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_ins_pupa_1' }]
        }
      ],
      existingLifestage: {
        schema: 'wings-gallery-photo-lifestage/1',
        model: 'lifestage-cs6t-20261014',
        head_sha256: 'deadbeef',
        lp_threshold: 0.8,
        codes: { l: 'larva', p: 'pupa' },
        tags: {
          drv_model_pupa: ['p', 0.985, 'model'],
          drv_string_pupa: 'p',
          drv_stale_meta: ['l', 1.0, 'metadata']
        }
      }
    })

    const run1 = spawnSync(BASIC_PY, [SCRIPT_PATH, '--data-dir', dataDir, '--json-summary'], { encoding: 'utf8', env: cleanEnv })
    assert.equal(run1.status, 0, run1.stderr)
    const ls1 = JSON.parse(readFileSync(join(dataDir, 'photo_lifestage.json'), 'utf8'))
    assert.deepEqual(ls1.tags.drv_model_pupa, ['p', 0.985, 'model'], 'existing model tag must win over metadata')
    assert.equal(ls1.tags.drv_string_pupa, 'p', 'string-form tag must be preserved')
    assert.equal(ls1.tags.drv_stale_meta, undefined, 'removed metadata tag must be dropped')
    assert.deepEqual(ls1.tags.drv_ins_larva_1, ['l', 1.0, 'metadata'])
    assert.deepEqual(ls1.tags.drv_ins_pupa_1, ['p', 1.0, 'metadata'])
    assert.equal(ls1.tags.drv_ins_del_1, undefined)
    assert.equal(ls1.summary.tagged_larva, 1)
    assert.equal(ls1.summary.tagged_pupa, 3) // model + string-form + metadata

    // Two-run correction: INS_L1 corrected from 3rd instar larva -> Adult removes stale metadata tag
    const correctedRows = JSON.parse(readFileSync(join(dataDir, 'insectary.json'), 'utf8'))
    correctedRows[0].LIFESTAGE = 'Adult'
    writeFileSync(join(dataDir, 'insectary.json'), JSON.stringify(correctedRows))

    const run2 = spawnSync(BASIC_PY, [SCRIPT_PATH, '--data-dir', dataDir, '--json-summary'], { encoding: 'utf8', env: cleanEnv })
    assert.equal(run2.status, 0, run2.stderr)
    const ls2 = JSON.parse(readFileSync(join(dataDir, 'photo_lifestage.json'), 'utf8'))
    assert.equal(ls2.tags.drv_ins_larva_1, undefined, 'corrected Adult row must drop stale metadata tag')
    assert.deepEqual(ls2.tags.drv_model_pupa, ['p', 0.985, 'model'])
    assert.equal(ls2.tags.drv_string_pupa, 'p')
    assert.equal(ls2.summary.tagged_larva, 0)
    assert.equal(ls2.summary.tagged_pupa, 3)

    // Cross-check compatibility with frontend lifeStage.js
    const pupaPhoto = { Name: 'INS_P1_a.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_ins_pupa_1' }
    assert.equal(resolvePhotoStage(pupaPhoto, {}, ls2.tags), 'pupa')
    assert.equal(matchesStage({ all_photos: [pupaPhoto] }, 'Pupae', ls2.tags, { onlyPhotos: true }), true)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('security, malformed JSON refusal, R2 boto3 checksum config, URL/key parity, and path containment', { skip: !BASIC_PY && 'python3 >= 3.11 unavailable' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'wings-sync-guard-'))
  try {
    const dataDir = join(work, 'data')
    makeFixtureDataDir(dataDir, { photos: [{ name: 'SPEC001d.JPG', driveId: 'drv_1' }] })
    const badJson = '{"v": 1, "p": { BROKEN'
    writeFileSync(join(dataDir, 'color_luts.json'), badJson)

    const res = spawnSync(BASIC_PY, [SCRIPT_PATH, '--data-dir', dataDir, '--skip-r2'], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
    })
    assert.notEqual(res.status, 0, 'malformed color_luts.json must exit non-zero')
    assert.match(res.stderr, /color_luts\.json/)
    assert.equal(readFileSync(join(dataDir, 'color_luts.json'), 'utf8'), badJson, 'malformed file must remain untouched')

    // Pure Python unit checks: R2 Config CRC32 disable + fallback, URL/key parity, path traversal rejection
    const pyCheck = JSON.parse(runPy(BASIC_PY, `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(join(REPO_ROOT, 'scripts'))})
import sync_gallery_media as sgm

work = Path(${JSON.stringify(work)})
src_dir = work / "src"
src_dir.mkdir(exist_ok=True)
(work / "secret.jpg").write_bytes(b"SECRET")

# 1. Path traversal rejected
traversal_err = None
try:
    sgm.fetch_photo_rgb("../secret.jpg", source_dir=src_dir)
except ValueError as exc:
    traversal_err = str(exc)

# 2. Modern & legacy botocore Config CRC32 checksum flags
class ModernCfg:
    def __init__(self, **kw):
        self.kw = kw

class LegacyCfg:
    def __init__(self, *, signature_version=None, retries=None, connect_timeout=None, read_timeout=None):
        self.kw = {
            "signature_version": signature_version,
            "retries": retries,
            "connect_timeout": connect_timeout,
            "read_timeout": read_timeout,
        }

modern = sgm.build_r2_s3_config(ModernCfg).kw
legacy = sgm.build_r2_s3_config(LegacyCfg).kw

# 3. URL & key parity with JS helpers
print(json.dumps({
    "traversal_err": traversal_err,
    "modern": modern,
    "legacy": legacy,
    "generic_id_rejected": sgm.extract_drive_file_id("https://example.org/photo?id=not_a_drive_id") is None,
    "drive_id_ok": sgm.extract_drive_file_id("https://drive.google.com/uc?id=AbC_123-x") == "AbC_123-x",
    "box_key_preserves_leading_space": sgm.box_key_from_name(" SPEC01d (2).JPG") == " SPEC01d_2",
    "ref_srgb": sgm.CC_REF_SRGB,
}))
`))
    assert.match(pyCheck.traversal_err, /Unsafe local source identifier/)
    assert.equal(pyCheck.modern.request_checksum_calculation, 'when_required')
    assert.equal(pyCheck.modern.response_checksum_validation, 'when_required')
    assert.equal(pyCheck.modern.signature_version, 's3v4')
    assert.equal(pyCheck.modern.connect_timeout, 10)
    assert.equal(pyCheck.modern.read_timeout, 25)
    assert.equal(pyCheck.legacy.signature_version, 's3v4')
    assert.equal(pyCheck.legacy.connect_timeout, 10)
    assert.equal(pyCheck.legacy.read_timeout, 25)
    assert.equal(pyCheck.generic_id_rejected, true)
    assert.equal(pyCheck.drive_id_ok, true)
    assert.equal(pyCheck.box_key_preserves_leading_space, true)
    assert.deepEqual(pyCheck.ref_srgb, [...CC_REF_SRGB_DESC])
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('Dual-Q WebP (method=6 both passes), EXIF-upright mask, ColorChecker JS round-trip, LUT-before-upload order, time budget, and incremental skipping', { skip: !IMAGING_PY && 'Python with PIL+cv2+numpy unavailable' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'wings-sync-e2e-'))
  try {
    const dataDir = join(work, 'data')
    const srcDir = join(work, 'src')
    const outDir = join(work, 'out')

    const report = JSON.parse(runPy(IMAGING_PY, `
import io, json, sys
from pathlib import Path
import numpy as np
from PIL import Image

sys.path.insert(0, ${JSON.stringify(join(REPO_ROOT, 'scripts'))})
import sync_gallery_media as sgm

work = Path(${JSON.stringify(work)})
src_dir = work / "src"
src_dir.mkdir(parents=True, exist_ok=True)

def make_cc_image(W=2400, H=1600, neutral_rgbs=None, seed=42):
    rng = np.random.default_rng(seed)
    img = rng.integers(110, 145, size=(H, W, 3), dtype=np.uint8)
    yy, xx = np.ogrid[:H, :W]
    wing = (((xx - W * 0.36) / (W * 0.14)) ** 2 + ((yy - H * 0.50) / (H * 0.18)) ** 2) <= 1.0
    stripe = ((xx // 6) % 2 == 0)
    img[wing & stripe] = (235, 130, 30)
    img[wing & (~stripe)] = (30, 22, 18)

    card_x0, card_y0 = int(W * 0.72), int(H * 0.14)
    pitch = int(W * 0.048)
    patch = int(pitch * 0.78)
    img[card_y0 - 20 : card_y0 + 6 * pitch + 15, card_x0 - 20 : card_x0 + 4 * pitch + 15] = (18, 18, 18)
    palette = [
        (190, 50, 40), (220, 140, 30), (220, 210, 40), (50, 165, 65), (40, 145, 210), (140, 55, 180),
        (210, 70, 120), (45, 175, 165), (230, 105, 35), (85, 190, 60), (55, 85, 215), (185, 60, 155),
        (205, 45, 45), (235, 195, 35), (40, 155, 75), (35, 125, 220), (165, 45, 170), (225, 115, 50),
    ]
    for col in range(3):
        for row in range(6):
            x, y = card_x0 + col * pitch, card_y0 + row * pitch
            img[y : y + patch, x : x + patch] = palette[col * 6 + row]
    if neutral_rgbs is None:
        neutral_rgbs = [(232, 238, 245), (188, 195, 203), (148, 155, 164), (108, 115, 124), (68, 74, 82), (32, 37, 44)]
    for row, rgb in enumerate(neutral_rgbs):
        x, y = card_x0 + 3 * pitch, card_y0 + row * pitch
        img[y : y + patch, x : x + patch] = rgb
    return img

img_cool = make_cc_image(2400, 1600, seed=1)
Image.fromarray(img_cool).save(src_dir / "drv_cool_01.jpg", format="JPEG", quality=96)
img_clip = make_cc_image(
    2600, 1600,
    neutral_rgbs=[(255, 255, 255), (214, 212, 210), (170, 168, 166), (125, 123, 121), (82, 80, 78), (40, 39, 38)],
    seed=2,
)
Image.fromarray(img_clip).save(src_dir / "drv_clip_02.jpg", format="JPEG", quality=96)
rot_im = Image.fromarray(make_cc_image(2400, 1600, seed=3)).rotate(90, expand=True)
exif = rot_im.getexif()
exif[274] = 6
rot_im.save(src_dir / "drv_exif_03.jpg", format="JPEG", quality=95, exif=exif)

# Verify BOTH Dual-Q encoding passes use method=6
enc_calls = []
orig_enc = sgm._encode_webp_bytes
def spy_enc(arr_rgb, *, quality, method=6):
    enc_calls.append({"quality": quality, "method": method})
    return orig_enc(arr_rgb, quality=quality, method=method)

wing_entry = {"file": "drv_cool_01", "w": [["fw", "l", "M220 320 500 320 500 680 220 680Z"]]}
sgm._encode_webp_bytes = spy_enc
try:
    dual_bytes = sgm.build_dual_q_webp(img_cool, wing_entry, bg_q=70, wing_q=92, max_edge=2000)
finally:
    sgm._encode_webp_bytes = orig_enc

std_bytes = sgm.build_dual_q_webp(img_cool, None, bg_q=70, wing_q=92, max_edge=2000)
thumb_bytes = sgm.make_thumb_webp(img_cool, max_edge=400, q=82)
exif_bytes = sgm.build_dual_q_webp(src_dir / "drv_exif_03.jpg", wing_entry, bg_q=70, wing_q=92, max_edge=2000)

with Image.open(io.BytesIO(dual_bytes)) as im:
    dual_fmt, dual_size = im.format, list(im.size)
with Image.open(io.BytesIO(thumb_bytes)) as im:
    thumb_fmt, thumb_size = im.format, list(im.size)
with Image.open(io.BytesIO(exif_bytes)) as im:
    exif_size = list(im.size)

det_cool = sgm.detect_colorchecker_6grey_rgb(img_cool)
det_clip = sgm.detect_colorchecker_6grey_rgb(img_clip)

# Verify LUT detection runs BEFORE store.put_webp (and failed detection uploads nothing!)
order_dir = work / "order_data"
order_dir.mkdir(parents=True, exist_ok=True)
(order_dir / "collection.json").write_text(json.dumps([
    {"CAM_ID": "SPEC001", "all_photos": [{"Name": "SPEC001d.JPG", "URL_to_view": "https://drive.google.com/uc?id=drv_cool_01"}]},
    {"CAM_ID": "SPEC002", "all_photos": [{"Name": "SPEC002v.JPG", "URL_to_view": "https://drive.google.com/uc?id=drv_clip_02"}]},
]))
events = []
class SpyStore:
    def list_webp_ids(self, prefix): return set()
    def ensure_health_probe(self): return True
    def put_webp(self, key, data, *, cache_control=""):
        events.append(("put", key))

orig_det = sgm.detect_colorchecker_6grey_rgb
call_n = 0
def spy_det(rgb, *a, **kw):
    global call_n
    call_n += 1
    events.append(("detect", call_n))
    if call_n == 2:
        raise RuntimeError("simulated detector failure")
    return orig_det(rgb, *a, **kw)

sgm.detect_colorchecker_6grey_rgb = spy_det
try:
    order_sum = sgm.run_sync(data_dir=order_dir, source_dir=src_dir, workers=1, store=SpyStore())
finally:
    sgm.detect_colorchecker_6grey_rgb = orig_det

# Verify --time-budget-sec stops cleanly after photo 1 and flushes its LUT (deterministic clock)
budget_dir = work / "budget_data"
budget_dir.mkdir(parents=True, exist_ok=True)
(budget_dir / "collection.json").write_text(json.dumps([
    {"CAM_ID": "SPEC001", "all_photos": [{"Name": "SPEC001d.JPG", "URL_to_view": "https://drive.google.com/uc?id=drv_cool_01"}]},
    {"CAM_ID": "SPEC002", "all_photos": [{"Name": "SPEC002v.JPG", "URL_to_view": "https://drive.google.com/uc?id=drv_clip_02"}]},
]))
fake_now = [100.0]
orig_mono = sgm.time.monotonic
orig_fetch = sgm.fetch_photo_rgb
def spy_fetch(*a, **kw):
    rgb = orig_fetch(*a, **kw)
    fake_now[0] += 600.0  # Simulate 10 min elapsed during photo 1
    return rgb
sgm.time.monotonic = lambda: fake_now[0]
sgm.fetch_photo_rgb = spy_fetch
try:
    budget_sum = sgm.run_sync(
        data_dir=budget_dir, output_dir=work / "budget_out", source_dir=src_dir,
        workers=1, time_budget_sec=540.0,
    )
finally:
    sgm.time.monotonic = orig_mono
    sgm.fetch_photo_rgb = orig_fetch
budget_luts = json.loads((budget_dir / "color_luts.json").read_text()) if (budget_dir / "color_luts.json").is_file() else None

# Verify lost-acknowledgment PUT on BOTH v1/roi AND thumbnail-only repair STILL has LUT persisted on disk,
# and missing insectary.json preserves existing metadata + model tags untouched!
lost_ack_dir = work / "lost_ack_data"
lost_ack_dir.mkdir(parents=True, exist_ok=True)
(lost_ack_dir / "collection.json").write_text(json.dumps([
    {"CAM_ID": "SPEC001", "all_photos": [{"Name": "SPEC001d.JPG", "URL_to_view": "https://drive.google.com/uc?id=drv_cool_01"}]},
    {"CAM_ID": "SPEC002", "all_photos": [{"Name": "SPEC002v.JPG", "URL_to_view": "https://drive.google.com/uc?id=drv_clip_02"}]},
]))
(lost_ack_dir / "photo_lifestage.json").write_text(json.dumps({
    "schema": "wings-gallery-photo-lifestage/1",
    "tags": {
        "drv_meta_keep": ["l", 1.0, "metadata"],
        "drv_model_keep": ["p", 0.98, "model"],
    },
}))
# Pre-populate v1/roi/drv_clip_02.webp so SPEC002v is a thumbnail-only repair!
stored_keys = {"v1/roi/drv_clip_02.webp"}
class LostAckStore:
    def list_webp_ids(self, prefix):
        return {k[len(prefix):-5] for k in stored_keys if k.startswith(prefix) and k.endswith(".webp")}
    def ensure_health_probe(self): return True
    def put_webp(self, key, data, *, cache_control=""):
        stored_keys.add(key)
        if key == "v1/roi/drv_cool_01.webp" or key == "v1/thumb/drv_clip_02.webp":
            raise TimeoutError("simulated lost ack after server stored object")

lost_ack_sum = sgm.run_sync(data_dir=lost_ack_dir, source_dir=src_dir, workers=1, store=LostAckStore())
lost_ack_luts = json.loads((lost_ack_dir / "color_luts.json").read_text()) if (lost_ack_dir / "color_luts.json").is_file() else {}
lost_ack_ls = json.loads((lost_ack_dir / "photo_lifestage.json").read_text())

print(json.dumps({
    "enc_calls": enc_calls,
    "dual_bytes": len(dual_bytes),
    "std_bytes": len(std_bytes),
    "dual_fmt": dual_fmt,
    "dual_size": dual_size,
    "thumb_fmt": thumb_fmt,
    "thumb_size": thumb_size,
    "exif_size": exif_size,
    "entry_cool": sgm.pack_color_lut_entry(det_cool),
    "entry_clip": sgm.pack_color_lut_entry(det_clip),
    "events": events,
    "order_sum": order_sum,
    "budget_sum": budget_sum,
    "budget_luts_keys": sorted(budget_luts["p"].keys()) if budget_luts else [],
    "lost_ack_failed": lost_ack_sum["failed"],
    "lost_ack_lut_keys": sorted(lost_ack_luts.get("p", {}).keys()),
    "lost_ack_ls_tags": lost_ack_ls.get("tags", {}),
}))
`.trim()).trim().split(/\r?\n/).pop())

    assert.deepEqual(report.enc_calls, [{ quality: 70, method: 6 }, { quality: 92, method: 6 }])
    assert.equal(report.dual_fmt, 'WEBP')
    assert.deepEqual(report.dual_size, [2000, 1333])
    assert.equal(report.thumb_fmt, 'WEBP')
    assert.deepEqual(report.thumb_size, [400, 267])
    assert.deepEqual(report.exif_size, [2000, 1333])
    assert.ok(report.dual_bytes < report.std_bytes)

    // LUT detection ran BEFORE put_webp (thumb uploaded -> LUT persisted -> roi uploaded), and simulated failure prevented uploading photo 2
    assert.deepEqual(report.events, [
      ['detect', 1],
      ['put', 'v1/thumb/drv_clip_02.webp'],
      ['put', 'v1/roi/drv_clip_02.webp'],
      ['detect', 2]
    ])
    assert.equal(report.order_sum.uploaded_roi, 1)
    assert.equal(report.order_sum.failed, 1)

    // Lost-acknowledgment PUT on both v1/roi and thumbnail-only repair still persists LUTs on disk; missing insectary.json preserves metadata & model tags
    assert.equal(report.lost_ack_failed, 2)
    assert.deepEqual(report.lost_ack_lut_keys, ['SPEC001d', 'SPEC002v'])
    assert.deepEqual(report.lost_ack_ls_tags, {
      drv_meta_keep: ['l', 1.0, 'metadata'],
      drv_model_keep: ['p', 0.98, 'model']
    })

    // Time budget stopped cleanly after photo 1 (drv_clip_02) and flushed its LUT
    assert.equal(report.budget_sum.stopped_by_time_budget, true)
    assert.equal(report.budget_sum.attempted, 1)
    assert.deepEqual(report.budget_luts_keys, ['SPEC002v'])

    // Exact 18-byte ColorChecker JS decoder round-trip
    const coolLuts = decodeWireEntryToLuts(report.entry_cool)
    assert.ok(coolLuts && Math.abs(coolLuts.r[108] - CC_REF_SRGB_DESC[3]) < 0.01)
    assert.ok(Math.abs(coolLuts.r[108] - coolLuts.b[124]) < 0.01)
    assert.equal(decodeWireEntryToSvgTables(report.entry_cool).r.split(' ').length, 256)

    assert.ok(Array.isArray(report.entry_clip) && (report.entry_clip[1] & FLAG_CLIPPED_252) !== 0)
    const clipLuts = decodeWireEntryToLuts(report.entry_clip)
    assert.equal(clipLuts.r[255], CC_REF_SRGB_DESC[0])
    assert.equal(clipLuts.g[255], CC_REF_SRGB_DESC[0])
    assert.equal(clipLuts.b[255], CC_REF_SRGB_DESC[0])

    // End-to-end CLI incremental batching + skipping
    makeFixtureDataDir(dataDir, {
      photos: [
        { specimen: 'SPEC001', name: 'SPEC001d.JPG', driveId: 'drv_cool_01' },
        { specimen: 'SPEC002', name: 'SPEC002v.JPG', driveId: 'drv_clip_02' },
        { specimen: 'SPEC003', name: 'SPEC003d.JPG', driveId: 'drv_exif_03' },
        { specimen: 'SPEC004', name: 'SPEC004d_todelete.JPG', driveId: 'drv_skip_del' }
      ],
      outlines: {
        SPEC001d: { file: 'drv_cool_01', w: [['fw', 'l', 'm220 320l280 0 0 360 -280 0z']] },
        SPEC002v: { file: 'drv_stale_old', w: [['fw', 'l', 'M10 10 20 10 20 20 10 20Z']] }
      }
    })

    const cliEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
    const run1 = spawnSync(
      IMAGING_PY,
      [SCRIPT_PATH, '--data-dir', dataDir, '--output-dir', outDir, '--source-dir', srcDir, '--max-photos', '2', '--workers', '2', '--json-summary'],
      { encoding: 'utf8', env: cliEnv }
    )
    assert.equal(run1.status, 0, run1.stderr)
    const sum1 = JSON.parse(run1.stdout.trim().split(/\r?\n/).pop())
    assert.equal(sum1.gallery_photos, 3)
    assert.equal(sum1.attempted, 2)
    assert.equal(sum1.lut_detected, 2)
    assert.equal(existsSync(join(outDir, 'v1/health.webp')), true)

    const run2 = spawnSync(
      IMAGING_PY,
      [SCRIPT_PATH, '--data-dir', dataDir, '--output-dir', outDir, '--source-dir', srcDir, '--max-photos', '10', '--workers', '2', '--json-summary'],
      { encoding: 'utf8', env: cliEnv }
    )
    assert.equal(run2.status, 0, run2.stderr)
    const sum2 = JSON.parse(run2.stdout.trim().split(/\r?\n/).pop())
    assert.equal(sum2.already_synced, 2)
    assert.equal(sum2.attempted, 1)

    rmSync(srcDir, { recursive: true, force: true })
    const run3 = spawnSync(
      IMAGING_PY,
      [SCRIPT_PATH, '--data-dir', dataDir, '--output-dir', outDir, '--source-dir', srcDir, '--json-summary'],
      { encoding: 'utf8', env: cliEnv }
    )
    assert.equal(run3.status, 0, run3.stderr)
    const sum3 = JSON.parse(run3.stdout.trim().split(/\r?\n/).pop())
    assert.equal(sum3.already_synced, 3)
    assert.equal(sum3.pending_total, 0)
    assert.equal(sum3.attempted, 0)

    const lutsDoc = JSON.parse(readFileSync(join(dataDir, 'color_luts.json'), 'utf8'))
    assert.deepEqual(lutsDoc.ref_srgb, [...CC_REF_SRGB_DESC])
    assert.deepEqual(Object.keys(lutsDoc.p).sort(), ['SPEC001d', 'SPEC002v', 'SPEC003d'])
    for (const key of Object.keys(lutsDoc.p)) {
      assert.ok(decodeWireEntryToLuts(lutsDoc.p[key]))
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
