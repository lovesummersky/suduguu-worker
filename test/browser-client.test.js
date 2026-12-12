import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { browserClient } from '../src/browser-client.js';
import { sourcesClient } from '../src/sources-client.js';
import { sourcesHtml, bookHtml } from '../src/sources-page.js';
import { getBrowserSource } from '../src/browser-source.js';
import { SourceError, validatePublicUrl, handleSourceApi } from '../src/sources.js';

const READER = 'https://reader.readers.org';
const ORIGIN = 'https://www.69shuba.com';
const BOOK = ORIGIN + '/book/88724/';
const CHAPTER = ORIGIN + '/txt/88724/1';
const CHANNEL = 'slow-reader-browser-v1';
const SOURCE = getBrowserSource({ SourceError, validatePublicUrl });
const json = (value, status = value.error ? 409 : 200) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});
const required = url => json({ error: { code: 'BROWSER_PAGE_REQUIRED', message: '需要页面', details: { url } } });
const snapshot = (url, text = '<html><h1>公开页面</h1></html>') => ({ url, text, status: 200, contentType: 'text/html' });
const connection = { connected: true, origin: ORIGIN };
const readData = () => ({ source: SOURCE, bookUrl: BOOK });
const settle = async () => { for (let index = 0; index < 8; index++) await new Promise(resolve => setImmediate(resolve)); };
const catalog = (count = 200) => ({ book: { title: '合成修行', bookUrl: BOOK,
  chapters: Array.from({ length: count }, (_, index) => ({ index: index + 1, title: `原目录第${index + 1}项`, url: ORIGIN + `/txt/88724/${index + 1}` })) } });
const chapter = (content = '春山暮雨，少年踏上漫长的修行之路。'.repeat(90)) => ({ chapter: {
  title: '第一章 远行', content, validation: { passed: true, wordCount: 1620, readableCount: 1620, issues: [] },
} });

// Execute the production script with a real AbortController and asynchronous
// postMessage delivery. Responses enter through its public message listener.
function transport(t, hooks = {}) {
  const listeners = new Map();
  const timers = new Set();
  const requests = [];
  const backend = [];
  const location = new URL(READER + '/sources');
  const window = {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    postMessage(message, origin) {
      assert.equal(origin, READER, 'helper requests must target this reader origin');
      requests.push(message);
      if (hooks.onPost) queueMicrotask(() => hooks.onPost(message, app));
    },
  };
  const app = {
    window, requests, backend,
    emit(data, { origin = READER, source = window } = {}) {
      for (const listener of listeners.get('message') || []) listener({ source, origin, data });
    },
    reply(request, result) {
      app.emit({ channel: CHANNEL, direction: 'response', id: request.id, result });
    },
    error(request, error) {
      app.emit({ channel: CHANNEL, direction: 'response', id: request.id, error });
    },
  };
  runInContext(browserClient, createContext({
    window, location, crypto: webcrypto, URL, Blob, AbortController, DOMException,
    setTimeout(callback, delay) { const timer = setTimeout(callback, delay); timer.unref(); timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); clearTimeout(timer); },
    fetch: async (input, init = {}) => {
      assert.equal(input, '/api/sources/browser', 'browser mode must never fetch the source or ordinary upstream API');
      const body = JSON.parse(init.body);
      backend.push({ input, init, body });
      if (!hooks.respond) assert.fail('Unexpected backend request');
      return hooks.respond(body, app, init);
    },
  }), { filename: 'browser-client.js' });
  t.after(() => { for (const timer of timers) clearTimeout(timer); });
  return app;
}

function autoHelper(page = url => snapshot(url)) {
  return (message, app) => {
    if (message.action === 'status') app.reply(message, connection);
    else if (message.action === 'read') app.reply(message, page(message.url));
  };
}

test('helper responses require this window, exact origin, channel, direction and pending ID', async t => {
  const app = transport(t);
  let completed = false;
  const pending = app.window.SlowBrowser.status().then(result => { completed = true; return result; });
  const request = app.requests[0];
  const response = { channel: CHANNEL, direction: 'response', id: request.id, result: connection };
  app.emit(response, { origin: 'https://other.readers.org' });
  app.emit(response, { source: {} });
  app.emit({ ...response, channel: 'other-channel' });
  app.emit({ ...response, direction: 'request' });
  app.emit({ ...response, id: 'not-pending' });
  app.emit({ ...response, id: 123 });
  app.emit(null);
  await settle();
  assert.equal(completed, false);
  app.reply(request, connection);
  assert.equal((await pending).origin, ORIGIN);
  // A duplicate response cannot reopen or complete a different request.
  const next = app.window.SlowBrowser.status();
  app.emit(response);
  app.reply(app.requests[1], { connected: false });
  assert.equal((await next).connected, false);
});

