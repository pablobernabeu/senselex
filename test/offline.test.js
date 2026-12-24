import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer } from './helpers.js';
import { createOfflineClient, createMemoryStore } from '../src/offline/client.js';
import { validateSyncBatch } from '../src/domain/validation.js';
import { MAX_SYNC_BATCH } from '../src/domain/dimensions.js';

test('queued field records survive offline and sync when a connection returns', async () => {
  const server = await startTestServer();
  try {
    const store = createMemoryStore();
    const client = createOfflineClient({ store, endpoint: server.base, token: 'test-token' });

    await client.enqueueRating({ languageCode: 'jhi', conceptId: 'SMOKE', word: 'cŋɛs', ratings: { smell: 5, vision: 2 } });
    await client.enqueueResponse({ languageCode: 'jhi', conceptId: 'SMOKE', name: 'cŋɛs', responseType: 'abstract' });

    assert.equal((await client.pending()).length, 2);

    const result = await client.sync();
    assert.equal(result.inserted, 2);
    assert.equal((await client.pending()).length, 0, 'queue is cleared after a successful sync');

    const norms = await (await fetch(`${server.base}/v1/norms/sensorimotor?language=jhi`)).json();
    assert.equal(norms.rows.length, 1);
    assert.equal(norms.rows[0].dominantModality, 'smell');
  } finally {
    await server.stop();
  }
});

test('a sync retried after a dropped connection does not double-count', async () => {
  const server = await startTestServer();
  try {
    const store = createMemoryStore();
    const client = createOfflineClient({ store, endpoint: server.base, token: 'test-token' });
    await client.enqueueRating({ clientId: 'fixed-id', languageCode: 'jhi', conceptId: 'SMOKE', word: 'cŋɛs', ratings: { smell: 5 } });

    await client.sync();
    // Simulate the same record being re-queued and synced again.
    await store.add({ kind: 'rating', clientId: 'fixed-id', languageCode: 'jhi', conceptId: 'SMOKE', word: 'cŋɛs', ratings: { smell: 5 }, participantRef: null });
    const second = await client.sync();
    assert.equal(second.inserted, 0);
    assert.equal(second.duplicates, 1);
  } finally {
    await server.stop();
  }
});

test('invalid field input is caught locally before it can be queued', async () => {
  const store = createMemoryStore();
  const client = createOfflineClient({ store, endpoint: 'http://unused', token: 't' });
  await assert.rejects(
    () => client.enqueueRating({ languageCode: 'jhi', conceptId: 'SMOKE', word: 'x', ratings: { smell: 99 } }),
    /Validation failed/,
  );
  assert.equal((await client.pending()).length, 0);
});

test('a queue larger than one batch syncs in slices instead of deadlocking', async () => {
  // A field device accumulates far more than one batch between connections. A
  // queue sent whole would be rejected on size and then retried at the same size
  // for ever, so the client slices it to the size the server validator accepts.
  const store = createMemoryStore();
  const seen = [];
  const client = createOfflineClient({
    store,
    endpoint: 'http://atlas.test',
    token: 'field-token',
    async fetchImpl(url, options) {
      const body = JSON.parse(options.body);
      try {
        validateSyncBatch(body);
      } catch (error) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ issues: error.issues }),
        };
      }
      seen.push(body.records.length);
      return {
        ok: true,
        status: 200,
        json: async () => ({ received: body.records.length, inserted: body.records.length, duplicates: 0 }),
      };
    },
  });

  const queued = MAX_SYNC_BATCH + 1;
  for (let i = 0; i < queued; i += 1) {
    await client.enqueueRating({
      clientId: `bulk-${i}`,
      languageCode: 'tst',
      conceptId: `C${i}`,
      word: `w${i}`,
      ratings: { vision: 3 },
    });
  }

  const result = await client.sync();
  assert.equal(result.received, queued);
  assert.equal(result.batches, 2);
  assert.deepEqual(seen, [MAX_SYNC_BATCH, 1]);
  assert.equal((await client.pending()).length, 0);
});

test('an interrupted sync keeps the batches already confirmed', async () => {
  // The second batch fails, so its records must stay queued while the first
  // batch's records, which the server confirmed, must not be sent again.
  const store = createMemoryStore();
  let calls = 0;
  const client = createOfflineClient({
    store,
    endpoint: 'http://atlas.test',
    token: 'field-token',
    async fetchImpl(url, options) {
      calls += 1;
      const body = JSON.parse(options.body);
      if (calls === 2) return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) };
      return {
        ok: true,
        status: 200,
        json: async () => ({ received: body.records.length, inserted: body.records.length, duplicates: 0 }),
      };
    },
  });

  for (let i = 0; i < MAX_SYNC_BATCH + 5; i += 1) {
    await client.enqueueRating({
      clientId: `part-${i}`,
      languageCode: 'tst',
      conceptId: `C${i}`,
      word: `w${i}`,
      ratings: { vision: 2 },
    });
  }

  await assert.rejects(() => client.sync(), /503/);
  // The confirmed batch is gone; only the unconfirmed remainder is left.
  assert.equal((await client.pending()).length, 5);
});

