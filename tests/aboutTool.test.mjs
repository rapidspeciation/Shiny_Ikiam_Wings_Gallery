import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const DATE = /<strong>(\d{1,2} (?:September|October|November|December) 2026):<\/strong>/g
const ABOUT_FILE = 'src/components/AIIdAboutCard.vue'

test('About shows current held-out results and dated history separately', () => {
  const aiTab = readFileSync('src/components/AIIdTab.vue', 'utf8')
  assert.match(aiTab, /<AIIdAboutCard\s*\/>/)
  const about = readFileSync(ABOUT_FILE, 'utf8')
  const current = about.split('<strong>Changelog</strong>')[0].split('About this tool')[1]
  assert.doesNotMatch(current, /<strong>\d{1,2} (September|October|November|December) 2026:<\/strong>/)
  for (const copy of ['3,829', 'Collection accuracy', 'AI Identifier accuracy',
    '<tr><td>Named subspecies</td><td>502</td><td>84.46%</td><td></td></tr>',
    '<tr><td>Species</td><td>539</td><td>90.54%</td><td>97.03%</td></tr>',
    '<tr><td>Genus</td><td>539</td><td>96.47%</td><td></td></tr>',
    '<tr><td>Species with 5 or fewer specimens in training</td><td>123</td><td>73.17%</td><td></td></tr>',
    'overstates accuracy for the collection as a whole',
    '<tr><td>Species</td><td>4,566</td><td>87.32%</td><td>96.58%</td></tr>',
    '<tr><td>Genus</td><td>4,566</td><td>95.75%</td><td></td></tr>',
    '<tr><td>Species</td><td>9,750</td><td>85.43%</td><td>96.88%</td></tr>',
    '<tr><td>Family</td><td>10,582</td><td>98.43%</td><td></td></tr>',
    'recorded after 7 September 2026, which\n          were not used for training, Species Top-1 is 86.67% (Top-5: 96.22%)',
    '12 February and 7 September 2026, after BioCLIP 2.5-H was released',
    'should not be compared with each other', 'may be slightly optimistic',
    '<strong>Sex prediction</strong>', 'Sex prediction is not yet supported for uploaded photos.',
    'single-photo head:', 'butterfly segmentation model</a>', 'collection attention model:',
    'href="https://huggingface.co/spaces/fr4nzzch/butterfly-id/blob/main/assets/wing_seg_v5n.pt"',
    'href="https://github.com/rapidspeciation/Shiny_Ikiam_Wings_Gallery/releases/tag/collection-attention-20260926"'
  ]) assert.ok(current.includes(copy), copy)
  assert.doesNotMatch(current, /Review candidates \(CSV\)|Taxon reliability \(CSV\)/)
  assert.doesNotMatch(current, /558 training-image taxon labels|first.publication|paired 95% interval/)
  for (const copy of ['<strong>26 September 2026:</strong>', '<strong>10 September 2026:</strong>', '(+0.85 pp, Top-5: 97.91%)',
    '(+0.87 pp, Top-5: 97.33%)', 'five-fold Sanger evaluation of 3,355 specimens', '<strong>9 September 2026:</strong>',
    'from 67.50% to 73.37% (+5.87 pp)', 'from 85.59% to 92.05% (+6.46 pp)', 'from 92.04% to 95.22% (+3.18 pp)',
    'from 73.37% to 73.92% (+0.55 pp)', 'from 73.92% to 85.15% (+11.23 pp)', 'Agraulis vanillae is now Dione vanillae']) assert.ok(about.includes(copy), copy)
})

test('About changelog has one entry per date and describes the spatial location prior', () => {
  const about = readFileSync(ABOUT_FILE, 'utf8')
  const log = about.split('<strong>Changelog</strong>')[1]
  const dates = [...log.matchAll(DATE)].map((m) => m[1])
  assert.equal(new Set(dates).size, dates.length, 'one changelog entry per date')
  assert.equal(dates[0], '4 December 2026')
  assert.equal(dates[1], '27 October 2026')
  const sex = log.split('20 October 2026:</strong>')[1].split('14 October 2026:</strong>')[0].replace(/\s+/g, ' ')
  for (const copy of ['from 92.3% to 94.0%', 'Heliconiini 86.6% to 91.8%', '1,828 predictions are now confident enough not to be marked Uncertain (was 1,592)']) assert.ok(sex.includes(copy), copy)
  // reserved for model changes: no interface-only entries
  assert.doesNotMatch(log, /shared as links|Field photos now|tapping a collapsed|agreement filters|confidence sorting|zoom-to-wings/)
  const first = log.split('27 September 2026:</strong>')[1].split('26 September 2026:</strong>')[0].replace(/\s+/g, ' ')
  for (const copy of ['dated before 12 February 2026', '85.08% with no location', '87.87% with the country',
    '88.71% with coordinates', 'Costa, Sierra, Oriente, Galapagos', '3,694 field photos']) assert.ok(first.includes(copy), copy)
  assert.doesNotMatch(first, /—|licen[cs]e/i)
  const release = log.split('14 October 2026:</strong>')[1].split('29 September 2026:</strong>')[0].replace(/\s+/g, ' ')
  for (const copy of ['3,782 iNaturalist photos recorded after 7 September 2026', 'from 84.29% to 86.83% (Top-5: 96.19%)',
    'from 85.74% to 87.25% (Top-5: 96.58%)', 'from 85.15% to 85.52%', '89.12% with the country', '89.74% with coordinates',
    'fell from 71.14% to 68.51%', 'central part of the photo', 'egg, caterpillar or pupa', 'does not change the names offered']) assert.ok(release.includes(copy), copy)
  assert.doesNotMatch(release, /\u2014|licen[cs]e|state-of-the-art|best|always|guarantee/i)
  assert.ok((release.match(/<li>/g) || []).length >= 3, 'one entry holds the identifier changes (the collection item may join it)')
  const moths = log.split('29 September 2026:</strong>')[1].split('27 September 2026:</strong>')[0].replace(/\s+/g, ' ')
  for (const copy of ['about 8,000 moth species', 'recorded before 12 February 2026', '85.15% (Top-5: 96.86%)',
    'unchanged at 85.74%', '87.93% with the country', '88.66% with coordinates']) assert.ok(moths.includes(copy), copy)
  assert.doesNotMatch(moths, /—|licen[cs]e/i)
})

