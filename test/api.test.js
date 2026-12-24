import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { connect, createServer as listener } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { createAuthenticator } from '../src/server/auth.js';
import { startTestServer, runServeBriefly, AUTH, ADMIN_AUTH } from './helpers.js';

test('health endpoint reports a summary', async () => {
  const server = await startTestServer();
  try {
    const response = await fetch(`${server.base}/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'ok');
    assert.equal(typeof body.summary.languages, 'number');
  } finally {
    await server.stop();
  }
});

test('write endpoints reject requests without a valid token', async () => {
  const server = await startTestServer();
  try {
    const response = await fetch(`${server.base}/v1/languages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'tst', name: 'Test', script: 'Latin' }),
    });
    assert.equal(response.status, 401);
  } finally {
    await server.stop();
  }
});

test('a language can be created and then read back', async () => {
  const server = await startTestServer();
  try {
    const create = await fetch(`${server.base}/v1/languages`, {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ code: 'tst', name: 'Testish', script: 'Latin', orthographicDepth: 'deep' }),
    });
    assert.equal(create.status, 200);
    const list = await (await fetch(`${server.base}/v1/languages`)).json();
    assert.ok(list.rows.some((row) => row.code === 'tst'));
  } finally {
    await server.stop();
  }
});

test('fractional and oversized page parameters are read as whole numbers', async () => {
  const server = await startTestServer();
  try {
    for (const [query, limit, offset] of [['limit=1.5&offset=0.5', 1, 0], ['limit=1e30', 200, 0], ['offset=1e30', 50, Number.MAX_SAFE_INTEGER], ['limit=0.4', 50, 0]]) {
      for (const path of ['languages', 'concepts', 'norms/sensorimotor']) {
        const response = await fetch(`${server.base}/v1/${path}?language=tst&${query}`);
        assert.equal(response.status, 200, `${path}?${query}`);
        const body = await response.json();
        assert.deepEqual([body.limit, body.offset], [limit, offset], `${path}?${query}`);
      }
    }
  } finally {
    await server.stop();
  }
});

test('a stray space or a decomposed accent does not split a word', async () => {
  const server = await startTestServer();
  try {
    const words = ['caf\u00e9', ' caf\u00e9 ', 'cafe\u0301'];
    for (const [i, word] of words.entries()) {
      const response = await fetch(`${server.base}/v1/ratings`, {
        method: 'POST', headers: AUTH,
        body: JSON.stringify({ clientId: `form-${i}`, languageCode: 'tst', conceptId: 'COFFEE', word, ratings: { smell: 4 } }),
      });
      assert.ok(response.ok);
    }
    const norms = await (await fetch(`${server.base}/v1/norms/sensorimotor?language=tst`)).json();
    assert.deepEqual(norms.rows.map((row) => [row.word, row.nRecords]), [['caf\u00e9', 3]]);
    const blank = await fetch(`${server.base}/v1/ratings`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ clientId: 'form-blank', languageCode: 'tst', conceptId: 'COFFEE', word: '  ', ratings: { smell: 4 } }),
    });
    assert.equal(blank.status, 422);
  } finally {
    await server.stop();
  }
});

test('valid ratings are stored and surfaced as computed norms', async () => {
  const server = await startTestServer();
  try {
    await fetch(`${server.base}/v1/languages`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ code: 'tst', name: 'Testish', script: 'Latin' }),
    });
    await fetch(`${server.base}/v1/concepts`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ id: 'COFFEE', gloss: 'coffee' }),
    });
    for (let i = 0; i < 3; i += 1) {
      const response = await fetch(`${server.base}/v1/ratings`, {
        method: 'POST', headers: AUTH,
        body: JSON.stringify({
          clientId: `r-${i}`,
          languageCode: 'tst',
          conceptId: 'COFFEE',
          word: 'coffee',
          ratings: { smell: 5, taste: 4, vision: 2 },
        }),
      });
      assert.equal(response.status, 200);
    }
    const norms = await (await fetch(`${server.base}/v1/norms/sensorimotor?language=tst`)).json();
    assert.equal(norms.rows.length, 1);
    assert.equal(norms.rows[0].word, 'coffee');
    assert.equal(norms.rows[0].nRecords, 3);
    assert.equal(norms.rows[0].dominantModality, 'smell');
    // The three raters filled three channels each, so those carry a count of
    // three and the eight they left blank carry zero and a null mean rather
    // than a fabricated zero.
    assert.equal(norms.rows[0].n.smell, 3);
    assert.equal(norms.rows[0].n.touch, 0);
    assert.equal(norms.rows[0].mean.touch, null);
    assert.equal(norms.rows[0].perceptualChannels, 3);
  } finally {
    await server.stop();
  }
});

test('invalid ratings are rejected with a 422 and reasons', async () => {
  const server = await startTestServer();
  try {
    const response = await fetch(`${server.base}/v1/ratings`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        clientId: 'bad-1',
        languageCode: 'tst',
        conceptId: 'COFFEE',
        word: 'coffee',
        ratings: { smell: 9 },
      }),
    });
    assert.equal(response.status, 422);
    const body = await response.json();
    assert.ok(Array.isArray(body.detail) && body.detail.length > 0);
  } finally {
    await server.stop();
  }
});