test('helper protocol rejects malformed replies and preserves structured access errors', async t => {
  const app = transport(t);
  const malformed = app.window.SlowBrowser.connect();
  app.emit({ channel: CHANNEL, direction: 'response', id: app.requests[0].id, result: null });
  await assert.rejects(malformed, error => error.code === 'BROWSER_PROTOCOL');
  const denied = app.window.SlowBrowser.connect();
  app.error(app.requests[1], { code: 'ACCESS_RESTRICTED', message: '请在原站处理', details: { accessKind: 'challenge', accessUrl: BOOK } });
  await assert.rejects(denied, error => error.code === 'ACCESS_RESTRICTED' && error.details.accessUrl === BOOK);
});

test('browser replay obtains requested snapshots and returns only the parser result without upstream fallback', async t => {
  const title = '合成修行';
  const html = `<html><head><title>${title}</title></head><body><div id="catalog"><h1><a>${title}</a></h1><ul><li><a href="/txt/88724/1">第一章 远行</a></li><li><a href="/txt/88724/2">上架感言</a></li></ul></div></body></html>`;
  let upstream = 0;
  const app = transport(t, {
    onPost: autoHelper(url => snapshot(url, html)),
    respond: async body => handleSourceApi(new Request(READER + '/api/sources/browser', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), undefined, { fetch: async () => { upstream++; assert.fail('Snapshots must not fall back to an upstream fetch'); }, resolveHost: async () => { upstream++; assert.fail('Snapshots must not resolve upstream DNS'); } }),
  });
  const result = await app.window.SlowBrowser.read('book', readData());
  assert.equal(result.book.title, title);
  assert.equal(result.book.chapters.length, 2);
  assert.equal(result.book.chapters[1].title, '上架感言');
  assert.equal(result.provenance, 'browser-snapshot');
  assert.equal(app.backend.length, 2);
  assert.deepEqual(app.backend.map(call => call.body.snapshots.length), [0, 1]);
  assert.equal(app.backend[1].body.snapshots[0].text, html);
  assert.equal(app.requests.filter(request => request.action === 'read').length, 1);
  assert.equal(upstream, 0);
});

test('cancelling a pending helper read sends its exact cancel ID and ignores a late snapshot', async t => {
  const app = transport(t, { onPost: (message, helper) => { if (message.action === 'status') helper.reply(message, connection); }, respond: () => required(BOOK) });
  const controller = new AbortController();
  const pending = app.window.SlowBrowser.read('book', readData(), controller.signal);
  const rejected = assert.rejects(pending, error => error.name === 'AbortError');
  await settle();
  const request = app.requests.find(message => message.action === 'read');
  assert.ok(request);
  controller.abort();
  await rejected;
  const cancel = app.requests.find(message => message.action === 'cancel');
  assert.equal(cancel.targetId, request.id);
  assert.notEqual(cancel.id, request.id);
  app.reply(request, snapshot(BOOK));
  await settle();
  assert.equal(app.backend.length, 1, 'late helper content must not be submitted to the parser');
});

test('a backend result arriving after abort cannot complete a browser read', async t => {
  let finish;
  const app = transport(t, { onPost: autoHelper(), respond: () => new Promise(resolve => { finish = resolve; }) });
  const controller = new AbortController();
  const pending = app.window.SlowBrowser.read('book', readData(), controller.signal);
  const rejected = assert.rejects(pending, error => error.name === 'AbortError');
  await settle();
  controller.abort();
  finish(json(catalog()));
  await rejected;
  assert.equal(app.requests.filter(request => request.action === 'read').length, 0);
  assert.equal(app.backend[0].init.signal.aborted, true);
});

test('browser replay stops after 24 snapshots instead of returning partial content', async t => {
  const app = transport(t, { onPost: autoHelper(), respond: body => required(ORIGIN + `/txt/88724/${body.snapshots.length + 1}`) });
  await assert.rejects(app.window.SlowBrowser.read('book', readData()), error => error.code === 'BROWSER_PAGE_LIMIT');
  assert.equal(app.requests.filter(request => request.action === 'read').length, 24);
  assert.equal(app.backend.length, 25);
  assert.equal(app.backend.at(-1).body.snapshots.length, 24);
});