// A stand-in Atlas that keeps ratings and naming responses apart, as the real one
// does, and applies the real validator.
function standIn({ maxBytes = Infinity, failOnCall = 0, during } = {}) {
  const held = { rating: new Set(), response: new Set() };
  let calls = 0;
  return {
    held,
    async fetchImpl(url, options) {
      calls += 1;
      if (calls === failOnCall) throw new TypeError('fetch failed');
      if (options.body.length > maxBytes) return { ok: false, status: 413, json: async () => ({ error: 'Payload too large' }) };
      const records = validateSyncBatch(JSON.parse(options.body));
      await during?.();
      let inserted = 0;
      for (const { kind, data } of records) {
        if (!held[kind].has(data.clientId)) { held[kind].add(data.clientId); inserted += 1; }
      }
      return { ok: true, status: 200, json: async () => ({ received: records.length, inserted, duplicates: records.length - inserted }) };
    },
  };
}
const rating = (clientId) => ({ clientId, languageCode: 'tst', conceptId: 'SMOKE', word: 'w', ratings: { smell: 3 } });
const naming = (clientId, name = 'smoky') => ({ clientId, languageCode: 'tst', conceptId: 'SMOKE', name, responseType: 'abstract' });

test('a rating and a naming response that share an id are both delivered', async () => {
  const atlas = standIn({ failOnCall: 2 });
  const client = createOfflineClient({ store: createMemoryStore(), endpoint: 'http://atlas.test', fetchImpl: atlas.fetchImpl });
  const ids = Array.from({ length: 700 }, (_, i) => `P01.${i}`);
  for (const id of ids) await client.enqueueRating(rating(id));
  for (const id of ids) await client.enqueueResponse(naming(id));
  await assert.rejects(() => client.sync(), /fetch failed/); // the link drops after the first batch
  await client.sync();
  assert.equal(atlas.held.rating.size, 700);
  assert.equal(atlas.held.response.size, 700);
  assert.equal((await client.pending()).length, 0);
});

test('a pair that shares an id clears the queue however far apart the two are', async () => {
  for (const n of [999, 1000, 1200]) {
    const atlas = standIn();
    const client = createOfflineClient({ store: createMemoryStore(), endpoint: 'http://atlas.test', fetchImpl: atlas.fetchImpl });
    for (let i = 0; i < n; i += 1) await client.enqueueRating(rating(`P01.${i}`));
    for (let i = 0; i < n; i += 1) await client.enqueueResponse(naming(`P01.${i}`));
    assert.equal((await client.sync()).inserted, 2 * n);
    assert.equal((await client.pending()).length, 0, `${n} of each`);
  }
});

test('a naming response queued while its rating is on the way is kept', async () => {
  let client;
  let queued = false;
  const atlas = standIn({ during: async () => { if (!queued) { queued = true; await client.enqueueResponse(naming('T1')); } } });
  client = createOfflineClient({ store: createMemoryStore(), endpoint: 'http://atlas.test', fetchImpl: atlas.fetchImpl });
  await client.enqueueRating(rating('T1'));
  await client.sync();
  await client.sync();
  assert.deepEqual([atlas.held.rating.size, atlas.held.response.size], [1, 1]);
  assert.equal((await client.pending()).length, 0);
});

test('a batch over the size limit is halved until the server takes it', async () => {
  const atlas = standIn({ maxBytes: 20_000 });
  const client = createOfflineClient({ store: createMemoryStore(), endpoint: 'http://atlas.test', fetchImpl: atlas.fetchImpl });
  for (let i = 0; i < 300; i += 1) await client.enqueueResponse(naming(`long-${i}`, 'ก'.repeat(400)));
  assert.equal((await client.sync()).inserted, 300);
  assert.equal((await client.pending()).length, 0);

  // A single record over the limit cannot be halved, so the failure is reported.
  const strict = createOfflineClient({ store: createMemoryStore(), endpoint: 'http://atlas.test', fetchImpl: standIn({ maxBytes: 10 }).fetchImpl });
  await strict.enqueueRating(rating('one'));
  await assert.rejects(() => strict.sync(), /413/);
  assert.equal((await strict.pending()).length, 1);
});

test('what the client queues, the server accepts', async () => {
  const store = createMemoryStore();
  const client = createOfflineClient({ store, endpoint: 'http://atlas.test' });
  for (const empty of [undefined, null, '']) await client.enqueueRating(rating(empty));
  await client.enqueueResponse(naming('many-words', 'a '.repeat(256).trim()));
  const records = await store.all();
  assert.equal(new Set(records.map((record) => record.clientId)).size, 4);
  assert.equal(records[3].length, 256);
  assert.doesNotThrow(() => validateSyncBatch({ records }));
});
