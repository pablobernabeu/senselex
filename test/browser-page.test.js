// The browser edition's interface and the Atlas page need a DOM, which Node does
// not have, so these tests load both in headless Chromium through Playwright. The
// project installs no dependencies, so they run only where Playwright and its
// Chromium are already installed and skip otherwise. The ci workflow's browser
// job installs both, so the tests run there.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
// fails if a page threw an error. Some waits have no limit of their own, so each
// test has one, and a test that hangs is named.
function browserTest(name, drive) {
  test(name, { skip: chromium ? false : 'Playwright is not installed', timeout: 120000 }, async (t) => {
    let browser;
    try {
      browser = await chromium.launch();
    } catch {
      t.skip('Playwright cannot launch Chromium');
      return;
    }
    try {
      const shared = await browser.newContext();
      const errors = [];
      // Pages share one storage, unless a test asks for a browser of its own by
      // giving options for it, such as a locale.
      const open = async (url = PAGE, options = null) => {
        const page = await (options ? await browser.newContext(options) : shared).newPage();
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

const importFile = async (page, dataset) => {
  await show(page, 'manage');
  await page.evaluate(() => document.querySelector('#m-msg').replaceChildren());
  await page.setInputFiles('#d-import', { name: 'd.json', mimeType: 'application/json', buffer: Buffer.from(typeof dataset === 'string' ? dataset : JSON.stringify(dataset)) });
  await page.waitForFunction(() => document.querySelector('#m-msg').textContent !== '');
  return page.textContent('#m-msg');
};
const download = async (page, button) => {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  return readFileSync(await file.path(), 'utf8');
};
const cells = (page, table) => page.$$eval(`${table} tbody tr`, (trs) => trs.map((tr) => [...tr.cells].map((td) => td.textContent)));

// An Atlas that holds Basque and the page's six core concepts.
async function basqueAtlas(overrides = {}) {
  const server = await startTestServer({ SENSELEX_CORS_ORIGINS: 'null', ...overrides });
  server.repo.upsertLanguage({ code: 'eus', name: 'Basque', script: 'Latin' });
  for (const id of ['WATER', 'FIRE', 'SUN', 'HAND', 'FISH', 'MILK']) server.repo.upsertConcept({ id, gloss: id.toLowerCase() });
  return { ...server, held: () => server.db.prepare('SELECT COUNT(*) AS n FROM ratings').get().n };
}
const studyLink = (server, { study, token = 'test-token' } = {}) =>
  `${PAGE}?lang=eus&task=rating&cc=CODE&PROLIFIC_PID=P9&token=${token}&atlas=${encodeURIComponent(server.base)}${study ? `&STUDY_ID=${study}` : ''}`;
const rate = async (page, times, value = '3') => {
  for (let i = 0; i < times; i += 1) { await page.fill('#cr-touch', value); await save(page); }
};
const panel = (page) => page.textContent('#c-area');
// Releases up to 0.3.0 stored no address with a rating.
const dropAddresses = (page) => page.evaluate(() => { const key = 'senselex.dataset.v5'; const d = JSON.parse(localStorage.getItem(key)); for (const r of [...d.ratings, ...d.skips]) delete r.atlas; localStorage.setItem(key, JSON.stringify(d)); });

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

browserTest('a second study in the same browser starts afresh and reaches its own Atlas', async (open) => {
  for (const [first, second] of [['A', 'B'], [undefined, undefined]]) {
    const servers = [await basqueAtlas(), await basqueAtlas()];
    try {
      const one = await open(studyLink(servers[0], { study: first }), {});
      await rate(one, 6);
      await one.waitForFunction(() => /All ratings have been submitted/.test(document.querySelector('#c-area').textContent));
      await one.goto(studyLink(servers[1], { study: second }));
      assert.match(await panel(one), /item 1 of 6 · 0 done by P9/);
      await rate(one, 6, '4');
      await one.waitForFunction(() => /All ratings have been submitted/.test(document.querySelector('#c-area').textContent));
      assert.deepEqual(servers.map((s) => s.held()), [6, 6]);
      assert.deepEqual((await stored(one)).ratings.map((r) => r.dims.touch), [3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4]);
      await one.goto(studyLink(servers[0], { study: first }));
      assert.match(await panel(one), /Every item is complete for this session \(6 of 6\)/);
      // The address tells the two apart in the trial-level file.
      await show(one, 'explore');
      await one.selectOption('#e-language', 'eus');
      const addresses = (await download(one, '#e-download-long')).trim().split('\n').map((line) => line.split(',').at(-1));
      assert.deepEqual(addresses, ['atlas', ...Array(6).fill(servers[0].base), ...Array(6).fill(servers[1].base)]);
    } finally {
      for (const server of servers) await server.stop();
    }
  }
});

browserTest('ratings that wait for one Atlas are not sent to another', async (open) => {
  const servers = [await basqueAtlas(), await basqueAtlas()];
  try {
    const page = await open(studyLink(servers[0], { study: 'A', token: 'wrong' }));
    await rate(page, 3);
    await page.waitForFunction(() => /token was not accepted/.test(document.querySelector('#c-study').textContent));
    await page.goto(studyLink(servers[1], { study: 'B' }));
    await rate(page, 1);
    await page.waitForFunction(() => /nothing waiting/.test(document.querySelector('#c-study').textContent));
    assert.deepEqual(servers.map((s) => s.held()), [0, 1]);
    // A rating left waiting by 0.3.0 has no address.
    await dropAddresses(page);
    await page.goto(studyLink(servers[0], { study: 'A' }));
    await page.waitForFunction(() => /nothing waiting/.test(document.querySelector('#c-study').textContent));
    assert.deepEqual(servers.map((s) => s.held()), [3, 1]);
  } finally {
    for (const server of servers) await server.stop();
  }
});

browserTest('ratings that wait follow their study to a new address', async (open) => {
  const servers = [await basqueAtlas(), await basqueAtlas()];
  try {
    const page = await open(studyLink(servers[0], { study: 'A', token: 'wrong' }));
    await rate(page, 2);
    await page.waitForFunction(() => /token was not accepted/.test(document.querySelector('#c-study').textContent));
    await page.goto(studyLink(servers[1], { study: 'A' }));
    await page.waitForFunction(() => /nothing waiting/.test(document.querySelector('#c-study').textContent));
    assert.deepEqual(servers.map((s) => s.held()), [0, 2]);
  } finally {
    for (const server of servers) await server.stop();
  }
});

browserTest('the completion panel follows the submission to its end', async (open) => {
  const server = await basqueAtlas();
  try {
    const page = await open(studyLink(server));
    await rate(page, 6);
    await page.waitForFunction(() => /nothing waiting/.test(document.querySelector('#c-study').textContent));
    assert.match(await panel(page), /All ratings have been submitted/);

    const refused = await open(studyLink(server, { token: 'wrong' }), {});
    await rate(refused, 6);
    await refused.waitForFunction(() => /token was not accepted/.test(document.querySelector('#c-study').textContent));
    assert.match(await panel(refused), /6 rating\(s\) could not be submitted, because the study token was not accepted/);
  } finally {
    await server.stop();
  }
});

browserTest('ratings that 0.3.0 left waiting count as done once they are sent', async (open) => {
  const server = await basqueAtlas();
  try {
    const page = await open(studyLink(server, { token: 'wrong' }));
    await page.click('#c-area button:has-text("Don\'t know")');
    await rate(page, 5);
    await page.waitForFunction(() => /token was not accepted/.test(document.querySelector('#c-study').textContent));
    await dropAddresses(page);
    await page.goto(studyLink(server));
    await page.waitForFunction(() => /nothing waiting/.test(document.querySelector('#c-study').textContent));
    assert.match(await panel(page), /Every item is complete for this session \(6 of 6\)/);
    assert.equal(server.held(), 5);
  } finally {
    await server.stop();
  }
});

browserTest('ratings made before the link of their study named an Atlas are reported as kept', async (open) => {
  const server = await basqueAtlas();
  try {
    const page = await open(`${PAGE}?lang=eus&task=rating&cc=CODE&PROLIFIC_PID=P9&STUDY_ID=S`);
    assert.match(await page.textContent('#c-study'), /Data stay on this device/);
    await rate(page, 4);
    await page.goto(studyLink(server, { study: 'S' }));
    for (let i = 0; i < 4; i += 1) await page.click('#c-area button:has-text("Next")');
    await rate(page, 2);
    await page.waitForFunction(() => /nothing waiting/.test(document.querySelector('#c-study').textContent));
    assert.equal(server.held(), 2);
    assert.match(await panel(page), /4 rating\(s\) made before this link submitted ratings are stored on this device only/);
  } finally {
    await server.stop();
  }
});

browserTest('a rating saved during a submission is sent as soon as that ends', async (open) => {
  const server = await basqueAtlas();
  try {
    const page = await open(studyLink(server));
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let requests = 0;
    await page.route('**/v1/sync', async (route) => { requests += 1; if (requests === 1) await held; await route.continue(); });
    await rate(page, 6);
    release();
    await page.waitForFunction(() => /nothing waiting/.test(document.querySelector('#c-study').textContent), null, { timeout: 8000 });
    assert.equal(server.held(), 6);
  } finally {
    await server.stop();
  }
});

browserTest('a connection that returns during a failing attempt starts another at once', async (open) => {
  const server = await basqueAtlas();
  try {
    const page = await open(studyLink(server));
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/v1/sync', async (route) => { await held; await route.abort('connectionrefused'); }, { times: 1 });
    await rate(page, 1);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    release();
    await page.waitForFunction(() => /nothing waiting/.test(document.querySelector('#c-study').textContent), null, { timeout: 8000 });
    assert.equal(server.held(), 1);
  } finally {
    await server.stop();
  }
});

// Chromium writes local storage to disk up to a minute late. A crash is imitated by
// putting back what the storage held before the latest answers.
// What a crash leaves behind: local storage as it was at an earlier moment, beside
// the journal, which has every answer.
const dataset = (page) => page.evaluate(() => localStorage.getItem('senselex.dataset.v5'));
// The crash comes once the journal has written every answer: a transaction starts only
// when the earlier ones in the same store have ended.
async function crashBackTo(page, earlier, link) {
  await journalled(page);
  await page.evaluate((text) => localStorage.setItem('senselex.dataset.v5', text), earlier);
  await page.goto(link);
  await page.waitForFunction(() => !recovering);
}
const submitted = (page) => page.waitForFunction(() => !recovering && /nothing waiting/.test(document.querySelector('#c-study').textContent));
const back = async (page, times) => { for (let i = 0; i < times; i += 1) await page.click('#c-area button:has-text("Previous")'); };
const unknown = (page) => page.click('#c-area button:is(:has-text("Don\'t know this word"), :has-text("No name given"))');
const journalled = (page) => page.evaluate(() => inJournal((store) => store.getAll()));

browserTest('answers that a crash kept from the disk are put back', async (open) => {
  const server = await basqueAtlas();
  try {
    const link = studyLink(server);
    const page = await open(link);
    // On disk: the first word rated and the second recorded as unknown.
    await rate(page, 1);
    await unknown(page);
    const earlier = await dataset(page);
    // Not yet on disk: two more ratings, another unknown word, a rating of the word
    // that was unknown, a correction of the first rating and a name.
    await rate(page, 2);
    await page.waitForTimeout(600);
    await unknown(page);
    await back(page, 4);
    await rate(page, 1, '4');
    await submitted(page);
    await back(page, 2);
    await rate(page, 1, '5');
    await page.selectOption('#c-task', 'naming');
    await page.fill('#cn-name', 'ura');
    await save(page);
    const complete = await stored(page);
    assert.deepEqual([complete.ratings.map((r) => r.dims.touch), complete.skips.length, complete.responses.length], [[5, 3, 3, 4], 1, 1]);

    await crashBackTo(page, earlier, link);
    const answers = (d) => [...d.ratings, ...d.skips, ...d.responses].map((r) => [r.id, r.word ?? r.cue, r.dims ?? r.name, r.ts]).sort();
    assert.deepEqual(answers(await stored(page)), answers(complete));
    // They are sent again under the same ids, which the Atlas already has.
    await submitted(page);
    assert.equal(server.held(), 4);

    // An entry leaves the journal once local storage has held its answer for a day,
    // counted from when the answer was put back.
    await page.evaluate(() => inJournal((store) => { store.openCursor().onsuccess = ({ target: { result } }) => { if (result) { result.update({ ...result.value, at: Date.now() - 2 * 864e5, rec: { ...result.value.rec, ts: result.value.rec.ts - 2 * 864e5 } }); result.continue(); } }; }));
    await crashBackTo(page, earlier.replace(/"ratings":\[.*?\]/, '"ratings":[]'), link);
    await page.goto(link);
    await page.waitForFunction(() => !recovering);
    assert.equal((await journalled(page)).length, 6);
    await page.evaluate(() => inJournal((store) => { store.openCursor().onsuccess = ({ target: { result } }) => { if (result) { result.update({ ...result.value, at: Date.now() - 2 * 864e5 }); result.continue(); } }; }));
    await page.goto(link);
    await page.waitForFunction(() => !recovering);
    assert.equal((await journalled(page)).length, 0);
    assert.equal((await stored(page)).ratings.length, 4);

    // What the user removes stays removed.
    page.on('dialog', (dialog) => dialog.accept());
    await show(page, 'manage');
    await page.click('#d-reset');
    await page.goto(link);
    await page.waitForFunction(() => !recovering);
    assert.equal((await stored(page)).ratings.length, 0);
  } finally {
    await server.stop();
  }
});

browserTest('a value corrected before a crash is the one submitted', async (open) => {
  const server = await basqueAtlas();
  try {
    const link = studyLink(server);
    const page = await open(link);
    await server.unplug();
    await rate(page, 1, '1');
    const earlier = await dataset(page);
    await back(page, 1);
    await rate(page, 1, '5');
    await server.plugIn();
    // The journal opens late, and the next word is rated before it does.
    await page.addInitScript(() => {
      const { open: openNow } = IDBFactory.prototype;
      IDBFactory.prototype.open = function openLate(...args) {
        const late = {};
        setTimeout(() => {
          const request = openNow.apply(this, args);
          for (const event of ['onupgradeneeded', 'onsuccess', 'onerror']) request[event] = () => { late.result = request.result; late[event]?.(); };
        }, 1500);
        return late;
      };
    });
    await page.evaluate((text) => localStorage.setItem('senselex.dataset.v5', text), earlier);
    await page.goto(link);
    await page.click('#c-area button:has-text("Next")');
    await rate(page, 1, '2');
    assert.equal(await page.evaluate(() => recovering), true);
    await submitted(page);
    assert.deepEqual((await stored(page)).ratings.map((r) => r.dims.touch), [5, 2]);
    assert.deepEqual(server.db.prepare('SELECT * FROM ratings').all().map((r) => JSON.stringify(r).match(/touch\D*(\d)/)[1]).sort(), ['2', '5']);
  } finally {
    await server.stop();
  }
});

browserTest('a word rated after it was unknown on another link stays rated', async (open) => {
  const link = `${PAGE}?lang=eus&task=rating&PROLIFIC_PID=P9`;
  const page = await open(`${link}&STUDY_ID=S1`);
  await unknown(page);
  await page.goto(link);
  await rate(page, 1);
  await page.goto(`${link.replace('rating', 'naming')}&STUDY_ID=S1`);
  await unknown(page);
  await page.goto(link.replace('rating', 'naming'));
  await page.fill('#cn-name', 'ura');
  await save(page);
  for (let i = 0; i < 2; i += 1) {
    await page.goto(link);
    await page.waitForFunction(() => !recovering);
    const { ratings, responses, skips } = await stored(page);
    assert.deepEqual([ratings.length, responses.length, skips.length], [1, 1, 0]);
  }
  // A word marked as unknown in a study after it was rated elsewhere stays marked.
  await page.goto(`${link}&STUDY_ID=S1`);
  await unknown(page);
  const { skips } = await stored(page);
  await page.evaluate(() => { data.skips = []; save(); });
  await page.goto(link);
  await page.waitForFunction(() => !recovering);
  assert.deepEqual((await stored(page)).skips, skips);
});

browserTest('a crash after a reset does not make one person count twice', async (open) => {
  const link = `${PAGE}?lang=eus&task=rating&PROLIFIC_PID=P9`;
  const page = await open(link);
  page.on('dialog', (dialog) => dialog.accept());
  await rate(page, 1, '1');
  const earlier = await dataset(page);
  await show(page, 'manage');
  await page.click('#d-reset');
  await show(page, 'collect');
  await back(page, 1);
  await rate(page, 1, '5');
  await crashBackTo(page, earlier, link);
  assert.deepEqual((await stored(page)).ratings.map((r) => r.dims.touch), [5]);
});

browserTest('corrections to imported records survive a crash', async (open) => {
  const page = await open();
  await importFile(page, {
    languages: [{ code: 'eus', name: 'Basque' }], items: [],
    ratings: [{ id: '1', language: 'eus', conceptId: 'WATER', word: 'ur', participant: 'P9', dims: { touch: 1 } }],
    responses: [{ id: '1', language: 'eus', conceptId: 'WATER', cue: 'water', name: 'ur', participant: 'P9' }],
  });
  const earlier = await dataset(page);
  await show(page, 'collect');
  await startCollecting(page, 'P9', { language: 'eus' });
  await rate(page, 1, '5');
  await startCollecting(page, 'P9', { language: 'eus', task: 'naming' });
  await page.fill('#cn-name', 'ura');
  await save(page);
  await crashBackTo(page, earlier, PAGE);
  const { ratings, responses } = await stored(page);
  assert.deepEqual([ratings.map((r) => r.dims.touch), responses.map((r) => r.name)], [[5], ['ura']]);
});

browserTest('ratings are submitted where the journal never opens', async (open) => {
  const server = await basqueAtlas();
  try {
    const page = await open();
    await page.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { value: { open: () => ({}) } }); });
    await page.goto(studyLink(server));
    await rate(page, 1);
    await submitted(page);
    assert.equal(server.held(), 1);
  } finally {
    await server.stop();
  }
});

browserTest('a request that is never answered does not hold up the ratings for good', async (open) => {
  const server = await basqueAtlas();
  try {
    const page = await open();
    await page.clock.install();
    let requests = 0;
    await page.route('**/v1/sync', (route) => { requests += 1; return requests === 1 ? undefined : route.continue(); });
    await page.goto(studyLink(server));
    await rate(page, 2);
    await page.waitForTimeout(300);
    assert.deepEqual([requests, server.held()], [1, 0]);
    // The attempt ends after two minutes, and the next begins fifteen seconds later.
    await page.clock.fastForward(121000);
    await page.waitForFunction(() => !syncing);
    await page.clock.fastForward(16000);
    await submitted(page);
    assert.equal(server.held(), 2);
  } finally {
    await server.stop();
  }
});

browserTest('a rating whose time cannot be read does not stop the trial-level file', async (open) => {
  const page = await open();
  await page.evaluate(() => {
    data.ratings = [['r1', 1766570400000], ['r2', '24/12/2025 10:00']].map(([id, ts]) => ({
      id, ts, language: 'eng', conceptId: 'STONE', word: 'stone', participant: id, dims: { touch: 4 }, source: 'browser',
    }));
    save(); refreshSelectors();
  });
  await page.click('#tabs button[data-view="explore"]');
  await page.selectOption('#e-language', 'eng');
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click('#e-download-long')]);
  const times = readFileSync(await file.path(), 'utf8').trim().split('\n').slice(1).map((line) => line.split(',')[8]);
  assert.deepEqual(times, ['2025-12-24T10:00:00.000Z', '']);
});

