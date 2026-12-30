import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASELINE, MAX_MODEL_OUTPUT, expectedModels, isLocalModelName } from './players.mjs';
import { PcRunner } from './pc-runner.mjs';
import { MatchRunner } from './runner.mjs';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const dataDir = resolve(process.env.DATA_DIR ?? 'data');
const latestPath = resolve(dataDir, 'latest.json');
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const decisionTimeoutMs = 45_000;
const actionDelayMs = Number(process.env.ACTION_DELAY_MS ?? 1200);
if (!Number.isSafeInteger(actionDelayMs) || actionDelayMs < 0 || actionDelayMs > 20_000) {
  throw new Error('ACTION_DELAY_MS must be between 0 and 20000.');
}
const modelNames = expectedModels(process.env.MODEL_TAGS);
const keyPath = process.env.CONTROL_KEY_FILE;
const controlKey = keyPath ? (await readFile(keyPath, 'utf8')).trim() : process.env.CONTROL_KEY;
if (controlKey && controlKey.length < 24) throw new Error('The controller key must be at least 24 characters.');
const digest = (value) => createHash('sha256').update(value).digest();
const controlDigest = controlKey ? digest(controlKey) : null;

await mkdir(dataDir, { recursive: true });
async function readArchive(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}
let restored;
try {
  restored = await readArchive(latestPath);
} catch (error) {
  if (error.code !== 'ENOENT') {
    throw new Error('Could not read the saved table. Check the data volume before starting.', { cause: error });
  }
}

async function persist(record) {
  const contents = JSON.stringify(record);
  const temp = latestPath + '.pending';
  await writeFile(temp, contents, { mode: 0o600 });
  await rename(temp, latestPath);
  if (record.summary.status === 'complete') {
    const target = resolve(dataDir, record.summary.id + '.json');
    await writeFile(target + '.pending', contents, { mode: 0o600 });
    await rename(target + '.pending', target);
  }
}

const pc = new PcRunner({ modelNames, decisionTimeoutMs });
const runner = new MatchRunner({
  decide: pc.decide.bind(pc),
  persist, restored, deadlineMs: decisionTimeoutMs, delayMs: actionDelayMs,
});
const getModels = () => [...pc.models, BASELINE];

const secureHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.svg': 'image/svg+xml',
};

function json(res, code, data, headers = {}) {
  res.writeHead(code, { ...secureHeaders, 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}

async function jsonBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new Error('Expected a JSON request.');
  }
  let size = 0;
  const buffers = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new Error('Request is too large.');
    buffers.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(buffers).toString('utf8'));
  if (data === null || Array.isArray(data) || typeof data !== 'object') throw new Error('Expected a JSON object.');
  return data;
}

function makeBackgroundMove(continuous) {
  const operation = runner.play(continuous);
  operation.catch(() => {
    runner.status = 'error';
    runner.pause();
    runner.emit('notice', 'The dealer stopped because it could not settle a decision.');
  });
}

