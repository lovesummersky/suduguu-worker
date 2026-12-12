import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import worker from '../src/index.js';

const request = (path, init) => new Request(`https://reader.example${path}`, init);

test('home and source pages remain reachable with working navigation and browser scripts', async () => {
  const home = await worker.fetch(request('/'));
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /href="\/sources"/);
  const inline = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline, 'homepage includes its existing application');
  assert.doesNotThrow(() => new Script(inline[1]));

  for (const path of ['/sources', '/sources/']) {
    const page = await worker.fetch(request(path));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    const content = await page.text();
    assert.match(content, /src="\/sources-client\.js"/);
    assert.match(content, /href="\/sources\.css"/);
    assert.match(content, /第 1、100、200 章/);
  }
});

test('source assets have correct MIME types and JavaScript is directly executable', async () => {
  const script = await worker.fetch(request('/sources-client.js'));
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  assert.equal(script.headers.get('x-content-type-options'), 'nosniff');
  const content = await script.text();
  assert.doesNotThrow(() => new Script(content));
  assert.doesNotMatch(content, /export const sourcesClient/);
  const css = await worker.fetch(request('/sources.css'));
  assert.match(css.headers.get('content-type'), /^text\/css/);
  assert.match(await css.text(), /@media/);
});

test('source API is JSON and unknown APIs never fall back to successful HTML', async () => {
  const builtin = await worker.fetch(request('/api/sources/builtin'));
  assert.equal(builtin.status, 200);
  assert.equal(builtin.headers.get('cache-control'), 'no-store');
  const { sources } = await builtin.json();
  assert.equal(sources.length, 9);
  assert.equal(sources.filter(source => source.compatibility.supported).length, 6);
  assert.equal(sources.filter(source => source.type === 'github-catalog').length, 3);
  assert.equal(sources.filter(source => source.type === 'huaben').length, 1);
  for (const path of ['/api/sources/missing', '/api/missing']) {
    const response = await worker.fetch(request(path));
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.equal((await response.json()).error.code, 'NOT_FOUND');
  }
});

test('HEAD does not send page bodies and page routes reject mutation methods', async () => {
  const head = await worker.fetch(request('/sources', { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const post = await worker.fetch(request('/sources', { method: 'POST', body: '{}' }));
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
});
