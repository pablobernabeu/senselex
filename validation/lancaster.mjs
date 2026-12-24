// The two Lancaster Sensorimotor Norms files the validation scripts read, in one
// place: where they are kept, where to fetch them, and the SHA-256 that OSF
// publishes for each. OSF files can be revised in place, and the trial-level
// data have already been reissued once, as a corrected file beside the original
// (marked 'UPDATED', 27 June 2024), so every script checks the checksum before
// using a file, and a mismatch stops the run before it can produce different
// numbers under the same name.
//
// The files are not redistributed here: they carry their own citation and terms
// (Lynott et al., 2020, https://osf.io/7emr6/). Keep them in SENSELEX_DATA_DIR,
// outside any folder a cloud client synchronises, since the trial file is 1.4 GB.
// The direct storage addresses below are used because the short
// https://osf.io/download/<id>/ links have been seen to return an empty file.

import process from 'node:process';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ACTION_DIMENSIONS, ALL_DIMENSIONS, PERCEPTUAL_DIMENSIONS } from '../src/domain/dimensions.js';

const here = dirname(fileURLToPath(import.meta.url));

/** Directory holding the Lancaster files: SENSELEX_DATA_DIR, else this folder. */
export const DATA_DIR = resolve(process.env.SENSELEX_DATA_DIR || here);

/** The suite's name for each of Lancaster's eleven channels. */
export const DIMENSION_OF = {
  Haptic: 'touch', Auditory: 'hearing', Olfactory: 'smell', Gustatory: 'taste',
  Visual: 'vision', Interoceptive: 'interoception', Mouth: 'mouth_throat',
  Hand_arm: 'hand_arm', Foot_leg: 'foot_leg', Head: 'head', Torso: 'torso',
};

/** Local name, OSF name, published SHA-256 and storage address of each file. */
export const LANCASTER_FILES = {
  norms: {
    local: 'lancaster-sensorimotor-norms.csv',
    osfName: 'Lancaster_sensorimotor_norms_for_39707_words.csv',
    sha256: '445d363fb1f9f3e50b86d88e2f46cdc9a22b5dd8a713ce4e7be2a773d57f43c5',
    url: 'https://files.de-1.osf.io/v1/resources/rwhs6/providers/osfstorage/5cc2d6441906ec0017056ba8',
  },
  trial: {
    local: 'lancaster-trial-ratings.csv',
    osfName: 'Individual_participant_ratings_all_items_sensorimotor_norms_for_39954_words.UPDATED.csv',
    sha256: '3f418ae3a8234a8377f1a6c4cac1afd7ea3e5bd481705fe407997617d3ee7a65',
    url: 'https://files.de-1.osf.io/v1/resources/rwhs6/providers/osfstorage/667d8a53f112ce02e78a6034',
  },
};

/**
 * Path to a Lancaster file after checking that it exists and matches its
 * published checksum. Exits with the fetch command, or with both digests, if not.
 * @param {'norms' | 'trial'} key
 * @returns {Promise<string>} absolute path
 */
export async function verifiedLancasterPath(key) {
  const spec = LANCASTER_FILES[key];
  const path = resolve(DATA_DIR, spec.local);
  if (!existsSync(path)) {
    process.stderr.write(`Missing ${path}\nFetch it with:\n  curl -L -o "${path}" "${spec.url}"\n`);
    process.exit(1);
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const digest = hash.digest('hex');
  if (digest !== spec.sha256) {
    process.stderr.write(`${path} does not match the published ${spec.osfName}\n  got      ${digest}\n  expected ${spec.sha256}\n`);
    process.exit(1);
  }
  return path;
}

/**
 * Split one CSV line into cells, honouring double-quoted fields and doubled
 * quotes inside them.
 * @param {string} line
 * @returns {string[]}
 */
export function parseCsvLine(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { cells.push(cur); cur = ''; } else cur += ch;
  }
  cells.push(cur);
  return cells;
}

/**
 * Column positions by name, failing loudly if any expected column is absent, so
 * that a reordered or renamed release cannot be read into the wrong fields.
 * @param {string[]} header
 * @param {string[]} names
 * @returns {Record<string, number>}
 */