browserTest('a tab sends the corrected value of a rating that waits', async (open) => {
  const server = await basqueAtlas();
  try {
    const link = studyLink(server, { study: 'S' });
    const first = await open(link);
    await first.context().route('**/v1/sync', (route) => route.abort());
    await rate(first, 1, '1');
    const second = await open(link);
    await first.click('#c-area button:has-text("Previous")');
    await rate(first, 1, '5');
    await first.context().unroute('**/v1/sync');
    await second.waitForFunction(() => !syncing);
    await second.evaluate(() => flushSync());
    assert.deepEqual(server.db.prepare('SELECT touch FROM ratings').all().map((r) => r.touch), [5]);
  } finally {
    await server.stop();
  }
});

browserTest('a double press marks one word as unknown', async (open) => {
  const page = await open();
  for (const [task, label] of [['rating', "Don't know this word"], ['naming', 'No name given']]) {
    await startCollecting(page, 'P01', { language: 'eus', task });
    const button = page.locator(`#c-area button:has-text("${label}")`);
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    const press = async () => { await page.mouse.click(box.x + 10, box.y + 10); return (await stored(page)).skips.filter((s) => s.task === task).length; };
    assert.deepEqual([await press(), await press()], [1, 1], task);
    await page.waitForTimeout(600);
    assert.equal(await press(), 2, task);
    await page.waitForTimeout(600);
  }
});

