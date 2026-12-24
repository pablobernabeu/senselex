# Open issues

Findings from the audits of September and December 2026 that are not resolved,
each with its severity and the reason it was deferred. Resolved
findings are in `CHANGELOG.md`.

## Major

The word banks cannot yet be rebuilt with the package versions used to build
them. `data/build_wordbanks.py` wrote `web-static/words.js` in July 2026 without
recording its package versions. `data/requirements.txt` now pins the versions
installed on 23 September 2026, but only the direct dependencies, and nothing
shows they match the July build. The validation does not depend on a rebuild,
because it reads the committed `words.js`. Deferred: rebuild the banks with the
pinned versions, compare with the committed file and add a lock that also
covers the dependencies' own dependencies.

The word banks lack some kinds of content word: most German nouns, Greek words in
-ς and, in several languages, some of the commonest words, so that the Russian
bank stops at Zipf 5.38. `data/README.md` describes the gaps and their likely
causes. Deferred to the same rebuild, which should restore capitals, ß and final ς
before the lemma check and use stopword lists that hold function words only.

A study link opens the page's own starter set. A list built or edited in one
browser reaches other devices only through an exported dataset, the jsPsych
export or a hosted copy of the page whose starter set has been changed.
Deferred: loading an item list named in the link needs a file format and a check
of what the link may load.

Items appear in the order of the word list, the same for every participant, in
the browser edition and in the exported experiment, so practice and fatigue are
confounded with position. The words drawn by the builder are in order of
frequency. Deferred: a shuffle seeded by the participant code needs the position
stored with each rating, which changes the export formats.

A record that the Atlas refuses, such as a rating of a concept it does not hold,
holds up the whole batch it is in and the batches after it, from a study link
and from the field client. Deferred: setting aside only the refused records
needs the server to name them in a form that a client can read.

A rating changed after it has reached the Atlas is corrected on the device only,
even if the page still counts it as waiting because the answer was lost. The
Atlas keeps the first value, and the page does not say so. Deferred: sending
corrections needs a rule for revisions in the Atlas.

The Atlas has no export of individual ratings or naming responses, only of
aggregated sensorimotor norms. Deferred: such an export needs a decision on who
may read it, since the read routes need no token.

The Atlas has no route for listing, excluding or deleting ratings, so removing
fabricated ratings, or those of a participant who withdraws, means editing the
database. It also counts records and not people, so several records sent by one
participant for one word count as several raters. Deferred: excluding a
participant needs a rule for what the published norms then report, and one
rating per participant and word needs the same rule for revisions as above.

The norms view and both CSV exports of the browser edition take in every rating
of a language whatever its `source`, and the files do not state it, so imported
ratings from a language model cannot be told from those of people. Until this
changes, such ratings belong in a separate browser profile. Deferred: a `source`
column and a filter change the export formats.

## Minor

A session that is reopened starts at the first item and not at the first one left
to answer, so a participant who returns has to press 'Next' through the items
already done. Deferred: whether to skip them, which also hides them from a
participant who returns to check an answer, is a matter of design.

A crash can still lose an import or a word or language just added, and one soon
after 'Reset everything' can bring back what the reset removed, because the browser
writes local storage to disk with a delay and the journal holds only the answers
given on the page. The remedies are to import or add again and to reset again.
Deferred: keeping the whole dataset in IndexedDB would settle both, but it changes
how every part of the page reads its data.

The instructions, channel labels and buttons are in English only. Deferred:
translations need validated wording in each language.

The length of a name counts words separated by spaces, so a name in a script
without spaces, such as Chinese, counts as one word. Deferred: a segmenter for
those scripts would be needed.

The Atlas does not store words recorded as unknown or the release with which a
rating was made. The browser edition keeps both on the device, and a study link
with an Atlas address submits only ratings. Deferred: add both to the Atlas
schema and the sync format.

No JavaScript linter or formatter is configured. The project has a
zero-dependency rule, and ESLint or Prettier would add development dependencies.
The code follows one style by hand, and the ci workflow checks that every
script except `validation/run_panel.workflow.js` passes `node --check`. That
file is an archived workflow body with a top-level `return`, which only its
runtime accepts. Deferred: whether to accept a pinned development dependency for linting
is the maintainer's decision.

The Docker base-image digest goes out of date with each security release of
Node or Alpine. Pinning it for reproducibility also pins the operating-system
packages in the image. Dependabot proposes the new digest of `node:24-alpine`
in a weekly pull request (`.github/dependabot.yml`). Deferred: each such pull
request needs a review and a merge, and its fixes reach users of a released
image only with the next release.
