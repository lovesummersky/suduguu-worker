import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../moyue/src/index.js';

const origin = 'https://moyue.example';
const cookie = '__Host-moyue-session=' + 'a'.repeat(64);
const request = (path, init) => new Request(origin + path, init);

function environment() {
  const calls = { assets: [], names: [], api: [] };
  return {
    calls,
    ASSETS: { async fetch(req) { calls.assets.push(req); return new Response(req.method === 'HEAD' ? null : '<html>墨阅</html>', { headers: { 'Content-Type': 'text/html' } }); } },
    LIBRARY: {
      idFromName(name) { calls.names.push(name); return name; },
      get(id) { return { async fetch(req) { calls.api.push({ id, request: req, body: await req.text() }); return Response.json({ sources: [], id: 'safe-source-id' }); } }; },
    },
  };
}

test('health and static pages do not allocate private storage or session cookies', async () => {
  const env = environment();
  for (const path of ['/api/health', '/', '/book', '/book/']) {
    const response = await worker.fetch(request(path), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(response.headers.get('Content-Security-Policy'), /script-src 'self'/);
  }
  assert.deepEqual(env.calls.names, []);
  assert.deepEqual(env.calls.assets.map(req => new URL(req.url).pathname), ['/index.html', '/index.html', '/index.html']);
});

test('session creates a secret secure cookie but never sends its value in JSON', async () => {
  const env = environment();
  const response = await worker.fetch(request('/api/session'), env);
  const setCookie = response.headers.get('Set-Cookie');
  assert.match(setCookie, /^__Host-moyue-session=[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Lax;/);
  const body = await response.text();
  assert.doesNotMatch(body, /[a-f0-9]{64}/);
  assert.equal(JSON.parse(body).storage, 'durable');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(env.calls.names, []);
});

test('private requests select storage only from Cookie and strip it before forwarding', async () => {
  const env = environment();
  const response = await worker.fetch(request('/api/sources', { headers: { Cookie: cookie } }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(env.calls.names, ['a'.repeat(64)]);
  assert.equal(env.calls.api[0].request.headers.get('Cookie'), null);
  assert.equal(response.headers.get('Set-Cookie'), null);
  const other = await worker.fetch(request('/api/sources', { headers: { Cookie: '__Host-moyue-session=' + 'b'.repeat(64) } }), env);
  assert.equal(other.status, 200);
  assert.equal(env.calls.names[1], 'b'.repeat(64));
  const injected = await worker.fetch(request('/api/sources?session=' + 'b'.repeat(64), { headers: { Cookie: cookie } }), env);
  assert.equal(injected.status, 400);
  assert.equal(env.calls.names.length, 2);
});

test('cross-site private reads and writes are rejected before touching storage', async () => {
  const env = environment();
  for (const init of [
    { headers: { Origin: 'https://attacker.example', Cookie: cookie } },
    { headers: { 'Sec-Fetch-Site': 'cross-site', Cookie: cookie } },
    { method: 'POST', headers: { Origin: 'null', 'Content-Type': 'application/json' }, body: '{}' },
  ]) {
    const response = await worker.fetch(request('/api/import', init), env);
    assert.equal(response.status, 403);
  }
  assert.equal(env.calls.names.length, 0);
});

test('JSON writes are bounded even without Content-Length and reject malformed content', async () => {
  const env = environment();
  for (const [body, type, expected] of [
    ['{}', 'text/plain', 415],
    ['{broken', 'application/json', 400],
    [JSON.stringify({ text: 'x'.repeat(650_000) }), 'application/json', 413],
  ]) {
    const response = await worker.fetch(request('/api/import', { method: 'POST', headers: { 'Content-Type': type, Cookie: cookie }, body }), env);
    assert.equal(response.status, expected);
  }
  assert.equal(env.calls.names.length, 0);
  const response = await worker.fetch(request('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie }, body: '{"json":[]}' }), env);
  assert.equal(response.status, 200);
  assert.equal(env.calls.api[0].body, '{"json":[]}');
});

test('HEAD keeps response metadata with no body and unsupported methods remain errors', async () => {
  const env = environment();
  for (const path of ['/api/health', '/api/sources', '/book']) {
    const response = await worker.fetch(request(path, { method: 'HEAD', headers: { Cookie: cookie } }), env);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '');
  }
  const response = await worker.fetch(request('/api/import', { method: 'DELETE' }), env);
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('Allow'), 'GET, HEAD, POST');
});

test('cancel requests can have an empty body and storage faults are concise errors', async () => {
  const env = environment();
  const cancelled = await worker.fetch(request('/api/jobs/job-id/cancel', { method: 'POST', headers: { Cookie: cookie } }), env);
  assert.equal(cancelled.status, 200);
  env.LIBRARY.get = () => ({ fetch: async () => { throw new Error('private details'); } });
  const unavailable = await worker.fetch(request('/api/sources', { headers: { Cookie: cookie } }), env);
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), /private details/);
});