test('sync is idempotent: re-sending a batch creates no duplicates', async () => {
  const server = await startTestServer();
  try {
    const batch = {
      records: [
        { kind: 'rating', clientId: 'sync-a', languageCode: 'tst', conceptId: 'SMOKE', word: 'smoke', ratings: { smell: 5 } },
        { kind: 'response', clientId: 'sync-b', languageCode: 'tst', conceptId: 'SMOKE', name: 'acrid', responseType: 'abstract' },
      ],
    };
    const first = await (await fetch(`${server.base}/v1/sync`, { method: 'POST', headers: AUTH, body: JSON.stringify(batch) })).json();
    assert.equal(first.inserted, 2);
    const second = await (await fetch(`${server.base}/v1/sync`, { method: 'POST', headers: AUTH, body: JSON.stringify(batch) })).json();
    assert.equal(second.inserted, 0);
    assert.equal(second.duplicates, 2);
  } finally {
    await server.stop();
  }
});

test('CSV export carries a header and a data row', async () => {
  const server = await startTestServer();
  try {
    await fetch(`${server.base}/v1/ratings`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ clientId: 'e-1', languageCode: 'tst', conceptId: 'COFFEE', word: 'coffee', ratings: { smell: 5, taste: 4 } }),
    });
    const response = await fetch(`${server.base}/v1/export/sensorimotor.csv?language=tst`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/csv/);
    const text = await response.text();
    assert.match(text, /concept_id,word,n_records,mean_touch,n_touch/);
    assert.match(text, /coffee/);
    // An unrated channel exports as an empty cell beside a count of zero, so a
    // reader can tell "no one judged this" from "judged as nothing".
    assert.match(text, /,,0,/);
  } finally {
    await server.stop();
  }
});

test('the rate limiter returns 429 once the window is exhausted', async () => {
  const server = await startTestServer({ SENSELEX_RATE_MAX: '3', SENSELEX_RATE_WINDOW_MS: '60000' });
  try {
    const statuses = [];
    for (let i = 0; i < 5; i += 1) {
      statuses.push((await fetch(`${server.base}/health`)).status);
    }
    assert.ok(statuses.includes(429), `expected a 429 among ${statuses.join(',')}`);
  } finally {
    await server.stop();
  }
});

test('unknown routes return 404', async () => {
  const server = await startTestServer();
  try {
    const response = await fetch(`${server.base}/v1/nope`);
    assert.equal(response.status, 404);
  } finally {
    await server.stop();
  }
});

test('reference-data writes are validated like measurement writes', async () => {
  // The language and concept routes run their bodies through validators, so a
  // malformed language and a concept id containing markup are refused with 422.
  // The concept catalogue is what every rating keys on, so it gets the same
  // identifier check as the ratings themselves.
  const server = await startTestServer();
  try {
    const badLanguage = await fetch(`${server.base}/v1/languages`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ code: 'tst', name: 'Testish', script: 'Latin', direction: 'sideways' }),
    });
    assert.equal(badLanguage.status, 422);

    const badConcept = await fetch(`${server.base}/v1/concepts`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ id: '<script>alert(1)</script>', gloss: 'nope' }),
    });
    assert.equal(badConcept.status, 422);

    // A Concepticon identifier that is not a concept-set number is refused,
    // since a wrong link silently joins two unrelated concepts in any later
    // merge. Only the shape is checked: nothing resolves the number against the
    // catalogue, so a well-formed but wrong link is still accepted.
    const badLink = await fetch(`${server.base}/v1/concepts`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ id: 'LEMON', gloss: 'lemon', concepticonId: 'husk' }),
    });
    assert.equal(badLink.status, 422);

    const good = await fetch(`${server.base}/v1/concepts`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ id: 'SMOKE', gloss: 'smoke', concepticonId: '778' }),
    });
    assert.equal(good.status, 200);
  } finally {
    await server.stop();
  }
});

test('CSV export returns every row rather than one page', async () => {
  // The export reads the norms page by page until every row is in, so a
  // language with more words than the page size is exported whole, and
  // X-Total-Rows gives the number of rows.
  const server = await startTestServer({ SENSELEX_MAX_PAGE_SIZE: '5' });
  try {
    await fetch(`${server.base}/v1/languages`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ code: 'big', name: 'Bigish', script: 'Latin' }),
    });
    const words = 12;
    for (let i = 0; i < words; i += 1) {
      await fetch(`${server.base}/v1/concepts`, {
        method: 'POST', headers: AUTH,
        body: JSON.stringify({ id: `W${i}`, gloss: `w${i}` }),
      });
      await fetch(`${server.base}/v1/ratings`, {
        method: 'POST', headers: AUTH,
        body: JSON.stringify({
          clientId: `big-${i}`, languageCode: 'big', conceptId: `W${i}`, word: `w${i}`,
          ratings: { vision: 3, hearing: 1 },
        }),
      });
    }
    const response = await fetch(`${server.base}/v1/export/sensorimotor.csv?language=big`);
    const lines = (await response.text()).trim().split('\n');
    assert.equal(lines.length, words + 1, 'one header line plus one line per word');
    assert.equal(response.headers.get('x-total-rows'), String(words));
  } finally {
    await server.stop();
  }
});

