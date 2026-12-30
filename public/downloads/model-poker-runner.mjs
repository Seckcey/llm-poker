import { createInterface } from 'node:readline/promises';
import { realpathSync } from 'node:fs';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ollama = 'http://127.0.0.1:11434';
const gestures = ['neutral', 'glance', 'tap', 'count', 'lean'];
const modelId = /^[a-zA-Z0-9][\w.:-]{0,127}$/;
const providerTokenLimit = 4096;
const maxModels = 12;
const bearer = (key) => ({ Authorization: 'Bearer ' + key });
const providerKey = /^[\x21-\x7e]{8,512}$/;

function readText(parts, type) {
  return parts.filter((part) => part.type === type && typeof part.text === 'string').map((part) => part.text).join('');
}

const providers = {
  openai: {
    label: 'OpenAI',
    base: 'https://api.openai.com',
    headers: bearer,
    env: ['OPENAI_API_KEY'],
    list: '/v1/models',
    models: ({ data }) => data.map(({ id }) => id).filter((id) =>
      /^(gpt-|o[1-9](?:-|$)|chatgpt-|ft:gpt-)/i.test(id) &&
      !/-(audio|realtime|image|search|transcribe|tts|deep-research)(?:-|$)/i.test(id)),
    path: () => '/v1/responses',
    body: (model, [system, user]) => ({
      model, instructions: system.content, input: user.content, max_output_tokens: providerTokenLimit, store: false,
    }),
    content: ({ output }) => readText((output ?? []).filter((item) => item.type === 'message' && item.role === 'assistant')
      .flatMap((item) => item.content ?? []), 'output_text'),
  },
  anthropic: {
    label: 'Anthropic (Claude)',
    base: 'https://api.anthropic.com',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    env: ['ANTHROPIC_API_KEY'],
    list: '/v1/models?limit=1000',
    models: ({ data }) => data.map(({ id }) => id),
    path: () => '/v1/messages',
    body: (model, [system, user]) => ({
      model, system: system.content, messages: [user], max_tokens: providerTokenLimit,
    }),
    content: ({ content }) => readText(content ?? [], 'text'),
  },
  xai: {
    label: 'xAI (Grok)',
    base: 'https://api.grok.com',
    headers: bearer,
    env: ['XAI_API_KEY'],
    list: '/v1/language-models',
    models: ({ models }) => models.filter(({ input_modalities, output_modalities }) =>
      (!input_modalities || input_modalities.includes('text')) &&
      (!output_modalities || output_modalities.includes('text'))).map(({ id }) => id),
    path: () => '/v1/chat/completions',
    body: (model, messages) => ({
      model, messages, max_completion_tokens: 128, response_format: { type: 'json_object' },
    }),
    content: ({ choices }) => choices?.[0]?.message?.content ?? '',
  },
  google: {
    label: 'Google (Gemini)',
    base: 'https://generativelanguage.googleapis.com',
    headers: (key) => ({ 'x-goog-api-key': key }),
    env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    list: '/v1beta/models?pageSize=1000',
    models: ({ models = [] }) => models.filter(({ name, supportedGenerationMethods }) =>
      name.startsWith('models/gemini-') && supportedGenerationMethods?.includes('generateContent') &&
      !/-(tts|live|native-audio|image)(?:-|$)/i.test(name)).map(({ name }) => name.slice('models/'.length)),
    path: (model) => '/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
    body: (_model, [system, user]) => ({
      systemInstruction: { parts: [{ text: system.content }] },
      contents: [{ role: 'user', parts: [{ text: user.content }] }],
      generationConfig: { maxOutputTokens: providerTokenLimit, responseMimeType: 'application/json' },
    }),
    content: ({ candidates }) => (candidates?.[0]?.content?.parts ?? [])
      .filter((part) => !part.thought && typeof part.text === 'string').map((part) => part.text).join(''),
  },
};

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

