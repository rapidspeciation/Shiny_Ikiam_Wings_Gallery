// Publication view (?publication=1): one approved specimen with nothing that identifies it, for
// figures. Fail-closed: App.vue mounts PublicationView INSTEAD of the gallery, so the search, the
// compare drawer, the lightbox and the photo cards do not exist on the page, and the functions that
// open them refuse too. Only pictures listed in public/data/publication_approved.json are drawn.
import { readonly, ref } from 'vue'
import { recordedTaxonomy } from '../utils/taxonomy.js'
import { driveFileId } from '../utils/wingBoxes.js'
import { selectSplitPair } from '../utils/wingComposite.js'
import { isValidCrop } from './useEnvelopeCrop.js'

export const SPECIMEN_CODE_RE = /(?:CAM|FS)[_\-\s]*\d+/i

/** On for any value but an explicit no, so a mistyped link never shows the ordinary gallery. */
export function publicationRequested(search) {
  const params = new URLSearchParams(search || '')
  return params.has('publication') && !['0', 'false', 'no'].includes(params.get('publication').toLowerCase())
}

// A latch: read once at load, never turned off by later history or URL changes.
const publication = ref(publicationRequested(globalThis.window?.location?.search))

export function setPublicationForTest(on) { publication.value = Boolean(on) }
export const isPublication = () => publication.value
export function usePublicationView() { return { publication: readonly(publication) } }

/** The approval record of a specimen's two photos: { dorsal, ventral } clips, or null. */
export function approvedPair(approved, dorsal, ventral) {
  const d = driveFileId(dorsal?.URL_to_view), v = driveFileId(ventral?.URL_to_view)
  if (!d || !v) return null
  const hit = (Array.isArray(approved?.pairs) ? approved.pairs : []).find(p => p?.dorsal?.file === d && p?.ventral?.file === v)
  return hit && isValidCrop(hit.dorsal.clip) && isValidCrop(hit.ventral.clip) ? { dorsal: hit.dorsal.clip, ventral: hit.ventral.clip } : null
}

/** The file approved as a species' miniature, or null (the row is then text only). */
export function approvedMiniature(approved, taxon) {
  const file = approved?.miniatures?.[taxon]
  return typeof file === 'string' && file ? file : null
}

/** What may be printed about a specimen: a whitelist, each text checked for a specimen code. */
export function publicationFacts(item) {
  const { species, subspecies } = recordedTaxonomy(item || {})
  const clean = (text) => (text && !SPECIMEN_CODE_RE.test(text) ? text : '')
  return {
    species: clean(species),
    subspecies: clean(subspecies),
    sex: clean(typeof item?.Sex === 'string' ? item.Sex : ''),
    andes: ['East', 'West'].includes(item?.Side_Andes) ? item.Side_Andes : ''
  }
}

/** The approved specimens among the rows a link selects, in the given order. */
export function publicationSpecimens(rows, approved) {
  const out = []
  for (const item of rows || []) {
    const pair = selectSplitPair(item.all_photos || [])
    const clips = pair && approvedPair(approved, pair.dorsal, pair.ventral)
    if (clips) out.push({ item, dorsal: pair.dorsal, ventral: pair.ventral, clips })
  }
  return out
}
