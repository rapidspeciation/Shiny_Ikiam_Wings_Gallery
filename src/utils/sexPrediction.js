import { fmtPct } from './aiCandidates.js'

const VALID_SEXES = new Set(['male', 'female'])

export function normalizeSex(value) {
  const sex = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return VALID_SEXES.has(sex) ? sex : null
}

export function normalizeSexPrediction(value) {
  if (!value || typeof value !== 'object') return null
  const sex = normalizeSex(value.sex)
  const confidence = value.confidence
  if (!sex || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null
  const given = value.conditioning_species ?? value.species   // the species the sex model was told
  const species = typeof given === 'string' && given.trim() ? given.trim() : null
  return { sex, confidence, supported: value.supported === true && confidence >= 0.8, species }
}

export function sexComparison(item, prediction) {
  const predicted = normalizeSexPrediction(prediction)
  if (!predicted) return 'no-prediction'
  const recorded = normalizeSex(item?.Sex)
  if (!recorded) return 'uncomparable'
  return predicted.sex === recorded ? 'matches' : 'differs'
}

export function matchesSexFilter(item, prediction, filter) {
  const comparison = sexComparison(item, prediction)
  if (filter === 'Sex matches') return comparison === 'matches'
  if (filter === 'Sex differs') return comparison === 'differs'
  if (filter === 'No sex prediction') return comparison === 'no-prediction'
  return true
}

function comparableSpecies(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : ''
}

export function formatSexPrediction(value, recordedSpecies = '') {
  const prediction = normalizeSexPrediction(value)
  if (!prediction) return null
  const sex = prediction.sex[0].toUpperCase() + prediction.sex.slice(1)
  const confidence = fmtPct(prediction.confidence)
  const recorded = comparableSpecies(recordedSpecies)
  const conditioned = comparableSpecies(prediction.species)
  const speciesStillMatches = !conditioned || recorded === conditioned
  const supported = prediction.supported && speciesStillMatches
  // only the state the reader must notice is named: an unsupported prediction is "Uncertain"
  const evidence = supported ? '' : ' · Uncertain'
  return { ...prediction, supported, text: `Predicted sex: ${sex} · ${confidence}${evidence}` }
}

const SEX_LABELS = { male: '♂ Male', female: '♀ Female' }

// The recorded | predicted line on a card.
//   recorded: { text, sex }        sex null when not recorded or marked uncertain ("male ?")
//   predicted: { state, text, estimate }   state: supported | uncertain | unavailable
//   differs: only between a recorded sex and a supported prediction
export function sexStrip(item, value, recordedSpecies = '') {
  const raw = typeof item?.Sex === 'string' ? item.Sex.trim().toLowerCase() : ''
  const sex = normalizeSex(raw)
  const doubtful = sex ? null : normalizeSex(raw.replace(/[\s_]*\?$/, ''))
  const recorded = { sex, text: sex ? SEX_LABELS[sex] : doubtful ? `${SEX_LABELS[doubtful]}?` : 'Not recorded' }

  const formatted = formatSexPrediction(value, recordedSpecies)
  if (!formatted) return { recorded, predicted: { state: 'unavailable', text: 'Unavailable', estimate: '' }, differs: false }
  const estimate = `${SEX_LABELS[formatted.sex]} · ${fmtPct(formatted.confidence)}`
  if (!formatted.supported) return { recorded, predicted: { state: 'uncertain', text: 'Uncertain', estimate }, differs: false }
  return { recorded, predicted: { state: 'supported', text: estimate, estimate }, differs: Boolean(sex) && sex !== formatted.sex }
}
