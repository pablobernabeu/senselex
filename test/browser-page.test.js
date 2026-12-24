// The browser edition's interface and the Atlas page need a DOM, which Node does
// not have, so these tests load both in headless Chromium through Playwright. The
// project installs no dependencies, so they run only where Playwright and its
// Chromium are already installed and skip otherwise. The ci workflow's browser
// job installs both, so the tests run there.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { startTestServer, AUTH } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const PAGE = pathToFileURL(resolve(here, '../web-static/index.html')).href;

// Loaded with require rather than import, so that a Playwright installed
// globally and found through NODE_PATH is used too.
let chromium = null;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {}

// Runs `drive` with a fresh browser context, which has its own empty storage, and
// fails if a page threw an error.
function browserTest(name, drive) {
  test(name, { skip: chromium ? false : 'Playwright is not installed' }, async (t) => {
    let browser;
    try {
      browser = await chromium.launch();
    } catch {
      t.skip('Playwright cannot launch Chromium');
      return;
    }
    try {
      const context = await browser.newContext();
      const errors = [];
      const open = async (url = PAGE) => {
        const page = await context.newPage();
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(url);
        return page;
      };
      await drive(open);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}

const show = (page, view) => page.click(`#tabs button[data-view="${view}"]`);
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('senselex.dataset.v5')));
const save = (page) => page.click('#c-area button.act');

async function startCollecting(page, participant, { language = 'eng', task = 'rating' } = {}) {
  await page.selectOption('#c-language', language);
  await page.selectOption('#c-task', task);
  await page.fill('#c-participant', participant);
}

// A concept with a single naming response has no agreement figure, because
// agreement needs two responses to compare. Explore must show that cell blank,
// like any other undefined measure, and still draw the codability table.
browserTest('Explore shows a concept with a single naming response', async (open) => {
  const page = await open();
  await startCollecting(page, 'P01', { task: 'naming' });
  await page.fill('#cn-name', 'smoky');
  await save(page);

  await show(page, 'explore');
  await page.selectOption('#e-language', 'eng');
  const rows = await page.$$eval('#e-cod tbody tr', (trs) => trs.map((tr) => [...tr.cells].map((td) => td.textContent)));
  assert.equal(rows.length, 1);
  // Responses, distinct names, agreement and mean length.
  assert.deepEqual(rows[0].slice(1), ['1', '1', '', '1.00']);
});

browserTest('the study builder opens and offers the languages that have a word bank', async (open) => {
  const page = await open();
  await show(page, 'manage');
  assert.ok(await page.isVisible('#b-language'));
  const offered = await page.$$eval('#b-language option', (options) => options.map((o) => o.value));
  const banks = await page.evaluate(() => Object.keys(BANKS));
  assert.deepEqual([...offered].sort(), [...banks].sort());

  await page.selectOption('#b-language', 'spa');
  const before = (await stored(page))?.items.length ?? await page.evaluate(() => defaultDataset().items.length);
  await page.fill('#b-count', '7');
  await page.click('#b-add');
  assert.match(await page.textContent('#m-msg'), /^Added \d+ word\(s\) to the Spanish items/);
  assert.ok((await stored(page)).items.length > before);
});

browserTest('a rater sees no concept id, concreteness or frequency for the word', async (open) => {
  const page = await open();
  for (const [language, task] of [['eng', 'rating'], ['heb', 'rating'], ['eng', 'naming']]) {
    await startCollecting(page, 'P01', { language, task });
    assert.match(await page.textContent('#c-area .gloss'), /^item 1 of \d+ · 0 done by P01$/);
  }
});

browserTest('an entry off the scale is refused, not dropped', async (open) => {
  const page = await open();
  await startCollecting(page, 'P01');
  await page.fill('#cr-touch', '3');
  for (const entry of ['6', '-1', '2.37']) {
    await page.fill('#cr-smell', entry);
    await save(page);
    assert.match(await page.textContent('#c-help'), /^By smelling: enter a whole or half number/);
    assert.equal((await stored(page))?.ratings.length ?? 0, 0, `${entry} was accepted`);
  }
  await page.fill('#cr-smell', '2.5');
  await save(page);
  assert.deepEqual((await stored(page)).ratings.map((r) => r.dims), [{ touch: 3, smell: 2.5 }]);
});

browserTest('naming reads a bank word in its own language and a core cue in English', async (open) => {
  const page = await open();
  // Chromium has no voices here, so stand-ins record what would be spoken.
  await page.evaluate(() => {
    window.spoken = [];
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ lang: 'en-GB', name: 'en' }, { lang: 'es-ES', name: 'es' }], cancel() {}, resume() {},
      speak: (u) => window.spoken.push(u.lang),
    } });
  });
  await startCollecting(page, 'P01', { language: 'spa', task: 'naming' });
  assert.equal(await page.getAttribute('#c-area .word', 'lang'), 'spa');
  await page.click('#c-area button:has-text("Read aloud")');
  await startCollecting(page, 'P01', { language: 'heb', task: 'naming' });
  assert.equal(await page.getAttribute('#c-area .word', 'lang'), 'eng');
  await page.click('#c-area button:has-text("Read aloud")');
  assert.deepEqual((await page.evaluate(() => window.spoken)).map((l) => l.slice(0, 2)), ['es', 'en']);
});

