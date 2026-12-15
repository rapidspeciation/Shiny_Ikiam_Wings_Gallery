import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    'python3',
    'python',
    join(REPO_ROOT, '.venv', 'bin', 'python'),
    resolve(REPO_ROOT, '..', 'WingsClassificator', '.venv', 'bin', 'python')
  ].filter(Boolean)

  const checkCode = requiredModules.length
    ? `import ${requiredModules.join(', ')}`
    : 'import sys; assert sys.version_info >= (3, 11)'

  for (const bin of candidates) {
    const res = spawnSync(bin, ['-c', checkCode], { encoding: 'utf8' })
    if (res.status === 0) return bin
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

function makeFixtureDataDir(dir, { photos = [], insectaryRows = [], outlines = {}, existingLifestage = null, appLifestage = null } = {}) {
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
  if (existingLifestage) {
    writeFileSync(join(dir, 'photo_lifestage.json'), JSON.stringify(existingLifestage, null, 2))
  }
  if (appLifestage) {
    writeFileSync(join(dir, 'photo_lifestage_app.json'), JSON.stringify(appLifestage, null, 2))
  }
}

test('update_data.yml and scripts/requirements.txt wire the incremental Sanger-independent media sync cleanly', () => {
  const yml = readFileSync(join(REPO_ROOT, '.github/workflows/update_data.yml'), 'utf8')
  const reqs = readFileSync(join(REPO_ROOT, 'scripts/requirements.txt'), 'utf8')

  assert.match(yml, /timeout-minutes:\s*25/)
  assert.match(yml, /pip install -r scripts\/requirements\.txt/)
  assert.match(yml, /Sync new gallery media, color LUTs, and life-stage tags/)
  assert.match(yml, /python scripts\/sync_gallery_media\.py --max-photos 200 --workers 4/)
  assert.match(yml, /R2_ACCESS_KEY_ID:\s*\$\{\{\s*secrets\.R2_ACCESS_KEY_ID\s*\}\}/)
  assert.match(yml, /R2_SECRET_ACCESS_KEY:\s*\$\{\{\s*secrets\.R2_SECRET_ACCESS_KEY\s*\}\}/)
  assert.match(yml, /R2_ENDPOINT:\s*\$\{\{\s*secrets\.R2_ENDPOINT\s*\}\}/)
  assert.match(yml, /R2_BUCKET:\s*\$\{\{\s*vars\.R2_BUCKET \|\| 'wings-gallery-media'\s*\}\}/)
  assert.match(yml, /git add public\/data\/\*\.json/)

  const fetchIdx = yml.indexOf('Download the Database Manager')
  const syncIdx = yml.indexOf('Sync new gallery media, color LUTs, and life-stage tags')
  const commitIdx = yml.indexOf('Commit and Push Changes')
  assert.ok(fetchIdx > 0 && syncIdx > fetchIdx && commitIdx > syncIdx, 'sync step must sit between readings fetch and git commit')

  const syncBlock = yml.slice(syncIdx, commitIdx)
  assert.match(syncBlock, /continue-on-error:\s*true/)
  assert.match(syncBlock, /timeout-minutes:\s*\d+/)

  for (const pkg of ['pandas', 'requests', 'Pillow', 'opencv-python-headless', 'numpy', 'boto3', 'pillow-heif']) {
    assert.match(reqs, new RegExp(`^${pkg}\\b`, 'm'), `requirements.txt missing ${pkg}`)
  }

  // Privacy guard: zero real CAM[0-9]{6} IDs in new workflow/script/test files
  for (const rel of [
    'scripts/sync_gallery_media.py',
    'scripts/requirements.txt',
    '.github/workflows/update_data.yml',
    'tests/sync-gallery-media.test.mjs'
  ]) {
    const content = readFileSync(join(REPO_ROOT, rel), 'utf8')
    assert.doesNotMatch(content, /\bCAM\d{6}\b/, `unexpected specimen ID in ${rel}`)
  }
})

test('missing R2 secrets exits 0 cleanly while still updating Insectary life-stage metadata and preserving model tags', { skip: !BASIC_PY && 'python3 >= 3.11 unavailable' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'wings-sync-nor2-'))
  try {
    const dataDir = join(work, 'data')
    mkdtempSync(join(work, 'tmp-')) // ensure work exists
    execFileSync(BASIC_PY, ['-c', `import pathlib; pathlib.Path(${JSON.stringify(dataDir)}).mkdir(parents=True, exist_ok=True)`])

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
            { Name: 'INS_L1_todelete.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_ins_del_1' }
          ]
        },
        {
          CAM_ID: 'INS_P1',
          LIFESTAGE: 'Pre-pupa',
          all_photos: [
            { Name: 'INS_P1_a.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_ins_pupa_1' }
          ]
        },
        {
          CAM_ID: 'INS_A1',
          LIFESTAGE: 'Adult',
          all_photos: [
            { Name: 'INS_A1d.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_ins_adult_1' }
          ]
        }
      ],
      existingLifestage: {
        schema: 'wings-gallery-photo-lifestage/1',
        model: 'lifestage-cs6t-20261014',
        head_sha256: 'deadbeef',
        lp_threshold: 0.8,
        codes: { l: 'larva', p: 'pupa' },
        summary: { scored_drive_ids: 10 },
        tags: {
          drv_existing_model_pupa: ['p', 0.985, 'model']
        }
      },
      appLifestage: {
        tags: {
          drv_app_larva_1: ['l', 0.93, 'model'],
          // Colliding ID must NOT clobber existing Sanger/model tag
          drv_existing_model_pupa: ['l', 0.52, 'app']
        }
      }
    })

    const cleanEnv = { ...process.env }
    delete cleanEnv.R2_ACCESS_KEY_ID
    delete cleanEnv.R2_SECRET_ACCESS_KEY
    delete cleanEnv.R2_ENDPOINT
    delete cleanEnv.R2_BUCKET

    const res = spawnSync(BASIC_PY, [SCRIPT_PATH, '--data-dir', dataDir, '--json-summary'], {
      encoding: 'utf8',
      env: cleanEnv,
      cwd: REPO_ROOT
    })
    assert.equal(res.status, 0, `expected exit 0 without R2 secrets; stderr=${res.stderr}`)

    const lines = res.stdout.trim().split(/\r?\n/)
    const summary = JSON.parse(lines[lines.length - 1])
    assert.equal(summary.backend, 'none')
    assert.equal(summary.gallery_photos, 4) // drv_adult_01, drv_ins_larva_1, drv_ins_pupa_1, drv_ins_adult_1 (2 _todelete excluded)
    assert.equal(summary.lifestage_written, true)
    assert.equal(summary.lifestage_tags, 4)

    const lsDoc = JSON.parse(readFileSync(join(dataDir, 'photo_lifestage.json'), 'utf8'))
    assert.equal(lsDoc.schema, 'wings-gallery-photo-lifestage/1')
    assert.equal(lsDoc.head_sha256, 'deadbeef')
    assert.equal(lsDoc.summary.scored_drive_ids, 10)
    // Existing model tag preserved untouched
    assert.deepEqual(lsDoc.tags.drv_existing_model_pupa, ['p', 0.985, 'model'])
    // App reading merged for new ID
    assert.deepEqual(lsDoc.tags.drv_app_larva_1, ['l', 0.93, 'model'])
    // Explicit Insectary metadata overrides applied
    assert.deepEqual(lsDoc.tags.drv_ins_larva_1, ['l', 1.0, 'metadata'])
    assert.deepEqual(lsDoc.tags.drv_ins_pupa_1, ['p', 1.0, 'metadata'])
    // Adult and _todelete photos excluded from sparse tags
    assert.equal(lsDoc.tags.drv_ins_adult_1, undefined)
    assert.equal(lsDoc.tags.drv_ins_del_1, undefined)

    // Cross-check compatibility with frontend lifeStage.js helpers
    const larvaPhoto = { Name: 'INS_L1_a.JPG', URL_to_view: 'https://drive.google.com/uc?id=drv_ins_larva_1' }
    assert.equal(resolvePhotoStage(larvaPhoto, {}, lsDoc.tags), 'larva')
    assert.equal(matchesStage({ all_photos: [larvaPhoto] }, 'Larvae', lsDoc.tags, { onlyPhotos: true }), true)
    assert.equal(matchesStage({ all_photos: [larvaPhoto] }, 'Adults', lsDoc.tags, { onlyPhotos: true }), false)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})

