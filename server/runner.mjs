import { randomBytes, createHash } from 'node:crypto';
import { Dealer, BIG_BLIND, SMALL_BLIND, STARTING_STACK } from './dealer.mjs';
import { GESTURES, PROMPT_VERSION, TEMPERATURE } from './players.mjs';
import { RunnerUnavailable } from './pc-runner.mjs';
import { summarize } from './stats.mjs';

const blankTotals = () => [0, 1].map(() => ({
  decisions: 0, invalid: 0, timeouts: 0, providerErrors: 0, milliseconds: 0,
}));

const pauseFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const names = { fold: 'folds', check: 'checks', call: 'calls', raise: 'raises to', bet: 'bets' };

export class MatchRunner {
  constructor({ decide, persist = async () => {}, delayMs = 1000, animateMs = 550, restored = null, deadlineMs = 45000 }) {
    this.decide = decide;
    this.persist = persist;
    this.delayMs = delayMs;
    this.animateMs = animateMs;
    this.deadlineMs = deadlineMs;
    this.state = restored;
    this.status = restored ? (restored.summary.status === 'complete' ? 'complete' : 'interrupted') : 'idle';
    this.events = restored?.events ?? [];
    this.archiveOnly = Boolean(restored);
    this.inFlight = false;
    this.running = false;
    this.storageFault = false;
  }

  start({ players, mode, pairs }) {
    if (this.inFlight || this.running) throw new Error('Pause the current match first.');
    this.events = [];
    this.matches = [];
    this.totals = blankTotals();
    this.providerStreak = [0, 0];
    this.seed = randomBytes(20).toString('hex');
    const agents = players.filter(({ kind }) => kind !== 'baseline');
    const hasHostedModel = agents.some(({ kind, model }) => kind !== 'ollama' && Boolean(model));
    const hasLocalModel = agents.some(({ kind }) => kind === 'ollama');
    const inference = hasHostedModel ? (hasLocalModel ? 'mixed' : 'provider-api') : 'local-pc';
    this.state = {
      id: randomBytes(10).toString('hex'), players, mode, pairs, inference,
      startedAt: new Date().toISOString(), hand: 0,
    };
    this.archiveOnly = false;
    this.storageFault = false;
    this.status = 'paused';
    this.beginHand();
  }

  beginHand() {
    const hand = this.matches.length;
    const pair = Math.floor(hand / 2);
    const dealSeed = this.seed + '/' + pair;
    this.dealer = new Dealer({ seed: dealSeed, button: pair % 2 });
    this.assignment = hand % 2 === 0 ? [0, 1] : [1, 0];
    this.state.hand = hand + 1;
    this.emit('deal', 'Blinds posted. Cards dealt.');
  }

  emit(kind, text, action = undefined) {
    this.events.push({
      seq: this.events.length + 1,
      hand: this.state.hand,
      kind, text,
      assignment: [...this.assignment],
      table: this.dealer.publicView(),
      ...(action ? { action } : {}),
    });
  }

  get summary() {
    if (!this.state) return null;
    if (this.archiveOnly) return {
      ...this.state.summary, status: this.status, inflight: false, lastEvent: this.events.length,
    };
    return {
      ...this.state,
      status: this.status, inflight: this.inFlight, lastEvent: this.events.length,
      actor: this.dealer.actor,
      finished: this.matches.length,
      benchmark: summarize(this.matches, this.totals),
      storageFault: this.storageFault,
    };
  }

  snapshot(after) {
    const summary = this.summary;
    if (!summary) return { summary: null, events: [] };
    return { summary, events: this.events.slice(after) };
  }

  export() {
    if (this.archiveOnly) return this.state;
    return {
      summary: this.summary,
      settings: {
        smallBlind: SMALL_BLIND, bigBlind: BIG_BLIND, startingStack: STARTING_STACK,
        promptVersion: PROMPT_VERSION, decisionTimeoutMs: this.deadlineMs,
        temperature: this.state.inference === 'local-pc' ? TEMPERATURE : null,
        inference: this.state.inference,
        ...(this.state.inference !== 'local-pc' ? { apiSampling: 'provider defaults' } : {}),
        ...(this.state.inference === 'mixed' ? { ollamaTemperature: TEMPERATURE } : {}),
        latency: 'table-to-connector round trip including model response',
        ...(this.status === 'complete' ? { deckSeed: this.seed } : {}),
      },
      events: this.events,
      hands: this.matches,
    };
  }