browserTest('two open tabs keep the ratings of both', async (open) => {
  const first = await open();
  const second = await open();
  await startCollecting(first, 'A1');
  await startCollecting(second, 'B1');
  for (const page of [first, second, first, second]) {
    await page.fill('#cr-touch', '3');
    await save(page);
  }
  const participants = (await stored(first)).ratings.map((r) => r.participant).sort();
  assert.deepEqual(participants, ['A1', 'A1', 'B1', 'B1']);
});

browserTest('a failed save is reported on the open tab until a save succeeds', async (open) => {
  const page = await open();
  await startCollecting(page, 'P01');
  await page.evaluate(() => {
    window.setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  });
  await page.fill('#cr-touch', '3');
  await save(page);
  assert.ok(await page.isVisible('#save-warning'));
  assert.match(await page.textContent('#save-warning'), /could not be saved/);

  // An import that cannot be stored must not report success.
  await show(page, 'manage');
  await page.setInputFiles('#d-import', { name: 'd.json', mimeType: 'application/json', buffer: Buffer.from('{"languages":[],"items":[],"ratings":[],"responses":[]}') });
  await page.waitForTimeout(200);
  assert.doesNotMatch(await page.textContent('#m-msg'), /imported and merged/);

  // The rating made meanwhile is kept in memory and stored once there is room.
  await page.evaluate(() => { Storage.prototype.setItem = window.setItem; });
  await show(page, 'collect');
  await page.fill('#cr-touch', '4');
  await save(page);
  assert.equal(await page.textContent('#save-warning'), '');
  assert.deepEqual((await stored(page)).ratings.map((r) => r.dims.touch), [3, 4]);
});

browserTest('the Atlas page counts raters and stores a repeated submission once', async (open) => {
  const server = await startTestServer();
  try {
    const page = await open(server.base);
    await page.waitForFunction(() => document.querySelector('#language-select').value !== '');
    await page.selectOption('#language-select', 'tst');
    const fill = async (touch) => {
      await page.fill('[name="languageCode"]', 'tst');
      await page.fill('[name="conceptId"]', 'COFFEE');
      await page.fill('[name="word"]', 'kopi');
      await page.fill('#rating-touch', touch);
      await page.fill('[name="token"]', 'test-token');
    };
    const count = () => server.db.prepare('SELECT COUNT(*) AS n FROM ratings').get().n;

    // Two presses in quick succession.
    await fill('4');
    await page.evaluate(() => { const b = document.querySelector('#rating-form button[type="submit"]'); b.click(); b.click(); });
    await page.waitForFunction(() => /recorded/.test(document.querySelector('#form-status').textContent));
    assert.equal(count(), 1);

    // The rating is stored but the answer is lost, so the rater presses again.
    await fill('2');
    await page.route('**/v1/ratings', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
    await page.click('#rating-form button[type="submit"]');
    await page.waitForFunction(() => /Could not submit/.test(document.querySelector('#form-status').textContent));
    await page.click('#rating-form button[type="submit"]');
    await page.waitForFunction(() => /recorded/.test(document.querySelector('#form-status').textContent));
    assert.equal(count(), 2);

    await page.waitForFunction(() => document.querySelector('#norms-body tr')?.cells[2].textContent === '2');
  } finally {
    await server.stop();
  }
});

browserTest('a study link submits every rating to the Atlas once', async (open) => {
  const server = await startTestServer({ SENSELEX_CORS_ORIGINS: 'null' });
  try {
    for (const [path, body] of [['languages', { code: 'heb', name: 'Hebrew', script: 'Hebrew', direction: 'rtl' }], ['concepts', { id: 'WATER', gloss: 'water' }], ['concepts', { id: 'FIRE', gloss: 'fire' }]]) {
      await fetch(`${server.base}/v1/${path}`, { method: 'POST', headers: AUTH, body: JSON.stringify(body) });
    }
    const page = await open(`${PAGE}?lang=heb&PROLIFIC_PID=P9&token=test-token&atlas=${encodeURIComponent(server.base)}`);
    for (const touch of ['1', '2']) {
      await page.fill('#cr-touch', touch);
      await save(page);
    }
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('senselex.dataset.v5')).ratings.every((r) => !r.pending));
    assert.equal((await stored(page)).ratings.length, 2);
    assert.equal(server.db.prepare('SELECT COUNT(*) AS n FROM ratings').get().n, 2);
  } finally {
    await server.stop();
  }
});