test('the serialized browser envelope cannot exceed 8 MiB even when every page fits 2 MiB', async t => {
  const page = 'x'.repeat(2 * 1024 * 1024);
  const app = transport(t, { onPost: autoHelper(url => snapshot(url, page)), respond: body => required(ORIGIN + `/txt/88724/${body.snapshots.length + 1}`) });
  await assert.rejects(app.window.SlowBrowser.read('book', readData()), error => error.code === 'INPUT_TOO_LARGE');
  assert.equal(app.requests.filter(request => request.action === 'read').length, 4);
  assert.equal(app.backend.length, 4, 'the envelope exceeding the cap must not reach the API');
  assert.ok(app.backend.every(call => new Blob([call.init.body]).size <= 8 * 1024 * 1024));
});

test('a challenge snapshot remains ACCESS_RESTRICTED and stops replay without upstream requests', async t => {
  let upstream = 0;
  const html = '<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/script.js"></script></body></html>';
  const app = transport(t, {
    onPost: autoHelper(url => snapshot(url, html)),
    respond: body => handleSourceApi(new Request(READER + '/api/sources/browser', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), undefined, { fetch: async () => { upstream++; assert.fail('Challenge handling must not fetch upstream'); } }),
  });
  await assert.rejects(app.window.SlowBrowser.read('book', readData()), error => error.code === 'ACCESS_RESTRICTED' && error.details.accessKind === 'challenge');
  assert.equal(app.backend.length, 2);
  assert.equal(app.requests.filter(request => request.action === 'read').length, 1);
  assert.equal(upstream, 0);
});

test('invalid requested URLs never reach the helper and mismatched snapshots never reach the parser', async t => {
  for (const url of ['https://other.readers.org/book/1/', ORIGIN + '/login', ORIGIN + '/book/1/?token=x', ORIGIN + '/book/1/#private', 'http://www.69shuba.com/book/1/']) {
    await t.test(url, async st => {
      const app = transport(st, { onPost: autoHelper(), respond: () => required(url) });
      await assert.rejects(app.window.SlowBrowser.read('book', readData()), error => error.code === 'UNSAFE_URL');
      assert.equal(app.requests.filter(request => request.action === 'read').length, 0);
    });
  }
  for (const change of [{ url: ORIGIN + '/book/2/' }, { text: null }, { status: '200' }, { contentType: null }, { text: 'x'.repeat(2 * 1024 * 1024 + 1) }]) {
    await t.test('malformed snapshot ' + Object.keys(change)[0], async st => {
      const app = transport(st, { onPost: autoHelper(url => ({ ...snapshot(url), ...change })), respond: () => required(BOOK) });
      await assert.rejects(app.window.SlowBrowser.read('book', readData()), error => error.code === 'BROWSER_PROTOCOL');
      assert.equal(app.backend.length, 1);
    });
  }
});

test('disconnected helper and duplicate page requirements fail without ordinary API fallback', async t => {
  const disconnected = transport(t, { onPost: (message, app) => app.reply(message, { connected: false, origin: ORIGIN }) });
  await assert.rejects(disconnected.window.SlowBrowser.read('book', readData()), error => error.code === 'BROWSER_DISCONNECTED');
  assert.equal(disconnected.backend.length, 0);
  const loop = transport(t, { onPost: autoHelper(), respond: () => required(BOOK) });
  await assert.rejects(loop.window.SlowBrowser.read('book', readData()), error => error.code === 'BROWSER_PROTOCOL');
  assert.equal(loop.backend.length, 2);
  assert.equal(loop.requests.filter(request => request.action === 'read').length, 1);
});

