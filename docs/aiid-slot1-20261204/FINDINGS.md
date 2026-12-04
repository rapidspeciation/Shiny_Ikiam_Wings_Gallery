# AI Identifier upgrade: calibrated Top match, visual guides, About (4 December 2026)

Branch `feat/aiid-slot1-guides-20261204`. Not pushed, not deployed.

## Verification
- `npm test`: 137 of 137 pass (118 before, plus 7 calibration, 11 guide and 1 About tests).
- `VITE_AIID_API=https://fr4nzzch-butterfly-id.hf.space npm run build`: clean, 0 errors; `dist/` carries
  the 74 English plates and `DINOv3-LICENSE.txt`.
- Headless Chromium against a mocked calibrated backend (screenshots in this folder): phone 390 px light and dark,
  tablet 1024 px, laptop 1366x768 light and dark. No horizontal page scroll at any width. Seven photos fold into one
  56 px high strip on the phone. The guide is 860 px wide on tablet and laptop (plate 836 px), full width on the phone.
- The licence copy is byte-identical to the database's copy (SHA-256 25d122eb…; pinned in the About test).
- The calibration golden values (0.5 -> 0.733472 / 0.897023, 0.7 -> 0.859214, 0.8 -> 0.977289) match.

## What changed
- `aiPredict.js`: `evalBetaDisplay`, `parseBetaDisplayCal`, `computeDisplayConfidence`, `getMetadata`,
  `resetMetadataCache`. `predictOne` reads the calibration from the response, otherwise from `/metadata` (fetched
  once, retried after a failure). `rankLeaves(..., { betaCal })` recomputes `display_confidence` after the location
  prior from the unrounded maps; raw lists and order are unchanged (tested for Ecuador, Costa, Oriente, coordinates).
  `PREDICTION_CACHE_VERSION` unchanged.
- `aiCandidates.js`: calibrated banner text when `display_confidence` exists; the old text is unchanged otherwise.
- `AIIdTab.vue`: Top match card (green edge; amber edge and an "Uncertain" tag below 50 % raw), "Relative shares
  across candidates" beside Predictions, mini-bar with `cal.` tag, guide wiring and layout, folded photo strip, photo
  tabs, About text and the 4 December changelog entry.
- `confirmarVisualRouter.js` (JS port, plus `confirmarContextForLoc` and `resolveAssetUrl`), `ConfirmarVisualCard.vue`
  (gallery tokens and Bootstrap, lightbox via `usePhotoLightbox`), `PredictionPanel.vue` (calibrated badge for
  direct predictions only), `style.css` (Top match, uncertain and guide colour tokens for both themes).

## Decisions taken beyond the brief (for the lead to confirm or reverse)
1. **No duplicate "Uncertain" banner beside the Top match card.** With a calibration, the card shows the number
   once, with an "Uncertain" tag and "Compare the candidates below." The amber banner (with the calibrated text from
   `lowConfidenceMessage`) still appears whenever there is no card, i.e. with an older Space or the demo. Showing both
   would print the same percentage twice, one line apart (owner dislikes a fact said twice).
2. **The Top match card is a button**: a click selects the top species again and follows it (on phones it also opens
   the compare sheet), so the card does not look clickable without doing anything.
3. **The reference panel header** shows the calibrated number with the same `cal.` tag while the top species is
   selected. Before, it showed the raw 56 % right beside a 78 % card. New optional `calibrated` prop on
   `AIReferencePanel.vue`; the Collection drawer does not pass it.
4. **The "Visual guide ↓" button shows only at 1200 px and up.** Between 768 and 1199 px the guide sits above the
   predictions, as the brief's grid areas put it.
5. **About**: says the accuracy tables still describe the previous classifier (no new numbers), and names the
   collection model as still BioCLIP 2.5-H. DINOv2 and DINOv3 link to their GitHub repositories (no exact
   model-card names were available to check).

## Open points
- The live Space still serves the BioCLIP-only head and sends no `beta_calibration`. Until the new Space is up, the
  site behaves as before: no Top match card, the old banner, guides shown. The About text and the changelog already
  describe the three-backbone classifier, so they should go live together with the Space.
- Tablet order (768 to 1199 px) is photo and reference, then the guide, then the predictions, as the brief asked.
  The Top match card therefore sits below a tall plate on tablets. Putting the predictions before the guide would
  keep the answer on the first screen; that is a one-line change of the grid areas.
- No independent critics were run (this task forbids subagents).
