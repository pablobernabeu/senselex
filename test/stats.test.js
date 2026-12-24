// The statistics behind the validation studies, checked against values worked by
// hand. Every reliability, interval and corrected correlation the paper reports
// passes through these functions.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SEED, mulberry32, shuffleInPlace, mean, pearson, spearman, fisherCi, bootstrap,
  jointBootstrap, spearmanBrown, singleRaterFrom, ratersFor, singleRaterReliability,
  reliabilityOfMeans, disattenuate, quantile, labelAgreement, twoGroupMeans,
  peopleEquivalent, varianceComponents,
} from '../validation/stats.mjs';

const close = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test('the generator is deterministic for a seed and differs across seeds', () => {
  const a = mulberry32(SEED);
  const b = mulberry32(SEED);
  const c = mulberry32(SEED + 1);
  const first = [a(), a(), a()];
  assert.deepEqual(first, [b(), b(), b()]);
  assert.notDeepEqual(first, [c(), c(), c()]);
  for (const v of first) assert.ok(v >= 0 && v < 1);
});

test('a seeded shuffle is a permutation and reproduces', () => {
  const items = Array.from({ length: 20 }, (_, i) => i);
  const once = shuffleInPlace([...items], mulberry32(SEED));
  assert.deepEqual([...once].sort((x, y) => x - y), items);
  assert.deepEqual(shuffleInPlace([...items], mulberry32(SEED)), once);
});

test('Pearson correlation matches a hand-worked value and rejects degenerate input', () => {
  // x = 1..5, y = 2, 4, 5, 4, 5: sxy = 6, sxx = 10, syy = 6, r = 6 / sqrt(60).
  close(pearson([1, 2, 3, 4, 5], [2, 4, 5, 4, 5]), 6 / Math.sqrt(60));
  assert.equal(pearson([1, 2], [1, 2]), null);
  assert.equal(pearson([1, 1, 1], [1, 2, 3]), null);
});

test('Spearman correlation gives tied values their average rank', () => {
  // y ranks 1, 2.5, 2.5, 4 against x ranks 1..4.
  close(spearman([1, 2, 3, 4], [10, 20, 20, 30]), pearson([1, 2, 3, 4], [1, 2.5, 2.5, 4]));
  close(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1);
});

test('the Fisher-z interval is symmetric in z and needs four pairs', () => {
  const [lo, hi] = fisherCi(0.5, 103);
  close(Math.atanh(0.5) - Math.atanh(lo), 1.96 / 10);
  close(Math.atanh(hi) - Math.atanh(0.5), 1.96 / 10);
  assert.equal(fisherCi(0.5, 3), null);
});

test('Spearman-Brown steps up and down consistently', () => {
  close(spearmanBrown(0.2, 4), 0.8 / 1.6);
  close(singleRaterFrom(spearmanBrown(0.2, 4), 4), 0.2);
  close(spearmanBrown(0.3, 1), 0.3);
});

test('raters needed for a target reliability round up and handle the limits', () => {
  // r1 = .2 reaches .8 at k = .8 * .8 / (.2 * .2) = 16 exactly.
  assert.equal(ratersFor(0.2, 0.8), 16);
  assert.equal(ratersFor(0.21, 0.8), 16);
  assert.ok(spearmanBrown(0.21, 16) >= 0.8 && spearmanBrown(0.21, 15) < 0.8);
  assert.equal(ratersFor(0, 0.8), null);
  assert.equal(ratersFor(1, 0.8), 1);
});

test('the reliability of means uses the harmonic mean of rater counts', () => {
  const { reliability, harmonicRaters } = reliabilityOfMeans(0.2, [10, 30, 0]);
  close(harmonicRaters, 2 / (1 / 10 + 1 / 30));
  close(reliability, spearmanBrown(0.2, 15));
});

test('the correction for attenuation divides by the root of both reliabilities', () => {
  close(disattenuate(0.6, 0.9, 0.4), 0.6 / Math.sqrt(0.36));
});

test('split-half reliability is near 1 for raters who agree and near 0 for noise', () => {
  const rand = mulberry32(7);
  const truth = Array.from({ length: 200 }, () => rand() * 5);
  const agree = truth.map((t) => Array.from({ length: 12 }, () => t + (rand() - 0.5) * 0.01));
  const noise = truth.map(() => Array.from({ length: 12 }, () => rand() * 5));
  assert.ok(singleRaterReliability(agree, { splits: 20 }).r1 > 0.99);
  assert.ok(Math.abs(singleRaterReliability(noise, { splits: 20 }).r1) < 0.1);
  assert.equal(singleRaterReliability(agree.slice(0, 5)), null);
});

