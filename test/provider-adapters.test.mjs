import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { decide, listProviderModels } from '../public/downloads/model-poker-runner.mjs';
import { Dealer } from '../server/dealer.mjs';
import { decisionBody } from '../server/players.mjs';

const key = 'fixture-key';
const view = new Dealer({ seed: 'provider-fixture', button: 0 }).playerView(0, true);
const pokerReply = JSON.stringify({ choice: 'call', gesture: 'tap' });
const fixture = [
  {
    kind: 'openai', model: 'gpt-fixture', base: 'https://api.openai.com', header: 'Authorization',
    credential: 'Bearer ' + key, list: '/v1/models', path: '/v1/responses',
    listResult: { data: [{ id: 'gpt-fixture' }, { id: 'gpt-realtime-1' }, { id: 'text-embedding-3-small' }] },
    result: { output: [{ type: 'reasoning', summary: [{ text: 'ignored' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: pokerReply }] }] },
    privateTurn: (body) => body.input, limit: (body) => body.max_output_tokens,
  },
  {
    kind: 'anthropic', model: 'claude-fixture', base: 'https://api.anthropic.com', header: 'x-api-key',
    credential: key, list: '/v1/models?limit=1000', path: '/v1/messages',
    listResult: { data: [{ id: 'claude-fixture' }] },
    result: { content: [{ type: 'thinking', thinking: 'ignored' }, { type: 'text', text: pokerReply }] },
    privateTurn: (body) => body.messages[0].content, limit: (body) => body.max_tokens,
  },
  {
    kind: 'xai', model: 'grok-fixture', base: 'https://api.grok.com', header: 'Authorization',
    credential: 'Bearer ' + key, list: '/v1/language-models', path: '/v1/chat/completions',
    listResult: { models: [{ id: 'grok-fixture', input_modalities: ['text'], output_modalities: ['text'] },
      { id: 'image-only', input_modalities: ['text'], output_modalities: ['image'] }] },
    result: { choices: [{ message: { content: pokerReply } }] },
    privateTurn: (body) => body.messages[1].content, limit: (body) => body.max_completion_tokens,
  },
  {
    kind: 'google', model: 'gemini-fixture', base: 'https://generativelanguage.googleapis.com',
    header: 'x-goog-api-key', credential: key, list: '/v1beta/models?pageSize=1000',
    path: '/v1beta/models/gemini-fixture:generateContent',
    listResult: { models: [{ name: 'models/gemini-fixture', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-embedding', supportedGenerationMethods: ['embedContent'] }] },
    result: { candidates: [{ content: { parts: [{ thought: true, text: 'ignored' }, { text: pokerReply }] } }] },
    privateTurn: (body) => body.contents[0].parts[0].text, limit: (body) => body.generationConfig.maxOutputTokens,
  },
];

for (const item of fixture) {
  test(item.kind + ' lists text models and returns a bet and gesture without leaking the key', async () => {
    const requests = [];
    const fetchStub = async (url, options) => {
      requests.push({ url, options });
      return Response.json(options.method === 'GET' ? item.listResult : item.result);
    };
    const { kind, model } = item;
    const models = await listProviderModels(kind, key, fetchStub);
    assert.deepEqual(models, [model]);
    const job = {
      id: 'turn', model: { kind, model }, timeoutMs: 45_000,
      request: decisionBody(model, view, 42),
    };
    const reply = await decide(job, key, fetchStub, () => {});
    assert.deepEqual(reply, { id: 'turn', content: pokerReply });
    assert.deepEqual(requests.map(({ url }) => url), [item.base + item.list, item.base + item.path]);
    for (const { options } of requests) {
      assert.equal(options.headers[item.header], item.credential);
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers['X-Poker-Runner'], undefined);
    }
    const body = JSON.parse(requests[1].options.body);
    assert.equal(requests[1].options.body.includes(key), false);
    assert.equal(typeof body.tools, 'undefined');
    assert.ok(item.limit(body) > 0 && item.limit(body) <= 4096);
    const prompt = JSON.parse(item.privateTurn(body));
    assert.deepEqual(prompt.yourCards, view.yourCards);
    assert.equal('deck' in prompt || 'opponentCards' in prompt, false);
  });
}

test('the connector sends only a validated action and hides raw provider errors', async () => {
  const job = {
    id: 'turn', model: { kind: 'xai', model: 'grok-fixture' }, timeoutMs: 45_000,
    request: decisionBody('grok-fixture', view, 42),
  };
  const messages = [];
  const diagnose = (message) => messages.push(message);
  const fetchExtra = async () => Response.json({
    choices: [{ message: { content: JSON.stringify({ choice: 'call', gesture: 'tap', extra: key }) } }],
  });
  assert.deepEqual(await decide(job, key, fetchExtra, diagnose), { id: 'turn', content: '' });
  const fetchFailure = async () => new Response(key, { status: 401 });
  assert.deepEqual(await decide(job, key, fetchFailure, diagnose), { id: 'turn', fault: 'provider-error' });
  const fetchTimeout = async () => { throw new DOMException(key, 'TimeoutError'); };
  assert.deepEqual(await decide(job, key, fetchTimeout, diagnose), { id: 'turn', fault: 'timeout' });
  assert.equal(messages.length, 2);
  assert.equal(messages.some((message) => message.includes(key)), false);
});