browserTest('no item is both answered and unknown', async (open) => {
  // In a tab that still shows the item without the answer given in another.
  const [first, second] = [await open(), await open()];
  for (const page of [first, second]) await startCollecting(page, 'P01', { language: 'eus' });
  await rate(first, 1);
  await second.click('#c-area button:has-text("Don\'t know")');
  assert.equal((await stored(first)).skips.length, 0);

  // In imported files: a skip without a cue, and records of one study of which
  // only one has an address.
  const at = { language: 'eus', conceptId: 'WATER', participant: 'P2' };
  await importFile(first, {
    languages: [], ratings: [{ ...at, id: 'r', word: 'ur', dims: { touch: 1 }, study: 'S', atlas: 'https://atlas.example' }, { ...at, id: 'q', participant: 'P3', word: 'ur', dims: { touch: 1 }, atlas: 'https://atlas.example' }],
    responses: [{ ...at, id: 'n', cue: 'water', name: 'ura' }],
    skips: [{ ...at, id: 's1', task: 'naming' }, { ...at, id: 's5', participant: 'P3', task: 'rating', word: 'ur' }, { ...at, id: 's2', task: 'rating', word: 'ur', study: 'S' }, { ...at, id: 's3', task: 'rating', word: 'ur', study: 'T' }, { ...at, id: 's4', task: 'naming', cue: 'wet' }],
  });
  assert.deepEqual((await stored(first)).skips.map((s) => s.id), ['s3', 's4']);
});

