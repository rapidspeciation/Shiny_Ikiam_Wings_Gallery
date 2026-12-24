// scripts/sync_envelope_boxes.py: envelope boxes for photos added since the archive was read.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { envelopeFor, parseEnvelopeEntry } from '../src/composables/useEnvelopeCrop.js'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const python = (check) => [process.env.PYTHON, 'python3', 'python'].filter(Boolean)
  .find(bin => spawnSync(bin, ['-c', check]).status === 0)
const BASIC = python('import sys; assert sys.version_info >= (3, 11)')
const IMAGING = python('import numpy, cv2, PIL')
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
const run = (bin, code, ...args) => execFileSync(bin, ['-', ...args], {
  input: `import json, sys\nfrom pathlib import Path\nsys.path.insert(0, 'scripts')\nimport sync_envelope_boxes as env\n${code}`, encoding: 'utf8', env, cwd: ROOT
})
const id = (n) => `drive-file-id-number-${n}`
const photo = (Name, n) => ({ Name, URL_to_view: `https://drive.google.com/uc?id=${id(n)}` })

function dataDir(rows, boxes) {
  const dir = mkdtempSync(join(tmpdir(), 'envelopes-'))
  const put = (name, value) => writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value))
  put('collection.json', rows)
  put('insectary.json', []); put('crispr.json', []); put('photo_lookup.json', [])
  if (boxes !== undefined) put('envelope_boxes.json', boxes)
  return { dir, put, read: (name) => JSON.parse(readFileSync(join(dir, name), 'utf8')), text: (name) => readFileSync(join(dir, name), 'utf8') }
}
// a stand-in for the model and the downloads: file 3 has no envelope, file 4 cannot be downloaded
const LOOK = `
looked = []
class Detector:
    def find(self, image):
        return None if image.endswith('-3') else {"box": [160, 120, 480, 600], "size": [1600, 1200], "score": 0.9}
def fetch(drive_id, *, is_heic=False):
    looked.append(drive_id[-1])
    if drive_id.endswith('-4'): raise RuntimeError('no such file')
    return drive_id
summary = env.run(data_dir=Path(sys.argv[1]), detector=Detector(), fetch=fetch, workers=1)
print(json.dumps({**summary, "looked": looked}))
`

test('new photos get a box, empty ones are remembered, failed ones are tried again', { skip: !BASIC }, () => {
  const old = ['A1d', [id(1), 0.1, 0.2, 0.3, 0.6, 0, 180]]
  const d = dataDir([{ all_photos: [photo('A1d.JPG', 1), photo('A2v.JPG', 2), photo('A3d.JPG', 3), photo('A4d.JPG', 4), photo('B5d (2).JPG', 5)] }],
    { version: 1, sizes: [[1600, 1067]], photos: { [old[0]]: old[1] } })
  try {
    const first = JSON.parse(run(BASIC, LOOK, d.dir))
    assert.deepEqual(first.looked, ['5', '4', '3', '2'])   // newest names first; the one with a box is left alone
    assert.deepEqual([first.pending, first.added, first.without_envelope, first.failed], [4, 2, 1, 1])
    const doc = d.read('envelope_boxes.json')
    assert.deepEqual(doc.photos.A1d, old[1])
    assert.deepEqual(doc.photos.A2v, [id(2), 0.1, 0.1, 0.3, 0.5, 1])
    // read by the page exactly as the older rows
    assert.deepEqual(envelopeFor(doc, 'B5d (2).JPG', id(5)), { file: id(5), box: [0.1, 0.1, 0.3, 0.5], size: [1600, 1200], turn: 0 })
    assert.deepEqual(d.read('envelope_checked.json').none, [id(3)])

    const before = d.text('envelope_boxes.json')
    const second = JSON.parse(run(BASIC, LOOK, d.dir))
    assert.deepEqual([second.looked, second.failed], [['4'], 1])
    assert.equal(d.text('envelope_boxes.json'), before)

    // another detector looks at the empty photos again
    d.put('envelope_checked.json', { ...d.read('envelope_checked.json'), detector: 'older' })
    assert.deepEqual(JSON.parse(run(BASIC, LOOK, d.dir)).looked, ['4', '3'])
  } finally { rmSync(d.dir, { recursive: true, force: true }) }
})

