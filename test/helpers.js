import { spawn } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.js';
import { createServer } from '../src/server/app.js';

// Starts the application on an ephemeral port with an in-memory database, so each
// test runs against a clean, isolated instance with no files left behind.
export async function startTestServer(overrides = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    SENSELEX_DATABASE_PATH: ':memory:',
    SENSELEX_API_TOKENS: 'test-token',
    ...overrides,
  });
  const app = createServer(config);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;

  // Provision the reference data the tests write against, mirroring how a real
  // deployment ships languages and concepts before any measurement is collected.
  if (overrides.seedRefs !== false) {
    app.repo.upsertLanguage({ code: 'tst', name: 'Testish', script: 'Latin', orthographicDepth: 'deep' });
    app.repo.upsertLanguage({ code: 'jhi', name: 'Jahai', script: 'Latin', orthographicDepth: 'shallow' });
    for (const id of ['COFFEE', 'SMOKE', 'THUNDER', 'LEMON', 'SOFT']) {
      app.repo.upsertConcept({ id, gloss: id.toLowerCase() });
    }
  }

  // A browser may open a connection in advance and send nothing on it. Node 24
  // waits for such a connection without limit, so every connection is closed.
  const unplug = async () => {
    const closed = new Promise((resolve) => app.server.close(resolve));
    app.server.closeAllConnections();
    await closed;
  };

  return {
    base: `http://127.0.0.1:${port}`,
    repo: app.repo,
    db: app.db,
    // Takes the server off the network and puts it back at the same address.
    unplug,
    plugIn: () => new Promise((resolve) => app.server.listen(port, '127.0.0.1', resolve)),
    async stop() {
      if (app.server.listening) await unplug();
      app.close();
    },
  };
}

export const AUTH = { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' };

// For a server started with SENSELEX_ADMIN_TOKENS: 'admin-token'.
export const ADMIN_AUTH = { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' };

const CLI = fileURLToPath(new URL('../bin/senselex.js', import.meta.url));

// Runs `senselex serve` as its own process with only the given environment,
// stops it once it is listening and returns what it wrote. The port is
// ephemeral and the database in memory, so nothing is left behind. A process
// that never starts listening is killed after ten seconds.
export function runServeBriefly(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'serve'], {
      env: { PORT: '0', SENSELEX_HOST: '127.0.0.1', SENSELEX_DATABASE_PATH: ':memory:', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      // The warnings follow that line, and on Windows the signal ends the process
      // at once, so it gets a moment to write them.
      if (stdout.includes('listening on')) setTimeout(() => child.kill('SIGTERM'), 250);
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
