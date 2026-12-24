// How far the reliabilities of Study 2 depend on the words, the measure, the
// coefficient and the design, and what the human ratings say about the
// comparisons of Study 3. human_benchmark.mjs gives the main estimates; every
// analysis here changes one thing about them. All were added after the results
// of the three studies were known, so all are exploratory.
//
// 1. RANK ORDER. The correlation between two groups of eight raters in Spearman's
//    rho beside Pearson's r. On a channel that most words lack, Pearson's r
//    mainly reflects the words that have it, and rho the order of all of them.
//
// 2. DERIVED MEASURES. The same for maximum perceptual strength, modality
//    exclusivity and dominant modality, which a study reports for each word, and
//    how much a small panel overstates the first two.
//
// 3. CONCRETENESS. Reliability in the abstract, middle and concrete thirds of the
//    suite's English bank. Reliability across words depends on how much the words
//    differ, so a set of similar words needs more raters.
//
// 4. THE RATER'S LEVEL. How much of the disagreement on a channel comes from some
//    people rating higher than others in general, what reliability would be if the
//    same people rated every word, and what subtracting each person's own mean
//    changes.
//
// 5. THE PANEL'S COMPARISONS. Agreement between two groups of people beside the
//    panel's agreement with one of them, on the derived measures and on every
//    channel; the reliability of the human means among the words that the panel
//    rated zero; how often as many people as there were simulated raters would all
//    answer zero; and the reduction of the agreement gap with the reliabilities
//    estimated anew in every resample, in Pearson's r and in Spearman's rho.
//
// Run from the repository root, after human_benchmark.mjs:
//   node validation/human_sensitivity.mjs
// Reads validation/words-sample.json, raters.json, human-benchmark-results.json,
// the English bank in web-static/words.js and both Lancaster files from
// SENSELEX_DATA_DIR (default: validation/), checked against the SHA-256 that OSF
// publishes (lancaster.mjs).
// Writes validation/human-sensitivity-results.json.

import process from 'node:process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { averageRatings, dominantModality, maximumPerceptualStrength, modalityExclusivity } from '../src/domain/norms.js';
import { PERCEPTUAL_DIMENSIONS, ACTION_DIMENSIONS, ALL_DIMENSIONS } from '../src/domain/dimensions.js';
import {
  SEED, mulberry32, shuffleInPlace, mean, median, pearson, spearman, quantile, labelAgreement,
  spearmanBrown, singleRaterFrom, ratersFor, reliabilityOfMeans, singleRaterReliability,
  disattenuate, twoGroupMeans, varianceComponents, jointBootstrap,
} from './stats.mjs';
import { DIMENSION_OF, LANCASTER_FILES, verifiedLancasterPath, readNormsCsv, columnIndex, linesOf, readTrialRatings } from './lancaster.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name) => JSON.parse(readFileSync(resolve(here, name), 'utf8'));
const componentOf = (d) => (PERCEPTUAL_DIMENSIONS.includes(d) ? 'Perception' : 'Action');
const perChannel = (f) => Object.fromEntries(ALL_DIMENSIONS.map((d) => [d, f(d)]));
const averageOver = (n, f) => {
  const draws = Array.from({ length: n }, f);
  return Object.fromEntries(Object.keys(draws[0]).map((k) => [k, mean(draws.map((d) => d[k]))]));
};

const HALF = 8; // raters per group, as in the design table of human_benchmark.mjs
const SPLITS = 20;

process.stdout.write('Checking both files against their published checksums and reading them...\n');
const trial = await readTrialRatings(linesOf(await verifiedLancasterPath('trial')));
const normsCsv = readNormsCsv(await verifiedLancasterPath('norms'));
const normIndex = columnIndex(normsCsv.header, ['Word', ...Object.keys(DIMENSION_OF).map((c) => `${c}.mean`)]);
const published = new Map(normsCsv.rows.map((c) => [
  c[normIndex.Word].trim(),
  Object.fromEntries(Object.entries(DIMENSION_OF).map(([column, d]) => [d, Number(c[normIndex[`${column}.mean`]])])),
]));
const lexicon = [...published.keys()];