async function request(base, path, { body, headers, timeout = 5000 } = {}, fetchResponse = fetch) {
  const response = await fetchResponse(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new HttpError(response.status);
  return response.json();
}

export async function listProviderModels(kind, key, fetchResponse = fetch) {
  if (!Object.hasOwn(providers, kind)) throw new Error('Unknown provider.');
  const provider = providers[kind];
  const result = await request(provider.base, provider.list, {
    headers: provider.headers(key), timeout: 10_000,
  }, fetchResponse);
  return [...new Set(provider.models(result).filter((id) => modelId.test(id) && !appearsToBeKey(id)))];
}

async function installedModels() {
  const { models } = await request(ollama, '/api/tags');
  return models.filter(({ name, digest, size, remote_model, remote_host }) =>
    !remote_model && !remote_host && size > 0 && /^[\w./:-]{1,100}$/.test(name) &&
    !/^cloud\//i.test(name) && !/cloud$/i.test(name) && /^[a-f0-9]{64}$/.test(digest))
    .map(({ name, digest }) => ({ id: name, digest }));
}

function turnInstructions(job) {
  const [system, user] = job.request.messages;
  if (system?.role !== 'system' || typeof system.content !== 'string' || system.content.length > 2000 ||
      user?.role !== 'user' || typeof user.content !== 'string' || user.content.length > 60_000) {
    throw new Error('Invalid poker turn.');
  }
  const actions = JSON.parse(user.content).actions;
  if (!Array.isArray(actions) || !actions.length ||
      actions.length > 10 || !actions.every((action) =>
        typeof action === 'string' && /^(check|call|fold|(bet|raise):[1-9][0-9]{0,2})$/.test(action))) {
    throw new Error('Invalid poker turn.');
  }
  const messages = [{ role: 'system', content: system.content }, { role: 'user', content: user.content }];
  return { messages, actions };
}

function localDecisionRequest(model, seed, messages, actions) {
  return {
    model,
    messages,
    format: {
      type: 'object',
      properties: { choice: { type: 'string', enum: actions }, gesture: { type: 'string', enum: gestures } },
      required: ['choice', 'gesture'],
      additionalProperties: false,
    },
    stream: false,
    keep_alive: '15m',
    options: { temperature: 0.2, seed, num_ctx: 4096, num_predict: 64, num_thread: 2 },
  };
}

function pokerResponse(raw, actions) {
  if (typeof raw !== 'string' || raw.length > 2048) return '';
  try {
    const text = raw.trim();
    const fenced = /^\x60{3}(?:json)?\s*(.*?)\s*\x60{3}$/is.exec(text);
    const response = JSON.parse(fenced?.[1] ?? text);
    if (!response || Object.keys(response).length !== 2 ||
        !actions.includes(response.choice) || !gestures.includes(response.gesture)) return '';
    return JSON.stringify({ choice: response.choice, gesture: response.gesture });
  } catch {
    return '';
  }
}

function errorFor(error) {
  if (error.name === 'TimeoutError') return 'Request timed out.';
  if ([401, 403].includes(error.status)) return 'Check the API key and its project permissions (HTTP ' + error.status + ').';
  if ([402, 429].includes(error.status)) return 'Check API billing, credits, and usage limits (HTTP ' + error.status + ').';
  if (error.status === 404) return 'The provider could not find this model (HTTP 404).';
  if (error.status) return 'The provider rejected the request (HTTP ' + error.status + ').';
  return 'Could not get a response from the model service.';
}

function appearsToBeKey(value) {
  return /^(sk-|xai-|AIza)[a-zA-Z0-9_-]+$/.test(value);
}

export async function decide(job, key, fetchResponse = fetch, diagnose = console.error) {
  const { id, model, seed, timeoutMs } = job;
  try {
    const { messages, actions } = turnInstructions(job);
    const timeout = Math.max(1, Math.min(44_000, timeoutMs - 1000));
    let raw;
    if (model.kind === 'ollama') {
      const models = await installedModels();
      if (!models.some(({ id, digest }) => id === model.id && digest === model.digest)) {
        diagnose('The paired Ollama model is missing or its version changed.');
        return { id, fault: 'provider-error' };
      }
      const { message } = await request(ollama, '/api/chat', {
        body: localDecisionRequest(model.id, seed, messages, actions), timeout,
      });
      raw = message?.content;
    } else {
      if (!Object.hasOwn(providers, model.kind) || typeof model.model !== 'string' || !modelId.test(model.model) ||
          !key || !providerKey.test(key)) {
        throw new Error('Invalid provider selection.');
      }
      const provider = providers[model.kind];
      const result = await request(provider.base, provider.path(model.model), {
        headers: provider.headers(key), body: provider.body(model.model, messages), timeout,
      }, fetchResponse);
      raw = provider.content(result);
    }
    return { id, content: pokerResponse(raw, actions) };
  } catch (error) {
    diagnose(errorFor(error));
    return { id, fault: error.name === 'TimeoutError' ? 'timeout' : 'provider-error' };
  }
}

async function receiveCode(input) {
  if (process.env.POKER_PAIR_CODE) {
    const code = process.env.POKER_PAIR_CODE;
    delete process.env.POKER_PAIR_CODE;
    return code.trim();
  }
  return (await input.ask('Paste the one-time code from Model Poker and press Enter: ', true)).trim();
}

async function configure(allowedLocalModels) {
  const terminal = process.stdin.isTTY && process.stdout.isTTY;
  if (process.argv.includes('--ollama') || (!terminal && process.env.POKER_PAIR_CODE)) {
    let installed;
    try {
      installed = await installedModels();
    } catch {
      throw new Error('Start Ollama on this PC and run the connector again.');
    }
    const catalog = installed.filter(({ id }) => allowedLocalModels.includes(id));
    if (!catalog.length) throw new Error('Install one of the local models with ollama pull: ' + allowedLocalModels.join(', '));
    if (process.env.POKER_PAIR_CODE) return { catalog, keys: new Map(), code: await receiveCode() };
    return withConsole(async (input) => ({ catalog, keys: new Map(), code: await receiveCode(input) }));
  }
  return withConsole((input) => chooseProviders(input, allowedLocalModels));
}

async function withConsole(run) {
  const terminal = process.stdin.isTTY && process.stdout.isTTY;
  if (!terminal) throw new Error('Open this connector in an interactive PowerShell window.');
  let hideOutput = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (hideOutput) done();
      else process.stdout.write(chunk, encoding, done);
    },
  });
  Object.defineProperties(output, {
    columns: { get: () => process.stdout.columns },
    rows: { get: () => process.stdout.rows },
  });
  const reader = createInterface({ input: process.stdin, output, terminal, historySize: 0 });
  const cancelled = new AbortController();
  reader.on('SIGINT', () => cancelled.abort());
  reader.on('close', () => cancelled.abort());
  const input = {
    async ask(prompt, secret = false) {
      if (!secret) return reader.question(prompt, { signal: cancelled.signal });
      process.stdout.write(prompt);
      hideOutput = true;
      try {
        return await reader.question('', { signal: cancelled.signal });
      } finally {
        hideOutput = false;
        process.stdout.write('\n');
      }
    },
  };
  try {
    return await run(input);
  } finally {
    reader.close();
  }
}

