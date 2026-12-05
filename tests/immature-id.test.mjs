import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, compileScript } from '@vue/compiler-sfc'
import { normalizeImmatureId, genusAlternatives, absorbsLifeNote, immatureTabLabel, immatureItalic, IMMATURE_TEXT } from '../src/utils/immatureId.js'

// every score follows the frozen cutoffs (species 0.90, genus 0.85, family 0.85):
// species >= 0.90; genus >= 0.85 with species < 0.90; family >= 0.85 with genus < 0.85; abstain: family < 0.85
const CUT = { species: 0.9, genus: 0.85, family: 0.85 }
const fam = { name: 'Nymphalidae', prob: 0.99, raw_prob: 0.97 }
const gen = { name: 'Heliconius', prob: 0.96, raw_prob: 0.94 }
const sp = { name: 'Heliconius erato', prob: 0.93, raw_prob: 0.9 }
const top3 = [
  { name: 'Heliconius', family: 'Nymphalidae', prob: 0.96, raw_prob: 0.94 },
  { name: 'Eueides', family: 'Nymphalidae', prob: 0.03, raw_prob: 0.04 },
  { name: 'Dryas', family: 'Nymphalidae', prob: 0.01, raw_prob: 0.02 },
]
const genusHit = { decision_rank: 'genus', genus: { ...gen, prob: 0.88 }, species: { ...sp, prob: 0.64 },
  top3_genera: [{ ...top3[0], prob: 0.88 }, { ...top3[1], prob: 0.08 }, { ...top3[2], prob: 0.03 }] }
const familyHit = { decision_rank: 'family', family: { ...fam, prob: 0.91 }, genus: { ...gen, prob: 0.52 }, species: { ...sp, prob: 0.31 },
  top3_genera: [{ ...top3[0], prob: 0.52 }, { ...top3[1], prob: 0.21 }, { name: 'Dione', family: 'Nymphalidae', prob: 0.12, raw_prob: 0.11 }] }
const abstainHit = { decision_rank: 'abstain', abstain_reason: 'below_family_cutoff', family: { name: 'Erebidae', prob: 0.62, raw_prob: 0.58 },
  genus: { name: 'Hypercompe', prob: 0.31, raw_prob: 0.29 }, species: { name: 'Hypercompe icasia', prob: 0.12, raw_prob: 0.1 },
  top3_genera: [{ name: 'Hypercompe', family: 'Erebidae', prob: 0.31, raw_prob: 0.29 }] }
const triggered = (over = {}) => ({
  triggered: true, stage: 'larva', route_score: 0.91, decision_rank: 'species',
  family: fam, genus: gen, species: sp, top3_genera: top3,
  cutoffs: CUT, model_version: 'ImmLep-v1', abstain_reason: null, ...over,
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
  assert.equal(c.rank, 'species'); assert.equal(c.rankLabel, 'Species'); assert.equal(c.name, 'Heliconius erato'); assert.equal(c.prob, 0.93)
  assert.deepEqual(c.path.map((t) => [t.label, t.name]), [['Family', 'Nymphalidae'], ['Genus', 'Heliconius'], ['Species', 'Heliconius erato']])
  // the backend's other genera stay listed; the confirmed genus is never an alternative
  assert.deepEqual(c.alternatives, [{ name: 'Eueides', prob: 0.03, family: '' }, { name: 'Dryas', prob: 0.01, family: '' }])
})

test('a caterpillar genus hit stops at the genus and lists the other genera', () => {
  const c = normalizeImmatureId(triggered(genusHit))
  assert.equal(c.rank, 'genus'); assert.equal(c.name, 'Heliconius'); assert.equal(c.prob, 0.88)
  assert.deepEqual(c.path.map((t) => t.rank), ['family', 'genus'])
  assert.ok(!c.path.some((t) => t.name === 'Heliconius erato'))
  assert.deepEqual(c.alternatives.map((g) => g.name), ['Eueides', 'Dryas'])
})

test('a caterpillar family hit highlights the family only; the unconfirmed species never appears', () => {
  const c = normalizeImmatureId(triggered(familyHit))
  assert.equal(c.rank, 'family'); assert.equal(c.name, 'Nymphalidae'); assert.equal(c.prob, 0.91); assert.equal(c.path.length, 1)
  assert.ok(!JSON.stringify(c).includes('Heliconius erato'))
  assert.deepEqual(c.alternatives.map((g) => g.name), ['Heliconius', 'Eueides', 'Dione'])
  // a genus from another family says so
  const mixed = normalizeImmatureId(triggered({ ...familyHit, top3_genera: [familyHit.top3_genera[0], { name: 'Eumaeus', family: 'Lycaenidae', prob: 0.04 }] }))
  assert.deepEqual(mixed.alternatives[1], { name: 'Eumaeus', prob: 0.04, family: 'Lycaenidae' })
})

test('a caterpillar abstain gives an honest note and no taxon', () => {
  const c = normalizeImmatureId(triggered(abstainHit))
  assert.deepEqual(c, { kind: 'abstain', stage: 'larva', badge: 'Caterpillar ID' })
  assert.match(IMMATURE_TEXT.abstain.larva, /^Not confident enough to assign a Lepidoptera family\./)
  assert.match(IMMATURE_TEXT.abstain.pupa, /pupa of another insect/)
})

