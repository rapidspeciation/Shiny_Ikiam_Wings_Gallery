import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import { normalizeImmatureId, genusAlternatives, absorbsLifeNote, IMMATURE_TEXT, ALT_GENUS_MIN } from '../src/utils/immatureId.js'

const fam = { name: 'Nymphalidae', prob: 0.99, raw_prob: 0.97 }
const gen = { name: 'Heliconius', prob: 0.93, raw_prob: 0.9 }
const sp = { name: 'Heliconius erato', prob: 0.86, raw_prob: 0.8 }
const top3 = [
  { name: 'Heliconius', family: 'Nymphalidae', prob: 0.93, raw_prob: 0.9 },
  { name: 'Eueides', family: 'Nymphalidae', prob: 0.05, raw_prob: 0.06 },
  { name: 'Danaus', family: 'Nymphalidae', prob: 0.01, raw_prob: 0.02 },
]
const triggered = (over = {}) => ({
  triggered: true, stage: 'larva', route_score: 0.91, decision_rank: 'species',
  family: fam, genus: gen, species: sp, top3_genera: top3,
  cutoffs: { species: 0.8, genus: 0.75, family: 0.7 }, model_version: 'ImmLep-v1', abstain_reason: null, ...over,
})
const egg = { triggered: false, stage: 'egg', decision_rank: 'unsupported_stage', model_version: 'ImmLep-v1', abstain_reason: 'unsupported_stage' }

test('adults, labels and preparations keep the adult flow (no card)', () => {
  assert.equal(normalizeImmatureId(null), null)          // adult butterfly or moth
  assert.equal(normalizeImmatureId(undefined), null)     // older backend without the field
  assert.equal(normalizeImmatureId('larva'), null)
  assert.equal(normalizeImmatureId({ triggered: false, stage: 'larva' }), null)
  assert.equal(normalizeImmatureId({ triggered: true, stage: 'nymph', decision_rank: 'family', family: fam }), null)
  assert.equal(normalizeImmatureId(triggered({ decision_rank: 'order' })), null)
  // a malformed confirmed rank never shows a half-built card
  assert.equal(normalizeImmatureId(triggered({ genus: { name: 'Heliconius', prob: 'high' } })), null)
  assert.equal(normalizeImmatureId(triggered({ species: { name: '', prob: 0.9 } })), null)
  assert.equal(normalizeImmatureId(triggered({ family: { name: 'Nymphalidae', prob: 1.4 } })), null)
})

test('a caterpillar species hit names the species with its family and genus path', () => {
  const c = normalizeImmatureId(triggered())
  assert.equal(c.kind, 'taxon'); assert.equal(c.badge, 'Caterpillar ID'); assert.equal(c.stage, 'larva')
  assert.equal(c.rank, 'species'); assert.equal(c.rankLabel, 'Species'); assert.equal(c.name, 'Heliconius erato'); assert.equal(c.prob, 0.86)
  assert.deepEqual(c.path.map((t) => [t.label, t.name]), [['Family', 'Nymphalidae'], ['Genus', 'Heliconius'], ['Species', 'Heliconius erato']])
  // beside a species, only genera with a meaningful share; the answer's own genus is never an alternative
  assert.deepEqual(c.alternatives, [])
  const close = normalizeImmatureId(triggered({ top3_genera: [top3[0], { ...top3[1], prob: 0.2 }, top3[2]] }))
  assert.deepEqual(close.alternatives, [{ name: 'Eueides', prob: 0.2, family: '' }])
  assert.ok(ALT_GENUS_MIN > 0.01 && ALT_GENUS_MIN <= 0.2)
})

test('a caterpillar genus hit stops at the genus and lists the other genera', () => {
  const c = normalizeImmatureId(triggered({ decision_rank: 'genus' }))
  assert.equal(c.rank, 'genus'); assert.equal(c.name, 'Heliconius'); assert.equal(c.prob, 0.93)
  assert.deepEqual(c.path.map((t) => t.rank), ['family', 'genus'])
  assert.ok(!c.path.some((t) => t.name === 'Heliconius erato'))
  assert.deepEqual(c.alternatives.map((g) => g.name), ['Eueides', 'Danaus'])
})

test('a caterpillar family hit highlights the family only; the unconfirmed species never appears', () => {
  const c = normalizeImmatureId(triggered({ decision_rank: 'family' }))
  assert.equal(c.rank, 'family'); assert.equal(c.name, 'Nymphalidae'); assert.equal(c.path.length, 1)
  assert.ok(!JSON.stringify(c).includes('Heliconius erato'))
  assert.deepEqual(c.alternatives.map((g) => g.name), ['Heliconius', 'Eueides', 'Danaus'])
  // a genus from another family says so
  const mixed = normalizeImmatureId(triggered({ decision_rank: 'family', top3_genera: [top3[0], { name: 'Mechanitis', family: 'Ithomiidae', prob: 0.3 }] }))
  assert.deepEqual(mixed.alternatives[1], { name: 'Mechanitis', prob: 0.3, family: 'Ithomiidae' })
})

