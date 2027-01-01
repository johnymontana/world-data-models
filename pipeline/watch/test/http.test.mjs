import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '../lib/http.mjs';

function setup(answers, options = {}) {
  let clock = 0;
  const waits = [];
  const calls = [];
  const client = createClient({
    fetch: async (url, init) => {
      calls.push({ url, init });
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return new Response(answer.body ?? '{}', { status: answer.status ?? 200, headers: answer.headers });
    },
    sleep: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
    now: () => clock,
    ...options
  });
  return { client, waits, calls };
}

test('retries a rate limit and waits as long as it is told', async () => {
  const { client, waits, calls } = setup([{ status: 429, headers: { 'retry-after': '7' } }, { body: '{"a":1}' }]);
  assert.deepEqual(await client.json('https://example.org/x'), { a: 1 });
  assert.equal(calls.length, 2);
  assert.ok(waits.includes(7000));
});

test('gives up at once when the pause asked for is too long', async () => {
  const { client, calls } = setup([{ status: 429, headers: { 'retry-after': '86400' } }]);
  await assert.rejects(client.json('https://example.org/x'), /answered 429/);
  assert.equal(calls.length, 1);
});

test('retries network errors, but not a refusal', async () => {
  const network = setup([new TypeError('fetch failed'), { body: '[]' }]);
  assert.deepEqual(await network.client.json('https://example.org/x'), []);
  const refused = setup([{ status: 403 }]);
  await assert.rejects(refused.client.json('https://example.org/x'), /answered 403/);
  assert.equal(refused.calls.length, 1);
});

test('stops after the last retry, and at the run deadline', async () => {
  const down = setup(Array.from({ length: 4 }, () => ({ status: 503 })));
  await assert.rejects(down.client.json('https://example.org/x'), /answered 503/);
  assert.equal(down.calls.length, 4);
  const late = setup([{ status: 503 }, {}], { deadlineMs: 1000 });
  await assert.rejects(late.client.json('https://example.org/x'), /time limit/);
});

test('spaces requests to one host, asks once per address, and sends a generic name', async () => {
  const { client, waits, calls } = setup([{}, {}]);
  await client.json('https://api.crossref.org/a');
  await client.json('https://api.crossref.org/a');
  await client.json('https://api.crossref.org/b');
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [1100]);
  assert.equal(calls[0].init.headers['User-Agent'], 'climate-lab-tools/0.1');
  await assert.rejects(client.json('http://example.org/'), /not https/);
});
