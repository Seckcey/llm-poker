import { rankSeven } from './dealer.mjs';

export const PROMPT_VERSION = 'model-poker-v2';
export const TEMPERATURE = 0.2;
export const MAX_MODEL_OUTPUT = 2048;
export const GESTURES = Object.freeze({
  neutral: 'Holding still',
  glance: 'Checking cards',
  tap: 'Tapping the felt',
  count: 'Counting chips',
  lean: 'Leaning back',
});

const instructions = [
  'Play heads-up no-limit Texas Hold’em to maximize your chips.',
  'T means ten. Suits are c, d, h, s.',
  'Pick exactly one choice from actions. A number after bet or raise is the total wager this street.',
  'Choose a gesture independently: neutral, glance at cards, tap the felt, count chips, or lean back.',
  'Output only JSON with choice and gesture. Example: {"choice":"call","gesture":"lean"}.',
].join(' ');

export function legalChoices(view) {
  const choices = new Map();
  for (const move of view.legal.moves) {
    if (move === 'bet' || move === 'raise') {
      const { minTo, maxTo } = view.legal.raise;
      const high = Math.max(view.yourStreetBet, view.opponentStreetBet);
      const sizes = [minTo, ...[0.5, 1, 2].map((fraction) =>
        Math.max(minTo, Math.min(maxTo, high + Math.ceil((view.pot + view.legal.toCall) * fraction))),
      ), maxTo];
      for (const raiseTo of new Set(sizes)) choices.set(move + ':' + raiseTo, { move, raiseTo });
    } else choices.set(move, { move, raiseTo: 0 });
  }
  return choices;
}

function schemaFor(choices) {
  return {
    type: 'object',
    properties: {
      choice: { type: 'string', enum: [...choices.keys()] },
      gesture: { type: 'string', enum: Object.keys(GESTURES) },
    },
    required: ['choice', 'gesture'],
    additionalProperties: false,
  };
}

export function parseAction(raw, choices) {
  const action = JSON.parse(raw);
  if (!action || typeof action !== 'object' || Array.isArray(action) ||
      Object.keys(action).length !== 2 || !choices.has(action.choice) ||
      typeof action.gesture !== 'string' || !Object.hasOwn(GESTURES, action.gesture)) {
    throw new Error('invalid-response');
  }
  return { ...choices.get(action.choice), gesture: action.gesture };
}

function baseline(view) {
  const { yourCards, board, legal, opponentStreetBet, pot, bigBlind } = view;
  const [a, b] = yourCards.map((card) => '23456789TJQKA'.indexOf(card[0]) + 2);
  const suited = yourCards[0][1] === yourCards[1][1];
  let strong = a === b || (Math.max(a, b) >= 12 && Math.min(a, b) >= 10);
  let playable = strong || Math.max(a, b) >= 11 || (suited && Math.abs(a - b) <= 3);
  if (board.length === 5) {
    const [category] = rankSeven([...yourCards, ...board]);
    strong = category >= 2;
    playable = category >= 1;
  } else if (board.length) {
    const hits = board.filter((card) => yourCards.some((hole) => hole[0] === card[0])).length;
    strong = hits >= 2 || (a === b && a >= 10);
    playable = strong || hits > 0 || a === b;
  }
  const wager = legal.moves.find((move) => move === 'bet' || move === 'raise');
  if (wager && strong && opponentStreetBet < pot) {
    const target = opponentStreetBet + Math.ceil(pot / 2);
    const bets = [...legalChoices(view).values()].filter(({ move }) => move === wager);
    const nearest = bets.reduce((best, bet) =>
      Math.abs(bet.raiseTo - target) < Math.abs(best.raiseTo - target) ? bet : best);
    return { ...nearest, gesture: 'count' };
  }
  if (legal.moves.includes('check')) return { move: 'check', raiseTo: 0, gesture: 'tap' };
  const reasonableCall = legal.toCall <= (playable ? Math.max(bigBlind, pot / 4) : bigBlind / 2);
  return reasonableCall
    ? { move: 'call', raiseTo: 0, gesture: 'glance' }
    : { move: 'fold', raiseTo: 0, gesture: 'lean' };
}

export const BASELINE = Object.freeze({ id: 'baseline', label: 'Baseline bot', kind: 'baseline', digest: null });

export function isLocalModelName(name) {
  return typeof name === 'string' && /^[\w./:-]{1,100}$/.test(name) &&
    name !== BASELINE.id && !/^cloud\//i.test(name) && !/cloud$/i.test(name);
}

export function expectedModels(value) {
  const names = [...new Set((value ?? 'qwen2.5:1.5b,llama3.2:1b').split(',').map((id) => id.trim()).filter(Boolean))];
  if (names.length > 12 || names.some((name) => !isLocalModelName(name))) {
    throw new Error('Invalid MODEL_TAGS configuration.');
  }
  return names;
}

export function playBaseline(view) {
  return { ...baseline(view), fault: null, ms: 0 };
}

export function fallback(view, fault, ms) {
  return {
    move: view.legal.moves.includes('check') ? 'check' : 'fold',
    raiseTo: 0, gesture: 'neutral', fault, ms,
  };
}

export function decisionBody(modelId, view, seed) {
  const choices = legalChoices(view);
  const { legal, ...table } = view;
  return {
    model: modelId,
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: JSON.stringify({ ...table, toCall: legal.toCall, actions: [...choices.keys()] }) },
    ],
    format: schemaFor(choices),
    stream: false,
    keep_alive: '15m',
    options: { temperature: TEMPERATURE, seed, num_ctx: 4096, num_predict: 64, num_thread: 2 },
  };
}
