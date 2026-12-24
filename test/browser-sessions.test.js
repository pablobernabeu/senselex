// Whole rating sessions in Chromium, Firefox and WebKit, one in a left-to-right
// script (English, the 58 words of the starter set) and one in a right-to-left
// script (Hebrew, its six core words). A scripted participant opens a study link,
// and the session is interrupted as a real one can be:
//
//   1. the first words are rated with a connection, which fails once after the
//      Atlas has stored a rating and before the browser learns of it
//   2. the browser loses its connection, more words are rated, one of them is
//      changed, and the browser is closed before the connection is back
//   3. the browser is opened again while the Atlas is off the network, and more
//      words are rated
//   4. the browser loses its connection and gets it back, with the Atlas on the
//      network again, and the rest is rated
//
// The ratings entered are then compared, value by value, with those stored in the
// browser, those in the exported dataset, those in the trial-level CSV and those
// the Atlas received. A value agrees only if it also has the participant, the
// language, the concept and the word it was entered for. Every fifth word is typed on the keyboard, and the other
// entries are set by the script. Two English words and one Hebrew word are recorded as
// unknown, and some channels are left blank, so that both are followed too. The
// values are made up, by a fixed rule, and no person took part.
//
// The browser closes for good between steps 2 and 3: its whole process ends, and
// a new one opens the same profile. The page is served over HTTP, as a study
// would host it.
//
// The tests need Playwright and the three browsers and skip where they are
// missing. `npm run sessions` runs this file alone and writes the comparison to
// validation/browser-sessions-results.json.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { release, tmpdir, type } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { startTestServer } from './helpers.js';
import { ALL_DIMENSIONS } from '../src/domain/dimensions.js';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let playwright = null;
try { playwright = require('playwright'); } catch {}

const SESSIONS = [
  { code: 'eng', language: 'English', direction: 'ltr', unknown: [4, 40] },
  { code: 'heb', language: 'Hebrew', direction: 'rtl', unknown: [3] },
];
const report = [];