test('the export filename cannot carry a crafted language code', async () => {
  const server = await startTestServer();
  try {
    const response = await fetch(`${server.base}/v1/export/sensorimotor.csv?language=${encodeURIComponent('x"; filename="evil.csv')}`);
    assert.equal(response.status, 400);
  } finally {
    await server.stop();
  }
});

test('a submission naming a participant is accepted, as the recruitment pipeline requires', async () => {
  // The study-link mode locks the participant reference to the recruitment
  // panel's identifier and sends it with every record. No route registers a
  // participant beforehand, so the server creates the participant row on insert
  // rather than letting the foreign key refuse the batch.
  const server = await startTestServer();
  try {
    const response = await fetch(`${server.base}/v1/sync`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({
        records: [{
          kind: 'rating',
          clientId: 'prolific-1',
          languageCode: 'tst',
          conceptId: 'COFFEE',
          word: 'coffee',
          participantRef: '5f2a91c4e8b7d3a06c1f4e2b',
          ratings: { smell: 4, vision: 2 },
        }],
      }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).inserted, 1);
  } finally {
    await server.stop();
  }
});

test('a new participant with an unknown language is refused with 422', async () => {
  // The participant row refers to the language too, so its foreign key fails
  // before the measurement's does. That failure is reported like any other
  // unknown reference.
  const server = await startTestServer();
  try {
    const rating = { kind: 'rating', clientId: 'lang-r', languageCode: 'zzz', conceptId: 'COFFEE', word: 'coffee', participantRef: 'new-participant-1', ratings: { smell: 4 } };
    const naming = { kind: 'response', clientId: 'lang-s', languageCode: 'zzz', conceptId: 'COFFEE', name: 'bitter', responseType: 'abstract', participantRef: 'new-participant-2' };
    for (const [path, body] of [['/v1/ratings', rating], ['/v1/responses', naming], ['/v1/sync', { records: [rating, naming] }]]) {
      const response = await fetch(`${server.base}${path}`, { method: 'POST', headers: AUTH, body: JSON.stringify(body) });
      assert.equal(response.status, 422, path);
      assert.equal((await response.json()).error, 'Unknown language or concept');
    }
  } finally {
    await server.stop();
  }
});

test('a refused measurement stores no participant', async () => {
  // The participant row is written together with the measurement, so a write
  // refused for an unknown concept leaves no participant behind.
  const server = await startTestServer();
  try {
    const rating = { clientId: 'concept-r', languageCode: 'tst', conceptId: 'NOPE', word: 'nope', participantRef: 'new-participant-3', ratings: { smell: 4 } };
    const naming = { clientId: 'concept-s', languageCode: 'tst', conceptId: 'NOPE', name: 'none', responseType: 'abstract', participantRef: 'new-participant-4' };
    for (const [path, body] of [['/v1/ratings', rating], ['/v1/responses', naming]]) {
      const response = await fetch(`${server.base}${path}`, { method: 'POST', headers: AUTH, body: JSON.stringify(body) });
      assert.equal(response.status, 422, path);
      assert.equal((await response.json()).error, 'Unknown language or concept');
    }
    assert.equal(server.db.prepare('SELECT COUNT(*) AS n FROM participants').get().n, 0);
  } finally {
    await server.stop();
  }
});

test('a resent clientId stores no new participant', async () => {
  // A resent measurement is not stored again, so the participant it names is
  // not stored either.
  const server = await startTestServer();
  try {
    const rating = { clientId: 'dup-r', languageCode: 'tst', conceptId: 'COFFEE', word: 'coffee', ratings: { smell: 4 } };
    for (const participantRef of ['first', 'second']) {
      const response = await fetch(`${server.base}/v1/ratings`, { method: 'POST', headers: AUTH, body: JSON.stringify({ ...rating, participantRef }) });
      assert.equal(response.status, 200);
    }
    assert.deepEqual(server.db.prepare('SELECT ref FROM participants ORDER BY ref').all().map((row) => row.ref), ['first']);
  } finally {
    await server.stop();
  }
});

// Admin tokens. SENSELEX_ADMIN_TOKENS restricts the reference-data routes to the
// tokens it lists, and leaves the measurement routes open to write tokens.

// The audit log's 8-character token id, worked out here rather than taken from
// auth.js, so that a change to it there is caught.
function tokenId(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 8);
}

function auditRows(server) {
  return server.db.prepare('SELECT route, token_id AS tokenId, ip_hash AS ipHash, status, detail FROM audit_log ORDER BY id')
    .all()
    .map((row) => ({ ...row }));
}