browserTest('a response without a cue counts with the only cue of its concept', async (open) => {
  const page = await open();
  const name = (id, conceptId, given, cue) => ({ id, language: 'eus', conceptId, participant: id, name: given, length: 1, ...(cue && { cue }) });
  await importFile(page, { languages: [], responses: [
    name('a', 'WATER', 'a', 'water'), name('b', 'WATER', 'a', 'water'), name('c', 'WATER', 'b'), name('d', 'WATER', 'a'),
    name('e', 'DAY', 'e', 'day'), name('f', 'DAY', 'f', 'give'), name('g', 'DAY', 'g'), name('h', 'SKY', 'h'),
  ] });
  await show(page, 'explore');
  await page.selectOption('#e-language', 'eus');
  assert.deepEqual((await cells(page, '#e-cod')).map((row) => row.slice(0, 4)), [
    ['WATER', '4', '2', '0.50'], ['DAY (day)', '1', '1', ''], ['DAY (give)', '1', '1', ''], ['DAY', '1', '1', ''], ['SKY', '1', '1', ''],
  ]);
});

browserTest('an unusable record is left out of an import and reported', async (open) => {
  const page = await open();
  await startCollecting(page, 'P01');
  await rate(page, 1);
  const before = await stored(page);
  const good = { id: 'x1', language: 'eng', conceptId: 'TEA', word: 'tea', participant: 'P9', dims: { smell: 4, taste: null } };
  const file = (changes) => ({ languages: [{ code: 'eng', name: 'English' }], items: [], ratings: [good], responses: [], skips: [], ...changes });
  const without = (field) => { const { [field]: gone, ...rest } = good; return rest; };
  for (const [dataset, reason] of [
    [file({ languages: [{ code: 'eng', name: 'English' }, { code: 'nld' }], ratings: [] }), /without 1 record\(s\) .* number 2 of its languages has no name\./],
    [file({ ratings: [without('dims'), without('id'), null] }), /without 3 record\(s\) .* number 1 of its ratings has no dims, and 2 more\./],
    [file({ ratings: [{ ...good, dims: { vision: 50 } }] }), /number 1 of its ratings has a vision value that is not a number from 0 to 5/],
    [file({ responses: { 0: {} } }), /its responses are not a list/],
    [{ items: [] }, /no list of languages/],
    ['{', /not valid JSON/],
  ]) {
    assert.match(await importFile(page, dataset), reason);
    assert.deepEqual(await stored(page), before);
  }
  // The sound records come in, once each, and a numeric code becomes text.
  assert.match(await importFile(page, file({ ratings: [without('word'), good, good, { ...good, id: 'x2', participant: 12 }] })), /without 1 record/);
  assert.deepEqual((await stored(page)).ratings.slice(1).map((r) => [r.id, r.participant]), [['x1', 'P9'], ['x2', '12']]);
  // A numeric id that an earlier release stored is the same id as text.
  await page.evaluate(() => { const key = 'senselex.dataset.v5'; const d = JSON.parse(localStorage.getItem(key)); d.ratings.push({ ...d.ratings[1], id: 77 }); localStorage.setItem(key, JSON.stringify(d)); });
  await page.reload();
  await importFile(page, file({ ratings: [{ ...good, id: 77 }] }));
  assert.equal((await stored(page)).ratings.filter((r) => String(r.id) === '77').length, 1);
  // The page's own export comes back unchanged.
  const exported = JSON.parse(await download(page, '#d-export'));
  const other = await open(PAGE, {});
  assert.match(await importFile(other, exported), /imported and merged/);
  assert.deepEqual((await stored(other)).ratings, exported.ratings);
});

