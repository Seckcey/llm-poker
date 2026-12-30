import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';

const ollama = 'http://127.0.0.1:11434';
const outputLimit = 2048;
const gestures = ['neutral', 'glance', 'tap', 'count', 'lean'];

class HttpError extends Error {
  constructor(status) {
    super('HTTP ' + status);
    this.status = status;
  }
}

function tableOrigin(value) {
  const url = new URL(value);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Use an HTTPS table address or a loopback HTTP address.');
  }
  return url.origin;
}

async function request(base, path, { body, token, timeout = 5000 } = {}) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { 'X-Poker-Runner': token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new HttpError(response.status);
  return response.json();
}

async function installedModels() {
  const { models } = await request(ollama, '/api/tags');
  return models.filter(({ name, digest, size, remote_model, remote_host }) =>
    !remote_model && !remote_host && size > 0 && /^[\w./:-]{1,100}$/.test(name) &&
    !/^cloud\//i.test(name) && !/cloud$/i.test(name) && /^[a-f0-9]{64}$/.test(digest))
    .map(({ name, digest }) => ({ id: name, digest }));
}

function localDecisionRequest(job) {
  const [system, user] = job.request.messages;
  const actions = JSON.parse(user.content).actions;
  if (system.role !== 'system' || user.role !== 'user' || !Array.isArray(actions) || !actions.length ||
      actions.length > 10 || !actions.every((action) =>
        typeof action === 'string' && /^(check|call|fold|(bet|raise):[1-9][0-9]{0,2})$/.test(action))) {
    throw new Error('Invalid poker turn.');
  }
  return {
    model: job.model.id,
    messages: [{ role: 'system', content: system.content }, { role: 'user', content: user.content }],
    format: {
      type: 'object',
      properties: { choice: { type: 'string', enum: actions }, gesture: { type: 'string', enum: gestures } },
      required: ['choice', 'gesture'],
      additionalProperties: false,
    },
    stream: false,
    keep_alive: '15m',
    options: { temperature: 0.2, seed: job.seed, num_ctx: 4096, num_predict: 64, num_thread: 2 },
  };
}

async function decideLocally(job) {
  const { id, model, timeoutMs } = job;
  try {
    const models = await installedModels();
    if (!models.some(({ id, digest }) => id === model.id && digest === model.digest)) {
      return { id, fault: 'provider-error' };
    }
    const safetyMarginMs = 1000;
    const { message } = await request(ollama, '/api/chat', {
      body: localDecisionRequest(job), timeout: Math.min(45_000, timeoutMs - safetyMarginMs),
    });
    const content = typeof message?.content === 'string' ? message.content.slice(0, outputLimit) : '';
    return { id, content };
  } catch (error) {
    return { id, fault: error.name === 'TimeoutError' ? 'timeout' : 'provider-error' };
  }
}

async function receiveCode() {
  if (process.env.POKER_PAIR_CODE) {
    const code = process.env.POKER_PAIR_CODE;
    delete process.env.POKER_PAIR_CODE;
    return code.trim();
  }
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await input.question('Paste the one-time code from Model Poker and press Enter: ')).trim();
  } finally {
    input.close();
  }
}

async function main() {
  const site = tableOrigin(process.argv[2] ?? 'https://llmpoker.8westit.com');
  const { configured } = await request(site, '/api/models');
  let installed;
  try {
    installed = await installedModels();
  } catch {
    throw new Error('Start Ollama on this PC and run the connector again.');
  }
  const catalog = installed.filter(({ id }) => configured.includes(id));
  if (!catalog.length) {
    throw new Error('Install the configured local models with ollama pull: ' + configured.join(', '));
  }
  const code = await receiveCode();
  if (!/^[a-f0-9]{24}$/.test(code)) throw new Error('Use a fresh pairing code from Model Poker.');
  const { token, models } = await request(site, '/api/runner/pair', { body: { code, catalog } });
  const fingerprints = new Map(models.map(({ id, digest }) => [id, digest]));
  console.log('Connected to Model Poker. Local models: ' + [...fingerprints.keys()].join(', '));
  let reply = null;
  let disconnected = false;
  while (true) {
    try {
      const { job } = await request(site, '/api/runner/turn', { token });
      if (disconnected) console.log('Connection restored.');
      disconnected = false;
      if (job) {
        if (reply?.id !== job.id) {
          if (fingerprints.get(job.model.id) !== job.model.digest) {
            throw new Error('The table requested a model outside this pairing.');
          }
          const heartbeat = setInterval(() => {
            request(site, '/api/runner/heartbeat', { token }).catch(() => {});
          }, 5000);
          try {
            reply = await decideLocally(job);
          } finally {
            clearInterval(heartbeat);
          }
        }
        try {
          await request(site, '/api/runner/answer', { token, body: reply });
          const outcome = reply.fault ?? 'decision sent';
          console.log(job.model.id + ' · ' + outcome);
        } catch (error) {
          if (error.status !== 409) throw error;
        }
      }
      await delay(850);
    } catch (error) {
      if (error.status === 401) throw new Error('This pairing expired or a different PC connected. Pair again from Model Poker.');
      if (error.message === 'The table requested a model outside this pairing.') throw error;
      if (!disconnected) console.log('Connection interrupted. Retrying…');
      disconnected = true;
      await delay(4000);
    }
  }
}

main().catch((error) => {
  const message = error.status === 401 ? 'The pairing code expired or was already used. Create a new code.' :
    error.status === 409 ? 'Pause the table before pairing this PC.' : error.message;
  console.error('Model Poker connector: ' + message);
  process.exitCode = 1;
});
