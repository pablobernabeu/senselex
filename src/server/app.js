// The HTTP application. It is built on Node's own http module with no web
// framework, so the project needs no dependencies and every step of request
// handling is explicit. Routing is a small table of method-and-path matchers
// tried in order.

import http from 'node:http';
import process from 'node:process';
import { readFileSync } from 'node:fs';
import { dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDatabase } from '../db/connection.js';
import { createRepository } from '../db/repository.js';
import { createAuthenticator, createAddressDigest } from './auth.js';
import {
  securityHeaders,
  applyCors,
  readJsonBody,
  createRateLimiter,
  clientAddress,
} from './middleware.js';
import {
  ValidationError,
  validateRating,
  validateResponse,
  validateSyncBatch,
  validateLanguage,
  validateConcept,
  isIdentifier,
} from '../domain/validation.js';
import { DomainError } from '../domain/errors.js';
import { ALL_DIMENSIONS } from '../domain/dimensions.js';
import { toSensorimotorCsv, datasetMetadata } from './export.js';

const here = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(here, '../web');

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
};

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

function sendError(res, status, message, detail) {
  sendJson(res, status, { error: message, detail });
}

// Writes are of two kinds. Reference data, the languages and concepts, is what
// every measurement keys on and what the exports and their metadata describe, so
// it takes an admin token once admin tokens are set. A measurement is a rating, a
// naming response or a sync batch of those two. It may add a participant row but
// cannot create or change a language or concept, which it can only name (see
// validateSyncBatch and the foreign keys in schema.sql). Each write route states
// its kind where it is routed, and authorise treats any kind but MEASUREMENT as
// reference data, so a write route added without a decision needs an admin token
// rather than accepting a study link's token.
const REFERENCE_DATA = 'reference-data';
const MEASUREMENT = 'measurement';

function pageParams(url, maxPageSize) {
  return {
    limit: url.searchParams.get('limit'),
    offset: url.searchParams.get('offset'),
    maxPageSize,
  };
}

