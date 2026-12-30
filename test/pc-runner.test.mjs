import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Dealer } from '../server/dealer.mjs';
import { PcRunner, RunnerUnavailable } from '../server/pc-runner.mjs';
import { MatchRunner } from '../server/runner.mjs';

const model = { id: 'test:1b', label: 'test:1b', kind: 'ollama', digest: 'a'.repeat(64) };
const view = new Dealer({ seed: 'local-pc', button: 0 }).playerView(0, false);
const reply = JSON.stringify({ choice: 'call', gesture: 'tap' });
function pair(broker) {
  return broker.pair(broker.issueCode().code, [{ id: model.id, digest: model.digest }]);
}

test('pairing is one-time, and private turn data requires the current runner token', async () => {
  const broker = new PcRunner({ modelNames: [model.id], decisionTimeoutMs: 1000 });
  const { code } = broker.issueCode();
  const catalog = [{ id: model.id, digest: model.digest },
    { id: 'unconfigured:cloud', digest: 'b'.repeat(64) }];
  const { token } = broker.pair(code, catalog);
  assert.equal(broker.pair(code, catalog), null);
  assert.deepEqual(broker.models, [model]);
  const decision = broker.decide(model, view, 42);
  assert.equal(broker.turn('wrong-token'), null);
  const turn = broker.turn(token).job;
  const received = JSON.parse(turn.request.messages[1].content);
  assert.deepEqual(received.yourCards, view.yourCards);
  assert.equal('deck' in received || 'opponentCards' in received, false);
  assert.deepEqual(turn.model, model);
  assert.equal(broker.answer('wrong-token', { id: turn.id, content: reply }), 'unauthorized');
  assert.equal(broker.answer(token, { id: 'stale', content: reply }), 'stale');
  assert.equal(broker.answer(token, { id: turn.id, content: reply }), 'accepted');
  assert.equal(broker.answer(token, { id: turn.id, content: reply }), 'accepted');
  const action = await decision;
  assert.equal(action.move, 'call');
  assert.equal(action.gesture, 'tap');
  assert.equal(action.fault, null);
});

test('a new PC invalidates the previous session without permitting a digest change mid-match', async () => {
  const broker = new PcRunner({ modelNames: [model.id], decisionTimeoutMs: 10 });
  const old = pair(broker);
  const installed = { id: model.id, digest: 'c'.repeat(64) };
  const current = broker.pair(broker.issueCode().code, [installed]);
  assert.equal(broker.turn(old.token), null);
  assert.equal(broker.turn(current.token).job, null);
  await assert.rejects(broker.decide(model, view, 42), RunnerUnavailable);
});

test('bad output is a scored fallback, while an offline runner pauses the match without scoring a turn', async () => {
  const broker = new PcRunner({ modelNames: [model.id], decisionTimeoutMs: 1000 });
  const { token } = pair(broker);
  const decision = broker.decide(model, view, 42);
  const { job } = broker.turn(token);
  assert.equal(broker.answer(token, { id: job.id, content: '{"choice":"raise:999","gesture":"tap"}' }), 'accepted');
  const action = await decision;
  assert.equal(action.fault, 'invalid-output');
  assert.equal(action.move, 'fold');

  const runner = new MatchRunner({ decide: async () => { throw new RunnerUnavailable(); }, delayMs: 0 });
  runner.start({ players: [model, { ...model, id: 'other' }], mode: 'tells', pairs: 1 });
  const firstActor = runner.summary.actor;
  await runner.play(true);
  assert.equal(runner.status, 'paused');
  assert.equal(runner.summary.actor, firstActor);
  assert.equal(runner.summary.benchmark.rows[0].decisions, 0);
  assert.equal(runner.events.at(-1).kind, 'notice');
  assert.equal(runner.summary.finished, 0);
});
