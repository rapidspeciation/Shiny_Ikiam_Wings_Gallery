import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { setTaxonNameMap, canonical, canonicalLeaves, aliasesOf } from '../src/utils/taxonNames.js'

const REAL = JSON.parse(readFileSync('public/data/taxon_name_map.json', 'utf8'))
const CHECKLIST = JSON.parse(readFileSync('public/data/region_checklist.json', 'utf8'))

const APPROVED_48_PAIRS = {
  'Callithomia alexirrhoe panamensis': 'Callithomia hydra panamensis',
  'Episcada clausina striposis': 'Episcada striposis',
  'Episcada sulphurea sulphurea': 'Episcada sulphurea',
  'Godyris dircenna dircenna': 'Godyris dircenna',
  'Godyris duillia duillia': 'Godyris duillia',
  'Godyris gonussa sosunga': 'Godyris zavaleta sosunga',
  'Greta a annette': 'Greta annette annette',
  'Greta andromica trifenestrata': 'Greta andromica trifenestra',
  'Greta diaphanus diaphanus': 'Greta diaphanus',
  'Heterosais edessa gedera': 'Heterosais nephele gedera',
  'Heterosais edessa nephele': 'Heterosais nephele nephele',
  'Hypomenitis alphesiboea alphesiboea': 'Hypomenitis alphesiboea',
  'Hypothyris mamercus pyrippe': 'Hypothyris euclea pyrippe',
  'Hypothyris ninonia mamercus': 'Hypothyris mamercus mamercus',
  'Hypothyris ninonia polymnides': 'Hypothyris mamercus polymnides',
  'Hypothyris noinonia caquetacola': 'Hypothyris ninonia caquetacola',
  'Hypothyris noinonia completa': 'Hypothyris ninonia completa',
  'Hypothyris noinonia completomaculata': 'Hypothyris ninonia completomaculata',
  'Hypothyris noinonia daeta': 'Hypothyris ninonia daeta',
  'Hypothyris noinonia fimbria': 'Hypothyris ninonia fimbria',
  'Hypothyris noinonia latipennis': 'Hypothyris ninonia latipennis',
  'Hypothyris noinonia mutilla': 'Hypothyris ninonia mutilla',
  'Hypothyris noinonia mysotis': 'Hypothyris ninonia mysotis',
  'Ithomia jacunda bolivari': 'Ithomia jucunda bolivari',
  'Ithomia lagusa hymettia': 'Ithomia hymettia hymettia',
  'Mechanitis isthmia veritabilis': 'Mechanitis polymnia veritabilis',
  'Mechanitis mazaeus deceptus': 'Mechanitis messenoides deceptus',
  'Mechanitis mazaeus holmgreni': 'Mechanitis messenoides deceptus',
  'Mechanitis mazaeus messenoides': 'Mechanitis messenoides messenoides',
  'Mechanitis messenoides holmgreni': 'Mechanitis messenoides deceptus',
  'Melinaea ethra cydon': 'Melinaea satevis cydon',
  'Melinaea ethra imitata': 'Melinaea lilis imitata',
  'Melinaea ethra lamasi': 'Melinaea satevis lamasi',
  'Melinaea ethra maelus': 'Melinaea satevis maelus',
  'Melinaea ethra messatis': 'Melinaea lilis messatis',
  'Melinaea ethra scylax': 'Melinaea scylax',
  'Melinaea lilis scylax': 'Melinaea scylax',
  'Melinaea marsaeus messenina': 'Melinaea mothone messenina',
  'Melinaea marsaeus mothone': 'Melinaea mothone mothone',
  'Melinaea menophilus messenina': 'Melinaea mothone messenina',
  'Melinaea menophilus mothone': 'Melinaea mothone mothone',
  'Methona curvifascia curvifascia': 'Methona curvifascia',
  'Napeogenes cyrianassa benigna': 'Napeogenes benigna benigna',
  'Napeogenes peridia hemimelanea': 'Napeogenes peridia hemimelaena',
  'Napeogenes stella duessa': 'Napeogenes duessa duessa',
  'Pteronymia carlia carlia': 'Pteronymia carlia',
  'Scada reckia labynntha': 'Scada reckia labyrintha',
  'Scada zemira zemira': 'Scada zemira',
}