// Each word's known vectors, read once.
const vectorsOf = { Perception: new Map(), Action: new Map() };
for (const c of ['Perception', 'Action']) for (const w of lexicon) vectorsOf[c].set(w, trial.known(w, c));
const ratingsOf = (word, d) => vectorsOf[componentOf(d)].get(word).map((v) => v[d]).filter((x) => typeof x === 'number');
const wordsWith = (words, d, n) => words.map((w) => ratingsOf(w, d)).filter((r) => r.length >= n);

// The simulated panel's vectors, without the words a rater marked as unknown.
const sample = read('words-sample.json').items;
const sampleIndex = new Map(sample.map((item, i) => [item.word, i]));
const panelRatings = read('raters.json').raters.flatMap((rater, i) => rater.ratings.filter((r) => !r.dont_know).map((r) => ({ ...r, rater: i })));
const machine = new Map(sample.map((i) => [i.word, []]));
for (const r of panelRatings) machine.get(r.word).push(Object.fromEntries(ALL_DIMENSIONS.filter((d) => typeof r[d] === 'number').map((d) => [d, r[d]])));
const machineMean = new Map([...machine].map(([w, vectors]) => [w, averageRatings(vectors, ALL_DIMENSIONS)]));

// ---- 1. Rank order -----------------------------------------------------------

process.stdout.write(`Two groups of ${HALF} raters, Pearson's r and Spearman's rho...\n`);
const rankOrder = perChannel((d) => {
  const byWord = wordsWith(lexicon, d, 2 * HALF);
  const rand = mulberry32(SEED);
  const { r, rho } = averageOver(SPLITS, () => {
    const [a, b] = twoGroupMeans(byWord, HALF, rand);
    return { r: pearson(a, b), rho: spearman(a, b) };
  });
  process.stdout.write(`  ${d.padEnd(14)} r = ${r.toFixed(3)}  rho = ${rho.toFixed(3)}  (${byWord.length} words)\n`);
  return { words: byWord.length, pearson: r, spearman: rho };
});

// ---- 2. Derived measures -----------------------------------------------------

const derived = (vectors) => {
  const means = averageRatings(vectors, PERCEPTUAL_DIMENSIONS);
  return {
    maximumPerceptualStrength: maximumPerceptualStrength(means),
    modalityExclusivity: modalityExclusivity(means),
    dominant: dominantModality(means).modality,
  };
};
const MEASURES = ['maximumPerceptualStrength', 'modalityExclusivity'];

// The derived measures of two disjoint groups of k people, word by word.
function twoGroupsDerived(words, k, rand) {
  return words.map((w) => {
    const pool = shuffleInPlace([...vectorsOf.Perception.get(w)], rand);
    return [derived(pool.slice(0, k)), derived(pool.slice(k, 2 * k))];
  });
}
const correlate = (pairs, measure, coefficient = pearson) => coefficient(pairs.map(([a]) => a[measure]), pairs.map(([, b]) => b[measure]));
// Agreement on the dominant modality, over the words on which both have one. A
// group whose ratings of a word are all zero has none.
const dominance = (pairs) => {
  const both = pairs.filter(([a, b]) => a.dominant && b.dominant);
  return labelAgreement(both.map(([a]) => a.dominant), both.map(([, b]) => b.dominant));
};

