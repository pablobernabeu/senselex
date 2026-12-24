// The jsPsych plugin must stay in lock-step with the domain constants: same
// eleven dimensions, same 0-to-5 scale, and a trial shape the Atlas validators
// accept once mapped onto their field names. These tests evaluate the plugin
// file the way a browser would (a classic script against a jsPsychModule
// global) and compare its default dimensions with ALL_DIMENSIONS. They also
// drive its save and don't-know buttons, push a hand-written trial result
// through validateRating and check that the word reaches the trial as text.
// The plugin writes its 0-to-5 bounds as literals, and no test here compares
// them with RATING_MIN and RATING_MAX.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ALL_DIMENSIONS, RATING_MIN, RATING_MAX } from '../src/domain/dimensions.js';
import { validateRating } from '../src/domain/validation.js';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../integrations/jspsych/plugin-senselex-rating.js'), 'utf8');

function loadPlugin() {
  const jsPsychModule = {
    ParameterType: { STRING: 'STRING', OBJECT: 'OBJECT', INT: 'INT', HTML_STRING: 'HTML_STRING', BOOL: 'BOOL' },
  };
  const factory = new Function(
    'jsPsychModule',
    `${source}\nreturn jsPsychSenselexRating;`,
  );
  return factory(jsPsychModule);
}

test('plugin evaluates as a classic script and declares itself', () => {
  const Plugin = loadPlugin();
  assert.equal(Plugin.info.name, 'senselex-rating');
  assert.equal(typeof Plugin.prototype.trial, 'function');
});

test('plugin default dimensions match the domain constants exactly', () => {
  const Plugin = loadPlugin();
  assert.deepEqual(Plugin.info.parameters.dimensions.default, [...ALL_DIMENSIONS]);
});

test('a trial result maps onto a rating the Atlas validators accept', () => {
  // The data the standalone plugin finishes a rated trial with, mapped onto
  // the Atlas field names (concept_id to conceptId, language to languageCode,
  // dims to ratings, plus a clientId and a participantRef): a rating record as
  // the browser edition submits it to /v1/sync, less the `kind` that /v1/sync
  // reads before it calls validateRating.
  const trialData = {
    concept_id: 'CAFÉ',
    word: 'café',
    language: 'fra',
    dims: { smell: 5, taste: 4.5, vision: 2 },
    rt: 8000,
  };
  const validated = validateRating({
    clientId: 'jsx-test-1',
    languageCode: trialData.language,
    conceptId: trialData.concept_id,
    word: trialData.word,
    participantRef: 'P01',
    ratings: trialData.dims,
  });
  assert.equal(validated.conceptId, 'CAFÉ');
  assert.deepEqual(validated.ratings, trialData.dims);
});

test('unicode concept identifiers from multilingual clients validate', () => {
  for (const conceptId of ['ACCIÓN', 'ΝΕΡΌ', 'قهوة', '水']) {
    const value = validateRating({
      clientId: 'jsx-test-2',
      languageCode: 'xxx',
      conceptId,
      word: 'w',
      ratings: { touch: RATING_MIN, vision: RATING_MAX },
    });
    assert.equal(value.conceptId, conceptId);
  }
});

// A display element just rich enough for the plugin: it hands back one object per
// selector, with a value and click handlers, so a trial can be driven without a
// browser.
function fakeDisplay(values = {}) {
  const nodes = new Map();
  const node = (selector) => {
    if (!nodes.has(selector)) {
      const listeners = {};
      const value = values[selector.replace('#sx-', '')] ?? '';
      nodes.set(selector, {
        value,
        // As a browser judges <input type="number" min="0" max="5" step="0.5">.
        validity: { valid: value === '' || (Number(value) >= 0 && Number(value) <= 5 && Number(value) * 2 % 1 === 0) },
        focus() {},
        textContent: '',
        addEventListener: (type, fn) => { listeners[type] = fn; },
        click: () => listeners.click(),
      });
    }
    return nodes.get(selector);
  };
  return { innerHTML: '', querySelector: node, node };
}

function runTrial(values) {
  const Plugin = loadPlugin();
  const finished = [];
  const plugin = new Plugin({ finishTrial: (data) => finished.push(data) });
  const display = fakeDisplay(values);
  plugin.trial(display, {
    word: 'café', concept_id: 'COFFEE', language: 'fra', direction: 'ltr',
    dimensions: [...ALL_DIMENSIONS], preamble: '', button_label: 'Save', dont_know_label: "Don't know",
  });
  return { display, finished };
}

test('plugin version 2 marks trials collected under the Lancaster wording', () => {
  assert.equal(loadPlugin().info.version, '2.0.2');
});

test('a saved trial carries its ratings and dont_know false', () => {
  const { display, finished } = runTrial({ smell: '5', taste: '4.5' });
  display.node('#sx-save').click();
  assert.equal(finished.length, 1);
  assert.deepEqual(finished[0].dims, { smell: 5, taste: 4.5 });
  assert.equal(finished[0].dont_know, false);
});

test('the dont-know button ends the trial with no ratings', () => {
  const { display, finished } = runTrial({ smell: '5' });
  display.node('#sx-dk').click();
  assert.equal(finished.length, 1);
  assert.deepEqual(finished[0].dims, {});
  assert.equal(finished[0].dont_know, true);
});

test('the second of two quick presses on the dont-know button is ignored', () => {
  const Plugin = loadPlugin();
  const finished = [];
  const plugin = new Plugin({ finishTrial: (data) => finished.push(data) });
  for (const word of ['one', 'two']) {
    const display = fakeDisplay({});
    plugin.trial(display, {
      word, concept_id: word.toUpperCase(), language: 'eng', direction: 'ltr',
      dimensions: [...ALL_DIMENSIONS], preamble: '', button_label: 'Save', dont_know_label: "Don't know",
    });
    display.node('#sx-dk').click();
  }
  assert.deepEqual(finished.map((data) => data.word), ['one']);
});

test('saving with no rating asks for one and does not end the trial', () => {
  const { display, finished } = runTrial({});
  display.node('#sx-save').click();
  assert.equal(finished.length, 0);
  assert.match(display.node('#sx-msg').textContent, /at least one rating/);
});

test('an entry off the scale is refused, not dropped', () => {
  for (const entry of ['6', '-1', '55', '2.37']) {
    const { display, finished } = runTrial({ smell: '5', taste: entry });
    display.node('#sx-save').click();
    assert.equal(finished.length, 0, `${entry} was accepted`);
    assert.match(display.node('#sx-msg').textContent, /^By tasting: enter a whole or half number/);
  }
});

test('the plugin shows the word, language and direction as text', () => {
  const Plugin = loadPlugin();
  const finished = [];
  const plugin = new Plugin({ finishTrial: (data) => finished.push(data) });
  const display = fakeDisplay({});
  const word = '<img src=x onerror="alert(1)"> & co';
  plugin.trial(display, {
    word, concept_id: 'TAG', language: 'x"y', direction: 'rtl"><b>',
    dimensions: [...ALL_DIMENSIONS], preamble: '', button_label: 'Save', dont_know_label: "Don't know",
  });
  assert.ok(display.innerHTML.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; co</div>'));
  assert.ok(display.innerHTML.includes('dir="rtl&quot;&gt;&lt;b&gt;" lang="x&quot;y"'));
  assert.ok(!display.innerHTML.includes('<img'));
  display.node('#sx-dk').click();
  assert.equal(finished[0].word, word);
});
