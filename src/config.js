// Configuration is driven entirely by the environment so that no secret is ever
// committed to the repository. Defaults are safe for local development and are
// deliberately strict about anything that would weaken a deployment.

import process from 'node:process';

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

// A whole number written in digits, or the default when the variable is unset or
// empty. Anything else stops the server. Number.parseInt would read 1e6 as 1 and
// 60s as 60, and the server would run with a limit that nobody chose.
function parseInteger(env, name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const text = String(env[name] ?? '').trim();
  if (text === '') return fallback;
  const parsed = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!(parsed >= min && parsed <= max)) {
    const range = max === Number.MAX_SAFE_INTEGER ? `of at least ${min}` : `from ${min} to ${max}`;
    throw new Error(`${name} must be a whole number ${range}, written in digits alone, but it is '${text}'.`);
  }
  return parsed;
}

export function loadConfig(env = process.env) {
  const environment = env.NODE_ENV || 'development';
  const writeTokens = parseList(env.SENSELEX_API_TOKENS);
  const adminTokens = parseList(env.SENSELEX_ADMIN_TOKENS);

  // Write endpoints require a bearer token. In production, a missing token list
  // stops the server from starting, so write endpoints are never left open.
  // Admin tokens do not stand in for write tokens. They are meant to stay with
  // whoever maintains the reference data, so a deployment has a token to hand
  // out to studies that is not an admin token, as long as at least one write
  // token is not also listed as an admin token. In production, `senselex serve`
  // warns about any token in both lists, because such a token is an admin token.
  if (environment === 'production' && writeTokens.length === 0) {
    const hint = adminTokens.length > 0 ? ' SENSELEX_ADMIN_TOKENS does not replace it.' : '';
    throw new Error(`SENSELEX_API_TOKENS must be set in production so that write endpoints are protected.${hint}`);
  }

  return {
    environment,
    port: parseInteger(env, 'PORT', 8787, { min: 0, max: 65535 }),
    host: env.SENSELEX_HOST || '127.0.0.1',
    databasePath: env.SENSELEX_DATABASE_PATH || './data/senselex.db',
    // Tokens that may write. They are hashed before comparison (see auth.js).
    writeTokens,
    // Tokens that may also write languages and concepts. Once any is set, only
    // these may (see app.js). A token in both lists is an admin token.
    adminTokens,
    // An empty allow list means same-origin only, which is the safe default.
    corsOrigins: parseList(env.SENSELEX_CORS_ORIGINS),
    // Keys the audit log's client-address digest. Without it addresses are not
    // recorded at all, because an unkeyed hash of an IP address is reversible by
    // exhaustive search and so would still be personal data.
    auditSecret: env.SENSELEX_AUDIT_SECRET || '',
    // 1 MB comfortably holds a full 1000-record sync batch while capping the memory any one request can claim.
    maxBodyBytes: parseInteger(env, 'SENSELEX_MAX_BODY_BYTES', 1_000_000),
    // 240 requests a minute, about four a second, is ample for a human-driven rating interface and its batch sync while throttling scripted abuse.
    // A window of 0 turns the limit off.
    rateLimit: {
      windowMs: parseInteger(env, 'SENSELEX_RATE_WINDOW_MS', 60_000, { min: 0 }),
      max: parseInteger(env, 'SENSELEX_RATE_MAX', 240),
    },
    // A 200-row page bounds the size of any single JSON response. The CSV export is not paged and returns every row.
    maxPageSize: parseInteger(env, 'SENSELEX_MAX_PAGE_SIZE', 200),
  };
}
