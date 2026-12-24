# Changelog

All notable changes to SenseLex are recorded here, in the format of
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow
[Semantic Versioning](https://semver.org/). Anything that can change a computed
norm, an export, the rating instrument or a reported number is listed with its
reason.

## [Unreleased]

## [0.3.1] - 2026-12-24

### Upgrading from 0.3.0

- A dataset stored in a browser by 0.3.0 opens as before. On a study link with an
  Atlas address but no `STUDY_ID`, a returning participant whose ratings 0.3.0 had
  all submitted is asked for the same words again, because those ratings do not say
  which Atlas they went to. The Atlas then holds two ratings of a word from one person, so let
  running studies of this kind finish before upgrading the page.
- The Atlas does not start when `PORT`, `SENSELEX_MAX_BODY_BYTES`,
  `SENSELEX_RATE_WINDOW_MS`, `SENSELEX_RATE_MAX` or `SENSELEX_MAX_PAGE_SIZE` is
  anything but a whole number in digits. It read `1e6` as 1 and `60s` as 60. All
  must be at least 1, except that `PORT` and `SENSELEX_RATE_WINDOW_MS` may be 0. A
  window of 0 turns the rate limit off, as before.
- Codability can change where two participants typed the same name with
  differently composed accents, typed `constructor` or left the name blank (see
  'Fixed'). The mean length in characters is now counted in Unicode's composed form
  (NFC), so it can also change for any name stored in another form.
  The Atlas refuses a blank name, so a 0.3.0 field client that has queued one
  cannot sync until that response is taken out.
- Records made on a study link with an Atlas address have a new field, `atlas`,
  which is also a new last column of the trial-level CSV, and naming skips have
  `cue`.

### Fixed

In the browser edition:

- The study builder opens. Its language menu began on Basque, the first name in
  the alphabet, which has no word bank, and for a language without a bank the
  page hides the builder with the menu inside it. No draw from a word bank was
  therefore possible in 0.3.0. The menu now lists only the languages that have a
  bank.
- Two tabs of the browser edition no longer erase each other's data. Each change
  first takes in what other tabs have stored.
- A crash of the browser no longer takes the latest answers along. Browsers write
  the page's storage to disk with a delay. When Chromium was killed during a
  session with a rating every second, it lost up to 47 of 50 ratings. The page now
  also writes each answer to a journal in IndexedDB, at once, and puts back what
  is missing when it is next opened in that browser.
- A submission that the server never answers ends after two minutes and is tried
  again. It held up all further submission until the page was opened again.
- A failed save, for example when the browser's storage is full, is reported on
  every tab until a save succeeds. The warning appeared for a few seconds on
  'Build & manage' only, and an import that was not stored reported success.
- An entry off the scale, such as 6 or 2.37, is refused with a message in the
  browser edition, the exported experiment and the jsPsych plugin. All three
  dropped a value outside 0 to 5 and stored a blank, which means 'not judged',
  and accepted values between half points. The plugin is version 2.0.2.
- A study link with a `STUDY_ID` or an Atlas address counts only the answers given
  in its own study. A person who had taken part in an earlier study in the same
  browser and language was told at once that every item was complete, and nothing
  was sent.
- Ratings waiting for the Atlas of one study are no longer sent to that of
  another whose link is opened next.
- The page no longer says that all ratings have been submitted when some were made
  before the link of the study named an Atlas. It says that these are stored on
  the device only, because the participant had not been told that they would be
  sent.
- A rating saved while others are being submitted is sent as soon as that ends. It
  waited 15 seconds, and a participant who left meanwhile took it along. So did
  the ratings waiting when the connection returned during a failing attempt.
- A second tab no longer submits the old value of a rating corrected before it was
  sent.
- A double press on 'Don't know this word' or 'No name given' marks one word. It
  marked the next one too, which nobody had read. The exported experiment and the
  jsPsych plugin had the same fault.
- An item answered in one tab can no longer be recorded as unknown in another.
- The message at the end of a study link's session is updated when the last
  ratings arrive or are refused. It kept saying that they were still being
  submitted.
- Two words that share a concept id, such as Hindi दिन and देना, are named apart.
  The name given to the second replaced the first. In 0.3.0, this affected one
  pair of the Hindi starter set and 52 of the 681 words of the Hindi bank.
- The starter set has the same order in every browser. It depended on the
  browser's language, most of all for Mandarin, Finnish and Korean words. The
  times in the exports show the order in which a participant rated. A new
  participant code starts at the first item instead of where the last person
  stopped.
- 'Import dataset (JSON)' checks every record, leaves out those that the page
  cannot use and says how many and why. One such record could leave the page
  unable to open or put values off the scale into the norms. A browser left in
  that state opens again. A participant code given as a number is read as text,
  and a record that a file holds twice comes in once.
- A warning under 'Build & manage' stays until the next message. It vanished after
  a few seconds.
- In Explore, a naming response imported without a cue counts with the others of
  its concept when only one cue is known for it.
- Explore, the CSV downloads and both exports include what other tabs have
  saved, and the first save after a failed one keeps it.
- Unsaved entries are kept when the browser announces its voices late. The item
  was drawn again and lost them.
- 'Remove' takes out the entry of its own row when two entries share a word.
- In Explore, sorting by dominant modality works when a word has none, and the
  number of participants is that of the words shown.
- The exported jsPsych experiment shows a word listed twice once. One person's
  two ratings counted as two raters.
- 'Read aloud' in the naming task reads a word drawn from a word bank in the
  word's own language. It read every cue with an English voice.

In the Atlas and the field client:

- A database that is locked, full or read-only gives an error `500` instead of
  ending the server.
- The CSV export reads the norms in one query. It took a time that grew with the
  square of the number of words, and the server answered nothing else
  meanwhile.
- A request body that is not valid UTF-8 is refused with `400`. Each of its
  accented letters was stored as the same replacement character.
- An oversized body sent in chunks is answered with `413`, not cut off.
- Stopping the server closes the database, so that the database file alone holds
  all the data. The latest could be left in the file ending in `-wal`. An upload
  that has stalled holds up the stop for three seconds at most.
- A naming response whose name is blank is refused with `422`, and one already
  stored no longer counts. It counted as a name of its own and lowered the
  agreement of its concept.
- Naming responses that differ only in how Unicode composes an accent count as
  one name, and the name `constructor` no longer leaves the agreement of its
  concept blank. Both hold in the browser edition too.
- The field client no longer drops a naming response that has the same `clientId`
  as a rating already sent, however far apart the two are in the queue. It halves a
  batch that the server finds too large, and it replaces an empty `clientId` with a generated one.
- `length` in a naming response may be up to 256, the most words that a name can
  hold. The field client could queue a response that the server then refused.
- Once other origins are allowed, every answer carries `Vary: Origin`, so that a
  shared cache does not give one origin the answer meant for another.
- A malformed escape in an address gives `400` instead of `500`.
- The Atlas page shows only the norms of the language chosen, whichever answer
  arrives last, and submits ratings when it is opened over plain HTTP.
- The Atlas page's 'Submit rating' stores a rating once when it is pressed twice
  or again after a lost answer. Each press made a new `clientId`. Its 'Raters'
  column shows the number of records instead of '[object Object]', and its table
  shows a rating just contributed instead of a copy up to a minute old.
- The Atlas trims the `word` of a rating and stores it in Unicode's composed form
  (NFC), so that a stray space or a differently composed accent does not split a
  word's norms. Ratings already stored are not changed.
- Fractional or very large `limit` and `offset` values are read as whole numbers
  within bounds. They were answered with `500`.

In the validation:

- The scripts sort in a fixed locale. On a computer set to Czech or Lithuanian,
  for example, the word sample came out in another order.
- `npm run verify` reports an output that its script no longer writes, says
  which steps were skipped and accepts a relative `SENSELEX_DATA_DIR`.
- `validation/audit_panel_transcripts.mjs` finds a term at the start of a line.
  `validation/README.md` says which of its results this leaves in doubt.
- `validation/human_benchmark.mjs` keeps both copies of a response that the
  Lancaster trial-level file holds twice (227 responses to 67 words). The second
  copy overwrote the first. With the rule that the published rater counts
  follow, the first copy counts for perception and both for action, and the
  published means are reproduced for 39,681 of 39,707 words instead of 39,617.
  Only the 26 words whose action means belong to another word still differ. The
  estimated reliabilities of Study 2 move by less than .001, and the direct
  checks beside them by up to .013. The number of raters needed for .80 and .90
  stays the same on every channel. No word of the simulated panel is concerned, so
  no result of the panel changes.

### Added

- `test/browser-sessions.test.js` runs whole rating sessions in Chromium, Firefox
  and WebKit, in English and in Hebrew, through a lost connection and a closed
  browser, and compares the ratings stored, exported and received with those
  entered. `npm run sessions` writes the comparison to
  `validation/browser-sessions-results.json`.
- `npm run crash` kills the three browsers during a rating session, opens them
  again and writes the number of ratings lost to
  `validation/browser-crash-results.json`.
- `validation/human_sensitivity.mjs` repeats Study 2 with Spearman's ρ, for the
  derived measures, for abstract and concrete words and with each rater's own
  level taken off, sets the simulated panel beside groups of people and repeats
  the correction for attenuation in Spearman's ρ.
  `validation/criterion.mjs` adds intervals for the corrected correlations and
  the reduction of the gap, Cohen's κ for the dominant modality and the number
  of people the panel is worth. These additions change no figure reported before.

### Changed

- The trial-level analyses need about 1.5 GB of memory instead of 6 GB.
- The documentation describes the gaps in the word banks. The German bank holds
  few nouns, the Greek bank no word in -ς, and the Russian bank stops at Zipf
  5.38.
- During collection, the browser edition shows the rater only the item's position
  and the number done. It also showed the concept id, which for a core word is
  its English translation, the concreteness and the frequency, which could sway
  a rating. They remain listed under 'Build & manage'.

## [0.3.0] - 2026-11-22

Archived at https://doi.org/10.5281/zenodo.24449444.

### Upgrading from 0.2.0

- The browser edition's Explore tab updates the codability table when a concept
  has one naming response, leaving that concept's agreement blank. Such a
  concept made the table keep its previous rows, possibly another language's.
- A rating or naming response, or a sync holding one, whose `participantRef`
  names a new participant in a language not yet created gets `422` (`Unknown
  language or concept`) instead of `500`, so a study link reports such ratings
  as refused.
- A rating or naming response that is not stored, because it names an unknown
  concept or repeats a stored `clientId`, no longer adds its participant to the
  Atlas's database.
- The column descriptions in the Atlas's metadata export give the rounding to
  three decimals and the leading apostrophe on formula-like values. They say
  that exclusivity depends on the number of perceptual channels instead of
  being bounded by it.
- When `NODE_ENV` is `production`, as in the Docker image, `senselex serve`
  writes a warning to stderr at start-up while `SENSELEX_ADMIN_TOKENS` is unset
  or empty, since any write token can then change languages and concepts.
- When wordfreq is missing, `data/build_wordbanks.py` points to
  `data/requirements.txt` or `wordfreq[cjk]`, which include MeCab and jieba for
  Korean and Chinese. The 0.2.0 command asked for `ja` and `ko` extras, which
  wordfreq does not define, so it installed wordfreq without MeCab or jieba.
- `data/build_wordbanks.py` expects Thai words in Thai script. It expected Latin
  script, so a wordfreq build with a Thai list would have yielded a Thai bank of
  Latin-script tokens only. The pinned wordfreq 3.1.1 has no Thai list, so the
  committed banks are unchanged.
- The jsPsych plugin `senselex-rating`, standalone and exported, is version
  2.0.1, which jsPsych 8 records with every trial as `plugin_version`. Both
  copies now write the word, the direction and the language (its code in the
  plugin, its name in the export) into the page as text, as described under
  'Security'. The fix changes no parameter or data field, so only the patch
  number rises.

### Changed

- The browser edition's on-screen messages match its behaviour. A study link's
  status reads 'nothing waiting to be submitted' instead of 'all submitted' and
  its Prolific notice says that a return link appears when every item is done.
  The prompt for a participant code and the warning for an invalid concept id
  say that combining marks such as Devanagari vowel signs are not allowed. The
  message after loading the sample of ratings says to choose English in Explore,
  and the message after a draw from a word bank points to Collect, since Explore
  lists a word only once it has been rated.

### Security

- With `SENSELEX_ADMIN_TOKENS` set, `POST /v1/languages` and
  `POST /v1/concepts` accept only the admin tokens it lists and refuse a write
  token with `403`, so a study link's token, which participants can read,
  cannot change languages or concepts. The measurement routes accept either
  kind of token. A token in both lists is an admin token, and `senselex serve`
  in production reports such tokens by their audit-log ids.
  `SENSELEX_API_TOKENS` stays required in production.
- The Docker image is based on Node 24.22.3 and Alpine 3.24.4, with the fixes
  of the Node security releases of 21 October and 11 November 2026.
- The browser edition's 'Download norms (CSV)' and 'Download trial-level
  ratings (CSV)' write a cell that begins with `=`, `+`, `-`, `@`, a tab or a
  carriage return with a leading apostrophe, as the Atlas's CSV export does,
  and quote a cell that holds a carriage return. In 0.2.0, a spreadsheet ran
  such a cell as a formula, so the word `-ness` showed as an error, and a value
  from an imported dataset, such as a participant code, or from a study link's
  `STUDY_ID` or `SESSION_ID` could run as a formula. The apostrophe stays in
  the file, so R and pandas read it as part of the value.
- The CSV that the browser edition's jsPsych export offers the participant puts
  the same apostrophe on such a cell. In 0.2.0, the export left this file to
  jsPsych's own CSV writer, which writes such a cell as it is, so a spreadsheet
  could run a word or concept id from the item list, such as `-ness`, as a
  formula. The file keeps that writer's columns and values but quotes only the
  cells that need it.
- The jsPsych plugin and the browser edition's jsPsych export show the word,
  and the export the language name, as text. A word holding `<` or `&` now
  shows as written, and an item list or dataset from someone else can no
  longer add markup to the experiment.

### Documentation

- Study 3 is described as exploratory. Version 0.2.0 called it preregistered
  and said that its plan was made public before any rating was collected. The
  plan was written and pushed by an AI coding assistant without the
  maintainer's review and was never entered in a registry, and the repository
  dates the collection only by the assistant's own records. A new section of
  `validation/README.md`, 'Status of the plan', sets out what the record shows
  and the plan's further limitations. `README.md`, the header of
  `validation/rater-prompt.md`, the comments in the validation scripts and two
  messages that the scripts print are corrected to match. `PREDICTIONS.md`, the
  prompt itself, `raters.json` and the names of the output fields are
  unchanged.
- The README documents the Atlas's HTTP API route by route. It warns that
  `seed` replaces any language or concept with the same code or identifier and
  writes invented ratings and naming responses that enter the norms and
  exports. It says that the field client sends its queue to the Atlas only when
  the host application calls `sync()`. It also says that the only store that
  comes with the field client keeps the queue in memory, so queued records do
  not survive a restart, and that the suite includes no persistent store or
  packaged desktop application. It says that, in the Atlas's CSV export, the
  leading apostrophe on a cell that would read as a spreadsheet formula, such as
  the word `-ness`, stays in the file, so R and pandas read it as part of the
  value. It says that, without the Lancaster trial-level file, `npm run verify`
  skips `human_benchmark.mjs` and reruns `criterion.mjs` on the committed
  `human-benchmark-results.json`.
- `SECURITY.md` says that input validation refuses unknown rating dimensions and
  drops other unrecognised fields, and it describes what the audit log records
  and that the log is not tamper-evident. It says that the server does not
  itself refuse requests from other origins, so a cross-site form or
  `text/plain` POST still reaches it and is processed. It also says that
  clients behind a reverse proxy share one rate-limit allowance.
- The jsPsych README, the browser edition's README and its help text say that
  the exported experiment reads `PROLIFIC_PID` and the `cc` code and sends
  nothing to the researcher, offering the participant a download of their data
  instead. The help text adds that it does not record `STUDY_ID` or
  `SESSION_ID`. The browser edition's README documents its export formats and
  what a study link needs from an Atlas.
- The browser edition's help text describes the Explore table, its filters
  (which the norms CSV ignores), pasted item lists and the languages without a
  word bank. It says that the study builder draws the same words for the same
  settings and that every participant sees the items in list order.
- The word-bank build instructions give the packages that Korean and Chinese
  need, the Stanza model download step and the file names of the profanity
  lists.
- `validation/README.md` describes the panel's word lists, dataset and result
  files and the pilot's files. It warns against importing the panel's dataset
  beside human English ratings. It says which study-related terms the
  transcript audit found in every rater call's context, such as
  'preregistration' in the git status. It no longer says that the audit
  confirms that this context held no prediction, no pilot result and no
  Lancaster value, since a search for these terms does not by itself show this.
- `validation/README.md` documents the verify-trial workflow, which reruns the
  whole validation with the Lancaster trial file on GitHub's runners. Its first
  run reproduced every committed output byte for byte,
  `human-benchmark-results.json` included.
- The citations in the code comments were checked against their published
  records and corrected where they differed. The Lancaster scale's zero anchor
  is quoted verbatim. A Lancaster list is given as 48 test words in 58 items,
  and the jsPsych plugin's header says which parts of its procedure follow
  Lynott et al. (2020) and which depart from it. The note on the Lancaster
  trial-level file says that the data were reissued on OSF as a corrected file
  beside the original, not revised in place. The note on the Brysbaert norms
  says that the forms that look inflected are ones the authors kept as lemmas.
  'Majid and colleagues' is named as Majid et al. (2018,
  https://doi.org/10.1073/pnas.1720419115).
- The pilot's three outputs that no current step reads stay in
  `validation/pilot/` as the pilot's record, and `validation/README.md` says so.
  The item on them is gone from `ISSUES.md`.
- `CITATION.cff` no longer gives an affiliation for the author, as the citation
  files of the author's other packages do not.
- `README.md`, `data/README.md`, `web-static/README.md` and the page's licence
  text say that Brysbaert, Warriner and Kuperman license their concreteness
  ratings under Creative Commons Attribution-NonCommercial-NoDerivs 3.0
  Unported, as their download page, now offline and linked in an archived copy,
  stated. They say that the word banks reproduce the mean ratings for a
  selection of words unaltered, that these values remain under that licence and
  that neither the MIT licence nor the wordfreq licence covers them. The header
  that `data/build_wordbanks.py` writes names both licences. The documentation
  said that the norms were offered freely for research and carried no formal
  open licence.

## [0.2.0] - 2026-10-09

This version was not released as a package. The browser edition on main
stamped its records 0.2.0 from 2026-10-09 until 0.3.0.

This release uses the wording of the Lancaster Sensorimotor Norms rating screens
(Lynott et al., 2020) on every rating surface, records a word the rater does not
know and adds three validation studies: a reproduction of the Lancaster norms
from their trial-level ratings, an estimate of how many raters a norming study
needs on each channel and a preregistered panel of twelve simulated raters who
each rated 300 English words.

### Upgrading from 0.0.1

#### Changed results

- The rating task (browser edition, jsPsych export and plugin, Atlas form) uses
  the Lancaster wording, with 'Head excluding mouth', and asks for 0 rather than
  a blank for a channel not experienced (blanks are still accepted). Check
  before pooling ratings across wordings.
- The browser edition's collection screen offers 'Don't know this word' ('No
  name given' when naming), which records the item as unknown, beside 'Next'
  (formerly 'Skip'), which records nothing. Unknown items stay out of the norms
  and out of Atlas submissions.
- The jsPsych plugin `senselex-rating` (standalone and exported) is version
  2.0.0, with a 'Don't know this word' button, and every trial records
  `dont_know`. No parameter hides the button or restores the 1.0.0 row labels.
  The standalone plugin's `preamble` can restore the 1.0.0 instruction.
- In `validation/`, `raters.json`, `words-sample.json`, `results.json`,
  `llm-norms-eng.csv`, `senselex-llm-validation-dataset.json` and
  `criterion-results.json` hold the 300-word panel's sample, ratings and
  results. The pilot's files are in `validation/pilot/`, unchanged, with
  `-pilot` added to each name.
- `validation/compute.mjs` fills the `n_records`, `n_<channel>` and
  `n_perceptual_channels` columns of `llm-norms-eng.csv`, which were empty or 0
  because it passed a record count where the export expects per-channel counts.
  The pilot's copy in `validation/pilot/` keeps the defect.
- `validation/criterion.mjs` tests the preregistered hypotheses H1, H1b, H2 and
  H3 on the confirmatory words, reading blank channels as 0 in a sensitivity
  analysis. Agreement with the Lancaster norms on all 300 words, the analysis
  behind the pilot's main result, is exploratory.
- `validation/compute.mjs` reports the panel's single-rater reliability per
  channel, estimated as for the Lancaster raters. It no longer computes the
  measures reported for the pilot, namely the twelve-rater split-half
  reliability, the mean inter-rater correlation and the correlations with
  concreteness (see `validation/pilot/results-pilot.json`).
- `validation/sample_words.mjs` draws 300 words, six concreteness bands of 50,
  from the English word bank's words in the Lancaster norms with a Zipf
  frequency above zero, keeping the 54 pilot words that pass. It no longer
  regenerates the pilot's 60-word sample.
- The simulated-rater prompt (`validation/rater-prompt.md`) uses the Lancaster
  wording, asks for whole numbers and offers a 'don't know' response.
- The browser edition's sample of ratings ('Load a sample of ratings') rates
  every channel, with 0 where a word is not experienced, so its norms change.

#### Changed interface

- The minimum Node release is 22.13 instead of 22.5. It is the first 22.x
  release that provides `node:sqlite` without the `--experimental-sqlite` flag.
- On a browser edition study link with an Atlas address, a session finishes only
  once the participant has rated at least one word, whichever task is selected,
  since only ratings are submitted.
- Under `docker compose`, `SENSELEX_AUDIT_SECRET`, `SENSELEX_MAX_BODY_BYTES`,
  `SENSELEX_MAX_PAGE_SIZE`, `SENSELEX_RATE_WINDOW_MS` and `SENSELEX_RATE_MAX`
  set in `.env` take effect. Remove them from `.env` to keep the defaults.
- The validation scripts stop on a Lancaster file that fails OSF's published
  SHA-256 checksum and on incomplete, duplicated or non-numeric input, such as a
  renamed column or a sample word absent from the Lancaster norms.
- `validation/sample_words.mjs` needs the Lancaster norms file and the pilot
  sample in `validation/pilot/`. `validation/compute.mjs` needs
  `provenance.runDate` in `raters.json` and no longer reads
  `SENSELEX_VALIDATION_TIMESTAMP`. `validation/criterion.mjs` needs
  `human-benchmark-results.json` and the pilot's raters and criterion results in
  `validation/pilot/`.

#### Changed output

- The browser edition's long-format CSV export ends with a new `app_version`
  column, and its dataset JSON, which the exported jsPsych experiment also
  writes, adds `exportedWith`, `appVersion` on records saved from 0.2.0 and a
  `skips` list of items recorded as unknown.
- `validation/criterion-results.json` gives agreement on all words in
  `exploratory.allWords` instead of the top-level `criterion` block, with
  renamed keys such as `perChannel` for `perDimension`, and no longer has
  `machinePanel`.
- The exported validation dataset (`senselex-llm-validation-dataset.json`)
  identifies records as `panel-<rater>-<CONCEPT>` instead of
  `llmval-<rater>-<CONCEPT>` and dates them with the panel's collection date.
- `validation/compute.mjs` prints the record counts and each channel's
  single-rater reliability instead of the full results, which it writes to
  `validation/results.json`.

### Added

- The panel of twelve simulated raters (model `claude-opus-5-5`), each rating
  five lists of 60 English words in separate calls: the word lists
  (`make_lists.mjs`, `panel-lists.json`) and the collection script
  (`run_panel.workflow.js`). The ratings in `raters.json` were committed before
  any analysis ran.
- `validation/PREDICTIONS.md`, the panel's hypotheses, sample and analysis plan
  with Amendment 1, as made public on the `prereg-panel-300` branch on 22
  September 2026, UTC (commits 668d017 and ab874da), before any rating was
  collected. The amendment, informed by the human trial-level data and by no
  machine rating, fixed the size of the split halves for H2 and added H1b. The
  copy of `validation/rater-prompt.md` made public with it lacks the prompt's
  final paragraph, on returning answers, giving null ratings for an unknown word
  and using no other tool. The preregistered collection script and the file in
  this release hold it. H2 and the H1b reliabilities use the confirmatory
  words, as the plan's text says, where its analysis script used all 300 words.
  Following the text was decided after data collection.
  `validation/criterion.mjs` reports the script's computation as exploratory,
  and both reach the same verdicts.
- `validation/panel-transcript-audit.json`, written by
  `validation/audit_panel_transcripts.mjs`, records for each of the 60 rater
  calls the tools offered, the tools called and the kinds of context received.
  The calls, preregistered as calls without tools, ran as subagents of an AI
  coding assistant with its standard tools and context available. Each made
  exactly one tool call, the one that returns its answers.
- `validation/panel-vs-human.json`, written by `validation/criterion.mjs`, holds
  the per-word panel and human means.
- `validation/human_benchmark.mjs`, which writes
  `validation/human-benchmark-results.json`, reproduces the published Lancaster
  means from the trial-level ratings, estimates human single-rater reliability
  and gives the number of raters per word a new study needs to reach a target
  reliability on each channel.
- `npm run verify` reruns the validation in a scratch copy and checks each
  output against the committed file. Without the Lancaster trial-level file, it
  skips the human benchmark, and `npm run verify -- --require-trial` makes that
  a failure.
- `npm run validate` reruns the validation analyses in place.
- `.node-version` records Node 24.12.0, the release that produced the committed
  validation results.
- `data/requirements.txt` pins the direct Python dependencies for rebuilding the
  word banks. The committed banks were built with unrecorded versions, so a
  rebuild may not reproduce `web-static/words.js` exactly.

### Changed

- The standalone jsPsych plugin takes a new optional `dont_know_label`
  parameter, the label of the button that records a word as unknown (default
  'Don't know this word').
- The browser edition shows its release. The Atlas stores no release, so
  ratings submitted to it under the two wordings can be told apart only by when
  they arrived.
- The validation scripts read the Lancaster files from `SENSELEX_DATA_DIR` when
  it is set, and from `validation/` otherwise.
- The Docker base image, `node:24-alpine`, is pinned by digest.

### Fixed

- The jsPsych experiment that the browser edition exports now starts: it loads
  the browser bundles of jsPsych 8.3.0 and plugin-html-button-response 2.1.0,
  with integrity hashes. Unlike the browser edition, it lets a participant mark
  every word as unknown and still reach the Prolific return link, so check the
  data before approving a submission.
- On a study link, a participant who does not know a word can reach the
  completion screen and the Prolific return link by recording the word as
  unknown, provided they answer at least one other item (for a link with an
  Atlas address, see 'Changed interface').

### Documentation

- The README and the browser edition's help text say that the browser edition's
  exports carry no licence, unlike the Atlas's export, and that
  `web-static/words.js` is not covered by the MIT licence. They and the file's
  header say that it keeps the CC BY-SA 4.0 licence of the wordfreq data behind
  its frequencies and that its English concreteness values keep their authors'
  terms.
- The READMEs and help texts no longer say that data exported from the browser
  edition or a jsPsych experiment can be loaded into the full Atlas, which has
  no import for them, or that the Atlas form can play an audio prompt. The
  jsPsych README says that a rated plugin trial passes the Atlas validators once
  its fields are mapped to the Atlas's names.
- `.env.example` says that Node does not read `.env` by itself and how to load
  it without Docker.
- `validation/README.md` has a codebook and step-by-step reproduction
  instructions.

## [0.0.1] - 2026-09-22

First public release, archived at https://doi.org/10.5281/zenodo.22905874. Its
`package.json`, `CITATION.cff` and `docker-compose.yml` gave the version as 0.1.0
in error. Anything labelled 0.1.0 is this release, which is why the version
after it is 0.2.0.

[Unreleased]: https://github.com/pablobernabeu/senselex/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/pablobernabeu/senselex/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/pablobernabeu/senselex/compare/1cf6bd9...v0.3.0
[0.2.0]: https://github.com/pablobernabeu/senselex/compare/v0.0.1...1cf6bd9
[0.0.1]: https://github.com/pablobernabeu/senselex/releases/tag/v0.0.1