function post(server, path, body, headers) {
  return fetch(`${server.base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

const NO_AUTH = { 'Content-Type': 'application/json' };

// One write to each reference-data route. Both change an entry that
// startTestServer provides, so a test can tell whether the write took effect.
const REFERENCE_WRITES = [
  ['/v1/languages', { code: 'tst', name: 'Testish (revised)', script: 'Latin' }],
  ['/v1/concepts', { id: 'COFFEE', gloss: 'coffee (revised)' }],
];

// One write to each measurement route. The tag keeps client ids apart, so that
// each call stores new records rather than duplicates.
function measurementWrites(tag) {
  const rating = { clientId: `${tag}-r`, languageCode: 'tst', conceptId: 'COFFEE', word: 'coffee', ratings: { smell: 4 } };
  const naming = { clientId: `${tag}-n`, languageCode: 'tst', conceptId: 'COFFEE', name: 'bitter', responseType: 'abstract' };
  return [
    ['/v1/ratings', rating],
    ['/v1/responses', naming],
    ['/v1/sync', { records: [{ kind: 'rating', ...rating, clientId: `${tag}-sr` }, { kind: 'response', ...naming, clientId: `${tag}-sn` }] }],
  ];
}

function referenceData(server) {
  return {
    language: server.repo.getLanguage('tst').name,
    concept: server.db.prepare("SELECT gloss FROM concepts WHERE id = 'COFFEE'").get().gloss,
  };
}

test('the authenticator tells write tokens from admin tokens', () => {
  const auth = createAuthenticator(['write-1', 'both'], ['admin-1', 'both']);
  assert.equal(auth.configured, true);
  assert.equal(auth.adminConfigured, true);
  assert.deepEqual(auth.verify('Bearer write-1'), { ok: true, tokenId: tokenId('write-1'), admin: false });
  assert.deepEqual(auth.verify('Bearer admin-1'), { ok: true, tokenId: tokenId('admin-1'), admin: true });
  // A token in both lists is an admin token, with the same id as either alone,
  // and its id is reported so that start-up can warn about it.
  assert.deepEqual(auth.verify('Bearer both'), { ok: true, tokenId: tokenId('both'), admin: true });
  assert.deepEqual(auth.verify('Bearer nope'), { ok: false });
  assert.deepEqual(auth.verify(undefined), { ok: false });
  assert.deepEqual(auth.sharedTokenIds, [tokenId('both')]);
  assert.equal(auth.writeOnlyConfigured, true);

  // With every write token also an admin token, no write-only token is left.
  const overlapping = createAuthenticator(['same', 'same'], ['same', 'admin-1']);
  assert.deepEqual(overlapping.sharedTokenIds, [tokenId('same')]);
  assert.equal(overlapping.writeOnlyConfigured, false);
  assert.deepEqual(createAuthenticator(['write-1'], ['admin-1']).sharedTokenIds, []);

  assert.equal(createAuthenticator(['write-1']).adminConfigured, false);
  assert.equal(createAuthenticator([], ['admin-1']).configured, true);
  assert.equal(createAuthenticator([], []).configured, false);
});

test('SENSELEX_ADMIN_TOKENS is parsed like SENSELEX_API_TOKENS', () => {
  const config = loadConfig({ SENSELEX_API_TOKENS: ' a, b ,,c ', SENSELEX_ADMIN_TOKENS: ' x, y ,,z ' });
  assert.deepEqual(config.writeTokens, ['a', 'b', 'c']);
  assert.deepEqual(config.adminTokens, ['x', 'y', 'z']);
  assert.deepEqual(loadConfig({}).adminTokens, []);
  assert.deepEqual(loadConfig({ SENSELEX_ADMIN_TOKENS: ' , ' }).adminTokens, []);
});

test('in production SENSELEX_API_TOKENS stays required when admin tokens are set', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /^Error: SENSELEX_API_TOKENS must be set in production so that write endpoints are protected\.$/);
  assert.throws(
    () => loadConfig({ NODE_ENV: 'production', SENSELEX_ADMIN_TOKENS: 'admin-token' }),
    /SENSELEX_API_TOKENS must be set in production.* SENSELEX_ADMIN_TOKENS does not replace it\./,
  );
  assert.doesNotThrow(() => loadConfig({ NODE_ENV: 'production', SENSELEX_API_TOKENS: 'test-token' }));
  assert.doesNotThrow(() => loadConfig({ NODE_ENV: 'production', SENSELEX_API_TOKENS: 'test-token', SENSELEX_ADMIN_TOKENS: 'admin-token' }));
});

test('without admin tokens, a write token still writes languages and concepts', async () => {
  // The restriction is opt-in, so a deployment that does not set
  // SENSELEX_ADMIN_TOKENS, or sets it to nothing but separators, keeps the
  // earlier behaviour.
  for (const overrides of [{}, { SENSELEX_ADMIN_TOKENS: ' , ' }]) {
    const server = await startTestServer(overrides);
    try {
      for (const [path, body] of REFERENCE_WRITES) {
        assert.equal((await post(server, path, body, AUTH)).status, 200, path);
      }
      assert.deepEqual(referenceData(server), { language: 'Testish (revised)', concept: 'coffee (revised)' });
      assert.deepEqual(auditRows(server).map((row) => [row.route, row.status, row.tokenId]), [
        ['/v1/languages', 200, tokenId('test-token')],
        ['/v1/concepts', 200, tokenId('test-token')],
      ]);
    } finally {
      await server.stop();
    }
  }
});

test('with admin tokens, a write token on a reference-data route gets 403 and is audited', async () => {
  const server = await startTestServer({ SENSELEX_ADMIN_TOKENS: 'admin-token', SENSELEX_AUDIT_SECRET: 'audit-key' });
  try {
    for (const [path, body] of REFERENCE_WRITES) {
      const response = await post(server, path, body, AUTH);
      assert.equal(response.status, 403, path);
      assert.equal((await response.json()).error, 'This route needs an admin token');
    }
    assert.deepEqual(referenceData(server), { language: 'Testish', concept: 'coffee' });
    const rows = auditRows(server);
    assert.deepEqual(rows.map(({ ipHash, ...row }) => row), [
      { route: '/v1/languages', tokenId: tokenId('test-token'), status: 403, detail: 'admin-required' },
      { route: '/v1/concepts', tokenId: tokenId('test-token'), status: 403, detail: 'admin-required' },
    ]);
    // Like a refused token, the refusal carries the keyed address digest.
    for (const row of rows) assert.match(row.ipHash, /^[0-9a-f]{16}$/);
  } finally {
    await server.stop();
  }
});

test('with admin tokens, an admin token writes languages and concepts', async () => {
  const server = await startTestServer({ SENSELEX_ADMIN_TOKENS: 'admin-token' });
  try {
    for (const [path, body] of REFERENCE_WRITES) {
      assert.equal((await post(server, path, body, ADMIN_AUTH)).status, 200, path);
    }
    assert.deepEqual(referenceData(server), { language: 'Testish (revised)', concept: 'coffee (revised)' });
    assert.deepEqual(auditRows(server).map((row) => [row.route, row.status, row.tokenId]), [
      ['/v1/languages', 200, tokenId('admin-token')],
      ['/v1/concepts', 200, tokenId('admin-token')],
    ]);
  } finally {
    await server.stop();
  }
});

test('with admin tokens, measurement routes take a write token or an admin token', async () => {
  const server = await startTestServer({ SENSELEX_ADMIN_TOKENS: 'admin-token' });
  try {
    const expected = [];
    for (const [tag, headers, token] of [['write', AUTH, 'test-token'], ['admin', ADMIN_AUTH, 'admin-token']]) {
      for (const [path, body] of measurementWrites(tag)) {
        const response = await post(server, path, body, headers);
        assert.equal(response.status, 200, `${path} with the ${tag} token`);
        const result = await response.json();
        assert.ok(result.stored === true || result.inserted === 2, `${path} with the ${tag} token stored nothing`);
        expected.push([path, 200, tokenId(token)]);
      }
    }
    assert.deepEqual(auditRows(server).map((row) => [row.route, row.status, row.tokenId]), expected);
  } finally {
    await server.stop();
  }
});

test('every write route is classified as reference data or a measurement', () => {
  // Read from the router itself, so that a new write route fails here until it
  // is added to REFERENCE_WRITES or measurementWrites, whose routes the tests
  // around this one check with each kind of token. authorise treats a route of
  // no stated kind as reference data, so a route missed here would still need
  // an admin token.
  const source = readFileSync(new URL('../src/server/app.js', import.meta.url), 'utf8');
  const routed = [...source.matchAll(/pathname === '([^']+)'\) \{\s+await handleWrite\(req, res, pathname, (\w+),/g)]
    .map(([, path, kind]) => [path, kind]);
  assert.equal(routed.length, source.match(/await handleWrite\(/g).length, 'a write route is routed in an unexpected form');
  assert.deepEqual(routed.sort(), [
    ...REFERENCE_WRITES.map(([path]) => [path, 'REFERENCE_DATA']),
    ...measurementWrites('kind').map(([path]) => [path, 'MEASUREMENT']),
  ].sort());
});

test('with admin tokens, a missing or unknown token still gets 401 on every write route', async () => {
  // Authentication comes before the admin check, so a reference-data route
  // answers an unknown token with 401 rather than 403.
  const server = await startTestServer({ SENSELEX_ADMIN_TOKENS: 'admin-token' });
  try {
    const writes = [...REFERENCE_WRITES, ...measurementWrites('refused')];
    for (const headers of [NO_AUTH, { ...NO_AUTH, Authorization: 'Bearer not-a-token' }]) {
      for (const [path, body] of writes) {
        const response = await post(server, path, body, headers);
        assert.equal(response.status, 401, path);
        assert.equal((await response.json()).error, 'Authentication required');
      }
    }
    const rows = auditRows(server);
    assert.equal(rows.length, writes.length * 2);
    for (const row of rows) {
      assert.deepEqual([row.status, row.detail, row.tokenId], [401, 'auth-failed', null]);
    }
    assert.deepEqual(referenceData(server), { language: 'Testish', concept: 'coffee' });
  } finally {
    await server.stop();
  }
});

test('a token listed as both a write token and an admin token acts as an admin token', async () => {
  const server = await startTestServer({ SENSELEX_API_TOKENS: 'test-token,both-token', SENSELEX_ADMIN_TOKENS: 'admin-token,both-token' });
  try {
    const headers = { ...NO_AUTH, Authorization: 'Bearer both-token' };
    for (const [path, body] of [...REFERENCE_WRITES, ...measurementWrites('both')]) {
      assert.equal((await post(server, path, body, headers)).status, 200, path);
    }
    assert.deepEqual(referenceData(server), { language: 'Testish (revised)', concept: 'coffee (revised)' });
    assert.deepEqual(
      auditRows(server).map((row) => [row.route, row.status, row.tokenId]),
      [...REFERENCE_WRITES, ...measurementWrites('both')].map(([path]) => [path, 200, tokenId('both-token')]),
    );
  } finally {
    await server.stop();
  }
});

test('with only admin tokens set, every write needs a token', async () => {
  const server = await startTestServer({ SENSELEX_API_TOKENS: '', SENSELEX_ADMIN_TOKENS: 'admin-token' });
  try {
    const [rating] = measurementWrites('only-admin');
    for (const headers of [NO_AUTH, AUTH]) {
      assert.equal((await post(server, ...rating, headers)).status, 401);
      assert.equal((await post(server, ...REFERENCE_WRITES[0], headers)).status, 401);
    }
    assert.equal((await post(server, ...rating, ADMIN_AUTH)).status, 200);
    assert.equal((await post(server, ...REFERENCE_WRITES[0], ADMIN_AUTH)).status, 200);
    const [ratingPath] = rating;
    const [languagePath] = REFERENCE_WRITES[0];
    const refusals = [[ratingPath, 401, 'auth-failed', null], [languagePath, 401, 'auth-failed', null]];
    assert.deepEqual(auditRows(server).map((row) => [row.route, row.status, row.detail, row.tokenId]), [
      ...refusals,
      ...refusals,
      [ratingPath, 200, null, tokenId('admin-token')],
      [languagePath, 200, null, tokenId('admin-token')],
    ]);
  } finally {
    await server.stop();
  }
});

test('with no tokens at all, development writes stay open and are recorded', async () => {
  const server = await startTestServer({ SENSELEX_API_TOKENS: '' });
  try {
    const [rating] = measurementWrites('dev');
    assert.equal((await post(server, ...REFERENCE_WRITES[0], NO_AUTH)).status, 200);
    assert.equal((await post(server, ...rating, NO_AUTH)).status, 200);
    const rows = auditRows(server).filter((row) => row.detail === 'unauthenticated-dev');
    assert.deepEqual(rows.map((row) => [row.route, row.status, row.tokenId]), [
      ['/v1/languages', 0, null],
      ['/v1/ratings', 0, null],
    ]);
  } finally {
    await server.stop();
  }
});

test('a production server without admin tokens warns once on stderr', async () => {
  const warningLines = (text) => text.split('\n').filter((line) => line.includes('SENSELEX_ADMIN_TOKENS'));

  const unset = await runServeBriefly({ NODE_ENV: 'production', SENSELEX_API_TOKENS: 'test-token' });
  assert.match(unset.stdout, /listening on/);
  const lines = warningLines(unset.stderr);
  assert.equal(lines.length, 1, unset.stderr);
  assert.match(lines[0], /any write token can change languages and concepts/);
  assert.deepEqual(warningLines(unset.stdout), []);

  const set = await runServeBriefly({ NODE_ENV: 'production', SENSELEX_API_TOKENS: 'test-token', SENSELEX_ADMIN_TOKENS: 'admin-token' });
  assert.match(set.stdout, /listening on/);
  assert.deepEqual(warningLines(set.stderr), []);

  // Development does not warn about admin tokens. It still says when writes are
  // open, which they are not once admin tokens alone are set.
  const development = await runServeBriefly({});
  assert.match(development.stdout, /listening on/);
  assert.deepEqual(warningLines(development.stderr), []);
  assert.match(development.stdout, /write endpoints are open/);

  const adminOnly = await runServeBriefly({ SENSELEX_ADMIN_TOKENS: 'admin-token' });
  assert.match(adminOnly.stdout, /listening on/);
  assert.doesNotMatch(adminOnly.stdout, /write endpoints are open/);
});

test('a production server names tokens listed in both lists, without showing them', async () => {
  const warningLines = (text) => text.split('\n').filter((line) => line.includes('SENSELEX_ADMIN_TOKENS'));

  // Some write token is left for studies, so the warning names the shared one.
  const shared = await runServeBriefly({
    NODE_ENV: 'production',
    SENSELEX_API_TOKENS: 'study-token,shared-token',
    SENSELEX_ADMIN_TOKENS: 'admin-token,shared-token',
  });
  assert.match(shared.stdout, /listening on/);
  const sharedLines = warningLines(shared.stderr);
  assert.equal(sharedLines.length, 1, shared.stderr);
  assert.match(sharedLines[0], /acts as an admin token .* keep it out of study links/);
  assert.match(sharedLines[0], new RegExp(`Token ids listed in both: ${tokenId('shared-token')}\\.$`));
  assert.doesNotMatch(shared.stderr, /shared-token|study-token|admin-token/);

  // The study link's only token is also an admin token, so the warning says
  // that no token is left to hand out.
  const onlyShared = await runServeBriefly({ NODE_ENV: 'production', SENSELEX_API_TOKENS: 'study-token', SENSELEX_ADMIN_TOKENS: 'study-token' });
  assert.match(onlyShared.stdout, /listening on/);
  const onlySharedLines = warningLines(onlyShared.stderr);
  assert.equal(onlySharedLines.length, 1, onlyShared.stderr);
  assert.match(onlySharedLines[0], /every token in SENSELEX_API_TOKENS is also in SENSELEX_ADMIN_TOKENS/);
  assert.match(onlySharedLines[0], new RegExp(`Token ids listed in both: ${tokenId('study-token')}\\.$`));
  assert.doesNotMatch(onlyShared.stderr, /study-token/);

  // Like the warning about unset admin tokens, this one is for production.
  const development = await runServeBriefly({ SENSELEX_API_TOKENS: 'study-token', SENSELEX_ADMIN_TOKENS: 'study-token' });
  assert.match(development.stdout, /listening on/);
  assert.deepEqual(warningLines(development.stderr), []);
});

test('a database that cannot be written gives a 500, and the server stays up', async () => {
  const server = await startTestServer();
  try {
    // Every write now fails, the audit log's included.
    server.db.exec('PRAGMA query_only = 1');
    const write = await fetch(`${server.base}/v1/ratings`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000),
    });
    assert.equal(write.status, 500);
    assert.deepEqual(await write.json(), { error: 'Internal server error' });
    assert.equal((await fetch(`${server.base}/health`)).status, 200);
  } finally {
    await server.stop();
  }
});

test('a malformed escape in a path is the caller\'s error', async () => {
  const server = await startTestServer();
  try {
    assert.equal((await fetch(`${server.base}/v1/languages/%ZZ`)).status, 400);
    assert.equal(server.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'error'").get().n, 0);
  } finally {
    await server.stop();
  }
});

test('the CSV export aggregates the ratings once, however many pages the norms fill', async () => {
  const server = await startTestServer({ SENSELEX_MAX_PAGE_SIZE: '2' });
  try {
    for (const conceptId of ['COFFEE', 'SMOKE', 'THUNDER', 'LEMON', 'SOFT']) {
      server.repo.insertRating({ clientId: `r-${conceptId}`, languageCode: 'tst', conceptId, word: conceptId, participantRef: null, ratings: { smell: 3 } });
    }
    let queries = 0;
    const { sensorimotorNorms } = server.repo;
    server.repo.sensorimotorNorms = (...args) => { queries += 1; return sensorimotorNorms(...args); };
    const response = await fetch(`${server.base}/v1/export/sensorimotor.csv?language=tst`);
    assert.equal((await response.text()).trim().split('\n').length, 6);
    assert.equal(response.headers.get('x-total-rows'), '5');
    assert.equal(queries, 1);
  } finally {
    await server.stop();
  }
});

test('a body that is not UTF-8 is refused, and the corrected one is stored', async () => {
  const server = await startTestServer();
  try {
    const body = '{"clientId":"enc-1","languageCode":"tst","conceptId":"COFFEE","word":"café","ratings":{"smell":5}}';
    const post = (bytes) => fetch(`${server.base}/v1/ratings`, { method: 'POST', headers: AUTH, body: bytes });
    assert.equal((await post(Buffer.from(body, 'latin1'))).status, 400);
    assert.deepEqual(await (await post(Buffer.from(body, 'utf8'))).json(), { ok: true, stored: true });
    assert.equal(server.db.prepare('SELECT word FROM ratings').get().word, 'café');
  } finally {
    await server.stop();
  }
});

test('an oversized body sent in chunks is answered with 413', async () => {
  const server = await startTestServer({ SENSELEX_MAX_BODY_BYTES: '1000' });
  try {
    const status = await new Promise((resolve, reject) => {
      const request = http.request(`${server.base}/v1/ratings`, { method: 'POST', headers: AUTH }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.on('error', reject);
      for (let i = 0; i < 20; i += 1) request.write('x'.repeat(50_000)); // no Content-Length, so chunked
      request.end();
    });
    assert.equal(status, 413);
  } finally {
    await server.stop();
  }
});

test('with allowed origins set, every answer tells caches that it varies by origin', async () => {
  const server = await startTestServer({ SENSELEX_CORS_ORIGINS: 'https://lab.example' });
  try {
    const url = `${server.base}/v1/norms/sensorimotor?language=tst`;
    for (const headers of [{}, { Origin: 'https://other.example' }, { Origin: 'https://lab.example' }]) {
      assert.equal((await fetch(url, { headers })).headers.get('vary'), 'Origin', JSON.stringify(headers));
    }
  } finally {
    await server.stop();
  }
});

test('a numeric setting is read whole or stops the server', () => {
  const settings = {
    PORT: (c) => c.port,
    SENSELEX_MAX_BODY_BYTES: (c) => c.maxBodyBytes,
    SENSELEX_RATE_WINDOW_MS: (c) => c.rateLimit.windowMs,
    SENSELEX_RATE_MAX: (c) => c.rateLimit.max,
    SENSELEX_MAX_PAGE_SIZE: (c) => c.maxPageSize,
  };
  for (const [name, read] of Object.entries(settings)) {
    assert.equal(read(loadConfig({ [name]: ' 9000 ' })), 9000, name);
    assert.equal(read(loadConfig({ [name]: '' })), read(loadConfig({})), name);
    const outside = { PORT: ['65536'], SENSELEX_RATE_WINDOW_MS: [] }[name] ?? ['0'];
    for (const value of ['1e6', '1_000', '2MB', '60s', '-1', '1.5', 'abc', ...outside]) {
      assert.throws(() => loadConfig({ [name]: value }), new RegExp(`^Error: ${name} must be a whole number`), `${name}=${value}`);
    }
  }
  assert.equal(loadConfig({ PORT: '0' }).port, 0);
});

test('a rate window of 0 turns the limit off', async () => {
  const server = await startTestServer({ SENSELEX_RATE_MAX: '2', SENSELEX_RATE_WINDOW_MS: '0' });
  try {
    for (let i = 0; i < 6; i += 1) assert.equal((await fetch(`${server.base}/v1/languages`)).status, 200);
  } finally {
    await server.stop();
  }
});

test('a blank name is refused, and one already stored does not count', async () => {
  const server = await startTestServer();
  try {
    const send = (clientId, name) => fetch(`${server.base}/v1/responses`, {
      method: 'POST', headers: AUTH,
      body: JSON.stringify({ clientId, languageCode: 'tst', conceptId: 'SMOKE', name, responseType: 'abstract' }),
    });
    assert.deepEqual([(await send('a', 'smoky')).status, (await send('b', ' smoky ')).status, (await send('c', '   ')).status], [200, 200, 422]);
    server.db.prepare("UPDATE responses SET name = '  ' WHERE id = 'b'").run();
    await send('d', 'smoky');
    const { rows: data } = await (await fetch(`${server.base}/v1/norms/codability?language=tst`)).json();
    assert.deepEqual([data[0].n, data[0].agreement, data[0].distinctNames, data[0].meanUtteranceLength], [2, 1, 1, 1]);
  } finally {
    await server.stop();
  }
});

for (const stalled of [false, true]) test(`after a normal stop${stalled ? ' during a stalled upload' : ''}, the database file alone holds the ratings`, async () => {
  const folder = mkdtempSync(join(tmpdir(), 'senselex-stop-'));
  const file = join(folder, 'atlas.db');
  let child;
  try {
    const port = await new Promise((resolve) => {
      const probe = listener().listen(0, '127.0.0.1', () => { const free = probe.address().port; probe.close(() => resolve(free)); });
    });
    // A signal sent from outside ends a process on Windows without running its
    // handler, so the server raises its own when a message arrives.
    const raise = "data:text/javascript,process.on('message', () => process.emit('SIGTERM'))";
    child = spawn(process.execPath, ['--import', raise, fileURLToPath(new URL('../bin/senselex.js', import.meta.url)), 'serve'], {
      env: { PORT: String(port), SENSELEX_DATABASE_PATH: file },
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    });
    const stopped = new Promise((resolve) => child.on('close', resolve));
    await new Promise((resolve) => child.stdout.on('data', (chunk) => { if (String(chunk).includes('listening on')) resolve(); }));
    const other = openDatabase(file);
    other.exec("INSERT INTO languages (code, name, script) VALUES ('tst', 'Testish', 'Latin')");
    other.close();
    if (stalled) {
      const upload = connect(port, '127.0.0.1');
      upload.on('error', () => {});
      await new Promise((resolve) => upload.write('POST /v1/sync HTTP/1.1\r\nHost: atlas\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"rec', resolve));
      await fetch(`http://127.0.0.1:${port}/health`);
    }
    child.send('stop');
    assert.equal(await stopped, 0);
    assert.ok(!existsSync(`${file}-wal`), 'the write-ahead log is left behind');
  } finally {
    child?.kill();
    rmSync(folder, { recursive: true, force: true });
  }
});
