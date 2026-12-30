import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { BASELINE, decisionBody, fallback, isLocalModelName, legalChoices, parseAction, playBaseline } from './players.mjs';

const sha256 = (value) => createHash('sha256').update(value).digest();
const equalSecret = (value, digest, pattern) =>
  typeof value === 'string' && pattern.test(value) && timingSafeEqual(sha256(value), digest);
const providerLabels = Object.freeze({ openai: 'OpenAI', anthropic: 'Claude', xai: 'Grok', google: 'Gemini' });
const providerId = /^[a-zA-Z0-9][\w.:-]{0,127}$/;
const looksLikeApiKey = /^(sk-|xai-|AIza)[a-zA-Z0-9_-]+$/;

export function validRunnerCatalog(catalog) {
  return Array.isArray(catalog) && catalog.length > 0 && catalog.length <= 12 && catalog.every((entry) => {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 2) return false;
    if (typeof entry.kind === 'string' && Object.hasOwn(providerLabels, entry.kind)) {
      return typeof entry.model === 'string' && providerId.test(entry.model) && !looksLikeApiKey.test(entry.model);
    }
    return isLocalModelName(entry.id) && !looksLikeApiKey.test(entry.id) &&
      typeof entry.digest === 'string' && /^[a-f0-9]{64}$/.test(entry.digest);
  });
}

export class RunnerUnavailable extends Error {}

export class PcRunner {
  constructor({ modelNames, decisionTimeoutMs, now = Date.now }) {
    this.modelNames = modelNames;
    this.decisionTimeoutMs = decisionTimeoutMs;
    this.now = now;
  }

  issueCode() {
    const code = randomBytes(12).toString('hex');
    const expires = this.now() + 5 * 60_000;
    this.invite = { digest: sha256(code), expires };
    return { code, expires };
  }

  pair(code, catalog) {
    if (!this.invite || this.invite.expires <= this.now() ||
        !equalSecret(code, this.invite.digest, /^[a-f0-9]{24}$/) || !validRunnerCatalog(catalog)) return null;
    const models = this.modelNames.flatMap((id) => {
      const item = catalog.find((model) => model.id === id);
      return item ? [{ id, label: id, kind: 'ollama', digest: item.digest }] : [];
    });
    for (const { kind, model } of catalog) {
      if (!Object.hasOwn(providerLabels, kind)) continue;
      const id = kind + '@' + model;
      if (!models.some((item) => item.id === id)) {
        models.push({ id, model, label: providerLabels[kind] + ' · ' + model, kind, digest: null });
      }
    }
    if (!models.length) return null;
    const token = randomBytes(32).toString('hex');
    this.invite = null;
    this.session = { digest: sha256(token), models, seen: this.now(), expires: this.now() + 24 * 60 * 60_000 };
    this.lastAnswer = null;
    return { token, models };
  }

  get online() {
    return Boolean(this.session && this.session.expires > this.now() && this.now() - this.session.seen < 20_000);
  }

  get models() {
    return this.online ? this.session.models : [];
  }

  accepts(players) {
    return players.every((player) => player.kind === 'baseline' ||
      this.models.some((model) => model.id === player.id && model.kind === player.kind &&
        model.model === player.model && model.digest === player.digest));
  }

  authenticate(token) {
    if (!this.session || this.session.expires <= this.now() ||
        !equalSecret(token, this.session.digest, /^[a-f0-9]{64}$/)) return false;
    this.session.seen = this.now();
    return true;
  }

  turn(token) {
    if (!this.authenticate(token)) return null;
    if (!this.pending) return { job: null };
    const { view, ...job } = this.pending.job;
    return { job: { ...job, request: decisionBody(job.model.id, view, job.seed) } };
  }

  answer(token, { id, content, fault }) {
    if (!this.authenticate(token)) return 'unauthorized';
    if (id === this.lastAnswer) return 'accepted';
    const pending = this.pending;
    if (!pending || id !== pending.job.id) return 'stale';
    this.lastAnswer = id;
    const ms = Math.round(performance.now() - pending.started);
    let action;
    if (fault) {
      action = fallback(pending.job.view, fault, ms);
    } else {
      try {
        action = { ...parseAction(content, legalChoices(pending.job.view)), fault: null, ms };
      } catch {
        action = fallback(pending.job.view, 'invalid-output', ms);
      }
    }
    this.pending = null;
    clearTimeout(pending.timeout);
    pending.resolve(action);
    return 'accepted';
  }

  async decide(model, view, seed) {
    if (model.id === BASELINE.id) return playBaseline(view);
    if (!this.accepts([model])) throw new RunnerUnavailable();
    if (this.pending) throw new Error('A turn is already waiting for the PC.');
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const job = { id: randomBytes(12).toString('hex'), model, view, seed, timeoutMs: this.decisionTimeoutMs };
      const timeout = setTimeout(() => {
        this.pending = null;
        if (this.online) resolve(fallback(view, 'timeout', Math.round(performance.now() - started)));
        else reject(new RunnerUnavailable());
      }, this.decisionTimeoutMs + 4000);
      this.pending = { job, started, timeout, resolve };
    });
  }
}
