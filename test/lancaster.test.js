// How the validation reads the Lancaster trial-level file, on rows shaped like
// the file's own.

import test from 'node:test';
import assert from 'node:assert/strict';

import { averageRatings } from '../src/domain/norms.js';
import { ACTION_DIMENSIONS, PERCEPTUAL_DIMENSIONS } from '../src/domain/dimensions.js';
import { fileTrialRating, knownVectors, readTrialRatings } from '../validation/lancaster.mjs';

// Rows are [response ID, ratings in the order of the dimensions]. The file
// lists a word's ratings channel by channel, so the copies of a repeated
// response are interleaved.
function fileWord(responses, component = 'Action', dimensions = ACTION_DIMENSIONS) {
  const vectors = new Map();
  dimensions.forEach((dimension, i) => {
    for (const [response, ratings] of responses) {
      fileTrialRating(vectors, { word: 'WORD', response, component, dimension, rating: ratings[i] });
    }
  });
  return knownVectors(vectors, 'WORD', component);
}

test('an action response that the trial file holds twice counts twice, as in the published means', () => {
  const known = fileWord([['A', [1, 2, 3, 4, 5]], ['B', [0, 0, 0, 0, 0]], ['A', [5, 4, 3, 2, 1]]]);
  assert.equal(known.length, 3);
  assert.deepEqual(averageRatings(known, ACTION_DIMENSIONS), { mouth_throat: 2, hand_arm: 2, foot_leg: 2, head: 2, torso: 2 });
});

test('of a perception response that the trial file holds twice, the first copy counts', () => {
  const known = fileWord([['A', [1, 2, 3, 4, 5, 0]], ['A', [5, 5, 5, 5, 5, 5]], ['B', [0, 0, 0, 0, 0, 0]]], 'Perception', PERCEPTUAL_DIMENSIONS);
  assert.deepEqual(known.map((v) => v.touch), [1, 0]);
});

test('a copy marked as unknown leaves the other copy of the response in place', () => {
  const NA = [null, null, null, null, null];
  assert.deepEqual(fileWord([['A', [3, 0, 0, 3, 0]], ['A', NA]]), [{ mouth_throat: 3, hand_arm: 0, foot_leg: 0, head: 3, torso: 0 }]);
  assert.deepEqual(fileWord([['A', NA]]), []);
});

test('perception and action responses to a word are kept apart, and an absent word has none', () => {
  const vectors = new Map();
  fileTrialRating(vectors, { word: 'WORD', response: 'P', component: 'Perception', dimension: 'touch', rating: 5 });
  fileTrialRating(vectors, { word: 'WORD', response: 'A', component: 'Action', dimension: 'head', rating: 1 });
  assert.deepEqual(knownVectors(vectors, 'WORD', 'Perception'), [{ touch: 5 }]);
  assert.deepEqual(knownVectors(vectors, 'WORD', 'Action'), [{ head: 1 }]);
  assert.deepEqual(knownVectors(vectors, 'OTHER', 'Action'), []);
});

// Lines as in the trial file, which has more columns and lists a word's rows on one
// component together. Rows are [response ID, word, dimension, rating].
const HEADER = 'participant_ID,response_ID,Word,Dimension,Rating,Norming_Component';
const ACTION_COLUMNS = ['Head', 'Mouth', 'Hand_arm', 'Foot_leg', 'Torso'];
const lines = (rows) => [HEADER, ...rows.map(([response, word, dimension, rating]) =>
  `p,${response},${word},${dimension},${rating},${ACTION_COLUMNS.includes(dimension) ? 'Action' : 'Perception'}`)];

test('the trial file is read into the known vectors of each word, in the order of the file', async () => {
  const trial = await readTrialRatings(lines([
    ['P1', 'B', 'Haptic', 3], ['P2', 'B', 'Haptic', 'NA'], ['P3', 'B', 'Haptic', 0], ['P1', 'B', 'Dont_know_word', 0],
    ['P1', 'B', 'Visual', 5], ['P2', 'B', 'Visual', 'NA'], ['P3', 'B', 'Visual', 1],
    ['P1', 'A ', 'Haptic', 2],
    ['A1', 'B', 'Head', 4],
  ]));
  assert.equal(trial.rows, 8);
  assert.equal(trial.unknown, 2);
  assert.deepEqual(trial.words, ['B', 'A']);
  assert.deepEqual(trial.known('B', 'Perception'), [{ touch: 3, vision: 5 }, { touch: 0, vision: 1 }]);
  assert.deepEqual(trial.responses('B', 'Perception'), ['P1', 'P3']);
  assert.deepEqual(trial.known('B', 'Action'), [{ head: 4 }]);
  assert.deepEqual(trial.known('A', 'Perception'), [{ touch: 2 }]);
  assert.deepEqual(trial.known('A', 'Action'), []);
  assert.deepEqual(trial.known('C', 'Action'), []);
});

test('a repeated response is read by the same rule as before', async () => {
  const trial = await readTrialRatings(lines([
    ['P1', 'A', 'Haptic', 1], ['P1', 'A', 'Haptic', 5],
    ['A1', 'A', 'Head', 1], ['A1', 'A', 'Head', 5],
  ]));
  assert.deepEqual(trial.known('A', 'Perception'), [{ touch: 1 }]);
  assert.deepEqual(trial.known('A', 'Action'), [{ head: 1 }, { head: 5 }]);
  assert.deepEqual(trial.responses('A', 'Action'), ['A1', 'A1']);
  assert.deepEqual(trial.repeated, { responses: 2, words: 1 });
});

test('a trial file that the reader would misread stops the run', async () => {
  await assert.rejects(readTrialRatings(lines([['P1', 'A', 'Haptic', '']])), /neither NA nor a whole number/);
  await assert.rejects(readTrialRatings(lines([['P1', 'A', 'Haptic', 6]])), /neither NA nor a whole number/);
  await assert.rejects(readTrialRatings(lines([['P1', '"A"', 'Haptic', 1]])), /Quoted field/);
  await assert.rejects(readTrialRatings(lines([['P1', 'A', 'Haptic', 1], ['P1', 'B', 'Haptic', 1], ['P2', 'A', 'Haptic', 1]])), /not all together/);
  await assert.rejects(readTrialRatings(['Word,Rating', 'A,1']), /lacks the columns/);
});