test('the bootstrap reproduces for a seed and brackets the estimate', () => {
  const rows = Array.from({ length: 50 }, (_, i) => i);
  const meanOf = (rs) => rs.reduce((a, b) => a + b, 0) / rs.length;
  const a = bootstrap(rows, meanOf, { resamples: 500 });
  const b = bootstrap(rows, meanOf, { resamples: 500 });
  assert.deepEqual(a, b);
  assert.ok(a.ci[0] < a.estimate && a.estimate < a.ci[1]);
});

test('quantiles interpolate between order statistics', () => {
  close(quantile([4, 1, 3, 2], 0.5), 2.5);
  close(quantile([4, 1, 3, 2], 1 / 3), 2);
  assert.equal(quantile([1, 2, 3], 0), 1);
  assert.equal(quantile([1, 2, 3], 1), 3);
});

test('label agreement gives the match, chance and Cohen kappa', () => {
  // Of ten items, a matches b on seven. Label x: .6 of a and .5 of b; label y: .4
  // and .5. Chance is .6 x .5 + .4 x .5 = .5, so kappa is .2 / .5 = .4.
  const a = [...'xxxxxxyyyy'];
  const b = [...'xxxxyyyyyx'];
  const { agreement, chance, kappa } = labelAgreement(a, b);
  close(agreement, 0.7);
  close(chance, 0.5);
  close(kappa, 0.4);
});

test('the joint bootstrap agrees with the single one on the same seed', () => {
  const rows = Array.from({ length: 40 }, (_, i) => i ** 1.5);
  const single = bootstrap(rows, mean, { resamples: 500 });
  const { summary, draws } = jointBootstrap(rows, (r) => ({ mean: mean(r), twice: 2 * mean(r), never: Infinity }), { resamples: 500 });
  assert.deepEqual(summary.mean, single);
  assert.deepEqual(summary.never, { estimate: Infinity, ci: [Infinity, Infinity], resamples: 500 });
  assert.ok(draws.twice.every((v, i) => v === 2 * draws.mean[i]));
});

test('two groups are drawn without overlap from each word', () => {
  // Distinct powers of two: a rating used in both groups would show in the sum.
  const [a, b] = twoGroupMeans([[1, 2, 4, 8], [16, 32, 64, 128]], 2, mulberry32(SEED));
  assert.equal(2 * a[0] + 2 * b[0], 15);
  assert.equal(2 * a[1] + 2 * b[1], 240);
});

test('the panel is worth as many people as reach the same squared correlation', () => {
  // Nine people with a single-rater reliability of .25 have a reliability of .75.
  // A panel that correlates with an error-free norm at the root of .75 equals them,
  // and one that correlates less with a norm of reliability .8 does too.
  close(peopleEquivalent(Math.sqrt(0.75), 1, 0.25), 9, 1e-9);
  close(peopleEquivalent(Math.sqrt(0.75 * 0.8), 0.8, 0.25), 9, 1e-9);
  assert.equal(peopleEquivalent(0.95, 0.9, 0.25), Infinity);
});

test('variance components split exact word and rater effects', () => {
  // Rating = word + rater, with no residual: words 0, 2, 4 and raters -1, 0, 1.
  const word = []; const rater = []; const value = [];
  for (const w of [0, 1, 2]) for (const p of [0, 1, 2]) { word.push(w); rater.push(p); value.push(2 * w + p - 1); }
  const parts = varianceComponents({ word, rater, value });
  // Mean square between words 3 x 4 = 12, within words 1: (12 - 1) / 3.
  close(parts.word, 11 / 3, 1e-9);
  close(parts.rater, 1, 1e-9);
  close(parts.residual, 0, 1e-9);
  close(parts.r1DifferentRaters, (11 / 3) / (11 / 3 + 1), 1e-9);
  close(parts.r1SameRaters, 1, 1e-9);
  assert.equal(parts.linkedSets, 1);
});

test('variance components are recovered where each list has its own raters', () => {
  const rand = mulberry32(3);
  const uniform = (variance) => (rand() - 0.5) * Math.sqrt(12 * variance);
  const word = []; const rater = []; const value = [];
  const [lists, words, raters] = [400, 30, 12];
  for (let l = 0; l < lists; l += 1) {
    const level = Array.from({ length: raters }, () => uniform(0.5));
    for (let w = 0; w < words; w += 1) {
      const strength = uniform(0.1);
      for (let p = 0; p < raters; p += 1) {
        word.push(l * words + w); rater.push(l * raters + p); value.push(strength + level[p] + uniform(0.4));
      }
    }
  }
  const parts = varianceComponents({ word, rater, value });
  assert.equal(parts.linkedSets, lists);
  close(parts.word, 0.1, 0.01);
  close(parts.rater, 0.5, 0.03);
  close(parts.residual, 0.4, 0.01);
  close(parts.r1SameRaters, 0.2, 0.02);
});