let controlBusy = false;
let failedAttempts = 0;
let attemptWindow = Date.now();
async function control(req, res) {
  if (!controlDigest) return json(res, 403, { error: 'This server is in spectator mode.' });
  if (Date.now() - attemptWindow > 60_000) {
    attemptWindow = Date.now();
    failedAttempts = 0;
  }
  const key = req.headers['x-poker-key'];
  if (typeof key !== 'string' || key.length > 128 || !timingSafeEqual(controlDigest, digest(key))) {
    failedAttempts++;
    return json(res, failedAttempts > 15 ? 429 : 403, { error: 'Enter the controller key.' });
  }
  if (controlBusy) return json(res, 409, { error: 'A control request is already running.' });
  controlBusy = true;
  try {
    const body = await jsonBody(req);
    if (body.command === 'unlock') return json(res, 200, { controller: true });
    if (body.command === 'pair-code') {
      if (runner.inFlight || runner.running) return json(res, 409, { error: 'Pause the match before pairing a different PC.' });
      return json(res, 200, pc.issueCode());
    }
    if (body.command === 'pause') {
      runner.pause();
    } else if (body.command === 'start') {
      if (!['poker', 'tells'].includes(body.mode) || !Number.isSafeInteger(body.pairs) ||
          body.pairs < 1 || body.pairs > 50 || !Array.isArray(body.players) || body.players.length !== 2 ||
          new Set(body.players).size !== 2 || typeof body.run !== 'boolean') {
        return json(res, 400, { error: 'Choose two different players, a mode, and 1–50 pairs.' });
      }
      if (runner.inFlight || runner.running) {
        return json(res, 409, { error: 'Pause and wait for the current decision to finish.' });
      }
      if (!pc.online) return json(res, 409, { error: 'Connect your player PC to start the match.' });
      const models = getModels();
      const players = body.players.map((id) => models.find((model) => model.id === id));
      if (players.some((player) => !player)) return json(res, 400, { error: 'One or both players are unavailable.' });
      runner.start({ players, mode: body.mode, pairs: body.pairs });
      await runner.save();
      if (body.run) makeBackgroundMove(true);
    } else if (body.command === 'run' || body.command === 'step') {
      if (runner.inFlight) return json(res, 409, { error: 'Wait for the current decision to finish.' });
      if (!runner.state || runner.archiveOnly || runner.status === 'complete') {
        return json(res, 409, { error: 'Start a new match first.' });
      }
      if (!pc.accepts(runner.summary.players)) {
        return json(res, 409, { error: 'Reconnect with the same installed model versions to continue this match.' });
      }
      makeBackgroundMove(body.command === 'run');
    } else return json(res, 400, { error: 'Unknown table control.' });
    return json(res, 202, runner.snapshot(0));
  } catch {
    return json(res, 400, { error: 'This request could not be processed.' });
  } finally {
    controlBusy = false;
  }
}

async function pcRequest(req, res, path) {
  const unauthorized = () => json(res, 401, { error: 'Pair the player PC with a new code.' });
  if (!controlDigest) return unauthorized();
  try {
    if (req.method === 'POST' && path === '/api/runner/pair') {
      const { code, catalog } = await jsonBody(req);
      const validCatalog = Array.isArray(catalog) && catalog.length > 0 && catalog.length <= 12 &&
        catalog.every((model) => model && isLocalModelName(model.id) && typeof model.digest === 'string' &&
          /^[a-f0-9]{64}$/.test(model.digest));
      if (!validCatalog) return json(res, 400, { error: 'An installed local model is required.' });
      if (controlBusy || runner.inFlight || runner.running) return json(res, 409, { error: 'Pause the match before pairing.' });
      const session = pc.pair(code, catalog);
      return session ? json(res, 201, session) : unauthorized();
    }
    const token = req.headers['x-poker-runner'];
    if (req.method === 'GET' && path === '/api/runner/heartbeat') {
      return pc.authenticate(token) ? json(res, 200, { online: true }) : unauthorized();
    }
    if (req.method === 'GET' && path === '/api/runner/turn') {
      const turn = pc.turn(token);
      return turn ? json(res, 200, turn) : unauthorized();
    }
    if (req.method === 'POST' && path === '/api/runner/answer') {
      if (!pc.authenticate(token)) return unauthorized();
      const { id, content, fault } = await jsonBody(req);
      if (!/^[a-f0-9]{24}$/.test(typeof id === 'string' ? id : '') ||
          (fault === undefined ? typeof content !== 'string' || content.length > MAX_MODEL_OUTPUT :
            content !== undefined || !['timeout', 'provider-error'].includes(fault))) {
        return json(res, 400, { error: 'Invalid decision response.' });
      }
      const result = pc.answer(token, { id, content, fault });
      if (result === 'unauthorized') return unauthorized();
      return result === 'accepted' ? json(res, 200, { accepted: true }) :
        json(res, 409, { error: 'This turn is no longer waiting for a decision.' });
    }
    return json(res, 404, { error: 'Page not found.' });
  } catch {
    return json(res, 400, { error: 'This request could not be processed.' });
  }
}