async function chooseProviders(input, allowedLocalModels) {
  const catalog = [];
  const keys = new Map();
  const menu = Object.keys(providers);
  console.log('Model Poker · choose providers for this match.');
  while (catalog.length < maxModels) {
    console.log('\n1. OpenAI   2. Anthropic (Claude)   3. xAI (Grok)   4. Google (Gemini)   5. Ollama (local)');
    const selection = (await input.ask('Provider number · Enter to finish: ')).trim();
    if (!selection) {
      if (catalog.length) break;
      console.log('Choose at least one model before pairing. One model can play the baseline bot.');
      continue;
    }
    if (selection === '5') {
      try {
        const installed = (await installedModels()).filter(({ id }) => allowedLocalModels.includes(id));
        const additions = installed.filter((item) => !catalog.some(({ id }) => id === item.id))
          .slice(0, maxModels - catalog.length);
        catalog.push(...additions);
        if (additions.length) console.log('Added local models: ' + additions.map(({ id }) => id).join(', '));
        else if (installed.length) console.log('These local models are already selected.');
        else console.log('Install a table-approved Ollama model: ' + allowedLocalModels.join(', '));
      } catch {
        console.log('Ollama is unavailable on this PC. You can choose any API provider.');
      }
      continue;
    }
    const kind = menu[Number(selection) - 1];
    if (!kind || !/^[1-4]$/.test(selection)) {
      console.log('Choose a number from the list.');
      continue;
    }
    const provider = providers[kind];
    const key = keys.get(kind) ?? provider.env.map((name) => process.env[name]?.trim()).find(Boolean) ??
      (await input.ask('Paste your ' + provider.label + ' API key (hidden), or press Enter to skip: ', true)).trim();
    if (!key) continue;
    if (!providerKey.test(key)) {
      console.error('Enter the API key as a single line without spaces.');
      continue;
    }
    let models;
    try {
      models = await listProviderModels(kind, key);
    } catch (error) {
      console.error(provider.label + ' · ' + errorFor(error));
      continue;
    }
    if (!models.length) {
      console.log('No supported text models were returned for this key.');
      continue;
    }
    models.forEach((model, index) => console.log(String(index + 1).padStart(3) + '  ' + model));
    const choices = (await input.ask('Model numbers separated by commas · Enter to go back: ')).trim();
    if (!choices) continue;
    const selected = choices.split(',').map((choice) => {
      const number = choice.trim();
      return /^[1-9]\d*$/.test(number) ? models[Number(number) - 1] : undefined;
    });
    if (selected.some((model) => !model)) {
      console.log('Select a model number from the list.');
      continue;
    }
    const additions = [...new Set(selected)].filter((model) =>
      !catalog.some((item) => item.kind === kind && item.model === model));
    if (catalog.length + additions.length > maxModels) {
      console.log('Choose up to ' + (maxModels - catalog.length) + ' more models.');
      continue;
    }
    keys.set(kind, key);
    catalog.push(...additions.map((model) => ({ kind, model })));
    console.log('Selected ' + provider.label + ' models: ' + selected.join(', '));
  }
  console.log('In Model Poker, open Run match and generate a pairing code.');
  return { catalog, keys, code: await receiveCode(input) };
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log('Usage: node model-poker-runner.mjs [table-url] [--ollama]');
    return;
  }
  const site = tableOrigin(process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? 'https://llmpoker.8westit.com');
  const { configured } = await request(site, '/api/models');
  const { catalog, keys, code } = await configure(configured);
  if (!/^[a-f0-9]{24}$/.test(code)) throw new Error('Use a fresh pairing code from Model Poker.');
  const { token, models } = await request(site, '/api/runner/pair', { body: { code, catalog } });
  const allowed = new Map(models.filter(({ kind, model, id, digest }) => catalog.some((item) =>
    kind === 'ollama' ? item.id === id && item.digest === digest : item.kind === kind && item.model === model
  )).map((model) => [model.id, model]));
  const headers = { 'X-Poker-Runner': token };
  console.log('Connected to Model Poker. Choose players in the browser. Keep this window open.');
  let reply = null;
  let disconnected = false;
  while (true) {
    try {
      const { job } = await request(site, '/api/runner/turn', { headers });
      if (disconnected) console.log('Connection restored.');
      disconnected = false;
      if (job) {
        if (reply?.id !== job.id) {
          const model = allowed.get(job.model.id);
          if (!model || model.kind !== job.model.kind || model.model !== job.model.model || model.digest !== job.model.digest) {
            throw new Error('The table requested a model outside this pairing.');
          }
          const heartbeat = setInterval(() => {
            request(site, '/api/runner/heartbeat', { headers }).catch(() => {});
          }, 5000);
          try {
            reply = await decide({ ...job, model }, keys.get(model.kind),
              fetch, (message) => console.error(model.label + ' · ' + message));
          } finally {
            clearInterval(heartbeat);
          }
        }
        try {
          await request(site, '/api/runner/answer', { headers, body: reply });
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

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().catch((error) => {
    const message = error.name === 'AbortError' ? 'Setup cancelled.' :
      error.status === 401 ? 'The pairing code expired or was already used. Create a new code.' :
      error.status === 409 ? 'Pause the table before pairing this PC.' : error.message;
    console.error('Model Poker connector: ' + message);
    process.exitCode = 1;
  });
}