process.stdout.write('Derived measures...\n');
const withKnown = (words, n) => words.filter((w) => vectorsOf.Perception.get(w).length >= n);
const derivedMeasures = (() => {
  const words = withKnown(lexicon, 2 * HALF);
  const rand = mulberry32(SEED);
  const eight = averageOver(SPLITS, () => {
    const pairs = twoGroupsDerived(words, HALF, rand);
    return {
      ...Object.fromEntries(MEASURES.flatMap((m) => [[m, correlate(pairs, m)], [`${m} rho`, correlate(pairs, m, spearman)]])),
      ...dominance(pairs),
    };
  });
  // Neither measure is a mean, so Spearman-Brown holds for them only roughly. The
  // projection is therefore checked against groups of other sizes.
  const checks = [2, 4, 6, 10].map((k) => {
    const pairs = twoGroupsDerived(withKnown(lexicon, 2 * k), k, mulberry32(SEED + k));
    return { k, words: pairs.length, ...Object.fromEntries(MEASURES.map((m) => [m, correlate(pairs, m)])) };
  });
  const out = { halfSize: HALF, splits: SPLITS, words: words.length };
  for (const m of MEASURES) {
    const r1 = singleRaterFrom(eight[m], HALF);
    out[m] = {
      pearson: eight[m],
      spearman: eight[`${m} rho`],
      r1,
      ratersFor80: ratersFor(r1, 0.8),
      ratersFor90: ratersFor(r1, 0.9),
      reliabilityAt20: spearmanBrown(r1, 20),
      empiricalCheck: Object.fromEntries(checks.map((c) => [c.k, { observed: c[m], predicted: spearmanBrown(r1, c.k), words: c.words }])),
    };
    process.stdout.write(`  ${m}: r = ${eight[m].toFixed(3)}, raters for .80: ${out[m].ratersFor80}  (k=10 observed ${out[m].empiricalCheck[10].observed.toFixed(3)} vs ${out[m].empiricalCheck[10].predicted.toFixed(3)})\n`);
  }
  out.dominantModality = { agreement: eight.agreement, chance: eight.chance, kappa: eight.kappa };
  process.stdout.write(`  dominant modality: ${eight.agreement.toFixed(3)}, kappa ${eight.kappa.toFixed(3)}\n`);

  // Both measures rise when noise pulls the means of a word apart, so a small
  // panel overstates them. Setting k of a word's raters against all of them would
  // understate by how much, because the measure from all of them carries the same
  // error. The word's raters are therefore treated as the population: k ratings are
  // drawn from them with replacement, SPLITS times over, and the measure from all of
  // them is the truth.
  out.overstatement = {
    words: words.length,
    medianRaters: median(words.map((w) => vectorsOf.Perception.get(w).length)),
    byPanelSize: Object.fromEntries([3, 5, 8, 12].map((k) => {
      const generator = mulberry32(SEED + k);
      const differences = words.map((w) => {
        const vectors = vectorsOf.Perception.get(w);
        const all = derived(vectors);
        const few = averageOver(SPLITS, () => derived(Array.from({ length: k }, () => vectors[Math.floor(generator() * vectors.length)])));
        return MEASURES.map((m) => few[m] - all[m]);
      });
      return [k, Object.fromEntries(MEASURES.map((m, i) => [m, mean(differences.map((row) => row[i]))]))];
    })),
  };
  return out;
})();

// ---- 3. Concreteness ---------------------------------------------------------

process.stdout.write('Abstract, middle and concrete thirds of the English bank...\n');
const windowShim = {};
new Function('window', readFileSync(resolve(here, '../web-static/words.js'), 'utf8'))(windowShim);
const concretenessOf = new Map(windowShim.SENSELEX_WORDBANK.banks.eng.words
  .filter((w) => typeof w[1] === 'number').map((w) => [w[0].toUpperCase(), w[1]]));

// The mean correlation between two groups over a fixed set of random splits, for
// any selection of the words, given by position. The splits are drawn once, so a
// bootstrap over words costs only the correlations.
function splitHalfOver(byWord, k, splits, seed, coefficient = pearson) {
  const rand = mulberry32(seed);
  const groups = Array.from({ length: splits }, () => twoGroupMeans(byWord, k, rand).map((g) => Float64Array.from(g)));
  if (coefficient === pearson) return meanCorrelation(groups);
  return (positions) => mean(groups.map(([a, b]) => coefficient(positions.map((i) => a[i]), positions.map((i) => b[i]))));
}
// Pearson's r between the two arrays of each pair, averaged over the pairs.
function meanCorrelation(groups) {
  return (positions) => {
    const n = positions.length;
    let total = 0;
    for (const [a, b] of groups) {
      let sa = 0; let sb = 0; let saa = 0; let sbb = 0; let sab = 0;
      for (const i of positions) { const x = a[i]; const y = b[i]; sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y; }
      total += (sab - (sa * sb) / n) / Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
    }
    return total / groups.length;
  };
}

