import { performance } from 'node:perf_hooks';
import { rankSeven } from './dealer.mjs';

export const PROMPT_VERSION = 'model-poker-v2';
export const TEMPERATURE = 0.2;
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

export function expectedModels(value) {
  const names = [...new Set((value ?? 'qwen2.5:1.5b,llama3.2:1b').split(',').map((id) => id.trim()).filter(Boolean))];
  if (names.length > 12 || names.some((name) => !/^[\w./:-]{1,100}$/.test(name) || name === BASELINE.id)) {
    throw new Error('Invalid MODEL_TAGS configuration.');
  }
  return names;
}

export async function installedModels(baseUrl, names) {
  try {
    const result = await fetch(new URL('api/tags', baseUrl), { signal: AbortSignal.timeout(3000) });
    if (!result.ok) return [];
    const entries = (await result.json()).models;
    return names.flatMap((name) => {
      const entry = entries.find((item) => item.name === name);
      return entry ? [{ id: name, label: name, kind: 'ollama', digest: entry.digest }] : [];
    });
  } catch {
    return [];
  }
}

export function createPlayerClient({ baseUrl, deadlineMs }) {
  return async function decide(model, view, seed) {
    const start = performance.now();
    let fault = null;
    if (model.kind === 'baseline') return { ...baseline(view), fault, ms: 0 };
    const choices = legalChoices(view);
    const { legal, ...table } = view;
    try {
      const result = await fetch(new URL('api/chat', baseUrl), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(deadlineMs),
        body: JSON.stringify({
          model: model.id,
          messages: [
            { role: 'system', content: instructions },
            { role: 'user', content: JSON.stringify({ ...table, toCall: legal.toCall, actions: [...choices.keys()] }) },
          ],
          format: schemaFor(choices),
          stream: false,
          keep_alive: '15m',
          options: { temperature: TEMPERATURE, seed, num_ctx: 4096, num_predict: 64, num_thread: 2 },
        }),
      });
      if (!result.ok) throw new Error('provider-error');
      const content = (await result.json()).message?.content ?? '';
      return { ...parseAction(content, choices), fault, ms: Math.round(performance.now() - start) };
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') fault = 'timeout';
      else if (error instanceof SyntaxError || error.message.startsWith('invalid-')) fault = 'invalid-output';
      else fault = 'provider-error';
      return {
        move: view.legal.moves.includes('check') ? 'check' : 'fold',
        raiseTo: 0, gesture: 'neutral', fault, ms: Math.round(performance.now() - start),
      };
    }
  };
}
