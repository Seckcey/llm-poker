import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Dealer } from '../server/dealer.mjs';
import { legalChoices, parseAction } from '../server/players.mjs';
import { MatchRunner } from '../server/runner.mjs';

test('model JSON controls a whitelisted gesture and cannot bet outside the legal range', () => {
  const view = new Dealer({ seed: 'response', button: 0 }).playerView(0, false);
  const choices = legalChoices(view);
  assert.deepEqual(parseAction('{"choice":"raise:4","gesture":"tap"}', choices),
    { move: 'raise', raiseTo: 4, gesture: 'tap' });
  assert.ok(choices.has('raise:200'));
  assert.throws(() => parseAction('{"choice":"raise:400","gesture":"tap"}', choices), /invalid-response/);
  assert.throws(() => parseAction('{"choice":"call","gesture":"constructor"}', choices), /invalid-response/);
  assert.throws(() => parseAction('{"choice":"check","gesture":"tap"}', choices), /invalid-response/);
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