test('pupa species and genus hits use the Pupa badge', () => {
  const s = normalizeImmatureId(triggered({ stage: 'pupa' }))
  assert.equal(s.badge, 'Pupa ID'); assert.equal(s.rank, 'species')
  const g = normalizeImmatureId(triggered({ stage: 'pupa', ...genusHit }))
  assert.equal(g.badge, 'Pupa ID'); assert.equal(g.rank, 'genus'); assert.equal(g.name, 'Heliconius')
})

test('an egg gets the stage-only card', () => {
  assert.deepEqual(normalizeImmatureId(egg), { kind: 'egg', stage: 'egg', badge: 'Egg' })
  assert.equal(IMMATURE_TEXT.eggTitle, undefined)   // the stage head does not confirm the order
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

test('photo tabs name the immature answer, or the stage when nothing is confirmed', () => {
  const sp1 = normalizeImmatureId(triggered())
  assert.equal(immatureTabLabel(sp1), 'Heliconius erato'); assert.equal(immatureItalic(sp1), true)
  const f = normalizeImmatureId(triggered(familyHit))
  assert.equal(immatureTabLabel(f), 'Nymphalidae'); assert.equal(immatureItalic(f), false)
  assert.equal(immatureTabLabel(normalizeImmatureId(triggered(abstainHit))), 'Caterpillar')
  assert.equal(immatureTabLabel(normalizeImmatureId(triggered({ stage: 'pupa', ...abstainHit }))), 'Pupa')
  assert.equal(immatureTabLabel(normalizeImmatureId(egg)), 'Egg')
  assert.equal(immatureTabLabel(null), '')
  // fixtures stay inside the frozen cutoffs
  for (const over of [{}, genusHit, familyHit, abstainHit]) {
    const v = triggered(over), r = v.decision_rank
    const ok = { species: v.species.prob >= CUT.species,
      genus: v.genus.prob >= CUT.genus && v.species.prob < CUT.species,
      family: v.family.prob >= CUT.family && v.genus.prob < CUT.genus,
      abstain: v.family.prob < CUT.family }[r]
    assert.ok(ok, r)
  }
})

test('user-facing text has no internal keys, machinery or em dashes', () => {
  const texts = [IMMATURE_TEXT.eggNote, IMMATURE_TEXT.adultToggle, IMMATURE_TEXT.adultToggleNote, ...Object.values(IMMATURE_TEXT.abstain)]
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
  // only an immature card demotes the adult card; adults keep "Top match", its hint and the photo-tab name
  assert.match(tpl, /\{\{ immature \? 'Adult wing reference' : 'Top match' \}\}/)
  assert.match(tpl, /v-if="topMatch\.uncertain && !immature" class="tm-hint"/)
  assert.match(script, /r\.immature \? immatureTabLabel\(r\.immature\) : r\.pred\?\.species\?\.\[0\]\?\.\[0\]/)
  assert.match(script, /!topMatch\.value && !immature\.value \? lowConfidenceMessage/)
  assert.doesNotMatch(tpl, /eggTitle|immaturePct/)
})

test('with an immature card the adult wing output folds behind one closed disclosure; adults see no wrapper', () => {
  const source = readFileSync('src/components/AIIdTab.vue', 'utf8')
  const { descriptor } = parse(source)
  const tpl = descriptor.template.content
  // the disclosure exists only with an immature card, starts closed (per photo) and controls the adult grid
  assert.match(tpl, /<button v-if="immature" type="button" class="imm-adult-ref" data-testid="adult-ref-toggle"\s+:aria-expanded="!!active\.adultOpen" aria-controls="ai-adult-grid" @click="active\.adultOpen = !active\.adultOpen">/)
  assert.match(descriptor.scriptSetup.content, /immature: null, adultOpen: false,/)
  // adults: the grid always shows and gets no id; immature: hidden until opened
  assert.match(tpl, /<div v-show="!immature \|\| active\.adultOpen" class="res-grid"[^>]*\s+:id="immature \? 'ai-adult-grid' : undefined">/)
  // the card sits above the disclosure, and the disclosure above the adult grid; no repeated footer line
  const card = tpl.indexOf('class="imm-card"'), toggle = tpl.indexOf('class="imm-adult-ref"'), grid = tpl.indexOf('class="res-grid"')
  assert.ok(card > 0 && card < toggle && toggle < grid)
  assert.doesNotMatch(tpl, /imm-foot|adultBelow/)
  // your photo stays visible beside the card while the adult pair is folded, inside the immature-only layout
  assert.match(tpl, /<div v-if="immature" class="imm-layout"/)
  assert.match(tpl, /<figure v-if="!active\.adultOpen" class="imm-photo" data-testid="immature-photo">/)
  assert.ok(card < tpl.indexOf('class="imm-photo"') && tpl.indexOf('class="imm-photo"') < toggle)
  assert.match(tpl, /@click="openUserPhoto\(active\)"/)
  // the path chevron lives inside the step it leads to, so it never ends a wrapped line
  assert.match(tpl, /<span class="imm-step" :title="t\.label"><span v-if="i" class="imm-sep" aria-hidden="true">›<\/span>/)
})