test('the Supported label is gone: About and the changelog explain only Uncertain', () => {
  const about = readFileSync(ABOUT_FILE, 'utf8').split('About this tool')[1]
  assert.doesNotMatch(about, /Supported/)
  assert.match(about.replace(/\s+/g, ' '), /A prediction is marked <strong>Uncertain<\/strong> when its confidence is below 85%/)
})

test('About text does not expose internal model names (links excluded)', () => {
  const about = readFileSync(ABOUT_FILE, 'utf8').split('About this tool')[1].replace(/href="[^"]*"/g, '')
  for (const internal of [/\bv6\b/i, /Wings-v\d/i, /wing_seg/i, /Candidate D/, /\bG1000\b|\bV1000\b|\bVF_DH_PARTS\b/]) assert.doesNotMatch(about, internal)
})

test('About names the three-backbone classifier, its calibration and guides, with the DINOv3 attribution', () => {
  const src = readFileSync(ABOUT_FILE, 'utf8')
  const about = src.split('About this tool')[1]
  const current = about.split('<strong>Changelog</strong>')[0].replace(/\s+/g, ' ')
  for (const copy of ['<strong>BioCLIP 2.5-H</strong>', '<strong>DINOv2-S</strong>', '<strong>Meta DINOv3-S</strong>',
    '8-bit (INT8)', 'smooth Beta calibration', 'relative shares across candidates', 'visual comparison guide',
    'look-alike Neotropical butterflies']) assert.ok(current.includes(copy), copy)
  assert.ok(current.includes('<strong>Built with DINOv3.</strong>'), 'verbatim attribution')
  assert.ok(current.includes(':href="`${BASE}DINOv3-LICENSE.txt`"'), 'local licence copy under the base path')
  assert.ok(current.includes('Meta DINOv3 License (local copy)'))
  assert.ok(current.includes('href="https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md"'))
  // the published copy is byte for byte the Meta DINOv3 License kept with the database's identifier
  const lic = readFileSync('public/DINOv3-LICENSE.txt')
  assert.match(lic.toString('utf8'), /^# DINOv3 License/)
  assert.equal(createHash('sha256').update(lic).digest('hex'), '25d122eb8f5b880fd23c736fb6ea8018ee45c12237e00b8a86d14c653904999e')
  const entry = about.split('<strong>4 December 2026:</strong>')[1].split('<strong>27 October 2026:</strong>')[0].replace(/\s+/g, ' ')
  for (const copy of ['three image backbones', 'BioCLIP 2.5-H, DINOv2-S and Meta DINOv3-S', 'calibrated confidence',
    'Visual comparison guides', 'The AI Identifier accuracy tables above still describe the previous classifier']) assert.ok(entry.includes(copy), copy)
  // the identifier tables say which classifier they measured; the calibration says what it was fitted on
  for (const copy of ['<strong>AI Identifier accuracy (previous BioCLIP 2.5-H classifier)</strong>',
    '<strong>AI Identifier accuracy on moths (previous BioCLIP 2.5-H classifier)</strong>',
    'fitted on held-out butterfly field photos']) assert.ok(current.includes(copy), copy)
  assert.doesNotMatch(entry, /\d+(\.\d+)?%/, 'no new benchmark numbers')
  const text = about.replace(/href="[^"]*"/g, '')
  assert.doesNotMatch(text, /\u2014/)
  for (const internal of [/Slot ?1/i, /Option A/, /V3-11|V3-26/i, /\bs1701\b/, /\bw1[cd]\b/, /Wings-v\d/i, /Candidate D/, /\bG1000\b|\bV1000\b/]) {
    assert.doesNotMatch(text, internal)
  }
})
