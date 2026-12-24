// Statistics shared by every validation script, so that a figure computed for
// the machine panel and the same figure computed for the human norms come from
// one implementation. Comparing a machine reliability with a human one is only
// meaningful if nothing but the raters differs.
//
// No dependencies: the suite's zero-dependency rule extends to its analyses.

// The seed for every random step in the validation: sampling lists, split halves
// and bootstrap resamples. It is the one fixed in PREDICTIONS.md, so it lives
// here once and every script imports it.
export const SEED = 20260923;

// mulberry32, a small deterministic generator. Its statistical quality is ample
// for shuffling raters and resampling words, and a fixed seed makes every
// random split and bootstrap reproducible.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleInPlace(array, rand) {
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function sd(xs) {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

export function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  return den === 0 ? null : num / den;
}

// The p-quantile with linear interpolation between order statistics, the default
// of R and NumPy.
export function quantile(xs, p) {
  const s = [...xs].sort((a, b) => a - b);
  const at = p * (s.length - 1);
  const low = Math.floor(at);
  return s[low] + (at - low) * ((s[low + 1] ?? s[low]) - s[low]);
}

// Agreement between two lists of labels: the proportion that match, the
// proportion expected by chance from how often each list uses each label, and
// Cohen's kappa, the share of the possible agreement beyond chance.
export function labelAgreement(xs, ys) {
  const n = xs.length;
  const share = (list, label) => list.filter((v) => v === label).length / n;
  const agreement = xs.filter((v, i) => v === ys[i]).length / n;
  const chance = [...new Set(xs)].reduce((a, label) => a + share(xs, label) * share(ys, label), 0);
  return { agreement, chance, kappa: (agreement - chance) / (1 - chance) };
}

// Ranks with ties given their average rank, as Spearman's rho requires.
function ranks(xs) {
  const order = xs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(xs.length);
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j += 1;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) out[order[k][1]] = r;
    i = j + 1;
  }
  return out;
}

// Spearman's rho, reported beside Pearson's r because Xu et al. (2025), the
// study the 300-word panel tests, reported rank correlations.
export const spearman = (xs, ys) => pearson(ranks(xs), ranks(ys));

// Fisher-z 95% interval for a correlation, as [low, high]. Returns null when r is
// null or n < 4.
export function fisherCi(r, n) {
  if (r === null || n < 4) return null;
  const z = Math.atanh(r);
  const se = 1 / Math.sqrt(n - 3);
  return [Math.tanh(z - 1.96 * se), Math.tanh(z + 1.96 * se)];
}

// Percentile bootstrap over the rows of a dataset. `statistic` receives an array
// of resampled rows and returns a number. Returns { estimate, ci, resamples }: the
// statistic on all rows, the 2.5th and 97.5th percentiles of the resampled values
// and the number of resamples whose statistic was finite (the others are dropped).
export function bootstrap(rows, statistic, { resamples = 10000, seed = SEED } = {}) {
  const rand = mulberry32(seed);
  const values = [];
  const sample = new Array(rows.length);
  for (let b = 0; b < resamples; b += 1) {
    for (let i = 0; i < rows.length; i += 1) sample[i] = rows[Math.floor(rand() * rows.length)];
    const v = statistic(sample);
    if (v !== null && Number.isFinite(v)) values.push(v);
  }
  values.sort((a, b) => a - b);
  const at = (p) => values[Math.min(values.length - 1, Math.max(0, Math.floor(p * values.length)))];
  return { estimate: statistic(rows), ci: [at(0.025), at(0.975)], resamples: values.length };
}

// The same bootstrap for several statistics at once, all computed on the same
// resamples, so that a difference between two of them or the frequency with which
// one is the smallest can be read off. `statistics` receives the resampled rows
// and returns an object of numbers. Returns { summary, draws }: for each name the
// estimate, interval and count that bootstrap() gives, and the values in every
// resample in the order drawn. A value may be infinite, as the number of raters
// that a perfect correlation is worth, and such a value counts in the interval.
export function jointBootstrap(rows, statistics, { resamples = 10000, seed = SEED } = {}) {
  const rand = mulberry32(seed);
  const sample = new Array(rows.length);
  const estimates = statistics(rows);
  const names = Object.keys(estimates);
  const draws = Object.fromEntries(names.map((name) => [name, new Float64Array(resamples)]));
  for (let b = 0; b < resamples; b += 1) {
    for (let i = 0; i < rows.length; i += 1) sample[i] = rows[Math.floor(rand() * rows.length)];
    const values = statistics(sample);
    for (const name of names) draws[name][b] = values[name] ?? NaN;
  }
  const summary = Object.fromEntries(names.map((name) => {
    const values = draws[name].filter((v) => !Number.isNaN(v)).sort();
    const at = (p) => values[Math.min(values.length - 1, Math.max(0, Math.floor(p * values.length)))];
    return [name, { estimate: estimates[name], ci: [at(0.025), at(0.975)], resamples: values.length }];
  }));
  return { summary, draws };
}