test('a replaced photo is read again; two files under one name do not take turns', { skip: !BASIC }, () => {
  const boxes = { version: 1, sizes: [[1600, 1200]], photos: { A1d: [id(9), 0.1, 0.2, 0.3, 0.6, 0], A2d: [id(2), 0.1, 0.2, 0.3, 0.6, 0] } }
  const d = dataDir([{ all_photos: [photo('A1d.JPG', 1), photo('A2d.JPG', 2)] }, { all_photos: [photo('A2d.JPG', 6)] }], boxes)
  try {
    assert.deepEqual(JSON.parse(run(BASIC, LOOK, d.dir)).looked, ['1'])
    const doc = d.read('envelope_boxes.json')
    assert.deepEqual([doc.photos.A1d[0], doc.photos.A2d[0]], [id(1), id(2)])
  } finally { rmSync(d.dir, { recursive: true, force: true }) }
})

test('any problem keeps the current file', { skip: !BASIC }, () => {
  const rows = [{ all_photos: [photo('A1d.JPG', 1)] }]
  const main = `code = env.main(['--data-dir', sys.argv[1], *sys.argv[2:]])\nprint(code)`
  for (const broken of ['{"version":1,', '[]', '{"version":1,"photos":[]}', '{"version":1}']) {
    const d = dataDir(rows, broken)
    try {
      assert.equal(run(BASIC, main, d.dir).trim(), '1')
      assert.equal(d.text('envelope_boxes.json'), broken)
    } finally { rmSync(d.dir, { recursive: true, force: true }) }
  }
  const good = JSON.stringify({ version: 1, sizes: [], photos: {} })
  const d = dataDir(rows, good)
  try {
    d.put('other.onnx', 'not the detector')
    assert.equal(run(BASIC, main, d.dir, '--model', join(d.dir, 'other.onnx')).trim(), '1')
    assert.equal(d.text('envelope_boxes.json'), good)
    assert.match(run(BASIC, main, d.dir, '--dry-run'), /"pending": 1[^]*\n0/)
  } finally { rmSync(d.dir, { recursive: true, force: true }) }
})

test('the box is found on the photo and on its mirror image', { skip: !IMAGING }, () => {
  const out = JSON.parse(run(IMAGING, `
import numpy as np
from types import SimpleNamespace as NS
def output(*rows):
    out = np.zeros((1, 37, 8), dtype=np.float32)
    for i, r in enumerate(rows): out[0, :5, i] = r
    return out
photo = np.zeros((800, 1600, 3), dtype=np.uint8); photo[:, :800] = 255
def look(answers):
    d = env.EnvelopeDetector.__new__(env.EnvelopeDetector)
    d.input, seen = NS(name='images', shape=[1, 3, 512, 512]), []
    d.session = NS(run=lambda _, feed: (seen.append(round(float(feed['images'][0, 0, 256, 10]), 2)), [answers[len(seen) - 1]])[1])
    return [d.find(photo), seen]
data, scale, px, py = env.letterbox(photo, 512)
# 512 / 1600 = 0.32: a 300 x 300 px box centred at (400, 400) is 96 wide at (128, 256)
hit, small, faint = (128, 256, 96, 96, 0.8), (300, 256, 20, 20, 0.9), (128, 256, 96, 96, 0.2)
print(json.dumps({
  "letterbox": [list(data.shape), scale, px, py, round(float(data[0, 0, 0, 0]), 3)],
  "largest": look([output(small, hit, hit)]), "mirror": look([output(faint), output(hit)]), "none": look([output(), output(faint)]),
  "edges": env.crop_bounds((5, 5, 105, 65), 1600, 800)}))`))
  assert.deepEqual(out.letterbox, [[1, 3, 512, 512], 0.32, 0, 128, 0.447])
  assert.deepEqual(out.largest[0].box, [226, 226, 574, 574])          // 8 % margin around 250..550
  assert.deepEqual(out.largest[1], [1])                               // one look, the photo as it is
  assert.deepEqual(out.mirror[0].box, [1026, 226, 1374, 574])
  assert.deepEqual(out.mirror[1], [1, 0])                             // then its mirror image
  assert.equal(out.none[0], null)
  assert.deepEqual(out.edges, [0, 0, 117, 77])                        // at least 12 px, inside the photo
})