// A third holds some 300 words, against more than 30,000 in the lexicon, so its
// estimate varies more from split to split and rests on more of them.
const RESAMPLES = 2000;
const THIRD_SPLITS = 100;
const concreteness = { halfSize: HALF, splits: THIRD_SPLITS, resamples: RESAMPLES };
for (const [component, dimensions] of [['Perception', PERCEPTUAL_DIMENSIONS], ['Action', ACTION_DIMENSIONS]]) {
  // A third is the same for every channel of a component, since a person who knew
  // a word rated it on all of them.
  const bank = [...concretenessOf.keys()].filter((w) => (vectorsOf[component].get(w)?.length ?? 0) >= 2 * HALF);
  const values = bank.map((w) => concretenessOf.get(w));
  const [low, high] = [quantile(values, 1 / 3), quantile(values, 2 / 3)];
  const sets = {
    wholeBank: bank,
    abstract: bank.filter((w) => concretenessOf.get(w) <= low),
    middle: bank.filter((w) => concretenessOf.get(w) > low && concretenessOf.get(w) <= high),
    concrete: bank.filter((w) => concretenessOf.get(w) > high),
  };
  concreteness[`cutoffs${component}`] = [low, high];
  for (const [name, words] of Object.entries(sets)) {
    concreteness[name] ??= {};
    for (const d of dimensions) {
      const statistic = splitHalfOver(words.map((w) => ratingsOf(w, d)), HALF, THIRD_SPLITS, SEED);
      const { r } = jointBootstrap(words.map((_, i) => i), (positions) => ({ r: statistic(positions) }), { resamples: RESAMPLES }).summary;
      const r1 = singleRaterFrom(r.estimate, HALF);
      const [r1Low, r1High] = r.ci.map((v) => singleRaterFrom(v, HALF));
      concreteness[name][d] = {
        words: words.length,
        r1,
        ratersFor80: ratersFor(r1, 0.8),
        ratersFor80Ci: [ratersFor(r1High, 0.8), ratersFor(r1Low, 0.8)],
        reliabilityAt20: spearmanBrown(r1, 20),
        reliabilityAt20Ci: [spearmanBrown(r1Low, 20), spearmanBrown(r1High, 20)],
      };
    }
  }
}
for (const d of ALL_DIMENSIONS) {
  process.stdout.write(`  ${d.padEnd(14)} raters for .80: ${['abstract', 'middle', 'concrete'].map((s) => `${s} ${concreteness[s][d].ratersFor80} [${concreteness[s][d].ratersFor80Ci.join(', ')}]`).join('  ')}\n`);
}

// ---- 4. The rater's level ----------------------------------------------------

