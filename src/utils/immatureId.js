// Caterpillar, pupa and egg identification card of the AI Identifier (since 5 December 2026).
//
// The backend adds `immature_id` to a /predict_raw result when the photo shows a caterpillar or a pupa
// (triggered: true) or an egg (triggered: false, stage "egg"). It is null for adults, labels and preparations,
// and then the AI Identifier looks exactly as before. Each rank's `prob` is already calibrated, and
// `decision_rank` is the finest rank whose calibrated probability cleared its cutoff, so the card names that
// rank and never presents a lower rank as the answer.
const STAGES = { larva: 'Caterpillar', pupa: 'Pupa' }
const RANKS = ['family', 'genus', 'species']
const RANK_LABEL = { family: 'Family', genus: 'Genus', species: 'Species' }
export const IMMATURE_TEXT = {
  eggNote: 'Taxonomic ID is not supported at the egg stage.',
  abstain: {
    larva: 'Not confident enough to assign a Lepidoptera family. It may be an unfamiliar taxon or a larva of another insect.',
    pupa: 'Not confident enough to assign a Lepidoptera family. It may be an unfamiliar taxon or a pupa of another insect.',
  },
  adultToggle: 'Adult wing reference',
  adultToggleNote: 'Trained on adults; does not apply here',
}

const isProb = (p) => typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1
const isName = (s) => typeof s === 'string' && s.trim().length > 0

function taxon(value) {
  if (!value || typeof value !== 'object' || !isName(value.name) || !isProb(value.prob)) return null
  return { name: value.name.trim(), prob: value.prob }
}

// The card's view model, or null when nothing should change (adults, labels, missing or malformed answers).
//   { kind: 'egg', stage: 'egg', badge: 'Egg' }
//   { kind: 'abstain', stage, badge }
//   { kind: 'taxon', stage, badge, rank, name, prob, path: [{ rank, label, name, prob }], alternatives }
export function normalizeImmatureId(value) {
  if (!value || typeof value !== 'object') return null
  if (value.triggered === false) {
    return value.stage === 'egg' ? { kind: 'egg', stage: 'egg', badge: 'Egg' } : null
  }
  if (value.triggered !== true || !STAGES[value.stage]) return null
  const stage = value.stage
  const badge = `${STAGES[stage]} ID`
  if (value.decision_rank === 'abstain') return { kind: 'abstain', stage, badge }
  const depth = RANKS.indexOf(value.decision_rank)
  if (depth < 0) return null
  const path = []
  for (const rank of RANKS.slice(0, depth + 1)) {
    const t = taxon(value[rank])
    if (!t) return null
    path.push({ rank, label: RANK_LABEL[rank], ...t })
  }
  const answer = path[path.length - 1]
  return {
    kind: 'taxon', stage, badge, rank: answer.rank, rankLabel: answer.label, name: answer.name, prob: answer.prob,
    path, alternatives: genusAlternatives(value.top3_genera, answer.rank, path),
  }
}

// Top genera the backend returned: all of them when only the family is confirmed, otherwise the genera other than
// the confirmed one.
export function genusAlternatives(list, rank, path) {
  if (!Array.isArray(list)) return []
  const family = path[0]?.name || ''
  const genus = rank === 'family' ? '' : path[1]?.name || ''
  const out = []
  for (const g of list.slice(0, 3)) {
    if (!g || !isName(g.name) || !isProb(g.prob)) continue
    const name = g.name.trim()
    if (name === genus) continue
    const fam = isName(g.family) ? g.family.trim() : ''
    out.push({ name, prob: g.prob, family: fam && fam !== family ? fam : '' })
  }
  return out
}

// What a photo tab says for an immature photo: the confirmed taxon, or the stage when nothing is confirmed.
export function immatureTabLabel(card) {
  if (!card) return ''
  if (card.kind === 'taxon') return card.name
  return card.kind === 'egg' ? 'Egg' : STAGES[card.stage] || ''
}
// genus and species names are italic; families and stage words are not
export const immatureItalic = (card) => card?.kind === 'taxon' && card.rank !== 'family'

// The card replaces the generic "may show an immature stage" note, so the same fact is not said twice.
export function absorbsLifeNote(card, lifeStage) {
  return !!card && lifeStage?.flag === 'immature'
}
