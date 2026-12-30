import { createHash } from 'node:crypto';

export const SMALL_BLIND = 1;
export const BIG_BLIND = 2;
export const STARTING_STACK = 200;
const RANKS = '23456789TJQKA';
const SUITS = 'cdhs';
const STREETS = ['Preflop', 'Flop', 'Turn', 'River'];
const other = (seat) => 1 - seat;

export function shuffledDeck(seed) {
  const deck = [...SUITS].flatMap((suit) => [...RANKS].map((rank) => rank + suit));
  const entropy = createHash('sha512').update(seed).digest();
  // Each draw gets its own hash so that a deal can be recreated from its seed.
  for (let i = deck.length - 1; i > 0; i--) {
    const sample = createHash('sha256').update(entropy).update(String(i)).digest().readUInt32BE(0);
    const j = Math.floor(sample * (i + 1) / 2 ** 32);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function rankFive(cards) {
  const values = cards.map((card) => RANKS.indexOf(card[0]) + 2).sort((a, b) => b - a);
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const groups = [...counts].sort(([av, ac], [bv, bc]) => bc - ac || bv - av);
  const ordered = groups.map(([value]) => value);
  const shape = groups.map(([, count]) => count).join('');
  const flush = cards.every((card) => card[1] === cards[0][1]);
  const wheel = values.join(',') === '14,5,4,3,2';
  const straight = counts.size === 5 && (values[0] - values[4] === 4 || wheel);
  if (flush && straight) return [8, wheel ? 5 : values[0]];
  if (shape === '41') return [7, ...ordered];
  if (shape === '32') return [6, ...ordered];
  if (flush) return [5, ...values];
  if (straight) return [4, wheel ? 5 : values[0]];
  if (shape === '311') return [3, ...ordered];
  if (shape === '221') return [2, ...ordered];
  if (shape === '2111') return [1, ...ordered];
  return [0, ...values];
}

export function compareRanks(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

export function rankSeven(cards) {
  if (cards.length !== 7 || new Set(cards).size !== 7) throw new Error('Expected seven unique cards.');
  let best = [];
  for (let a = 0; a < 7; a++) {
    for (let b = a + 1; b < 7; b++) {
      const rank = rankFive(cards.filter((_, i) => i !== a && i !== b));
      if (compareRanks(rank, best) > 0 || best.length === 0) best = rank;
    }
  }
  return best;
}

const HAND_NAMES = [
  'High card', 'One pair', 'Two pair', 'Three of a kind', 'Straight',
  'Flush', 'Full house', 'Four of a kind', 'Straight flush',
];

export class Dealer {
  constructor({ seed, button, deck = shuffledDeck(seed) }) {
    if (![0, 1].includes(button)) throw new Error('Invalid dealer button.');
    if (deck.length !== 52 || new Set(deck).size !== 52 ||
        deck.some((card) => typeof card !== 'string' || !/^[2-9TJQKA][cdhs]$/.test(card))) {
      throw new Error('Invalid deck.');
    }
    this.deck = [...deck];
    this.cursor = 0;
    this.button = button;
    this.actor = button;
    this.stage = 0;
    this.board = [];
    this.holes = [[], []];
    this.stacks = [STARTING_STACK, STARTING_STACK];
    this.committed = [0, 0];
    this.streetChips = [0, 0];
    this.pending = new Set([0, 1]);
    this.lastRaise = BIG_BLIND;
    this.history = [];
    this.result = null;

    for (let i = 0; i < 2; i++) {
      this.holes[other(button)].push(this.draw());
      this.holes[button].push(this.draw());
    }
    this.pay(button, SMALL_BLIND);
    this.pay(other(button), BIG_BLIND);
  }

  get pot() {
    return this.committed[0] + this.committed[1];
  }

  draw() {
    return this.deck[this.cursor++];
  }

  pay(seat, amount) {
    this.stacks[seat] -= amount;
    this.committed[seat] += amount;
    this.streetChips[seat] += amount;
  }

  legalMoves() {
    if (this.result) return null;
    const seat = this.actor;
    const opponent = other(seat);
    const high = Math.max(...this.streetChips);
    const toCall = high - this.streetChips[seat];
    const moves = toCall > 0 ? ['fold', 'call'] : ['check'];
    const maxTo = Math.min(
      this.streetChips[seat] + this.stacks[seat],
      this.streetChips[opponent] + this.stacks[opponent],
    );
    let raise = null;
    if (this.stacks[opponent] > 0 && maxTo > high) {
      const minTo = Math.min(maxTo, high === 0 ? BIG_BLIND : high + this.lastRaise);
      raise = { minTo, maxTo };
      moves.push(high === 0 ? 'bet' : 'raise');
    }
    return { moves, toCall: Math.min(this.stacks[seat], toCall), raise };
  }

  moveIsLegal({ move, raiseTo }) {
    const legal = this.legalMoves();
    if (!legal?.moves.includes(move)) return false;
    if (move === 'bet' || move === 'raise') {
      return Number.isSafeInteger(raiseTo) && raiseTo >= legal.raise.minTo && raiseTo <= legal.raise.maxTo;
    }
    return raiseTo === undefined || raiseTo === 0;
  }

  act({ move, raiseTo, gesture, fault = null }, afterAction = () => {}, afterStreet = () => {}) {
    if (!this.moveIsLegal({ move, raiseTo })) throw new Error('Illegal move.');
    const seat = this.actor;
    const opponent = other(seat);
    const { toCall } = this.legalMoves();
    const bet = move === 'bet' || move === 'raise';
    let paid = 0;
    this.pending.delete(seat);
    if (move === 'call') paid = toCall;
    if (bet) {
      paid = raiseTo - this.streetChips[seat];
      const increase = raiseTo - Math.max(...this.streetChips);
      this.lastRaise = Math.max(this.lastRaise, increase);
      this.pending = new Set([opponent]);
    }
    this.pay(seat, paid);
    const action = {
      seat, move, paid, raiseTo: bet ? raiseTo : null, gesture, fault,
      street: STREETS[this.stage], allIn: this.stacks[seat] === 0,
    };
    this.history.push(action);
    afterAction(action);

    if (move === 'fold') {
      this.settle([opponent], 'fold');
    } else if (this.pending.size === 0) {
      this.advance(afterStreet);
    } else {
      this.actor = opponent;
    }
    return action;
  }

  advance(afterStreet) {
    const allIn = this.stacks.includes(0);
    do {
      if (this.stage === 3) {
        const ranks = this.holes.map((hole) => rankSeven([...hole, ...this.board]));
        const compare = compareRanks(ranks[0], ranks[1]);
        this.settle(compare === 0 ? [0, 1] : [compare > 0 ? 0 : 1], 'showdown',
          ranks.map((rank) => HAND_NAMES[rank[0]]));
        return;
      }
      this.stage++;
      this.draw(); // Burn one card before each street.
      for (let i = 0; i < (this.stage === 1 ? 3 : 1); i++) this.board.push(this.draw());
      this.streetChips = [0, 0];
      this.lastRaise = BIG_BLIND;
      this.pending = new Set([0, 1]);
      this.actor = other(this.button);
      afterStreet(STREETS[this.stage]);
    } while (allIn);
  }

  settle(winners, method, ranks = []) {
    const pot = this.pot;
    const payout = Math.floor(pot / winners.length);
    for (const winner of winners) this.stacks[winner] += payout;
    if (pot % winners.length) this.stacks[other(this.button)]++;
    this.result = {
      method, winners, pot, ranks,
      net: this.stacks.map((stack) => stack - STARTING_STACK),
    };
    this.actor = null;
  }

  publicView() {
    return {
      board: [...this.board], stacks: [...this.stacks], streetChips: [...this.streetChips],
      button: this.button, actor: this.actor, street: STREETS[this.stage],
      pot: this.result?.pot ?? this.pot,
      revealed: this.result?.method === 'showdown' ? this.holes.map((cards) => [...cards]) : null,
      result: this.result,
    };
  }

  playerView(seat, tells) {
    if (seat !== this.actor) throw new Error('Not this seat’s turn.');
    const opponent = other(seat);
    return {
      street: STREETS[this.stage],
      yourCards: [...this.holes[seat]],
      board: [...this.board],
      yourPosition: seat === this.button ? 'button/small blind' : 'big blind',
      yourStack: this.stacks[seat], opponentStack: this.stacks[opponent],
      yourStreetBet: this.streetChips[seat], opponentStreetBet: this.streetChips[opponent],
      pot: this.pot,
      bigBlind: BIG_BLIND,
      legal: this.legalMoves(),
      history: this.history.map((entry) => ({
        player: entry.seat === seat ? 'you' : 'opponent',
        street: entry.street, move: entry.move, paid: entry.paid, raiseTo: entry.raiseTo,
        ...(tells ? { gesture: entry.gesture } : {}),
      })),
    };
  }
}