test('taxon_name_map.json carries all 48 approved Option 1A leaf pairs and keeps quisqueya separate', () => {
  setTaxonNameMap(REAL)
  assert.equal(Object.keys(APPROVED_48_PAIRS).length, 48)
  assert.equal(Object.keys(REAL.leaves).length, 400)
  for (const [oldLeaf, newLeaf] of Object.entries(APPROVED_48_PAIRS)) {
    assert.equal(REAL.leaves[oldLeaf], newLeaf, `missing pair ${oldLeaf} -> ${newLeaf}`)
    assert.equal(canonical(oldLeaf), newLeaf)
    assert.equal(canonical(newLeaf), newLeaf)
    assert.ok(aliasesOf(newLeaf).includes(oldLeaf), `alias missing for ${newLeaf} <- ${oldLeaf}`)
  }
  // Greta diaphanus quisqueya stays its own leaf (48-pair labels_q decision, 18 Nov 2026)
  assert.equal(REAL.leaves['Greta diaphanus quisqueya'], undefined)
  assert.equal(canonical('Greta diaphanus quisqueya'), 'Greta diaphanus quisqueya')
  // Mechanitis polymnia proceriformis and eurydice remain unmerged
  assert.equal(canonical('Mechanitis polymnia proceriformis'), 'Mechanitis polymnia proceriformis')
  assert.equal(canonical('Mechanitis polymnia eurydice'), 'Mechanitis polymnia eurydice')
})

test('canonicalLeaves + rankLeaves conserve probability exactly and merge all 48 pairs before roll-up', async () => {
  const vite = await createServer({
    configFile: 'vite.config.js',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })
  try {
    const namesMod = await vite.ssrLoadModule('/src/utils/taxonNames.js')
    const { rankLeaves } = await vite.ssrLoadModule('/src/utils/aiPredict.js')
    namesMod.setTaxonNameMap(REAL)
    const controls = ['Greta diaphanus quisqueya', 'Mechanitis polymnia proceriformis', 'Mechanitis polymnia eurydice', 'Oleria onega janarilla']
    const rawNames = [
      ...new Set([
        ...Object.keys(APPROVED_48_PAIRS),
        ...Object.values(APPROVED_48_PAIRS).filter((n) => n !== 'Melinaea mothone messenina'),
        ...controls,
      ]),
    ].sort()

    // Deterministic normalized probabilities across all 48 pairs + targets + controls.
    const weights = rawNames.map((_, i) => Math.exp(-((i * 17) % 23) * 0.2))
    const totalW = weights.reduce((a, b) => a + b, 0)
    const rawLeaves = rawNames.map((n, i) => [n, weights[i] / totalW])
    const rawByName = new Map(rawLeaves)

    const merged = namesMod.canonicalLeaves(rawLeaves)
    const mergedSum = merged.reduce((a, [, p]) => a + p, 0)
    assert.ok(Math.abs(mergedSum - 1) < 1e-13, `probability not conserved: ${mergedSum}`)
    assert.equal(merged.length, rawNames.length - 47)

    // Idempotent when the backend (HF Space) already merged the 48 pairs.
    const mergedTwice = namesMod.canonicalLeaves(merged)
    assert.deepEqual(mergedTwice, merged)

    const mergedByName = new Map(merged)
    for (const oldLeaf of Object.keys(APPROVED_48_PAIRS)) {
      assert.equal(mergedByName.has(oldLeaf), false, `old leaf leaked: ${oldLeaf}`)
    }
    assert.ok(
      Math.abs(
        mergedByName.get('Melinaea mothone mothone') -
          (rawByName.get('Melinaea mothone mothone') + rawByName.get('Melinaea marsaeus mothone') + rawByName.get('Melinaea menophilus mothone')),
      ) < 1e-14,
    )
    assert.ok(
      Math.abs(
        mergedByName.get('Melinaea mothone messenina') -
          (rawByName.get('Melinaea marsaeus messenina') + rawByName.get('Melinaea menophilus messenina')),
      ) < 1e-14,
    )
    assert.ok(Math.abs(mergedByName.get('Greta diaphanus quisqueya') - rawByName.get('Greta diaphanus quisqueya')) < 1e-14)

    const ranked = rankLeaves(merged, CHECKLIST, { country: '', side: '', topK: 100 })
    const spMap = new Map(ranked.species_all.map(([n, p]) => [n, p]))
    const geMap = new Map(ranked.genus_all.map(([n, p]) => [n, p]))
    const sspMap = new Map(ranked.subspecies_all.map(([n, p]) => [n, p]))
    // No disappeared old species appear anywhere in species_all.
    for (const gone of ['Greta a', 'Hypothyris noinonia', 'Ithomia jacunda', 'Godyris gonussa', 'Mechanitis isthmia', 'Napeogenes cyrianassa']) {
      assert.equal(spMap.has(gone), false, `old species leaked: ${gone}`)
    }
    // Melinaea mothone species total equals mothone mothone + mothone messenina.
    const expMothone = mergedByName.get('Melinaea mothone mothone') + mergedByName.get('Melinaea mothone messenina')
    assert.ok(Math.abs(spMap.get('Melinaea mothone') - Math.round(expMothone * 1e4) / 1e4) < 1e-12)
    assert.ok(sspMap.has('Melinaea mothone mothone'))
    assert.ok(sspMap.has('Melinaea mothone messenina'))
    assert.ok(sspMap.has('Greta diaphanus quisqueya'))
    assert.ok(geMap.has('Melinaea'))
  } finally {
    await vite.close()
  }
})
