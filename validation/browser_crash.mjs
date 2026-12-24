// What an abrupt end costs. The browser sessions of ../test/browser-sessions.test.js
// close the browser normally. Here its processes are killed, as in a crash, while a
// scripted participant saves a rating every second in the browser edition. A loss of
// power, which also takes what the operating system has not written yet, is not
// tested. The browser is then opened again on the same profile, and the ratings
// that are missing are counted. The page writes each rating to the browser's local
// storage, which goes to disk when the browser sees fit, and to a journal in
// IndexedDB, which goes there at once. Every run is made with the journal and
// without it, by hiding IndexedDB from the page.
//
// Each of three browsers is killed at four moments, from 1,000 down to 50
// milliseconds after the last rating. The loss depends on the moment, since a
// browser writes to disk at intervals, and may depend on the size of the dataset,
// since the page stores it as one value. The study link names no Atlas, so
// nothing leaves the device. The ratings are made up. That the kill reaches every
// process of the browser was checked on Windows only.
//
// Run from the repository root, with Playwright and its browsers installed:
//   node validation/browser_crash.mjs            (all three browsers, about 10 minutes)
//   node validation/browser_crash.mjs firefox    (one of them, results on screen only)
// Writes validation/browser-crash-results.json. The counts depend on timing and
// differ from run to run, so npm run verify leaves this file out.

import process from 'node:process';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { release, tmpdir, type } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const playwright = createRequire(import.meta.url)('playwright');
// Words of the English bank added to the starter set, seconds of rating, and the
// milliseconds from the last rating to the kill.
const RUNS = [[100, 30, 1000], [100, 50, 500], [100, 90, 250], [500, 110, 50]];
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

const TYPES = { 'index.html': 'text/html; charset=utf-8', 'words.js': 'text/javascript; charset=utf-8' };
const host = http.createServer((request, response) => {
  const name = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!TYPES[name]) { response.writeHead(404); response.end(); return; }
  response.writeHead(200, { 'Content-Type': TYPES[name] });
  response.end(readFileSync(resolve(here, '../web-static', name)));
});
await new Promise((done) => { host.listen(0, '127.0.0.1', done); });
const link = `http://127.0.0.1:${host.address().port}/?lang=eng&task=rating&PROLIFIC_PID=P1`;

// The processes whose command line names the profile, which only this run uses, and
// all that they started, the last started first. WebKit's storage is written by a
// process whose own command line does not name the profile, and which would
// otherwise outlive the kill for long enough to write what was waiting. Windows
// gives the number of a process that has ended to a new one, so a process counts as
// started by another only if it is the younger of the two.
function processesOf(profile) {
  const windows = process.platform === 'win32';
  const list = windows
    ? execFileSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CreationDate } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks) $($_.CommandLine)" }'], { encoding: 'utf8', maxBuffer: 1e8 })
    : execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 1e8 });
  const line = windows ? /^\s*(\d+)\s+(\d+)\s+(\d+)\s*(.*)$/ : /^\s*(\d+)\s+(\d+)()\s*(.*)$/;
  const all = list.split(/\r?\n/).map((text) => line.exec(text)).filter(Boolean)
    .map(([, pid, parent, start, command]) => ({ pid: Number(pid), parent: Number(parent), start: BigInt(start || 0), command }));
  const found = new Set(all.filter((p) => p.command.includes(basename(profile))));
  for (const p of found) for (const q of all) if (q.parent === p.pid && q.start >= p.start) found.add(q);
  if (!found.size) throw new Error('The processes of the browser were not found');
  return [...found].reverse().map((p) => p.pid);
}

const stored = (page) => page.evaluate(() => {
  const text = localStorage.getItem('senselex.dataset.v5');
  return { characters: text?.length ?? 0, ratings: text ? JSON.parse(text).ratings.map((r) => r.word) : [] };
});

async function crash(name, extraWords, seconds, delay, journal) {
  const profile = mkdtempSync(join(tmpdir(), 'senselex-crash-'));
  const open = async () => {
    const context = await playwright[name].launchPersistentContext(profile);
    if (!journal) await context.addInitScript(() => { Object.defineProperty(window, 'indexedDB', { value: undefined }); });
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(link, { timeout: 120000 });
    return { context, page };
  };
  // The words are prepared in a session of their own, which ends normally.
  let { context, page } = await open();
  await page.evaluate((n) => {
    const known = new Set(data.items.map((i) => `${i.conceptId}|${i.word}`));
    for (const w of window.SENSELEX_WORDBANK.banks.eng.words.slice(0, n)) {
      const item = bankItem('eng', w);
      if (!known.has(`${item.conceptId}|${item.word}`)) data.items.push(item);
    }
    save();
  }, extraWords);
  await context.close();

  ({ context, page } = await open());
  const targets = processesOf(profile);
  const started = Date.now();
  let lastSaved = started;
  for (let i = 0; i < seconds; i += 1) {
    await page.evaluate(() => {
      document.querySelector('#c-area input').value = '3';
      document.querySelector('#c-area button.act').click();
    });
    lastSaved = Date.now();
    if (i < seconds - 1) await pause(Math.max(0, started + (i + 1) * 1000 - Date.now()));
  }
  const before = await stored(page);
  await pause(Math.max(0, lastSaved + delay - Date.now()));
  const died = context.waitForEvent('close', { timeout: 10000 });
  const lastRatingToKill = Date.now() - lastSaved;
  for (const pid of targets) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  await died;
  await pause(3000);

  ({ context, page } = await open());
  // The page puts answers back from the journal just after it has loaded. A further
  // transaction on the journal ends only once that is done.
  await page.evaluate(() => inJournal((store) => store.count()));
  const after = await stored(page);
  await context.close();
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  const kept = new Set(after.ratings);
  return {
    browser: name,
    journal,
    wordsAdded: extraWords,
    secondsOfRating: seconds,
    charactersStored: before.characters,
    lastRatingToKill,
    saved: before.ratings.length,
    found: after.ratings.length,
    lost: before.ratings.filter((w) => !kept.has(w)).length,
  };
}

const chosen = process.argv.slice(2);
const names = chosen.length ? chosen : ['chromium', 'firefox', 'webkit'];
const versions = {};
for (const name of names) {
  const browser = await playwright[name].launch();
  versions[name] = browser.version();
  await browser.close();
}
// The browsers run side by side, and the runs of each one after the other.
const results = (await Promise.all(names.map(async (name) => {
  const own = [];
  for (const journal of [true, false]) for (const [extraWords, seconds, delay] of RUNS) {
    const result = await crash(name, extraWords, seconds, delay, journal);
    own.push(result);
    process.stdout.write(`${name}, ${journal ? 'with' : 'without'} the journal, ${extraWords} words added, killed after ${seconds} s: ${result.lost} of ${result.saved} ratings lost, killed ${result.lastRatingToKill} ms after the last\n`);
  }
  return own;
}))).flat();
host.close();
if (!chosen.length) {
  writeFileSync(resolve(here, 'browser-crash-results.json'), `${JSON.stringify({
    playwright: createRequire(import.meta.url)('playwright/package.json').version,
    browsers: versions,
    system: `${type()} ${release()}`,
    secondsBetweenRatings: 1,
    results,
  }, null, 2)}\n`);
  process.stdout.write('Wrote browser-crash-results.json\n');
}
