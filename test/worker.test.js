import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import worker from '../src/index.js';

const request = (path, init) => new Request(`https://reader.example${path}`, init);

test('home opens the real reading app and the previous interface stays labelled as a demo', async () => {
  for (const path of ['/', '/?genre=玄幻', '/sources', '/sources/']) {
    const page = await worker.fetch(request(path));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    const content = await page.text();
    assert.match(content, /src="\/sources-client\.js"/);
    assert.match(content, /href="\/sources\.css"/);
    assert.match(content, /第 1、100、200 章/);
    assert.match(content, /href="\/sources"/);
    assert.doesNotMatch(content, /id="app"/);
  }
  const demo = await worker.fetch(request('/demo'));
  assert.equal(demo.status, 200);
  const html = await demo.text();
  assert.match(html, /本页书单、排行和正文为示例/);
  const inline = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline);
  assert.doesNotThrow(() => new Script(inline[1]));
});

test('book links open a dedicated page that can be loaded directly and refreshed', async () => {
  const params = new URLSearchParams({
    source: 'jiuxiao-public',
    url: 'https://jiuxiaozw.com/book/6aa9b7803fdb95f2110b1d5b',
  });
  for (const pathname of ['/book', '/book/']) {
    const path = `${pathname}?${params}`;
    const first = await worker.fetch(request(path));
    assert.equal(first.status, 200);
    assert.match(first.headers.get('content-type'), /^text\/html/);
    assert.match(first.headers.get('content-security-policy'), /script-src 'self'/);
    const content = await first.text();
    assert.match(content, /<body\s+class="book-page"/);
    assert.match(content, /<title>作品阅读 · 慢读<\/title>/);
    assert.match(content, /src="\/sources-client\.js"/);
    assert.match(content, /id="book-detail"/);
    assert.match(content, /id="reader"/);

    const refreshed = await worker.fetch(request(path));
    assert.equal(refreshed.status, 200);
    assert.equal(await refreshed.text(), content);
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
  assert.equal(sources.length, 11);
  assert.equal(sources.filter(source => source.compatibility.supported).length, 8);
  assert.equal(sources.filter(source => source.type === 'github-catalog').length, 3);
  assert.equal(sources.filter(source => source.type === 'huaben').length, 1);
  assert.equal(sources.filter(source => source.type === 'jiuxiao').length, 1);
  assert.equal(sources.filter(source => source.type === 'html').length, 1);
  assert.equal(sources[0].id, 'jiuxiao-public');
  for (const path of ['/api/sources/missing', '/api/missing']) {
    const response = await worker.fetch(request(path));
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.equal((await response.json()).error.code, 'NOT_FOUND');
  }
});

test('browser helper is downloadable and its bridge uses a separate self hosted script', async () => {
  const page = await worker.fetch(request('/book'));
  const html = await page.text();
  assert.ok(html.indexOf('/browser-client.js') < html.indexOf('/sources-client.js'));
  assert.match(html, /href="\/browser-helper\.zip"/);
  assert.match(html, /加载已解压的扩展程序/);
  const script = await worker.fetch(request('/browser-client.js'));
  assert.match(script.headers.get('content-type'), /^text\/javascript/);
  const content = await script.text();
  assert.doesNotThrow(() => new Script(content));
  assert.match(content, /slow-reader-browser-v1/);
  const archive = await worker.fetch(request('/browser-helper.zip'));
  assert.equal(archive.status, 200);
  assert.equal(archive.headers.get('content-type'), 'application/zip');
  assert.match(archive.headers.get('content-disposition'), /^attachment; filename="slow-reader-browser-helper/);
  const bytes = new Uint8Array(await archive.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 3, 4]);
  const head = await worker.fetch(request('/browser-helper.zip', { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await worker.fetch(request('/browser-helper.zip', { method: 'POST' }))).status, 405);
});

test('HEAD does not send page bodies and page routes reject mutation methods', async () => {
  for (const path of ['/sources', '/book?source=jiuxiao-public&url=https%3A%2F%2Fjiuxiaozw.com%2Fbook%2F6aa9b7803fdb95f2110b1d5b', '/book/']) {
    const head = await worker.fetch(request(path, { method: 'HEAD' }));
    assert.equal(head.status, 200);
    assert.match(head.headers.get('content-type'), /^text\/html/);
    assert.equal(await head.text(), '');
    const post = await worker.fetch(request(path, { method: 'POST', body: '{}' }));
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
  }
});
