import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { BIG_BLIND, Dealer, rankSeven, shuffledDeck } from '../server/dealer.mjs';

const move = (dealer, name, raiseTo) => dealer.act({ move: name, raiseTo, gesture: 'neutral' });

test('heads-up button acts first preflop and last postflop, with the big blind retaining the option to raise', () => {
  const dealer = new Dealer({ seed: 'button', button: 1 });
  assert.equal(dealer.actor, 1);
  assert.deepEqual(dealer.legalMoves(), { moves: ['fold', 'call', 'raise'], toCall: 1, raise: { minTo: 4, maxTo: 200 } });
  move(dealer, 'call');
  assert.equal(dealer.actor, 0);
  assert.ok(dealer.legalMoves().moves.includes('raise'));
  move(dealer, 'check');
  assert.equal(dealer.actor, 0);
  assert.equal(dealer.publicView().street, 'Flop');
  assert.equal(dealer.board.length, 3);
  move(dealer, 'check');
  move(dealer, 'check');
  assert.equal(dealer.actor, 0);
  assert.equal(dealer.publicView().street, 'Turn');
});

test('opponent cards, deck, and burn cards are excluded from all live views', () => {
  const dealer = new Dealer({ seed: 'private', button: 0 });
  assert.deepEqual(dealer.playerView(0, true).yourCards, dealer.holes[0]);
  assert.equal(dealer.publicView().revealed, null);
  const prompt = JSON.stringify(dealer.playerView(0, true));
  for (const card of [...dealer.holes[1], ...dealer.deck.slice(4)]) {
    assert.equal(prompt.includes('"' + card + '"'), false, card);
  }
  assert.throws(() => dealer.playerView(1, false));
});

test('raise sizing, chip conservation, and fold visibility', () => {
  const dealer = new Dealer({ seed: 'raise', button: 0 });
  assert.throws(() => move(dealer, 'raise', 3));
  move(dealer, 'raise', 11);
  assert.equal(dealer.legalMoves().raise.minTo, 20);
  assert.throws(() => move(dealer, 'raise', 19));
  move(dealer, 'fold');
  assert.deepEqual(dealer.result.net, [BIG_BLIND, -BIG_BLIND]);
  assert.equal(dealer.stacks[0] + dealer.stacks[1], 400);
  assert.equal(dealer.publicView().revealed, null);
  assert.equal(dealer.actor, null);
  assert.throws(() => move(dealer, 'check'));
});

test('a called all-in deals all streets and splits a board-only royal flush', () => {
  const fixed = ['2c', '3c', '4d', '5d', '6c', 'Th', 'Jh', 'Qh', '7c', 'Kh', '8c', 'Ah'];
  const deck = [...fixed, ...shuffledDeck('fixture').filter((card) => !fixed.includes(card))];
  const dealer = new Dealer({ button: 0, deck });
  move(dealer, 'raise', 200);
  assert.deepEqual(dealer.legalMoves().moves, ['fold', 'call']);
  move(dealer, 'call');
  assert.deepEqual(dealer.board, ['Th', 'Jh', 'Qh', 'Kh', 'Ah']);
  assert.deepEqual(dealer.result.winners, [0, 1]);
  assert.deepEqual(dealer.result.net, [0, 0]);
  assert.equal(dealer.result.pot, 400);
  assert.deepEqual(dealer.publicView().revealed, dealer.holes);
});

test('seven card evaluator handles a wheel, kicker comparisons and two available triples', () => {
  assert.deepEqual(rankSeven(['Ac', '2d', '3h', '4s', '5c', 'Kh', 'Qh']), [4, 5]);
  assert.deepEqual(rankSeven(['Ac', 'As', 'Ad', 'Kc', 'Ks', 'Kh', '2c']), [6, 14, 13]);
  assert.deepEqual(rankSeven(['Ac', 'As', 'Kd', '7c', '4h', '5h', '2c']), [1, 14, 13, 7, 5]);
});

test('repeatable shuffled deals produce no duplicate cards and preserve chips across legal actions', () => {
  for (let hand = 0; hand < 200; hand++) {
    const seed = String(hand);
    const deck = shuffledDeck(seed);
    assert.equal(new Set(deck).size, 52);
    assert.deepEqual(deck, shuffledDeck(seed));
    const dealer = new Dealer({ seed, button: hand % 2 });
    for (let turn = 0; !dealer.result && turn < 100; turn++) {
      const { moves, raise } = dealer.legalMoves();
      const action = moves[(hand * 13 + turn * 2) % moves.length];
      move(dealer, action, ['bet', 'raise'].includes(action) ? raise.minTo : undefined);
      assert.ok(dealer.stacks.every((stack) => stack >= 0));
      assert.equal(dealer.stacks[0] + dealer.stacks[1] + (dealer.result ? 0 : dealer.pot), 400);
    }
    assert.ok(dealer.result);
  }
});