// Spearman-Brown: the reliability of a mean of k raters, given the reliability
// of one. Stepping down (k < 1 in effect) is the same formula solved for r1.
export const spearmanBrown = (r1, k) => (k * r1) / (1 + (k - 1) * r1);
export const singleRaterFrom = (rk, k) => rk / (k - (k - 1) * rk);

// Raters needed for a mean to reach a target reliability, from the single-rater
// value. Returns null when a single rater is already unreliable enough that no
// finite panel would do, which the formula signals by a non-positive r1.
export function ratersFor(r1, target) {
  if (!(r1 > 0) || r1 >= 1) return r1 >= 1 ? 1 : null;
  // A quotient that is a whole number in exact arithmetic can come out a hair
  // above it in floating point (.64 / .04 gives 16.000000000000004), which
  // rounding up would turn into one rater too many. The tolerance is far below
  // any fractional part a real reliability produces.
  return Math.ceil((target * (1 - r1)) / (r1 * (1 - target)) - 1e-9);
}

// The means of two disjoint groups of k ratings, drawn at random from each word's
// ratings, as [first groups, second groups]. Every word needs at least 2k.
export function twoGroupMeans(ratingsByWord, k, rand) {
  const a = [];
  const b = [];
  for (const ratings of ratingsByWord) {
    const pool = shuffleInPlace([...ratings], rand);
    a.push(mean(pool.slice(0, k)));
    b.push(mean(pool.slice(k, 2 * k)));
  }
  return [a, b];
}

// Single-rater reliability of one rating dimension, estimated the same way for
// any panel. For each word, 2k of its ratings are drawn at random and split into
// two halves of k; the half means are correlated across words, and that
// correlation, which is the reliability of a k-rater mean, is stepped down to one
// rater with Spearman-Brown. Averaged over many random splits so that no one split
// decides the figure.
//
// The half size is fixed, and words with fewer than 2k ratings are left out.
// Splitting each word's own raters in half instead would make the half size vary
// from word to word, with the step-down using the mean half size. Because a
// mean's reliability rises less than linearly with the number of raters,
// averaging over unequal halves pulls the split-half correlation below the value
// at the mean size, and the single-rater estimate comes out too low: on the
// Lancaster data, that approach predicts .70 for an eight-rater mean of touch
// ratings where two disjoint eight-rater means actually correlate at .76. A
// fixed half size removes the mixture. Six is the default because the simulated
// panel has twelve raters.
//
// `ratingsByWord` holds one array per word of that word's individual ratings.
// Returns { r1, rk, halfSize, words, splits }: the single-rater estimate, the mean
// split-half correlation (the reliability of a k-rater mean), k, the number of
// words with at least 2k ratings that the estimate rests on and the number of
// splits that gave a correlation. Returns null when fewer than ten words have at
// least 2k ratings.
export function singleRaterReliability(ratingsByWord, { halfSize = 6, splits = 200, seed = SEED } = {}) {
  const k = halfSize;
  const words = ratingsByWord.filter((r) => r.length >= 2 * k);
  if (words.length < 10) return null;
  const rand = mulberry32(seed);
  const estimates = [];
  for (let s = 0; s < splits; s += 1) {
    const r = pearson(...twoGroupMeans(words, k, rand));
    if (r !== null) estimates.push(r);
  }
  const rk = mean(estimates);
  return { r1: singleRaterFrom(rk, k), rk, halfSize: k, words: words.length, splits: estimates.length };
}

// The reliability of a set of per-word means whose words rest on different
// numbers of raters. The error variance of a word's mean is proportional to one
// over its rater count, so the average error across words corresponds to the
// harmonic mean of the counts, not the arithmetic mean.
export function reliabilityOfMeans(r1, raterCounts) {
  const counts = raterCounts.filter((n) => n > 0);
  const harmonic = counts.length / counts.reduce((a, n) => a + 1 / n, 0);
  return { reliability: spearmanBrown(r1, harmonic), harmonicRaters: harmonic };
}

// Spearman's (1904) correction for attenuation: the correlation two measures
// would show if both were perfectly reliable. No predictor can correlate with a
// criterion more strongly than the criterion's own reliability allows, so an
// observed agreement is only interpretable against that ceiling.
export const disattenuate = (r, relA, relB) => r / Math.sqrt(relA * relB);

