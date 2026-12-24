// How the validation reads the Lancaster trial-level file, on rows shaped like
// the file's own.

import test from 'node:test';
import assert from 'node:assert/strict';

import { averageRatings } from '../src/domain/norms.js';
import { ACTION_DIMENSIONS, PERCEPTUAL_DIMENSIONS } from '../src/domain/dimensions.js';
import { fileTrialRating, knownVectors } from '../validation/lancaster.mjs';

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