  async save() {
    try {
      await this.persist(this.export());
    } catch {
      this.storageFault = true;
    }
  }

  pause() {
    this.running = false;
    if (this.status === 'running') this.status = 'paused';
  }

  async play(continuous) {
    if (!this.state || this.archiveOnly || this.status === 'complete') throw new Error('Start a new match first.');
    if (this.inFlight) throw new Error('A decision is already in progress.');
    this.inFlight = true;
    this.running = continuous;
    if (this.status === 'error') this.providerStreak = [0, 0];
    this.status = continuous ? 'running' : 'stepping';
    try {
      do {
        await this.takeTurn();
        if (!this.running) break;
        await pauseFor(this.delayMs);
      } while (this.running);
      if (this.status === 'complete' || this.status === 'error') await this.save();
    } catch (error) {
      if (!(error instanceof RunnerUnavailable)) throw error;
      this.pause();
      this.status = 'paused';
      this.emit('notice', 'The player PC disconnected. Reconnect it and run the match to continue.');
      await this.save();
    } finally {
      this.inFlight = false;
      this.running = false;
      if (this.status !== 'complete' && this.status !== 'error') this.status = 'paused';
    }
  }

  async takeTurn() {
    if (this.dealer.result) {
      this.beginHand();
      if (this.running) await pauseFor(Math.min(this.delayMs, 800));
    }
    const seat = this.dealer.actor;
    const id = this.assignment[seat];
    const view = this.dealer.playerView(seat, this.state.mode === 'tells');
    const seed = createHash('sha256').update(this.seed)
      .update('/' + Math.floor((this.state.hand - 1) / 2) + '/' + this.dealer.history.length)
      .digest().readUInt32BE(0) & 0x7fffffff;
    const action = await this.decide(this.state.players[id], view, seed);
    const stat = this.totals[id];
    stat.decisions++;
    stat.milliseconds += action.ms;
    if (action.fault === 'timeout') stat.timeouts++;
    if (action.fault === 'invalid-output') stat.invalid++;
    if (action.fault === 'provider-error') stat.providerErrors++;
    this.providerStreak[id] = ['provider-error', 'timeout'].includes(action.fault) ? this.providerStreak[id] + 1 : 0;
    const label = this.state.players[id].label;
    const fault = action.fault ? ' · ' + action.fault + ' fallback' : '';
    if (action.gesture !== 'neutral') {
      this.emit('gesture', label + ' · ' + GESTURES[action.gesture], { seat, gesture: action.gesture });
      await pauseFor(this.animateMs);
    }
    this.dealer.act(action, (move) => {
      const amount = move.raiseTo ?? (move.move === 'call' ? move.paid : null);
      this.emit('action', label + ' ' + names[move.move] +
        (amount === null ? '' : ' ' + amount) + (move.allIn ? ' · all-in' : '') + fault, move);
    }, (street) => this.emit('street', street + ' · ' + this.dealer.board.join(' ')));
    if (this.dealer.result) {
      const { winners, pot, method, net } = this.dealer.result;
      const winner = this.state.players[this.assignment[winners[0]]].label;
      this.emit('finish', winners.length === 2 ? 'Split pot · ' + pot : winner + ' wins ' + pot + ' · ' + method);
      this.matches.push({
        number: this.state.hand, pair: Math.ceil(this.state.hand / 2), assignment: [...this.assignment],
        button: this.dealer.button, netByPlayer: this.assignment.map((_, i) => net[this.assignment.indexOf(i)]),
        // After a paired deal is complete, the exporter can include both sets of private cards.
        ...(this.state.hand % 2 === 0 ? { holes: this.dealer.holes.map((hole) => [...hole]) } : {}),
      });
      if (this.matches.length >= this.state.pairs * 2) {
        this.status = 'complete';
        this.running = false;
      }
      if (this.status !== 'complete') await this.save();
    }
    if (this.providerStreak[id] >= 3 && this.status !== 'complete') {
      this.emit('notice', 'Match paused after repeated provider failures. Check model availability.');
      this.status = 'error';
      this.running = false;
    }
  }
}