// How many people the panel is worth as an estimate of the human norm: the number
// whose mean would agree with the norm as closely as the panel's mean does, when r1
// is the reliability of one rater with different people rating each word. Trott
// (2024, https://doi.org/10.1162/opmi_a_00144) counts the same thing directly and
// calls it the number needed to beat. Here it follows from the reliabilities. The
// squared correlation with an error-free human norm is r^2 over the reliability of
// the published norm, for a mean of k people that square is their reliability, and
// Spearman-Brown gives the k that reaches it.
export function peopleEquivalent(r, normReliability, r1) {
  const q = r ** 2 / normReliability;
  return q >= 1 ? Infinity : (q * (1 - r1)) / (r1 * (1 - q));
}

// Variance components of ratings that people gave to words, for one channel, when
// different people rated different words. `word`, `rater` and `value` are arrays of
// equal length with one entry per rating, the first two whole-number indices that
// run from 0 without gaps.
//
// The word component comes from the one-way analysis of variance by word. What is
// left within words is then divided between the raters' overall levels and the
// rest by fitting word + rater, by alternating means. Raters are compared only
// through words they share, so the residual degrees of freedom allow one level for
// each set of words and raters not linked to the others, here a list of words.
//
// Returns the three components, the share of the variation within words that is
// due to the raters' levels, and the single-rater reliability in two designs:
// different people rating each word, where a person's level counts as error, and
// the same people rating every word, where it cancels.
export function varianceComponents({ word, rater, value }) {
  const W = Int32Array.from(word);
  const P = Int32Array.from(rater);
  const X = Float64Array.from(value);
  const N = X.length;
  const words = 1 + W.reduce((m, w) => Math.max(m, w), -1);
  const raters = 1 + P.reduce((m, p) => Math.max(m, p), -1);
  const wordN = new Float64Array(words);
  const raterN = new Float64Array(raters);
  const wordLevel = new Float64Array(words);
  const raterLevel = new Float64Array(raters);
  let total = 0;
  for (let i = 0; i < N; i += 1) { wordN[W[i]] += 1; raterN[P[i]] += 1; total += X[i]; }

  // Each word's mean once the raters' levels are taken off, the raters' levels
  // given the words' means, and what neither explains.
  const fitWords = () => {
    wordLevel.fill(0);
    for (let i = 0; i < N; i += 1) wordLevel[W[i]] += X[i] - raterLevel[P[i]];
    for (let w = 0; w < words; w += 1) wordLevel[w] /= wordN[w];
  };
  const fitRaters = () => {
    raterLevel.fill(0);
    for (let i = 0; i < N; i += 1) raterLevel[P[i]] += X[i] - wordLevel[W[i]];
    for (let p = 0; p < raters; p += 1) raterLevel[p] /= raterN[p];
  };
  const residualSum = () => {
    let sum = 0;
    for (let i = 0; i < N; i += 1) sum += (X[i] - wordLevel[W[i]] - raterLevel[P[i]]) ** 2;
    return sum;
  };

  // By word alone: the raters' levels are still zero here.
  fitWords();
  const msWithin = residualSum() / (N - words);
  let between = 0;
  let sumOfSquares = 0;
  for (let w = 0; w < words; w += 1) {
    between += wordN[w] * (wordLevel[w] - total / N) ** 2;
    sumOfSquares += wordN[w] ** 2;
  }
  const n0 = (N - sumOfSquares / N) / (words - 1);
  const wordVariance = (between / (words - 1) - msWithin) / n0;

  // By word and rater, until a step changes the residual by less than one part in
  // a hundred million.
  let residual = residualSum();
  for (let step = 0, gain = Infinity; step < 1000 && gain > 1e-8 * residual; step += 1) {
    fitRaters();
    fitWords();
    const next = residualSum();
    gain = residual - next;
    residual = next;
  }

  // Linked sets of words and raters, by union-find over both.
  const parent = Int32Array.from({ length: words + raters }, (_, i) => i);
  const root = (i) => { let j = i; while (parent[j] !== j) { parent[j] = parent[parent[j]]; j = parent[j]; } return j; };
  let linkedSets = words + raters;
  for (let i = 0; i < N; i += 1) {
    const a = root(W[i]);
    const b = root(words + P[i]);
    if (a !== b) { parent[a] = b; linkedSets -= 1; }
  }

  const msResidual = residual / (N - words - raters + linkedSets);
  return {
    word: wordVariance,
    rater: msWithin - msResidual,
    residual: msResidual,
    raterShareWithinWords: 1 - msResidual / msWithin,
    r1DifferentRaters: wordVariance / (wordVariance + msWithin),
    r1SameRaters: wordVariance / (wordVariance + msResidual),
    words,
    raters,
    ratings: N,
    linkedSets,
  };
}