async function history(res) {
  const entries = await readdir(dataDir);
  const files = entries.filter((name) => /^[a-f0-9]{20}\.json$/.test(name));
  const dated = await Promise.all(files.map(async (file) => ({
    file, date: (await stat(resolve(dataDir, file))).mtimeMs,
  })));
  dated.sort((a, b) => b.date - a.date);
  const archive = [];
  for (const { file } of dated.slice(0, 24)) {
    const { summary } = await readArchive(resolve(dataDir, file));
    archive.push(summary);
  }
  return json(res, 200, { archive });
}

async function request(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/api/control') return control(req, res);
  if (url.pathname.startsWith('/api/runner/')) return pcRequest(req, res, url.pathname);
  if (req.method !== 'GET') return json(res, 405, { error: 'Method unavailable.' });
  if (url.pathname === '/health') return json(res, 200, { status: 'ok' });
  if (url.pathname === '/api/models') {
    return json(res, 200, {
      models: getModels(), configured: modelNames, controllable: Boolean(controlDigest), pcOnline: pc.online,
    });
  }
  if (url.pathname === '/api/state') {
    const offset = Number(url.searchParams.get('after'));
    const validOffset = Number.isSafeInteger(offset) && offset > 0 && offset <= runner.events.length;
    const sameRun = url.searchParams.get('match') === runner.summary?.id;
    return json(res, 200, runner.snapshot(sameRun && validOffset ? offset : 0));
  }
  if (url.pathname === '/api/history') return history(res);
  if (url.pathname === '/api/export') {
    const id = url.searchParams.get('match');
    if (id && !/^[a-f0-9]{20}$/.test(id)) return json(res, 400, { error: 'Invalid match.' });
    let record;
    if (id && id !== runner.summary?.id) {
      try {
        record = await readArchive(resolve(dataDir, id + '.json'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    } else if (runner.summary) record = runner.export();
    if (!record) return json(res, 404, { error: 'Match not found.' });
    return json(res, 200, record, {
      'Content-Disposition': 'attachment; filename="model-poker-' + record.summary.id + '.json"',
    });
  }
  if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Page not found.' });
  if (url.pathname === '/downloads/model-poker-runner.mjs') {
    const contents = await readFile(resolve(root, 'downloads/model-poker-runner.mjs'));
    res.writeHead(200, { ...secureHeaders, 'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache', 'Content-Disposition': 'attachment; filename="model-poker-runner.mjs"' });
    res.end(contents);
    return;
  }

  const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const path = resolve(root, relative);
  const extension = extname(relative);
  if (!path.startsWith(resolve(root) + sep) || !/^[\w./-]+$/.test(relative) || !Object.hasOwn(mime, extension)) {
    return json(res, 404, { error: 'Page not found.' });
  }
  try {
    const contents = await readFile(path);
    res.writeHead(200, { ...secureHeaders, 'Content-Type': mime[extension],
      'Cache-Control': relative.startsWith('assets/') && extension !== '.webp'
        ? 'public, max-age=31536000, immutable' : 'no-cache' });
    res.end(contents);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EISDIR') throw error;
    return json(res, 404, { error: basename(relative) === 'index.html' ? 'Run npm run build first.' : 'Page not found.' });
  }
}

const server = createServer({ requestTimeout: 12_000, headersTimeout: 8_000, maxHeaderSize: 8192 }, (req, res) => {
  request(req, res).catch((error) => {
    console.error('Request failed:', error.code || error.name);
    if (!res.headersSent && !res.destroyed) json(res, 500, { error: 'The table is temporarily unavailable.' });
    else res.end();
  });
});
const listening = once(server, 'listening');
server.listen(port, host);
await listening;
console.log('Model Poker listening on http://' + host + ':' + server.address().port);