// Every Lancaster list held the same ten words, rated some 16,000 times each. They
// are left out, so that they do not outweigh the others. A response ID stands for
// one person's pass through one list, and people are compared within lists.
process.stdout.write("The rater's level...\n");
const COMMON = 1000;
const TEN = 10;
const raterLevel = perChannel((d) => {
  const component = componentOf(d);
  const words = lexicon.filter((w) => { const n = vectorsOf[component].get(w).length; return n >= 2 && n < COMMON; });
  const raterIndex = new Map();
  const word = [];
  const rater = [];
  const value = [];
  const spans = words.map((w, i) => {
    const first = value.length;
    const ids = trial.responses(w, component);
    vectorsOf[component].get(w).forEach((v, j) => {
      if (typeof v[d] !== 'number') return;
      if (!raterIndex.has(ids[j])) raterIndex.set(ids[j], raterIndex.size);
      word.push(i);
      rater.push(raterIndex.get(ids[j]));
      value.push(v[d]);
    });
    return [first, value.length];
  });
  const parts = varianceComponents({ word, rater, value });
  // The same division for the panel, whose raters all rated the same 300 words.
  const simulated = panelRatings.filter((r) => typeof r[d] === 'number');
  const panelParts = varianceComponents({
    word: simulated.map((r) => sampleIndex.get(r.word)), rater: simulated.map((r) => r.rater), value: simulated.map((r) => r[d]),
  });

  // Centring as an analyst of the trial-level file could do it: each rating minus
  // the person's mean over the other words of the list.
  const sum = new Float64Array(raterIndex.size);
  const count = new Float64Array(raterIndex.size);
  value.forEach((x, i) => { sum[rater[i]] += x; count[rater[i]] += 1; });
  const centredValue = value.map((x, i) => (count[rater[i]] > 1 ? x - (sum[rater[i]] - x) / (count[rater[i]] - 1) : 0));
  const enough = spans.filter(([first, end]) => end - first >= 2 * TEN);
  const raw = enough.map(([first, end]) => value.slice(first, end));
  const centred = enough.map(([first, end]) => centredValue.slice(first, end));
  const between = (byWord) => {
    const rand = mulberry32(SEED);
    return averageOver(SPLITS, () => ({ r: pearson(...twoGroupMeans(byWord, TEN, rand)) })).r;
  };
  const out = {
    ...parts,
    ratersFor80DifferentRaters: ratersFor(parts.r1DifferentRaters, 0.8),
    ratersFor80SameRaters: ratersFor(parts.r1SameRaters, 0.8),
    panelRaterShareWithinWords: panelParts.raterShareWithinWords,
    groupsOfTen: { words: enough.length, raw: between(raw), centred: between(centred) },
  };
  process.stdout.write(`  ${d.padEnd(14)} level ${(100 * parts.raterShareWithinWords).toFixed(0)}% of the variation within words (panel ${(100 * out.panelRaterShareWithinWords).toFixed(1)}%); raters for .80: ${out.ratersFor80DifferentRaters}, or ${out.ratersFor80SameRaters} if the same people rate every word; groups of ten ${out.groupsOfTen.raw.toFixed(3)} -> ${out.groupsOfTen.centred.toFixed(3)} centred\n`);
  return out;
});

// ---- 5. The panel's comparisons ----------------------------------------------