export function buildApp(config) {
  const db = openDatabase(config.databasePath);
  const repo = createRepository(db);
  const auth = createAuthenticator(config.writeTokens, config.adminTokens);
  const rateLimiter = createRateLimiter(config.rateLimit);
  const hashIp = createAddressDigest(config.auditSecret);

  // Guards a write handler: enforces auth (when tokens are configured) and records
  // a refused token, or an unauthenticated development write, in the audit log.
  // A write token on a route of any kind but MEASUREMENT is refused with 403
  // once admin tokens are set. handleWrite records the outcome of a write that
  // passes validation.
  function authorise(req, res, route, kind) {
    if (!auth.configured) {
      // Development mode with no tokens set. Allowed, but recorded.
      repo.recordAudit({ action: 'write', route, status: 0, detail: 'unauthenticated-dev' });
      return { ok: true, tokenId: null };
    }
    const result = auth.verify(req.headers.authorization);
    if (!result.ok) {
      repo.recordAudit({
        action: 'write',
        route,
        ipHash: hashIp(clientAddress(req)),
        status: 401,
        detail: 'auth-failed',
      });
      sendError(res, 401, 'Authentication required');
      return { ok: false };
    }
    if (kind !== MEASUREMENT && auth.adminConfigured && !result.admin) {
      repo.recordAudit({
        action: 'write',
        route,
        tokenId: result.tokenId,
        ipHash: hashIp(clientAddress(req)),
        status: 403,
        detail: 'admin-required',
      });
      sendError(res, 403, 'This route needs an admin token');
      return { ok: false };
    }
    return result;
  }

  async function handleWrite(req, res, route, kind, validate, persist) {
    const authResult = authorise(req, res, route, kind);
    if (!authResult.ok) return;
    let body;
    try {
      body = await readJsonBody(req, config.maxBodyBytes);
    } catch (error) {
      sendError(res, error.statusCode || 400, error.message);
      return;
    }
    let value;
    try {
      value = validate(body);
    } catch (error) {
      if (error instanceof ValidationError) {
        sendError(res, 422, 'Validation failed', error.issues);
        return;
      }
      throw error;
    }
    let outcome;
    try {
      outcome = persist(value);
    } catch (error) {
      if (error instanceof DomainError) {
        repo.recordAudit({
          action: 'write',
          route,
          tokenId: authResult.tokenId,
          ipHash: hashIp(clientAddress(req)),
          status: error.statusCode,
          detail: error.message,
        });
        sendError(res, error.statusCode, error.message, error.detail);
        return;
      }
      throw error;
    }
    repo.recordAudit({
      action: 'write',
      route,
      tokenId: authResult.tokenId,
      ipHash: hashIp(clientAddress(req)),
      status: 200,
    });
    sendJson(res, 200, { ok: true, ...outcome });
  }

  function serveStatic(pathname, res) {
    const entry = STATIC_FILES[pathname];
    if (!entry) return false;
    try {
      const content = readFileSync(resolve(WEB_DIR, entry.file));
      securityHeaders(res);
      res.writeHead(200, { 'Content-Type': entry.type, 'Content-Length': content.length });
      res.end(content);
    } catch {
      sendError(res, 404, 'Not found');
    }
    return true;
  }

  async function handler(req, res) {
    securityHeaders(res);
    applyCors(req, res, config.corsOrigins);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const rate = rateLimiter.check(clientAddress(req));
    if (!rate.allowed) {
      sendError(res, 429, 'Too many requests', { retryAfter: rate.retryAfter });
      return;
    }

    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      sendError(res, 400, 'Bad request');
      return;
    }
    const { pathname } = url;

    try {
      // Static front end.
      if (req.method === 'GET' && serveStatic(pathname, res)) return;

      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, { status: 'ok', summary: repo.summary() });
        return;
      }

      // Languages.
      if (req.method === 'GET' && pathname === '/v1/languages') {
        sendJson(res, 200, repo.listLanguages(pageParams(url, config.maxPageSize)));
        return;
      }
      if (req.method === 'GET' && pathname.startsWith('/v1/languages/')) {
        let code;
        try {
          code = decodeURIComponent(pathname.slice('/v1/languages/'.length));
        } catch {
          sendError(res, 400, 'Bad request'); // an escape such as %ZZ that encodes nothing
          return;
        }
        const language = repo.getLanguage(code);
        if (!language) { sendError(res, 404, 'Unknown language'); return; }
        sendJson(res, 200, language);
        return;
      }
      if (req.method === 'POST' && pathname === '/v1/languages') {
        await handleWrite(req, res, pathname, REFERENCE_DATA, validateLanguage, (body) => {
          repo.upsertLanguage(body);
          return { code: body.code };
        });
        return;
      }

      // Concepts.
      if (req.method === 'GET' && pathname === '/v1/concepts') {
        sendJson(res, 200, repo.listConcepts(pageParams(url, config.maxPageSize)));
        return;
      }
      if (req.method === 'POST' && pathname === '/v1/concepts') {
        await handleWrite(req, res, pathname, REFERENCE_DATA, validateConcept, (body) => {
          repo.upsertConcept(body);
          return { id: body.id };
        });
        return;
      }

      // Data submission.
      if (req.method === 'POST' && pathname === '/v1/ratings') {
        await handleWrite(req, res, pathname, MEASUREMENT, validateRating, (value) => ({ stored: repo.insertRating(value) }));
        return;
      }
      if (req.method === 'POST' && pathname === '/v1/responses') {
        await handleWrite(req, res, pathname, MEASUREMENT, validateResponse, (value) => ({ stored: repo.insertResponse(value) }));
        return;
      }
      if (req.method === 'POST' && pathname === '/v1/sync') {
        await handleWrite(req, res, pathname, MEASUREMENT, validateSyncBatch, (records) => repo.applySyncBatch(records));
        return;
      }

      // Norms.
      if (req.method === 'GET' && pathname === '/v1/norms/sensorimotor') {
        const language = url.searchParams.get('language');
        if (!language) { sendError(res, 400, 'language query parameter is required'); return; }
        sendJson(res, 200, repo.sensorimotorNorms(language, pageParams(url, config.maxPageSize)), {
          'Cache-Control': 'public, max-age=60',
        });
        return;
      }
      if (req.method === 'GET' && pathname === '/v1/norms/codability') {
        const language = url.searchParams.get('language');
        if (!language) { sendError(res, 400, 'language query parameter is required'); return; }
        sendJson(res, 200, repo.codabilityNorms(language, pageParams(url, config.maxPageSize)), {
          'Cache-Control': 'public, max-age=60',
        });
        return;
      }

      // FAIR export.
      if (req.method === 'GET' && pathname === '/v1/export/sensorimotor.csv') {
        const language = url.searchParams.get('language');
        if (!language) { sendError(res, 400, 'language query parameter is required'); return; }
        // The language code reaches a response header, so it is checked against
        // the identifier pattern first. Without that, a crafted value could close
        // the quoted filename and append a second header parameter.
        if (!isIdentifier(language)) { sendError(res, 400, 'language must be a valid identifier'); return; }
        // Every row, whatever maxPageSize is. An export that silently stopped there
        // would drop most of a large language's norms while still presenting itself
        // as the complete dataset. One query reads them all, because each query
        // aggregates every rating of the language however few rows it returns.
        const everything = Number.MAX_SAFE_INTEGER;
        const { rows, total } = repo.sensorimotorNorms(language, { limit: everything, offset: 0, maxPageSize: everything });
        const csv = toSensorimotorCsv(rows, ALL_DIMENSIONS);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="senselex-sensorimotor-${language.replace(/[^A-Za-z0-9_-]/g, '')}.csv"`,
          'X-Total-Rows': String(total),
        });
        res.end(csv);
        return;
      }
      if (req.method === 'GET' && pathname === '/v1/export/metadata.json') {
        const language = url.searchParams.get('language');
        if (!language) { sendError(res, 400, 'language query parameter is required'); return; }
        if (!isIdentifier(language)) { sendError(res, 400, 'language must be a valid identifier'); return; }
        const counted = repo.sensorimotorNorms(language, { limit: 1, offset: 0, maxPageSize: config.maxPageSize });
        sendJson(res, 200, datasetMetadata(
          repo.getLanguage(language) || { code: language },
          ALL_DIMENSIONS,
          { total: counted.total, returned: counted.total },
        ));
        return;
      }

      sendError(res, 404, 'Not found');
    } catch (error) {
      // Never leak internals. Log server-side, return a generic message. When the
      // fault is in the database itself (locked, full or read-only), the audit log
      // cannot be written either. That must not go unhandled, because it would end
      // the process for everyone.
      try {
        repo.recordAudit({ action: 'error', route: pathname, status: 500, detail: error.message });
      } catch (auditError) {
        process.stderr.write(`Could not record an error on ${pathname} in the audit log: ${auditError.message}\n`);
      }
      if (config.environment !== 'production') {
        // eslint-disable-next-line no-console
        console.error(error);
      }
      sendError(res, 500, 'Internal server error');
    }
  }

  return {
    handler,
    repo,
    db,
    // Exposed so that start-up can warn about the configured tokens. It holds
    // digests, never a token.
    auth,
    close() {
      db.close();
    },
  };
}

export function createServer(config) {
  const app = buildApp(config);
  const server = http.createServer(app.handler);
  return { server, ...app };
}