test('a caterpillar abstain gives an honest note and no taxon', () => {
  const c = normalizeImmatureId(triggered({ decision_rank: 'abstain', abstain_reason: 'below_family_cutoff' }))
  assert.deepEqual(c, { kind: 'abstain', stage: 'larva', badge: 'Caterpillar ID' })
  assert.match(IMMATURE_TEXT.abstain.larva, /^Not confident enough to assign a Lepidoptera family\./)
  assert.match(IMMATURE_TEXT.abstain.pupa, /pupa of another insect/)
})

test('pupa species and genus hits use the Pupa badge', () => {
  const s = normalizeImmatureId(triggered({ stage: 'pupa' }))
  assert.equal(s.badge, 'Pupa ID'); assert.equal(s.rank, 'species')
  const g = normalizeImmatureId(triggered({ stage: 'pupa', decision_rank: 'genus' }))
  assert.equal(g.badge, 'Pupa ID'); assert.equal(g.rank, 'genus'); assert.equal(g.name, 'Heliconius')
})

test('an egg gets the stage-only card', () => {
  assert.deepEqual(normalizeImmatureId(egg), { kind: 'egg', stage: 'egg', badge: 'Egg' })
  assert.equal(IMMATURE_TEXT.eggTitle, 'Lepidoptera egg')
  assert.equal(IMMATURE_TEXT.eggNote, 'Taxonomic ID is not supported at the egg stage.')
})

test('genus alternatives tolerate missing or broken lists', () => {
  assert.deepEqual(genusAlternatives(undefined, 'family', [{ name: 'Nymphalidae' }]), [])
  assert.deepEqual(genusAlternatives([null, { name: 'X', prob: NaN }, { name: 'Y', prob: 0.4 }], 'family', [{ name: 'Nymphalidae' }]),
    [{ name: 'Y', prob: 0.4, family: '' }])
})

test('the card absorbs the generic immature note only', () => {
  const card = normalizeImmatureId(triggered())
  assert.equal(absorbsLifeNote(card, { flag: 'immature', notAdult: 0.97 }), true)
  assert.equal(absorbsLifeNote(card, { flag: 'label_or_preparation', notAdult: 0.97 }), false)
  assert.equal(absorbsLifeNote(null, { flag: 'immature', notAdult: 0.97 }), false)
})

test('user-facing text has no internal keys, machinery or em dashes', () => {
  const texts = [IMMATURE_TEXT.eggTitle, IMMATURE_TEXT.eggNote, IMMATURE_TEXT.adultBelow, ...Object.values(IMMATURE_TEXT.abstain)]
  for (const t of texts) {
    assert.ok(t.length < 130, t)
    assert.doesNotMatch(t, /—|tau|ImmLep|route|raw_prob|cutoff|abstain|threshold|!/i)
  }
  const tpl = parse(readFileSync('src/components/AIIdTab.vue', 'utf8')).descriptor.template.content
  const card = tpl.slice(tpl.indexOf('class="imm-card"'), tpl.indexOf('</section>', tpl.indexOf('class="imm-card"')))
  assert.doesNotMatch(card, /model_version|route_score|raw_prob|cutoffs|abstain_reason/)
})

test('the AI Identifier wires the card above the adult Top match and keeps adults unchanged', () => {
  const source = readFileSync('src/components/AIIdTab.vue', 'utf8')
  const { descriptor, errors } = parse(source)
  assert.equal(errors.length, 0)
  compileScript(descriptor, { id: 'ai-identifier' })
  const script = descriptor.scriptSetup.content
  const tpl = descriptor.template.content
  assert.match(script, /r\.immature = raw\.immature_id \|\| null/)
  assert.match(script, /lifeStage: null, immature: null,/)
  assert.match(script, /absorbsLifeNote\(immature\.value, active\.value\?\.lifeStage\) \? '' : lifeStageNote/)
  // the card renders only when the backend sent one, and before the Top match card
  assert.match(tpl, /<section v-if="immature" class="imm-card"/)
  assert.ok(tpl.indexOf('class="imm-card"') < tpl.indexOf('class="top-match"'))
  // the family answer is upright, genus and species italic
  assert.match(tpl, /<em v-if="immature\.rank !== 'family'" class="imm-name"/)
  const predict = readFileSync('src/utils/aiPredict.js', 'utf8')
  assert.match(predict, /immature_id: json\.mock \? null : normalizeImmatureId\(r\.immature_id\)/)
})