// Agreement on the derived measures between two groups of eight people, and
// between the simulated panel and the second group, on the same words and splits.
// The intervals of the differences come from resampling the words.
process.stdout.write('The panel beside a second group of people...\n');
const panelBesidePeople = (() => {
  const words = sample.map((i) => i.word).filter((w) => vectorsOf.Perception.get(w.toUpperCase()).length >= 2 * HALF);
  const panel = words.map((w) => derived(machine.get(w)));
  const rand = mulberry32(SEED);
  const splits = 200;
  const summary = (pairs) => ({ ...dominance(pairs), ...Object.fromEntries(MEASURES.map((m) => [m, correlate(pairs, m)])) });
  const draws = Array.from({ length: splits }, () => twoGroupsDerived(words.map((w) => w.toUpperCase()), HALF, rand));
  const averaged = (f) => { let i = 0; return averageOver(splits, () => f(draws[i++])); };

  const withSecondGroup = (first, m) => meanCorrelation(draws.map((pairs) => [
    Float64Array.from(pairs, ([a], i) => first(a, i)[m]), Float64Array.from(pairs, ([, b]) => b[m]),
  ]));
  const people = (a) => a;
  const simulated = (_, i) => panel[i];
  const correlations = Object.fromEntries(MEASURES.map((m) => [m, [withSecondGroup(simulated, m), withSecondGroup(people, m)]]));
  // The share of the words given by position on which both have a dominant modality
  // and it is the same one.
  const sameModality = (first) => {
    const matches = draws.map((pairs) => pairs.map(([a, b], i) => {
      const one = first(a, i).dominant;
      return one && b.dominant ? Number(one === b.dominant) : null;
    }));
    return (positions) => mean(matches.map((row) => {
      let both = 0; let same = 0;
      for (const i of positions) if (row[i] !== null) { both += 1; same += row[i]; }
      return same / both;
    }));
  };
  const modality = [sameModality(simulated), sameModality(people)];
  const { summary: panelMinusPeople } = jointBootstrap(words.map((_, i) => i), (positions) => ({
    agreement: modality[0](positions) - modality[1](positions),
    ...Object.fromEntries(MEASURES.map((m) => [m, correlations[m][0](positions) - correlations[m][1](positions)])),
  }), { resamples: RESAMPLES });

  // The same comparison on every channel, in both coefficients.
  const byChannel = perChannel((d) => {
    const rated = sample.map((i) => i.word).filter((w) => ratingsOf(w.toUpperCase(), d).length >= 2 * HALF);
    const ratings = rated.map((w) => ratingsOf(w.toUpperCase(), d));
    const panelMeans = rated.map((w) => machineMean.get(w)[d]);
    const generator = mulberry32(SEED);
    const v = averageOver(splits, () => {
      const [a, b] = twoGroupMeans(ratings, HALF, generator);
      return { r: pearson(a, b), rho: spearman(a, b), panelR: pearson(panelMeans, b), panelRho: spearman(panelMeans, b) };
    });
    return {
      words: rated.length,
      peopleWithPeople: { pearson: v.r, spearman: v.rho },
      panelWithPeople: { pearson: v.panelR, spearman: v.panelRho },
    };
  });
  return {
    words: words.length,
    halfSize: HALF,
    splits,
    peopleWithPeople: averaged((pairs) => summary(pairs)),
    panelWithPeople: averaged((pairs) => summary(pairs.map(([, b], i) => [panel[i], b]))),
    panelMinusPeople,
    byChannel,
  };
})();
for (const k of ['peopleWithPeople', 'panelWithPeople']) {
  const v = panelBesidePeople[k];
  process.stdout.write(`  ${k}: dominant ${v.agreement.toFixed(3)} (kappa ${v.kappa.toFixed(3)}), maximum strength r = ${v.maximumPerceptualStrength.toFixed(3)}, exclusivity r = ${v.modalityExclusivity.toFixed(3)}\n`);
}
for (const [k, { estimate, ci }] of Object.entries(panelBesidePeople.panelMinusPeople)) {
  process.stdout.write(`  panel minus people, ${k}: ${estimate.toFixed(3)} [${ci.map((v) => v.toFixed(3)).join(', ')}]\n`);
}
for (const [d, v] of Object.entries(panelBesidePeople.byChannel)) {
  const pair = ({ pearson: r, spearman: rho }) => `r = ${r.toFixed(3)}, rho = ${rho.toFixed(3)}`;
  process.stdout.write(`  ${d.padEnd(14)} people with people ${pair(v.peopleWithPeople)}; panel with people ${pair(v.panelWithPeople)}\n`);
}

// The human means among the words whose panel mean is zero on a channel.
const amongPanelZeros = perChannel((d) => {
  const words = sample.map((i) => i.word).filter((w) => machineMean.get(w)[d] === 0);
  const byWord = words.map((w) => ratingsOf(w.toUpperCase(), d));
  const rel = singleRaterReliability(byWord, { halfSize: 6 });
  if (!rel) return { words: words.length, r1: null, reliabilityOfPublishedMeans: null };
  const means = reliabilityOfMeans(rel.r1, byWord.map((r) => r.length));
  return { words: words.length, wordsWithTwelve: rel.words, r1: rel.r1, reliabilityOfPublishedMeans: means.reliability, harmonicRaters: means.harmonicRaters };
});
for (const d of ['taste', 'smell']) process.stdout.write(`  human ${d} means among the panel's ${amongPanelZeros[d].words} zeros: reliability ${amongPanelZeros[d].reliabilityOfPublishedMeans.toFixed(3)}\n`);

