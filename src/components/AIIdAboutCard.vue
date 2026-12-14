<script setup>
import { ref } from 'vue'

const BASE = import.meta.env.BASE_URL
const showAbout = ref(false)
</script>

<template>
  <!-- About (simplified) -->
  <div class="card mt-3">
    <div class="card-body">
      <button class="btn btn-link p-0 fw-bold about-btn" @click="showAbout = !showAbout" :aria-expanded="showAbout">
        About this tool {{ showAbout ? '▾' : '▸' }}
      </button>
      <div v-show="showAbout" class="small mt-2">
        <p>A model that identifies butterflies and nocturnal moths from wing photos, used as a curation tool to flag
        uncertain or mislabelled identifications in the image database. The AI Identifier combines three frozen image
        backbones, <strong>BioCLIP 2.5-H</strong>, <strong>DINOv2-S</strong> and <strong>Meta DINOv3-S</strong>, with a
        hierarchical classification head stored in compact 8-bit (INT8) form. The head predicts the finest taxon
        and rolls those predictions up the taxonomy, keeping them consistent across subspecies, species, genus, and
        higher ranks. Collection predictions keep the frozen BioCLIP 2.5-H backbone. To focus
        the models on wing pattern, images are first cropped to the wings by a lightweight
        YOLO26n-seg butterfly segmentation model trained on wing outlines made automatically with SAM 3 and other
        segmentation models.</p>
        <p><strong>Confidence and look-alikes:</strong> the Top match card gives a calibrated confidence for the top
        species and its genus. A smooth Beta calibration, fitted on held-out butterfly field photos, maps the model's score to how often
        calls with that score were right in testing, and it follows the location you choose. The percentages in the
        table stay relative shares across candidates. For look-alike Neotropical butterflies, a visual comparison guide
        shows the features that tell the two apart, for the right region of Ecuador when their forms differ.</p>
        <p><strong>Coverage:</strong> the label space spans about 4,100 Neotropical butterfly species across all
        major families (Nymphalidae, Hesperiidae, Riodinidae, Lycaenidae, Pieridae, Papilionidae) and about 8,000
        moth species, mainly Erebidae, Sphingidae, Geometridae, Saturniidae, Crambidae and Noctuidae.
        Rare species represented by even single observations are included in training. Sampling remains
        uneven: in the September 2026 butterfly training set, the <em>Ithomiini</em> mimicry radiation made up about
        4% of the photos (21,901 of 508,718), and small or rarely
        photographed moths have few training photos, so confident calls on sparsely-sampled groups (skippers,
        hairstreaks, micromoths) warrant extra caution. Moths outside the label space receive the name of a similar
        species. Within Ithomiini, Müllerian mimicry makes subspecies look-alikes genuinely hard to
        tell apart.</p>
        <p>The collection classifier uses an attention model to combine dorsal and ventral photos for 3,829
        specimens with verified pairs, learning how much to rely on each view. Other specimens keep their previous
        predictions. AI Identifier uses a separate single-photo classifier.</p>
        <section aria-labelledby="attention-benchmark-title">
          <p id="attention-benchmark-title" class="mb-1"><strong>Collection accuracy</strong> on 539 Sanger
          dorsal/ventral pairs picked at random within each tribe and scored by a copy of the model retrained
          without them, without the side-of-Andes + Ecuador prior that the gallery applies:</p>
          <table id="attention-benchmark" class="table table-sm table-bordered w-auto small">
            <thead><tr><th>Rank</th><th>Specimens</th><th>Top-1</th><th>Top-5</th></tr></thead>
            <tbody>
              <tr><td>Named subspecies</td><td>502</td><td>84.46%</td><td></td></tr>
              <tr><td>Species</td><td>539</td><td>90.54%</td><td>97.03%</td></tr>
              <tr><td>Genus</td><td>539</td><td>96.47%</td><td></td></tr>
              <tr><td>Species with 5 or fewer specimens in training</td><td>123</td><td>73.17%</td><td></td></tr>
            </tbody>
          </table>
          <p>Cross-validation over 2,154 other verified pairs gives nearly the same result (species 90.5%, named
          subspecies 83.5%). Species with few photographed specimens cause more than half of the species errors.
          Earlier versions of this page reported 95.22% on 314 held-out pairs; those pairs come from species with
          many specimens, so that figure overstates accuracy for the collection as a whole.</p>
        </section>
        <section aria-labelledby="field-benchmark-title">
          <p id="field-benchmark-title" class="mb-1"><strong>AI Identifier accuracy (previous BioCLIP 2.5-H classifier)</strong> on 4,566 held-out
          field photos from GBIF (iNaturalist Research Grade, 629 species from Ecuador, Colombia and Peru),
          recorded between 12 February and 7 September 2026, after BioCLIP 2.5-H was released. No location selected;
          identifications scored under current names:</p>
          <table id="field-benchmark" class="table table-sm table-bordered w-auto small">
            <thead><tr><th>Rank</th><th>Photographs</th><th>Top-1</th><th>Top-5</th></tr></thead>
            <tbody>
              <tr><td>Species</td><td>4,566</td><td>87.32%</td><td>96.58%</td></tr>
              <tr><td>Genus</td><td>4,566</td><td>95.75%</td><td></td></tr>
            </tbody>
          </table>
        </section>
        <section aria-labelledby="moth-benchmark-title">
          <p id="moth-benchmark-title" class="mb-1"><strong>AI Identifier accuracy on moths (previous BioCLIP 2.5-H classifier)</strong> on 10,582
          iNaturalist Research Grade moth photos from 1,387 observers whose photos were not used for training
          (recorded before 12 February 2026, before BioCLIP 2.5-H was released, so the backbone may have seen some of
          them). No location selected; species scores cover the 9,750 photos of species in the label space:</p>
          <table id="moth-benchmark" class="table table-sm table-bordered w-auto small">
            <thead><tr><th>Rank</th><th>Photographs</th><th>Top-1</th><th>Top-5</th></tr></thead>
            <tbody>
              <tr><td>Species</td><td>9,750</td><td>85.43%</td><td>96.88%</td></tr>
              <tr><td>Family</td><td>10,582</td><td>98.43%</td><td></td></tr>
            </tbody>
          </table>
        </section>
        <p class="text-muted">Top-1: the recorded identification ranks first. Top-5: it is among the first five.
        The tables measure different tasks and should not be compared with each other. The tables do not cover species
        outside the label space. On 3,782 newer iNaturalist photos recorded after 7 September 2026, which
          were not used for training, Species Top-1 is 86.67% (Top-5: 96.22%) with no location. These three AI Identifier
        test sets were also used while choosing between model versions, so those scores may be slightly optimistic; the
        539 collection pairs were not.</p>
        <!-- Sex benchmark and support details are generated from the verified OOF export. -->
        <section aria-labelledby="sex-benchmark-title">
        <p id="sex-benchmark-title" class="mb-1"><strong>Sex prediction</strong></p>
        <p>Collection predictions look at four narrow wing strips where males carry scent scales: the front edge of
        each dorsal hindwing and the inner edge of each ventral forewing. A small image network reads the strips a
        specimen has, for 3,809 Sanger specimens. The benchmark below covers 3,462 specimens with a recorded sex
        across 381 species.</p>
        <table id="sex-benchmark" class="table table-sm table-bordered w-auto small">
          <thead><tr><th scope="col">Evaluation</th><th scope="col">Specimens</th><th scope="col">Accuracy</th></tr></thead>
          <tbody>
            <tr><td>All scored specimens</td><td>3,462</td><td>94.0%</td></tr>
            <tr><td>Ithomiini</td><td>2,733</td><td>97.2%</td></tr>
            <tr><td>Heliconiini</td><td>305</td><td>91.8%</td></tr>
            <tr><td>Species not seen in training</td><td>3,462</td><td>92.8%</td></tr>
          </tbody>
        </table>
        <p>Scores average three models that each excluded the specimen from training and checkpoint selection. The model
        design was chosen using 2,771 of these specimens; on the other 691, held back from every choice, it recorded the
        correct sex for 95.4%. A prediction is marked <strong>Uncertain</strong> when its confidence is below 85% or the
        model has a weak track record for that species on other specimens. Predictions not marked Uncertain were 97.6%
        correct, and 43 of them disagree with the recorded sex and are candidates for review. Groups outside Ithomiini and
        Heliconiini have fewer examples (75.2% correct) and are mostly Uncertain.</p>
        <p>Sex prediction is not yet supported for uploaded photos. The current method needs the wing strips from the
        dorsal and the ventral photo of a Sanger specimen.</p>

        </section>
        <p class="mb-1">
          <strong>Models &amp; code:</strong>
          single-photo head:
          <a href="https://huggingface.co/fr4nzzch/butterfly-id-classifier" target="_blank" rel="noopener noreferrer">fr4nzzch/butterfly-id-classifier</a>
          · <a href="https://huggingface.co/spaces/fr4nzzch/butterfly-id/blob/main/assets/wing_seg_v5n.pt" target="_blank" rel="noopener noreferrer">butterfly segmentation model</a>
          · collection attention model:
          <a href="https://github.com/rapidspeciation/Shiny_Ikiam_Wings_Gallery/releases/tag/collection-attention-20260926" target="_blank" rel="noopener noreferrer">collection-attention-20260926</a>
          · <a href="https://huggingface.co/spaces/fr4nzzch/butterfly-id" target="_blank" rel="noopener noreferrer">fallback inference Space</a>
          · backbone <a href="https://huggingface.co/imageomics/bioclip-2.5-vith14" target="_blank" rel="noopener noreferrer">BioCLIP 2.5-H</a>
          · <a href="https://huggingface.co/facebook/sam3" target="_blank" rel="noopener noreferrer">SAM 3</a> (wing-mask training labels)
          · AI Identifier backbones <a href="https://huggingface.co/imageomics/bioclip-2.5-vith14" target="_blank" rel="noopener noreferrer">BioCLIP 2.5-H</a>,
          <a href="https://github.com/facebookresearch/dinov2" target="_blank" rel="noopener noreferrer">DINOv2-S</a> and
          <a href="https://github.com/facebookresearch/dinov3" target="_blank" rel="noopener noreferrer">Meta DINOv3-S</a>.
        </p>
        <p class="mb-1">
          <strong>Built with DINOv3.</strong> The AI Identifier uses image features from Meta DINOv3 under the Meta DINOv3
          License:
          <a :href="`${BASE}DINOv3-LICENSE.txt`" target="_blank" rel="noopener noreferrer">Meta DINOv3 License (local copy)</a>
          · <a href="https://github.com/facebookresearch/dinov3/blob/main/LICENSE.md" target="_blank" rel="noopener noreferrer">Meta DINOv3 License</a>.
        </p>
        <p class="mb-1">
          <strong>Training data:</strong> the subspecies-level taxonomic identifications used to train the
          classifier were compiled from
          <a href="https://www.butterfliesofamerica.com" target="_blank" rel="noopener noreferrer">Butterflies of America</a>,
          <a href="https://www.sangay.eu" target="_blank" rel="noopener noreferrer">Sangay</a>,
          <a href="https://www.noreste.eu" target="_blank" rel="noopener noreferrer">Noreste</a>, and
          <a href="https://www.cotacachi.eu" target="_blank" rel="noopener noreferrer">Cotacachi</a>, expanded with
          additional Neotropical butterfly photo databases from across the region and, for moths,
          specialist collections such as the <a href="https://sphingidae.myspecies.info" target="_blank" rel="noopener noreferrer">Sphingidae
          Taxonomic Inventory</a>, other hawkmoth, silkmoth and light-trap resources, and research-grade iNaturalist
          moth observations. The AI Identifier classifier is also trained on
          research-grade iNaturalist and museum photos from GBIF, used for training only.
        </p>
        <p class="mb-1"><strong>Changelog</strong></p>
        <p class="mb-1"><strong>4 December 2026:</strong></p>
        <ul class="mb-2">
          <li>The AI Identifier classifier now combines three image backbones (BioCLIP 2.5-H, DINOv2-S and Meta DINOv3-S)
          with a classification head stored in 8-bit form. The AI Identifier accuracy tables above still describe the
          previous classifier.</li>
          <li>A Top match card gives the calibrated confidence of the top species and its genus, and updates when the
          location changes. The table keeps the relative shares across candidates.</li>
          <li>Visual comparison guides for 73 pairs of look-alike Neotropical butterflies, chosen by region of Ecuador
          where the forms differ, and a short note for pairs that photos alone cannot separate.</li>
        </ul>
        <p class="mb-1"><strong>27 October 2026:</strong></p>
        <ul class="mb-2">
          <li>Retrained the AI Identifier classifier with the same species and names, adding 28,318 research-grade
          iNaturalist photos of 667 species that GBIF files under another name (older genus combinations and
          spelling variants). On 78 held-out photos of such species, Species Top-1 rose from 53.85% to 71.79%. On the
          other test sets the change is within noise; the accuracy tables above show the new classifier.</li>
        </ul>
        <p class="mb-1"><strong>20 October 2026:</strong></p>
        <ul class="mb-2">
          <li>Collection sex prediction now reads only four narrow wing strips where males carry scent scales, with a
          small image network, instead of four wing crops and eight close-up tiles. Out-of-fold accuracy on 3,462
          specimens rose from 92.3% to 94.0% (Ithomiini 95.7% to 97.2%, Heliconiini 86.6% to 91.8%; species not seen
          in training 90.1% to 92.8%), and 1,828 predictions are now confident enough not to be marked Uncertain (was 1,592). It also gives a sex for
          specimens with a missing or damaged wing.</li>
          <li>Each specimen now shows an out-of-fold species prediction (from a model that did not see it in
          training) whenever one exists.</li>
          <li>Specimens photographed after the last release get species and sex predictions from the Database
          Manager, updated automatically after new photos are read.</li>
        </ul>
        <p class="mb-1"><strong>14 October 2026:</strong></p>
        <ul class="mb-2">
          <li>Retrained the AI Identifier classifier with the same species and names: iNaturalist photos and
          species-level examples count more in training, and species with fewer than 60 training photos received
          additional research-grade iNaturalist photos recorded before 8 September 2026. On 3,782 iNaturalist photos
          recorded after 7 September 2026 (2,260 butterflies, 1,522 moths) and not used for training, Species
          Top-1 rose from 84.29% to 86.83% (Top-5: 96.19%) with no location. On the 4,566 GBIF butterfly field
          photos, Species Top-1 rose from 85.74% to 87.25% (Top-5: 96.58%), and on the 9,750 moth photos from 85.15%
          to 85.52%. With a location, Species Top-1 on 3,694 butterfly field photos is 89.12% with
          the country and 89.74% with coordinates. On 797 photos of pinned moth specimens, Species Top-1 fell from
          71.14% to 68.51%.</li>
          <li>When no butterfly or moth is found in a photo, the identifier now uses the central part of the photo
          instead of the whole photo.</li>
          <li>A short note now appears when a photo looks like an egg, caterpillar or pupa, or like a specimen label or
          preparation. The note comes from a separate small classifier and does not change the names offered.</li>
          <li>Collection sex prediction now also looks at eight close-up tiles of the wing regions that carry male
          scent scales. Out-of-fold accuracy on 3,462 specimens rose from 90.2% to 92.3% (Ithomiini 94.0% to 95.7%,
          Heliconiini 79.7% to 86.6%; species not seen in training 85.5% to 90.1%), and 1,592 predictions are now
          confident enough not to be marked Uncertain (was 1,435), 98.0% correct in testing.</li>
        </ul>
        <p class="mb-1"><strong>29 September 2026:</strong></p>
        <ul class="mb-2">
          <li>Added about 8,000 moth species to the AI Identifier, mainly Erebidae, Sphingidae, Geometridae, Saturniidae,
          Crambidae and Noctuidae, trained with specimen and light-trap photos and about 102,000 research-grade
          iNaturalist moth photos recorded before 12 February 2026. Before, about two in three moth photos received a
          butterfly name. On 9,750 moth photos from iNaturalist observers not used for training, Species Top-1 is
          85.15% (Top-5: 96.86%) with no location and 87.94% with coordinates. On the 4,566 GBIF butterfly field photos,
          Species Top-1 is unchanged at 85.74% and Top-5 is 96.01% (was 96.23%); 0.39% of butterfly photos now receive
          a moth name. Hawkmoth genitalia preparations and label photos were removed from training, and the location
          prior now includes GBIF records of the moth species (on 3,694 butterfly field photos, Species Top-1 is 87.93%
          with the country and 88.66% with coordinates).</li>
        </ul>
        <p class="mb-1"><strong>27 September 2026:</strong></p>
        <ul class="mb-2">
          <li>Retrained the AI Identifier classifier with about 457,000 additional GBIF photos (research-grade
          iNaturalist observations and museum specimens recorded before 12 February 2026, up to 1,000 per species).
          On the GBIF field photos, Species Top-1 rose from 73.92% to 85.15% (+11.23 pp) and Top-5 from 92.05% to
          96.12% (+4.07 pp).</li>
          <li>Updated AI Identifier names to the current taxonomy, following Butterflies of America: 246 duplicate,
          misspelled or outdated species names were merged into their valid names (for example
          Agraulis vanillae is now Dione vanillae), and non-adult and mislabelled training photos were removed. Former names are shown next to
          renamed species. Accuracy is unchanged when test photos are scored under the same names.</li>
          <li>New location prior based on GBIF occurrence records dated before 12 February 2026 near where the photo was
          taken: GPS from the photo, a map pin, a country, or a region of Ecuador (Costa, Sierra, Oriente, Galapagos).
          The previous filter treated a missing checklist record as proof of absence, so choosing the correct country
          lowered accuracy. On 3,694 field photos from observers not used for tuning, Species Top-1 is 85.08% with no
          location, 87.87% with the country and 88.71% with coordinates. Rare species gain little. Photo GPS is read in
          your browser and is not uploaded.</li>
          <li>Retrained collection sex prediction on 3,462 specimens (was 1,220) and added predictions for 347 specimens
          without a recorded or with an uncertain sex. On the original 1,220 benchmark specimens, accuracy rose from 89.7%
          to 92.0%. A prediction is now marked Uncertain unless it has at least 85% confidence and a good track record for
          that species on other specimens; 1,435 predictions are not marked Uncertain (98.2% correct in testing).</li>
        </ul>
        <p class="mb-1"><strong>26 September 2026:</strong></p>
        <ul class="mb-2">
          <li>Collection predictions for verified dorsal/ventral pairs now use an attention model. On 314 held-out pairs,
          Species Top-1 rose from 92.04% to 95.22% (+3.18 pp) over averaging single-photo predictions across the two views.</li>
          <li>AI Identifier now crops photos with the current butterfly segmentation model, fixes 92 taxon names, and no longer guesses a location
          when none is selected. On the GBIF field photos, Species Top-1 rose from 67.50% to 73.37% (+5.87 pp) and Top-5
          from 85.59% to 92.05% (+6.46 pp), with the previous classification head.</li>
          <li>Retrained the AI Identifier classifier after correcting 558 training labels using their source captions.
          On the GBIF field photos, Species Top-1 rose from 73.37% to 73.92% (+0.55 pp); Top-5 is unchanged at 92.05%.</li>
        </ul>
        <p><strong>10 September 2026:</strong> Added joint dorsal/ventral features for taxonomic prediction
        in specimens with verified paired photos, retaining the previous method for other specimens.
        Species Top-1 accuracy reaches 91.33% (+0.85 pp, Top-5: 97.91%) and Subspecies Top-1 reaches 87.93%
        (+0.87 pp, Top-5: 97.33%), on a five-fold Sanger evaluation of 3,355 specimens with the geographic prior (Genus Top-1: 95.55%,
        Family Top-1: 99.32%). For uploaded photos, the model does not yet support combining dorsal and ventral photos of the same individual.</p>
        <p><strong>9 September 2026:</strong> Added out-of-fold sex predictions from separate ventral forewing and dorsal
        hindwing features, confidence scores and Uncertain labels.</p>
        <p><strong>6 September 2026:</strong> Retrained the taxonomic classification head with the expanded Butterflies of America
        dataset, retaining rare species down to single observations (covering 4,478 species and 4,958 subspecies).
        BioCLIP features are extracted from tight crops focused strictly on the wings, improving Species Top-1 accuracy
        to 91.6% (+1.4 pp, Top-5: 98.0%) and Subspecies Top-1 to 85.7% (+1.0 pp, Top-5: 96.5%).</p>
        <p><strong>3 September 2026:</strong> Updated wing segmentation to reduce crops of envelopes and color charts,
        improving Species Top-1 by +1.0 pp and Genus Top-1 by +0.8 pp. Corrected taxonomic synonyms, spelling variants,
        and eliminated 315 invalid placeholder classes (such as <em>NOT_FOUND</em>), lifting overall Subspecies Top-1 by
        +0.7 pp (84.0% → 84.7%) and Species Top-1 by +0.5 pp (89.7% → 90.2%).</p>
        <p class="text-muted mb-0"><strong>This is an AI suggestion, not a definitive identification.</strong></p>
      </div>
    </div>
  </div>
</template>

<style scoped>
@media (pointer: coarse) {
  .about-btn { display: inline-flex; align-items: center; min-height: 44px; }
}
</style>
