import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Dealer } from '../server/dealer.mjs';
import { parseAction } from '../server/players.mjs';
import { MatchRunner } from '../server/runner.mjs';

test('model JSON controls a whitelisted gesture and cannot bet outside the legal range', () => {
  const view = new Dealer({ seed: 'response', button: 0 }).playerView(0, false);
  assert.deepEqual(parseAction('{"move":"raise","raiseTo":12,"gesture":"tap"}', view),
    { move: 'raise', raiseTo: 12, gesture: 'tap' });
  assert.throws(() => parseAction('{"move":"raise","raiseTo":400,"gesture":"tap"}', view), /invalid-bet/);
  assert.throws(() => parseAction('{"move":"call","raiseTo":0,"gesture":"constructor"}', view), /invalid-response/);
  assert.throws(() => parseAction('{"move":"check","raiseTo":0,"gesture":"tap"}', view), /invalid-response/);
});

test('gestures take a separate spectator frame and are omitted from rival input in Poker mode', () => {
  const dealer = new Dealer({ seed: 'tells', button: 0 });
  dealer.act({ move: 'call', gesture: 'lean' });
  assert.equal(dealer.playerView(1, true).history[0].gesture, 'lean');
  assert.equal(Object.hasOwn(dealer.playerView(1, false).history[0], 'gesture'), false);
});

test('agents finish both sides of the same deal and scores wait for a completed pair', async () => {
  const seen = [];
  const runner = new MatchRunner({
    decide: async ({ id }, view) => {
      seen.push([id, view.yourPosition, ...view.yourCards]);
      return { move: 'fold', raiseTo: 0, gesture: 'tap', ms: 5 };
    },
    delayMs: 0, animateMs: 0,
  });
  runner.start({ players: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }], mode: 'tells', pairs: 1 });
  await runner.play(false);
  assert.equal(runner.summary.finished, 1);
  assert.equal(runner.summary.benchmark.rows[0].bbPer100, null);
  assert.equal(runner.events.find((event) => event.kind === 'gesture').action.gesture, 'tap');
  await runner.play(false);
  assert.deepEqual(seen[0].slice(1), seen[1].slice(1));
  assert.notEqual(seen[0][0], seen[1][0]);
  assert.equal(runner.summary.status, 'complete');
  assert.equal(runner.summary.benchmark.pairs, 1);
  assert.deepEqual(runner.summary.benchmark.rows.map((row) => row.bbPer100), [0, 0]);
  assert.deepEqual(runner.export().hands.map((hand) => hand.assignment), [[0, 1], [1, 0]]);
});