// The probability that as many people as there were simulated raters of a word,
// drawn at random from those who rated it, would all answer zero, averaged over
// words and channels. It is exact: with z zeros among n ratings, m draws without
// replacement are all zero with probability C(z, m) / C(n, m).
const allZero = (z, n, m) => {
  let p = 1;
  for (let i = 0; i < m; i += 1) p *= Math.max(0, z - i) / (n - i);
  return p;
};
const zerosAtPanelSize = (() => {
  const cells = sample.flatMap(({ word }) => ALL_DIMENSIONS.map((d) => {
    const people = ratingsOf(word.toUpperCase(), d);
    const m = machine.get(word).filter((v) => typeof v[d] === 'number').length;
    return { people, m, machineZero: machineMean.get(word)[d] === 0 };
  }));
  const usable = cells.filter((c) => c.people.length >= c.m);
  return {
    cells: cells.length,
    cellsWithEnoughPeople: usable.length,
    machine: mean(usable.map((c) => (c.machineZero ? 1 : 0))),
    allPeople: mean(usable.map((c) => (c.people.every((x) => x === 0) ? 1 : 0))),
    peopleAtPanelSize: mean(usable.map((c) => allZero(c.people.filter((x) => x === 0).length, c.people.length, c.m))),
  };
})();
process.stdout.write(`  unanimous zeros: panel ${zerosAtPanelSize.machine.toFixed(3)}, all people ${zerosAtPanelSize.allPeople.toFixed(3)}, as many people as simulated raters ${zerosAtPanelSize.peopleAtPanelSize.toFixed(3)}\n`);