export function columnIndex(header, names) {
  const index = Object.fromEntries(header.map((h, i) => [h, i]));
  const missing = names.filter((n) => !(n in index));
  if (missing.length) throw new Error(`Lancaster file lacks the columns ${missing.join(', ')}`);
  return index;
}

/**
 * The published norms file as a header and data rows, each row split into cells.
 * @param {string} path a path returned by verifiedLancasterPath('norms')
 * @returns {{ header: string[], rows: string[][] }}
 */
export function readNormsCsv(path) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
  return { header: parseCsvLine(lines[0]), rows: lines.slice(1).map(parseCsvLine) };
}

/**
 * File one rating of the trial-level data under its word and response.
 *
 * A response is one participant's ratings of one word on the channels of one
 * component. The trial file holds 227 responses twice, under one response ID: 169
 * perception responses to nine words and 58 action responses to 58 words. The
 * second copy starts a vector of its own instead of overwriting the first, and
 * knownVectors decides which copies count. A rating of null (NA in the file)
 * marks its copy, and only that copy, as one of a word the participant did not
 * know.
 *
 * @param {Map<string, Map<string, { component: string, dims: Record<string, number>, seen: number, unknown?: boolean }[]>>} vectors
 *   word -> response ID -> the copies of that response, extended in place
 * @param {{ word: string, response: string, component: string, dimension: string, rating: number | null }} row
 */
export function fileTrialRating(vectors, { word, response, component, dimension, rating }) {
  let byResponse = vectors.get(word);
  if (!byResponse) { byResponse = new Map(); vectors.set(word, byResponse); }
  let copies = byResponse.get(response);
  if (!copies) { copies = []; byResponse.set(response, copies); }
  const bit = 1 << ALL_DIMENSIONS.indexOf(dimension);
  let copy = copies.find((v) => !(v.seen & bit));
  if (!copy) { copy = { component, dims: {}, seen: 0 }; copies.push(copy); }
  copy.seen |= bit;
  if (rating === null) copy.unknown = true;
  else copy.dims[dimension] = rating;
}

// Of a response held twice, the first copy alone counts for perception and both
// count for action. The published means and rater counts follow that rule: with
// it, every mean is reproduced except the action means of 26 words that carry
// another word's.
const countedVectors = (copies, component) =>
  (component === 'Perception' ? copies.slice(0, 1) : copies)
    .filter((v) => v.component === component && !v.unknown)
    .map((v) => v.dims);

/**
 * The rating vectors of a word on one component, leaving out responses marked as
 * unknown and following the rule above for responses held twice.
 * @param {Map} vectors as filled by fileTrialRating
 * @param {string} word
 * @param {'Perception' | 'Action'} component
 * @returns {Record<string, number>[]}
 */
export function knownVectors(vectors, word, component) {
  return [...(vectors.get(word)?.values() ?? [])].flatMap((copies) => countedVectors(copies, component));
}

const COMPONENTS = { Perception: PERCEPTUAL_DIMENSIONS, Action: ACTION_DIMENSIONS };
const NOT_RATED = 255;

/** A typed array that grows as values are pushed. */
class Column {
  constructor(Type) { this.values = new Type(1 << 16); this.length = 0; }

  push(value) {
    if (this.length === this.values.length) {
      const larger = new this.values.constructor(2 * this.length);
      larger.set(this.values);
      this.values = larger;
    }
    this.values[this.length] = value;
    this.length += 1;
  }
}

/**
 * The known-word rating vectors of the trial-level file, in compact storage.
 *
 * The file has one row per response, word and channel, and it lists the rows of
 * a word on one component together. Each such block goes through fileTrialRating
 * by itself and is then dropped, so the run needs little memory. A block that
 * came back later would be split in two, so it stops the run.
 *
 * The file has no quoted fields, so a plain split on commas is safe and several
 * times faster than a full CSV parser over 10 million lines. A line with a quote
 * would break that, so it stops the run, as does a rating that is neither NA nor
 * a whole number from 0 to 5. Number() would otherwise read an empty cell as 0.
 *
 * @param {AsyncIterable<string> | Iterable<string>} lines the header, then the rows
 * @returns {Promise<{ rows: number, unknown: number,
 *   repeated: { responses: number, words: number }, words: string[],
 *   known: (word: string, component: 'Perception' | 'Action') => Record<string, number>[],
 *   responses: (word: string, component: 'Perception' | 'Action') => string[] }>}
 *   `rows` counts the rating rows on the eleven channels and `unknown` those
 *   rated NA. `repeated` counts the responses that the file holds twice and their
 *   words. `words` keeps the order of the file. `known` gives a word's vectors on
 *   a component, as knownVectors does, and `responses` the response ID behind each
 *   of them. A response ID stands for one participant's pass through one list of
 *   words.
 */