browserTest('a dataset that an earlier release stored unchecked opens again', async (open) => {
  const page = await open();
  await page.evaluate(() => localStorage.setItem('senselex.dataset.v5', JSON.stringify({
    version: 5, languages: [{ code: 'eng', name: 'English' }, { code: 'nld' }], items: [], responses: [], skips: [],
    ratings: [{ id: 'a', language: 'eng', conceptId: 'TEA', word: 'tea', participant: 'P1' }, { id: 'b', language: 'eng', conceptId: 'TEA', word: 'tea', participant: 'P2', dims: { taste: 5 } }],
  })));
  await page.reload();
  await show(page, 'explore');
  await page.selectOption('#e-language', 'eng');
  assert.equal((await cells(page, '#e-norms'))[0][5], 'Taste');
});

browserTest('views and downloads include what another tab has saved', async (open) => {
  const manager = await open();
  await show(manager, 'manage');
  const collector = await open();
  await startCollecting(collector, 'P01', { language: 'eus' });
  await rate(collector, 3);
  assert.equal(JSON.parse(await download(manager, '#d-export')).ratings.length, 3);
  await show(manager, 'explore');
  await manager.selectOption('#e-language', 'eus');
  assert.equal((await cells(manager, '#e-norms')).length, 3);
  await rate(collector, 1);
  assert.equal((await download(manager, '#e-download-long')).trim().split('\n').length, 5);
  assert.equal((await download(manager, '#e-download-csv')).trim().split('\n').length, 5);
});