// Serves the page's folder, as any static host would.
function servePage() {
  const types = { 'index.html': 'text/html; charset=utf-8', 'words.js': 'text/javascript; charset=utf-8' };
  const server = http.createServer((request, response) => {
    const name = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html';
    if (!types[name]) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'Content-Type': types[name] });
    response.end(readFileSync(resolve(here, '../web-static', name)));
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

// The rating of one word on one channel: a whole or half number from 0 to 5, or
// null for a channel left blank.
function madeUpValue(wordIndex, channelIndex) {
  const n = (wordIndex * 7 + channelIndex * 5 + wordIndex * channelIndex) % 13;
  return n > 10 ? (channelIndex === 0 ? 0 : null) : n / 2;
}
const madeUpRating = (wordIndex) => Object.fromEntries(
  ALL_DIMENSIONS.map((d, i) => [d, madeUpValue(wordIndex, i)]).filter(([, v]) => v !== null),
);

// 'participant|language|concept|word|channel' -> value, the form in which the
// five records are compared.
const flat = (pairs) => new Map(pairs.flatMap(([label, dims]) =>
  Object.entries(dims).filter(([, v]) => v !== null && v !== undefined).map(([d, v]) => [[...label, d].join('|'), v])));

// How a record of the ratings differs from what was entered.
function compare(entered, found, rows) {
  return {
    values: found.size,
    missing: [...entered.keys()].filter((k) => !found.has(k)).length,
    different: [...entered].filter(([k, v]) => found.has(k) && found.get(k) !== v).length,
    unexpected: [...found.keys()].filter((k) => !entered.has(k)).length,
    repeated: rows - found.size,
  };
}
const AGREES = (values) => ({ values, missing: 0, different: 0, unexpected: 0, repeated: 0 });

async function runSession(engine, { code, language, direction, unknown }) {
  const profile = mkdtempSync(join(tmpdir(), 'senselex-session-'));
  const host = await servePage();
  const origin = `http://127.0.0.1:${host.address().port}`;
  const atlas = await startTestServer({ SENSELEX_CORS_ORIGINS: origin, SENSELEX_RATE_MAX: '100000' });
  const participant = '5f00000000000000000000aa';
  const link = `${origin}/?lang=${code}&task=rating&cc=DONE&PROLIFIC_PID=${participant}&STUDY_ID=S1`
    + `&token=test-token&atlas=${encodeURIComponent(atlas.base)}`;
  const errors = [];
  let context = null;
  let page = null;
  const open = async () => {
    context = await engine.launchPersistentContext(profile, { acceptDownloads: true, locale: 'en-GB' });
    page = context.pages()[0] ?? await context.newPage();
    // WebKit also reports a request that finds no server here, although the page
    // catches it. Losing the connection is part of the session.
    page.on('pageerror', (error) => { if (!/due to access control checks/.test(error.message)) errors.push(error.message); });
    await page.goto(link);
  };
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('senselex.dataset.v5')));
  const waiting = async () => (await stored()).ratings.filter((r) => r.pending).length;
  const held = () => atlas.db.prepare('SELECT COUNT(*) AS n FROM ratings').get().n;
  const goTo = async (index) => {
    for (;;) {
      const [, at, of] = /item (\d+) of (\d+)/.exec(await page.textContent('#c-area .gloss')).map(Number);
      if (at - 1 === index) return;
      await page.click(`#c-area button:has-text("${(index - at + 1 + of) % of <= of / 2 ? 'Next' : 'Previous'}")`);
    }
  };
  const settled = (text, limit = 30000) =>
    page.waitForFunction((t) => document.querySelector('#c-study').textContent.includes(t), text, { timeout: limit });
  const download = async (button) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
    return readFileSync(await file.path(), 'utf8');
  };

  const entered = new Map(); // word -> the rating last entered for it
  const words = [];
  const enter = async (index, dims) => {
    await goTo(index);
    const word = await page.textContent('#c-area .word');
    assert.equal(await page.$eval('#c-area .word', (node) => getComputedStyle(node).direction), direction);
    if (index % 5 === 0) {
      await page.focus(`#cr-${ALL_DIMENSIONS[0]}`);
      for (const d of ALL_DIMENSIONS) {
        if (dims[d] !== undefined) await page.keyboard.type(String(dims[d]));
        if (d !== ALL_DIMENSIONS.at(-1)) await page.keyboard.press('Tab');
      }
      await page.keyboard.press('Enter');
    } else {
      await page.evaluate((values) => {
        for (const input of document.querySelectorAll('#c-area input')) {
          input.value = values[input.id.slice(3)] ?? '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        document.querySelector('#c-area button.act').click();
      }, dims);
    }
    entered.set(word, dims);
    words[index] = word;
  };
  const answer = async (from, to) => {
    for (let i = from; i < to; i += 1) {
      if (unknown.includes(i)) { await goTo(i); await page.click('#c-area button:has-text("Don\'t know this word")'); } else await enter(i, madeUpRating(i));
    }
  };

  try {
    await open();
    const items = await page.evaluate((lang) => defaultDataset().items.filter((i) => i.language === lang), code);
    atlas.repo.upsertLanguage({ code, name: language, script: 'x', direction });
    for (const item of items) atlas.repo.upsertConcept({ id: item.conceptId, gloss: item.gloss });
    const quarter = (n) => Math.round((items.length * n) / 4);

    // 1. With a connection. The Atlas stores the last of these ratings, but its
    // answer is lost, so the browser has to send that rating again.
    await answer(0, quarter(1) - 1);
    await settled('nothing waiting');
    const failed = page.waitForEvent('requestfailed');
    await page.route('**/v1/sync', async (route) => { await route.fetch(); await route.abort('connectionreset'); }, { times: 1 });
    await answer(quarter(1) - 1, quarter(1));
    await failed;
    const first = held();
    assert.equal(first, entered.size);
    assert.equal(await waiting(), 1);

    // 2. Without one, to the point of closing the browser. A rating changed before
    // it has been submitted reaches the Atlas as changed.
    await context.setOffline(true);
    await answer(quarter(1), quarter(2));
    const changed = quarter(2) - 1;
    await enter(changed, { ...madeUpRating(changed), touch: 4.5 });
    const waitingWhenClosed = await waiting();
    assert.equal(waitingWhenClosed, entered.size - first + 1);
    assert.equal(held(), first);
    // Playwright restores the connection just before it closes the browser, so the
    // Atlas goes off the network first.
    await atlas.unplug();
    await context.close();

    // 3. Opened again with the Atlas out of reach. The answers are still there.
    await open();
    assert.equal(await waiting(), waitingWhenClosed);
    for (const index of [0, changed]) {
      await goTo(index);
      const shown = await page.$$eval('#c-area input', (inputs) => inputs.map((i) => [i.id.slice(3), i.value]).filter(([, v]) => v !== ''));
      assert.deepEqual(Object.fromEntries(shown.map(([d, v]) => [d, Number(v)])), entered.get(words[index]));
    }
    await answer(quarter(2), quarter(3));
    assert.equal(held(), first);

    // 4. The connection drops and returns, now with the Atlas, and the backlog goes
    // out at once, before the page's next attempt 15 seconds after the last. The
    // rest follows.
    await context.setOffline(true);
    await atlas.plugIn();
    await context.setOffline(false);
    await settled('nothing waiting', 10000);
    assert.equal(held(), entered.size);
    await answer(quarter(3), items.length);
    await page.waitForFunction(() => /All ratings have been submitted/.test(document.querySelector('#c-area').textContent));

    // The five records of the session.
    const conceptOf = new Map(items.map((i) => [i.word, i.conceptId]));
    const wanted = flat([...entered].map(([word, dims]) => [[participant, code, conceptOf.get(word), word], dims]));
    // The CSV holds text, so that an empty cell is not taken for a 0.
    const asText = new Map([...wanted].map(([key, value]) => [key, String(value)]));
    const inBrowser = await stored();
    await page.click('#tabs button[data-view="manage"]');
    const dataset = JSON.parse(await download('#d-export'));
    await page.click('#tabs button[data-view="explore"]');
    await page.selectOption('#e-language', code);
    const csv = (await download('#e-download-long')).trim().split('\n').slice(1).map((line) => line.split(','));
    const received = atlas.db.prepare('SELECT * FROM ratings').all();
    const rows = (pairs) => pairs.reduce((n, [, dims]) => n + Object.values(dims).filter((v) => v !== null).length, 0);
    const pairs = {
      storedInBrowser: inBrowser.ratings.map((r) => [[r.participant, r.language, r.conceptId, r.word], r.dims]),
      exportedDataset: dataset.ratings.map((r) => [[r.participant, r.language, r.conceptId, r.word], r.dims]),
      trialLevelCsv: csv.map((cells) => [cells.slice(0, 4), { [cells[4]]: cells[5] }]),
      receivedByAtlas: received.map((r) => [[r.participant_ref, r.language_code, r.concept_id, r.word], Object.fromEntries(ALL_DIMENSIONS.map((d) => [d, r[d]]))]),
    };
    const compared = Object.fromEntries(Object.entries(pairs).map(([name, list]) =>
      [name, compare(name === 'trialLevelCsv' ? asText : wanted, flat(list), rows(list))]));
    const unknownWords = unknown.map((i) => items[i].word).sort();
    const skips = [inBrowser, dataset].map((d) => d.skips.map((s) => s.word).sort());

    report.push({
      browser: engine.name(), language: code, direction,
      words: items.length, wordsRated: entered.size, wordsUnknown: unknown.length, valuesEntered: wanted.size,
      ratedOffline: waitingWhenClosed - 1, ...compared,
      unknownWordsKept: skips.every((list) => JSON.stringify(list) === JSON.stringify(unknownWords)),
    });
    for (const [name, result] of Object.entries(compared)) assert.deepEqual(result, AGREES(wanted.size), name);
    for (const list of skips) assert.deepEqual(list, unknownWords);
    assert.deepEqual(errors, []);
  } finally {
    await context?.close().catch(() => {});
    await atlas.stop();
    await new Promise((done) => host.close(done));
    // On Windows, a browser can hold its profile for a moment after it has closed.
    // A folder left in the temporary directory is no fault of the session.
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  }
}

const versions = {};
for (const name of ['chromium', 'firefox', 'webkit']) {
  for (const session of SESSIONS) {
    test(`${session.language} in ${name}: a session keeps every rating through interruptions`, { skip: playwright ? false : 'Playwright is not installed' }, async (t) => {
      try {
        const browser = await playwright[name].launch();
        versions[name] = browser.version();
        await browser.close();
      } catch {
        t.skip(`Playwright cannot launch ${name}`);
        return;
      }
      await runSession(playwright[name], session);
    });
  }
}

after(() => {
  const option = process.argv.indexOf('--report');
  if (option === -1 || report.length === 0) return;
  writeFileSync(resolve(process.argv[option + 1]), `${JSON.stringify({
    playwright: require('playwright/package.json').version,
    browsers: versions,
    system: `${type()} ${release()}`,
    sessions: report,
  }, null, 2)}\n`);
});