// Exercise sources-client's real DOM handlers and API dispatch without exposing
// its private state/functions or installing test hooks in production code.
async function readerPage(t, read, path = '/book?' + new URLSearchParams({ source: SOURCE.id, url: BOOK })) {
  const { document, window: dom } = parseHTML(path.startsWith('/book') ? bookHtml : sourcesHtml);
  const calls = [];
  const timers = new Set();
  const storage = new Map([['slow-sources:v1', JSON.stringify({ version: 1, sources: [SOURCE], removedBuiltin: [] })]]);
  const listeners = new Map();
  Object.defineProperty(dom.HTMLSelectElement.prototype, 'value', {
    configurable: true,
    get() { return [...this.options].find(option => option.selected)?.value ?? this.options[0]?.value ?? ''; },
    set(value) { for (const option of this.options) option.selected = option.value === String(value); },
  });
  dom.HTMLElement.prototype.scrollIntoView = function () {};
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; this.dispatchEvent(new dom.Event('close')); };
  }
  const window = {
    SlowBrowser: {
      status: async () => connection,
      read: async (...args) => { calls.push({ endpoint: args[0], data: args[1], signal: args[2] }); return read(...args); },
    },
    addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); },
    dispatchEvent(event) { for (const listener of listeners.get(event.type) || []) listener(event); },
  };
  const backend = [];
  runInContext(sourcesClient, createContext({
    window, document, location: new URL(path, READER), URL, URLSearchParams, Blob, AbortController, DOMException,
    navigator: { clipboard: { writeText: async () => {} } }, console, history: { replaceState() {} },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    setTimeout(callback, delay) { const timer = setTimeout(callback, delay); timer.unref(); timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); clearTimeout(timer); },
    fetch: async input => {
      backend.push(String(input));
      assert.equal(input, '/api/sources/builtin', 'browser reading must bypass ordinary book/chapter/check endpoints');
      return json({ sources: [] });
    },
  }), { filename: 'sources-client.js' });
  t.after(() => { for (const timer of timers) clearTimeout(timer); });
  await settle();
  return { document, window, dom, calls, backend, byId: id => document.getElementById(id) };
}

test('dedicated book page dispatches browser directory, chapter and exact 1/100/200 checks', async t => {
  const app = await readerPage(t, async endpoint => endpoint === 'book' ? catalog() : chapter());
  assert.equal(app.calls[0].endpoint, 'book');
  assert.equal(app.calls[0].data.source.transport, 'browser');
  assert.match(app.byId('book-detail').textContent, /合成修行/);
  app.byId('book-detail').querySelector('.book-actions button').click();
  await settle();
  assert.equal(app.calls[1].endpoint, 'chapter');
  assert.equal(app.calls[1].data.chapterUrl, CHAPTER);
  assert.ok(app.byId('reader-content').textContent.length > 1000);
  app.byId('back-to-book').click();
  app.byId('book-detail').querySelectorAll('.book-actions button')[1].click();
  await settle();
  assert.deepEqual(app.calls.slice(2).map(call => call.endpoint), ['book', 'chapter', 'chapter', 'chapter']);
  assert.deepEqual(app.calls.slice(3).map(call => call.data.chapterUrl), [1, 100, 200].map(index => ORIGIN + `/txt/88724/${index}`));
  assert.match(app.byId('check-progress').textContent, /三章全部通过/);
  assert.deepEqual(app.backend, ['/api/sources/builtin']);
});

test('browser reader cancellation aborts the transport and late results never replace the directory', async t => {
  let finishChapter;
  const app = await readerPage(t, async endpoint => endpoint === 'book' ? catalog() : new Promise(resolve => { finishChapter = resolve; }));
  app.byId('book-detail').querySelector('.book-actions button').click();
  await settle();
  const call = app.calls.find(entry => entry.endpoint === 'chapter');
  app.byId('back-to-book').click();
  assert.equal(call.signal.aborted, true);
  finishChapter(chapter('不应显示的过期正文'.repeat(200)));
  await settle();
  assert.equal(app.byId('reader').hidden, true);
  assert.equal(app.byId('book-detail').hidden, false);
  assert.equal(app.byId('reader-content').textContent, '');
});

test('browser quality checking preserves chapter one and stops after chapter 100 access restriction', async t => {
  const app = await readerPage(t, async (endpoint, data) => {
    if (endpoint === 'book') return catalog();
    if (data.chapterUrl === CHAPTER) return chapter();
    const error = new Error('网站要求访问验证。');
    error.code = 'ACCESS_RESTRICTED'; error.details = { accessKind: 'challenge', accessUrl: data.chapterUrl };
    throw error;
  });
  app.byId('book-detail').querySelectorAll('.book-actions button')[1].click();
  await settle();
  assert.deepEqual(app.calls.filter(call => call.endpoint === 'chapter').map(call => call.data.chapterUrl), [1, 100].map(index => ORIGIN + `/txt/88724/${index}`));
  assert.match(app.byId('check-row-1').textContent, /通过/);
  assert.match(app.byId('check-row-100').textContent, /ACCESS_RESTRICTED/);
  assert.match(app.byId('check-row-200').textContent, /未完成|尚未|停止/);
  assert.match(app.byId('check-progress').textContent, /1 \/ 3/);
});