test('Dual-Q WebP, EXIF-upright mask alignment, ColorChecker 18-byte LUT JS round-trip, and incremental skipping', { skip: !IMAGING_PY && 'Python with PIL+cv2+numpy unavailable' }, () => {
  const work = mkdtempSync(join(tmpdir(), 'wings-sync-e2e-'))
  try {
    const dataDir = join(work, 'data')
    const srcDir = join(work, 'src')
    const outDir = join(work, 'out')

    // 1. Generate synthetic test images (including ColorChecker cards + EXIF-rotated image) and test pure helpers
    const helperReport = JSON.parse(runPy(IMAGING_PY, `
import io, json, sys
from pathlib import Path
import numpy as np
from PIL import Image

sys.path.insert(0, ${JSON.stringify(join(REPO_ROOT, 'scripts'))})
import sync_gallery_media as sgm

work = Path(${JSON.stringify(work)})
data_dir = work / "data"
src_dir = work / "src"
data_dir.mkdir(parents=True, exist_ok=True)
src_dir.mkdir(parents=True, exist_ok=True)

def make_cc_image(W=2400, H=1600, neutral_rgbs=None, seed=42):
    rng = np.random.default_rng(seed)
    # Textured background (fine noise so Dual-Q saves bytes vs standard q=92)
    img = rng.integers(110, 145, size=(H, W, 3), dtype=np.uint8)
    # Sharp synthetic butterfly wing pattern in center-left
    yy, xx = np.ogrid[:H, :W]
    wing = (((xx - W * 0.36) / (W * 0.14)) ** 2 + ((yy - H * 0.50) / (H * 0.18)) ** 2) <= 1.0
    stripe = ((xx // 6) % 2 == 0)
    img[wing & stripe] = (235, 130, 30)
    img[wing & (~stripe)] = (30, 22, 18)

    # Draw synthetic ColorChecker card on right side (x in [0.70W, 0.96W])
    card_x0, card_y0 = int(W * 0.72), int(H * 0.14)
    pitch = int(W * 0.048)
    patch = int(pitch * 0.78)
    img[card_y0 - 20 : card_y0 + 6 * pitch + 15, card_x0 - 20 : card_x0 + 4 * pitch + 15] = (18, 18, 18)

    # 3 columns of saturated color patches (sat > 80)
    palette = [
        (190, 50, 40), (220, 140, 30), (220, 210, 40), (50, 165, 65), (40, 145, 210), (140, 55, 180),
        (210, 70, 120), (45, 175, 165), (230, 105, 35), (85, 190, 60), (55, 85, 215), (185, 60, 155),
        (205, 45, 45), (235, 195, 35), (40, 155, 75), (35, 125, 220), (165, 45, 170), (225, 115, 50),
    ]
    for col in range(3):
        for row in range(6):
            x = card_x0 + col * pitch
            y = card_y0 + row * pitch
            img[y : y + patch, x : x + patch] = palette[col * 6 + row]

    # 4th column: 6 descending neutral ramp patches (N9.5 -> N2)
    if neutral_rgbs is None:
        # Deliberate cool WB cast
        neutral_rgbs = [
            (232, 238, 245),
            (188, 195, 203),
            (148, 155, 164),
            (108, 115, 124),
            (68, 74, 82),
            (32, 37, 44),
        ]
    for row, rgb in enumerate(neutral_rgbs):
        x = card_x0 + 3 * pitch
        y = card_y0 + row * pitch
        img[y : y + patch, x : x + patch] = rgb
    return img

# Image 1: cool WB ColorChecker + wing outline (2400x1600)
img_cool = make_cc_image(2400, 1600, seed=1)
Image.fromarray(img_cool).save(src_dir / "drv_cool_01.jpg", format="JPEG", quality=96)

# Image 2: clipped-white ColorChecker, NO wing outline (2600x1600)
img_clip = make_cc_image(
    2600, 1600,
    neutral_rgbs=[(255, 255, 255), (214, 212, 210), (170, 168, 166), (125, 123, 121), (82, 80, 78), (40, 39, 38)],
    seed=2,
)
Image.fromarray(img_clip).save(src_dir / "drv_clip_02.jpg", format="JPEG", quality=96)

# Image 3: plain specimen with EXIF Orientation=6 (stored 1600x2400, upright should be 2400x1600)
img_rot_upright = make_cc_image(2400, 1600, seed=3)
# Rotate 90 deg CCW so EXIF tag 6 (rotate 90 CW) restores upright 2400x1600
rot_im = Image.fromarray(img_rot_upright).rotate(90, expand=True)
exif = rot_im.getexif()
exif[274] = 6
rot_im.save(src_dir / "drv_exif_03.jpg", format="JPEG", quality=95, exif=exif)

# Direct unit checks on pure helpers
wing_entry = {"file": "drv_cool_01", "w": [["fw", "l", "M220 320 500 320 500 680 220 680Z"]]}
dual_bytes = sgm.build_dual_q_webp(img_cool, wing_entry, bg_q=70, wing_q=92, max_edge=2000)
std_bytes = sgm.build_dual_q_webp(img_cool, None, bg_q=70, wing_q=92, max_edge=2000)
thumb_bytes = sgm.make_thumb_webp(img_cool, max_edge=400, q=82)
exif_bytes = sgm.build_dual_q_webp(src_dir / "drv_exif_03.jpg", wing_entry, bg_q=70, wing_q=92, max_edge=2000)

with Image.open(io.BytesIO(dual_bytes)) as im:
    dual_fmt, dual_size = im.format, im.size
with Image.open(io.BytesIO(thumb_bytes)) as im:
    thumb_fmt, thumb_size = im.format, im.size
with Image.open(io.BytesIO(exif_bytes)) as im:
    exif_size = im.size

det_cool = sgm.detect_colorchecker_6grey_rgb(img_cool)
det_clip = sgm.detect_colorchecker_6grey_rgb(img_clip)
b64_cool = sgm.encode_patch6x3_b64(det_cool["rgbs"]) if det_cool["found"] else None
entry_cool = sgm.pack_color_lut_entry(det_cool)
entry_clip = sgm.pack_color_lut_entry(det_clip)

print(json.dumps({
    "dual_bytes": len(dual_bytes),
    "std_bytes": len(std_bytes),
    "dual_fmt": dual_fmt,
    "dual_size": list(dual_size),
    "thumb_fmt": thumb_fmt,
    "thumb_size": list(thumb_size),
    "exif_size": list(exif_size),
    "det_cool_found": det_cool["found"],
    "det_clip_found": det_clip["found"],
    "b64_cool_len": len(b64_cool) if b64_cool else 0,
    "entry_cool": entry_cool,
    "entry_clip": entry_clip,
}))
`))

    assert.equal(helperReport.dual_fmt, 'WEBP')
    assert.deepEqual(helperReport.dual_size, [2000, 1333])
    assert.equal(helperReport.thumb_fmt, 'WEBP')
    assert.deepEqual(helperReport.thumb_size, [400, 267])
    // EXIF Orientation=6 restored upright landscape 2000x1333 BEFORE mask rasterization
    assert.deepEqual(helperReport.exif_size, [2000, 1333])
    // Dual-Q saves significant bytes on textured background vs plain q=92
    assert.ok(helperReport.dual_bytes < helperReport.std_bytes, `expected dual (${helperReport.dual_bytes}) < std (${helperReport.std_bytes})`)

    // Exact 18-byte (24-char b64) ColorChecker round-trip into JS colorCalibration.js!
    assert.equal(helperReport.det_cool_found, true)
    assert.equal(helperReport.det_clip_found, true)
    assert.equal(helperReport.b64_cool_len, 24)
    assert.equal(typeof helperReport.entry_cool, 'string')
    assert.ok(Array.isArray(helperReport.entry_clip))
    assert.ok((helperReport.entry_clip[1] & FLAG_CLIPPED_252) !== 0)

    const coolLuts = decodeWireEntryToLuts(helperReport.entry_cool)
    assert.ok(coolLuts, 'JS decoder must accept Python-emitted unclipped LUT')
    assert.ok(Math.abs(coolLuts.r[108] - CC_REF_SRGB_DESC[3]) < 0.01)
    assert.ok(Math.abs(coolLuts.g[115] - CC_REF_SRGB_DESC[3]) < 0.01)
    assert.ok(Math.abs(coolLuts.b[124] - CC_REF_SRGB_DESC[3]) < 0.01)
    assert.ok(Math.abs(coolLuts.r[108] - coolLuts.b[124]) < 0.01, 'cool cast neutralized')
    const coolSvg = decodeWireEntryToSvgTables(helperReport.entry_cool)
    assert.equal(coolSvg.r.split(' ').length, 256)

    const clipLuts = decodeWireEntryToLuts(helperReport.entry_clip)
    assert.ok(clipLuts, 'JS decoder must accept Python-emitted clipped LUT')
    assert.equal(clipLuts.clipped, true)
    assert.equal(clipLuts.r[255], CC_REF_SRGB_DESC[0])
    assert.equal(clipLuts.g[255], CC_REF_SRGB_DESC[0])
    assert.equal(clipLuts.b[255], CC_REF_SRGB_DESC[0])

    // 2. End-to-end CLI incremental pipeline test with --output-dir + --source-dir + --max-photos
    makeFixtureDataDir(dataDir, {
      photos: [
        { specimen: 'SPEC001', name: 'SPEC001d.JPG', driveId: 'drv_cool_01' },
        { specimen: 'SPEC002', name: 'SPEC002v.JPG', driveId: 'drv_clip_02' },
        { specimen: 'SPEC003', name: 'SPEC003d.JPG', driveId: 'drv_exif_03' },
        { specimen: 'SPEC004', name: 'SPEC004d_todelete.JPG', driveId: 'drv_skip_del' }
      ],
      outlines: {
        SPEC001d: { file: 'drv_cool_01', w: [['fw', 'l', 'm220 320l280 0 0 360 -280 0z']] },
        // Deliberately mismatched Drive ID on SPEC002v -> must ignore stale outline and still encode clean WebP
        SPEC002v: { file: 'drv_stale_old', w: [['fw', 'l', 'M10 10 20 10 20 20 10 20Z']] }
      }
    })

    // Run 1 with --max-photos 2 -> processes 2 photos, leaves 1 pending
    const run1 = spawnSync(
      IMAGING_PY,
      [SCRIPT_PATH, '--data-dir', dataDir, '--output-dir', outDir, '--source-dir', srcDir, '--max-photos', '2', '--workers', '2', '--json-summary'],
      { encoding: 'utf8', cwd: REPO_ROOT }
    )
    assert.equal(run1.status, 0, run1.stderr)
    const sum1 = JSON.parse(run1.stdout.trim().split(/\r?\n/).pop())
    assert.equal(sum1.backend, 'local')
    assert.equal(sum1.gallery_photos, 3)
    assert.equal(sum1.pending_total, 3)
    assert.equal(sum1.attempted, 2)
    assert.equal(sum1.uploaded_roi, 2)
    assert.equal(sum1.uploaded_thumb, 2)
    assert.equal(sum1.lut_detected, 2)
    assert.equal(sum1.failed, 0)
    assert.equal(sum1.health_probe_created, true)
    assert.equal(existsSync(join(outDir, 'v1/health.webp')), true)

    // Run 2 -> processes ONLY the 1 remaining photo
    const run2 = spawnSync(
      IMAGING_PY,
      [SCRIPT_PATH, '--data-dir', dataDir, '--output-dir', outDir, '--source-dir', srcDir, '--max-photos', '10', '--workers', '2', '--json-summary'],
      { encoding: 'utf8', cwd: REPO_ROOT }
    )
    assert.equal(run2.status, 0, run2.stderr)
    const sum2 = JSON.parse(run2.stdout.trim().split(/\r?\n/).pop())
    assert.equal(sum2.already_synced, 2)
    assert.equal(sum2.pending_total, 1)
    assert.equal(sum2.attempted, 1)
    assert.equal(sum2.uploaded_roi, 1)
    assert.equal(sum2.uploaded_thumb, 1)
    assert.equal(sum2.health_probe_created, false)

    // Run 3 after deleting source images -> 100% incremental skip, zero fetches/errors!
    rmSync(srcDir, { recursive: true, force: true })
    const run3 = spawnSync(
      IMAGING_PY,
      [SCRIPT_PATH, '--data-dir', dataDir, '--output-dir', outDir, '--source-dir', srcDir, '--json-summary'],
      { encoding: 'utf8', cwd: REPO_ROOT }
    )
    assert.equal(run3.status, 0, run3.stderr)
    const sum3 = JSON.parse(run3.stdout.trim().split(/\r?\n/).pop())
    assert.equal(sum3.already_synced, 3)
    assert.equal(sum3.pending_total, 0)
    assert.equal(sum3.attempted, 0)
    assert.equal(sum3.failed, 0)

    // Verify emitted color_luts.json matches canonical frontend envelope and all 3 entries decode in JS
    const lutsDoc = JSON.parse(readFileSync(join(dataDir, 'color_luts.json'), 'utf8'))
    assert.equal(lutsDoc.v, 1)
    assert.equal(lutsDoc.enc, 'patch6x3_u8_b64')
    assert.deepEqual(Object.keys(lutsDoc.p).sort(), ['SPEC001d', 'SPEC002v', 'SPEC003d'])
    for (const key of Object.keys(lutsDoc.p)) {
      assert.ok(decodeWireEntryToLuts(lutsDoc.p[key]), `color_luts.json[${key}] failed JS decode`)
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