export async function readTrialRatings(lines) {
  let rows = 0;
  let unknown = 0;
  const repeated = { responses: 0, words: new Set() };
  const spans = new Map(); // word -> { Perception: [first vector, vectors], Action: ... }
  const responseIds = [];
  const indexOf = new Map(); // response ID -> its position in responseIds
  const store = {
    Perception: { ratings: new Column(Uint8Array), response: new Column(Uint32Array) },
    Action: { ratings: new Column(Uint8Array), response: new Column(Uint32Array) },
  };

  let block = null;
  const closeBlock = () => {
    if (!block) return;
    const { word, component, vectors } = block;
    if (!spans.has(word)) spans.set(word, {});
    if (spans.get(word)[component]) throw new Error(`The ${component} rows of ${word} are not all together in ${LANCASTER_FILES.trial.local}`);
    const { ratings, response } = store[component];
    const first = response.length;
    for (const [id, copies] of vectors.get(word)) {
      if (copies.length > 1) { repeated.responses += 1; repeated.words.add(word); }
      for (const vector of countedVectors(copies, component)) {
        if (!indexOf.has(id)) { indexOf.set(id, responseIds.length); responseIds.push(id); }
        response.push(indexOf.get(id));
        for (const d of COMPONENTS[component]) ratings.push(vector[d] ?? NOT_RATED);
      }
    }
    spans.get(word)[component] = [first, response.length - first];
  };

  let col = null;
  for await (const line of lines) {
    if (!col) {
      col = columnIndex(line.split(','), ['response_ID', 'Word', 'Dimension', 'Rating', 'Norming_Component']);
      continue;
    }
    if (line.includes('"')) throw new Error(`Quoted field in ${LANCASTER_FILES.trial.local}: ${line}`);
    const cells = line.split(',');
    const dimension = DIMENSION_OF[cells[col.Dimension]];
    if (!dimension) continue; // a Dont_know_word row
    const word = cells[col.Word].trim();
    const component = cells[col.Norming_Component];
    const cell = cells[col.Rating];
    const rating = cell === 'NA' ? null : Number(cell);
    if (rating !== null && (cell === '' || !Number.isInteger(rating) || rating < 0 || rating > 5)) {
      throw new Error(`Rating "${cell}" for ${word} (${dimension}) is neither NA nor a whole number from 0 to 5`);
    }
    rows += 1;
    if (rating === null) unknown += 1;
    if (block?.word !== word || block.component !== component) {
      closeBlock();
      block = { word, component, vectors: new Map() };
    }
    fileTrialRating(block.vectors, { word, response: cells[col.response_ID], component, dimension, rating });
  }
  closeBlock();

  const spanOf = (word, component) => spans.get(word)?.[component] ?? [0, 0];
  return {
    rows,
    unknown,
    repeated: { responses: repeated.responses, words: repeated.words.size },
    words: [...spans.keys()],
    known(word, component) {
      const dimensions = COMPONENTS[component];
      const [first, count] = spanOf(word, component);
      const { values } = store[component].ratings;
      return Array.from({ length: count }, (_, i) => {
        const vector = {};
        dimensions.forEach((d, j) => {
          const value = values[(first + i) * dimensions.length + j];
          if (value !== NOT_RATED) vector[d] = value;
        });
        return vector;
      });
    },
    responses(word, component) {
      const [first, count] = spanOf(word, component);
      return Array.from(store[component].response.values.subarray(first, first + count), (i) => responseIds[i]);
    },
  };
}

/** The lines of a text file, read as a stream. */
export const linesOf = (path) => createInterface({ input: createReadStream(path), crlfDelay: Infinity });