test('an export from the Database Manager keeps the boxes found here', { skip: !BASIC }, () => {
  const kept = JSON.parse(execFileSync(BASIC, ['-'], { encoding: 'utf8', env, cwd: ROOT, input: `
import importlib.util, json
spec = importlib.util.spec_from_file_location('export', 'scripts/export-envelope-boxes.py')
export = importlib.util.module_from_spec(spec); spec.loader.exec_module(export)
doc = {"version": 1, "sizes": [[1600, 1067]], "photos": {"A1d": ["f1", .1, .1, .2, .2, 0]}}
current = {"sizes": [[9, 9], [1600, 1200]], "photos": {"A1d": ["f1", .5, .5, .6, .6, 0], "A2d": ["f2", .1, .2, .3, .4, 1], "A3d": ["gone", .1, .2, .3, .4, 1]}}
n = export.keep_found(doc, current, {"A1D": {"f1"}, "A2D": {"f2"}, "A3D": {"f3"}})
print(json.dumps([n, doc]))` }))
  assert.deepEqual(kept, [1, { version: 1, sizes: [[1600, 1067], [1600, 1200]], photos: { A1d: ['f1', 0.1, 0.1, 0.2, 0.2, 0], A2d: ['f2', 0.1, 0.2, 0.3, 0.4, 1] } }])
})

test('the weekly update runs it before the commit, and never stops for it', () => {
  const yml = readFileSync(join(ROOT, '.github/workflows/update_data.yml'), 'utf8')
  const step = yml.indexOf('- name: Find the envelope in new photos'), next = yml.indexOf('- name: Sync new gallery media')
  assert.ok(yml.indexOf('run: node scripts/fetch-app-readings.mjs') < step && step < next && next < yml.indexOf('- name: Commit and Push Changes'))
  const block = yml.slice(step, next)
  assert.match(block, /continue-on-error: true/)
  assert.match(block, /timeout-minutes: 7/)
  assert.match(block, /pip install -r scripts\/requirements\.txt onnxruntime/)
  assert.match(block, /timeout -k 15 330 python scripts\/sync_envelope_boxes\.py --max-photos 400 --workers 4 --time-budget-sec 240/)
  // the step limits add up to less than the job's
  assert.ok(10 + 7 + 12 < Number(yml.match(/timeout-minutes: (\d+)\n {4}permissions/)[1]) - 5)
  const script = readFileSync(join(ROOT, 'scripts/sync_envelope_boxes.py'), 'utf8')
  assert.match(script, /raw\.githubusercontent\.com\/Fr4nzz\/rename_photos_AI\/"\s*"[0-9a-f]{40}\//)   // one commit, checked by hash
  assert.match(script, /MODEL_SHA256 = "[0-9a-f]{64}"/)
})

test('every published box can be read by the page', () => {
  const doc = JSON.parse(readFileSync(join(ROOT, 'public/data/envelope_boxes.json'), 'utf8'))
  const bad = Object.entries(doc.photos).filter(([, row]) => !parseEnvelopeEntry(row, doc.sizes))
  assert.deepEqual(bad, [])
  assert.ok(Object.keys(doc.photos).length > 12000)
})