// H1b with nothing held fixed. criterion.mjs keeps the reliabilities at their
// full-sample values within its bootstrap. Here each resample of the 246 new words
// also estimates both reliabilities anew, on the resampled words that both panels
// rated at least twelve times, as in the main analysis. The splits are drawn once.
// Under rankOrder, the observed correlations and the reliabilities are Spearman's
// rho, as in H1. The Spearman-Brown formula holds for ranks only roughly. Where most
// words tie near zero, as on taste and smell, it makes the means of many raters look
// more reliable than they are, which exaggerates the reduction. Under byHalfSize, the
// human reliabilities come from halves of 4, 6 and 8 raters on the same words, those
// with at least sixteen known ratings. The larger the halves, the less the formula has
// to project, so a figure that falls from 4 to 8 is an upper estimate.
// correctedWithoutProjection needs no formula for the people. The panel is correlated
// with the mean of one half, and the correction uses the correlation between halves.
process.stdout.write('The reduction of the agreement gap, with reliabilities estimated anew...\n');
const gapReduction = (() => {
  const words = sample.filter((i) => i.set === 'confirmatory').map((i) => i.word);
  const benchmark = read('human-benchmark-results.json').humanReliabilityOnConfirmatoryWords;
  const channelFor = (coefficient) => perChannel((d) => {
    const human = words.map((w) => ratingsOf(w.toUpperCase(), d));
    const simulated = words.map((w) => machine.get(w).map((v) => v[d]).filter((x) => typeof x === 'number'));
    const eligible = new Set(benchmark[d].wordSet);
    const position = new Map(words.filter((w) => eligible.has(w)).map((w, i) => [w, i]));
    const pick = (byWord) => byWord.filter((_, i) => eligible.has(words[i]));
    return {
      x: words.map((w) => machineMean.get(w)[d]),
      y: words.map((w) => published.get(w.toUpperCase())[d]),
      raters: { human: human.map((r) => r.length), machine: simulated.map((r) => r.length) },
      position: words.map((w) => position.get(w) ?? -1),
      halves: {
        human: splitHalfOver(pick(human), 6, SPLITS, SEED, coefficient),
        machine: splitHalfOver(pick(simulated), 6, SPLITS, SEED, coefficient),
      },
    };
  });
  const gap = (values) => mean(PERCEPTUAL_DIMENSIONS.map((d) => values[d])) - mean(ACTION_DIMENSIONS.map((d) => values[d]));
  const reduction = (coefficient, channel = channelFor(coefficient)) => jointBootstrap(words.map((_, i) => i), (rows) => {
    const observed = {};
    const corrected = {};
    for (const d of ALL_DIMENSIONS) {
      const c = channel[d];
      const positions = rows.map((i) => c.position[i]).filter((i) => i >= 0);
      const reliability = (who) => reliabilityOfMeans(singleRaterFrom(c.halves[who](positions), 6), rows.map((i) => c.raters[who][i])).reliability;
      observed[d] = coefficient(rows.map((i) => c.x[i]), rows.map((i) => c.y[i]));
      corrected[d] = disattenuate(observed[d], reliability('machine'), reliability('human'));
    }
    return { uncorrected: gap(observed), corrected: gap(corrected), reduction: gap(observed) - gap(corrected) };
  }, { resamples: RESAMPLES }).summary;
  // No bootstrap is needed here, so there is time for many more splits.
  const HALF_SIZE_SPLITS = 300;
  const byHalfSize = (coefficient, channel = channelFor(coefficient)) => {
    const all = words.map((_, i) => i);
    const observed = perChannel((d) => coefficient(channel[d].x, channel[d].y));
    const machineReliability = perChannel((d) => {
      const positions = channel[d].position.filter((i) => i >= 0);
      return reliabilityOfMeans(singleRaterFrom(channel[d].halves.machine(positions), 6), channel[d].raters.machine).reliability;
    });
    return Object.fromEntries([4, 6, 8].map((half) => {
      const corrected = {};
      const direct = {};
      for (const d of ALL_DIMENSIONS) {
        const enough = words.filter((w) => ratingsOf(w.toUpperCase(), d).length >= 16);
        const rand = mulberry32(SEED);
        const groups = Array.from({ length: HALF_SIZE_SPLITS }, () => twoGroupMeans(enough.map((w) => ratingsOf(w.toUpperCase(), d)), half, rand));
        const x = enough.map((w) => machineMean.get(w)[d]);
        const between = mean(groups.map(([a, b]) => coefficient(a, b)));
        corrected[d] = disattenuate(observed[d], machineReliability[d], reliabilityOfMeans(singleRaterFrom(between, half), all.map((i) => channel[d].raters.human[i])).reliability);
        direct[d] = disattenuate(mean(groups.map(([a, b]) => (coefficient(x, a) + coefficient(x, b)) / 2)), machineReliability[d], between);
      }
      return [half, { corrected: gap(corrected), reduction: gap(observed) - gap(corrected), correctedWithoutProjection: gap(direct) }];
    }));
  };
  return {
    splits: SPLITS,
    halfSizeSplits: HALF_SIZE_SPLITS,
    ...reduction(pearson),
    byHalfSize: byHalfSize(pearson),
    rankOrder: { ...reduction(spearman), byHalfSize: byHalfSize(spearman) },
  };
})();
for (const [name, result] of [["Pearson's r", gapReduction], ["Spearman's rho", gapReduction.rankOrder]]) {
  for (const k of ['uncorrected', 'corrected', 'reduction']) {
    const { estimate, ci } = result[k];
    process.stdout.write(`  ${name}: ${k} ${estimate.toFixed(3)} [${ci.map((v) => v.toFixed(3)).join(', ')}]\n`);
  }
  for (const [half, { corrected, reduction, correctedWithoutProjection }] of Object.entries(result.byHalfSize)) {
    process.stdout.write(`  ${name}: halves of ${half}: corrected ${corrected.toFixed(3)}, reduction ${reduction.toFixed(3)}, corrected without projection ${correctedWithoutProjection.toFixed(3)}\n`);
  }
}

writeFileSync(resolve(here, 'human-sensitivity-results.json'), `${JSON.stringify({
  source: { dataset: 'Lancaster Sensorimotor Norms, trial-level ratings (Lynott et al., 2020)', file: LANCASTER_FILES.trial.osfName, sha256: LANCASTER_FILES.trial.sha256, osf: 'https://osf.io/rwhs6/' },
  rankOrder: { halfSize: HALF, splits: SPLITS, byChannel: rankOrder },
  derivedMeasures,
  concreteness,
  raterLevel: { byChannel: raterLevel },
  panelBesidePeople,
  amongPanelZeros,
  zerosAtPanelSize,
  gapReduction,
}, null, 2)}\n`);
process.stdout.write('Wrote human-sensitivity-results.json\n');