browserTest('the save after a failed one keeps what another tab stored meanwhile', async (open) => {
  const [first, second] = [await open(), await open()];
  await startCollecting(first, 'A1', { language: 'eus' });
  await startCollecting(second, 'B1', { language: 'eus' });
  await rate(first, 1);
  await first.evaluate(() => { window.setItem = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
  await rate(first, 1);
  await rate(second, 3);
  await first.evaluate(() => { Storage.prototype.setItem = window.setItem; });
  await rate(first, 1);
  assert.deepEqual((await stored(first)).ratings.map((r) => r.participant).sort(), ['A1', 'A1', 'A1', 'B1', 'B1', 'B1']);

  // A reset after a failed save still removes everything.
  await first.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
  await rate(first, 1);
  await first.evaluate(() => { Storage.prototype.setItem = window.setItem; });
  first.on('dialog', (dialog) => dialog.accept());
  await show(first, 'manage');
  await first.click('#d-reset');
  assert.equal((await stored(first)).ratings.length, 0);
});

browserTest('every participant sees the items in the same order from the first', async (open) => {
  const orders = [];
  for (const locale of ['en-GB', 'zh-CN', 'ko-KR', 'fi-FI', 'cs-CZ']) {
    const page = await open(PAGE, { locale });
    orders.push(await page.evaluate(() => JSON.stringify(defaultDataset().items.map((i) => [i.language, i.word]))));
  }
  assert.equal(new Set(orders).size, 1);

  const page = await open();
  await startCollecting(page, 'P01', { language: 'eus' });
  await rate(page, 3);
  await page.fill('#c-participant', 'P02');
  assert.match(await panel(page), /item 1 of 6 · 0 done by P02/);
});

browserTest('two words that share a concept id are named apart', async (open) => {
  const page = await open();
  await startCollecting(page, 'P01', { language: 'hin', task: 'naming' });
  const pair = await page.evaluate(() => {
    const items = itemsFor('hin');
    const second = items.findIndex((i, at) => items.findIndex((j) => j.conceptId === i.conceptId) < at);
    return { first: items.findIndex((i) => i.conceptId === items[second].conceptId), second, cues: items.filter((i) => i.conceptId === items[second].conceptId).map((i) => i.gloss) };
  });
  const goTo = async (index) => { await page.selectOption('#c-task', 'rating'); await page.selectOption('#c-task', 'naming'); for (let i = 0; i < index; i += 1) await page.click('#c-area button:has-text("Next")'); };
  for (const [index, name] of [[pair.first, 'one'], [pair.second, 'two']]) {
    await goTo(index);
    assert.equal(await page.inputValue('#cn-name'), '');
    await page.fill('#cn-name', name);
    await save(page);
  }
  assert.deepEqual((await stored(page)).responses.map((r) => [r.cue, r.name]), [[pair.cues[0], 'one'], [pair.cues[1], 'two']]);
  await show(page, 'explore');
  await page.selectOption('#e-language', 'hin');
  assert.deepEqual((await cells(page, '#e-cod')).map((row) => row[1]), ['1', '1']);
  assert.equal(new Set((await cells(page, '#e-cod')).map((row) => row[0])).size, 2);

  // 'No name given' marks one of the two, and a skip stored without a cue both.
  await show(page, 'collect');
  await page.fill('#c-participant', 'P02');
  await goTo(pair.first);
  await page.click('#c-area button:has-text("No name given")');
  assert.match(await panel(page), /1 done by P02/);
  await page.evaluate(() => { for (const s of data.skips) delete s.cue; save(); renderCollect(); });
  assert.match(await panel(page), /2 done by P02/);
});

browserTest('Remove takes out the entry of its own row', async (open) => {
  const page = await open();
  await show(page, 'manage');
  await page.evaluate(() => { for (const section of document.querySelectorAll('details')) section.open = true; });
  await page.fill('#m-bulk', 'ita, CAFFE, cofee, caffè, low\nita, CAFFE, coffee, caffè, high');
  await page.click('#m-import-items');
  await page.fill('#m-filter', 'caff');
  await page.click('#m-items tbody tr:nth-child(2) button');
  assert.deepEqual((await stored(page)).items.filter((i) => i.conceptId === 'CAFFE').map((i) => i.gloss), ['cofee']);
});

browserTest('Explore sorts by dominant modality and counts the participants shown', async (open) => {
  const page = await open();
  const rating = (word, participant, dims) => ({ id: `${word}-${participant}`, language: 'eus', conceptId: word.toUpperCase(), word, participant, dims });
  await importFile(page, {
    languages: [], items: [{ language: 'eus', conceptId: 'C', gloss: 'c', word: 'c', concreteness: 'low' }],
    ratings: [rating('a', 'P1', { vision: 4 }), rating('b', 'P2', { vision: 0 }), rating('c', 'P3', { hearing: 4 }), rating('d', 'P4', { vision: 0 }), rating('e', 'P5', { smell: 2 })],
    responses: ['constructor', 'constructor', 'dog'].map((name, i) => ({ id: `n${i}`, language: 'eus', conceptId: 'N', cue: 'n', participant: `P${i}`, name, length: 1 })),
  });
  await show(page, 'explore');
  await page.selectOption('#e-language', 'eus');
  await page.click('#e-norms th:has-text("Dominant")');
  assert.deepEqual((await cells(page, '#e-norms')).map((row) => row[5]), ['', '', 'Hearing', 'Smell', 'Vision']);
  assert.match(await page.textContent('#e-status'), /^5 words shown, from 5 participant/);
  await page.selectOption('#e-concreteness', 'low');
  assert.match(await page.textContent('#e-status'), /^1 word shown, from 1 participant/);
  assert.deepEqual((await cells(page, '#e-cod')).map((row) => row[3]), ['0.33']);
});

browserTest('a voice that arrives late adds its button and keeps unsaved entries', async (open) => {
  const page = await open();
  await page.evaluate(() => { window.known = []; window.speechSynthesis.getVoices = () => window.known; renderCollect(); });
  await startCollecting(page, 'P01');
  assert.ok(!await page.isVisible('#c-area button:has-text("Read aloud")'));
  await page.fill('#cr-touch', '4');
  await page.evaluate(() => { window.known = [{ lang: 'en-GB', name: 'en' }]; window.speechSynthesis.onvoiceschanged(new Event('voiceschanged')); });
  assert.ok(await page.isVisible('#c-area button:has-text("Read aloud")'));
  assert.equal(await page.inputValue('#cr-touch'), '4');
});

browserTest('the Atlas page shows only the chosen language, whatever answer comes last', async (open) => {
  const server = await startTestServer();
  try {
    server.repo.insertRating({ clientId: 'a', languageCode: 'jhi', conceptId: 'COFFEE', word: 'jahaiword', participantRef: null, ratings: { vision: 3 } });
    server.repo.insertRating({ clientId: 'b', languageCode: 'tst', conceptId: 'SMOKE', word: 'testword', participantRef: null, ratings: { vision: 3 } });
    const page = await open(server.base);
    await page.waitForFunction(() => document.querySelector('#norms-body tr'));
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/v1/norms/sensorimotor?language=jhi*', async (route) => { await held; await route.continue(); });
    for (const code of ['tst', 'jhi', 'tst']) await page.selectOption('#language-select', code);
    await page.waitForFunction(() => /testword/.test(document.querySelector('#norms-body').textContent));
    const late = page.waitForResponse('**/v1/norms/sensorimotor?language=jhi*');
    release();
    await (await late).finished();
    await page.waitForTimeout(100);
    assert.deepEqual((await cells(page, 'table:has(#norms-body)')).map((row) => row[1]), ['testword']);
    assert.match(await page.getAttribute('a[href*="sensorimotor.csv"]', 'href'), /language=tst$/);
  } finally {
    await server.stop();
  }
});

browserTest('the Atlas page submits without randomUUID, as over plain HTTP', async (open) => {
  const server = await startTestServer();
  try {
    const page = await open(server.base);
    await page.evaluate(() => { Object.defineProperty(crypto, 'randomUUID', { value: undefined }); });
    for (const [name, value] of [['languageCode', 'tst'], ['conceptId', 'COFFEE'], ['word', 'kopi'], ['token', 'test-token']]) await page.fill(`[name="${name}"]`, value);
    await page.fill('#rating-touch', '4');
    await page.click('#rating-form button[type="submit"]');
    await page.waitForFunction(() => /recorded/.test(document.querySelector('#form-status').textContent), null, { timeout: 5000 });
    assert.match(server.db.prepare('SELECT id FROM ratings').get().id, /^[0-9a-f]{32}$/);
  } finally {
    await server.stop();
  }
});
