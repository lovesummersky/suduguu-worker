import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { sourcesClient } from '../src/sources-client.js';
import { sourcesHtml, bookHtml } from '../src/sources-page.js';

const ORIGIN = 'https://novels.readers.org';
const BOOK = ORIGIN + '/book/42/';
const SOURCE = {
  id: 'client-test', name: '合成测试书源', type: 'json', baseUrl: ORIGIN,
  compatibility: { supported: true, issues: [], limitations: [] },
};
const restricted = (accessUrl = BOOK) => ({
  error: { code: 'ACCESS_RESTRICTED', message: '网站要求访问验证。',
    details: { accessKind: 'challenge', accessUrl, upstreamStatus: 403, provider: 'cloudflare' } },
});
const json = (data, status = data.error ? 502 : 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8' },
});
const catalog = () => ({ book: { title: '合成作品', author: '山风', bookUrl: BOOK,
  chapters: Array.from({ length: 200 }, (_, index) => ({
    index: index + 1, title: `第${index + 1}章 修行`, url: BOOK + `${index + 1}.html`,
  })) } });

// Execute the shipped page script, with only browser APIs absent in linkedom
// supplied here. Requests, controls and DOM updates are the production paths.
async function page(t, respond, path = '/sources') {
  const { document, window: dom } = parseHTML(path.startsWith('/book') ? bookHtml : sourcesHtml);
  const location = new URL(path, 'https://reader.readers.org');
  const calls = [];
  const storage = new Map();
  const listeners = new Map();
  const timers = new Set();
  let focused = true;
  Object.defineProperties(document, {
    hidden: { value: false, writable: true, configurable: true },
    visibilityState: { value: 'visible', writable: true, configurable: true },
    hasFocus: { value: () => focused, configurable: true },
  });
  // linkedom exposes a getter only; browsers also select options on assignment.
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
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatchEvent(event) {
      if (event.type === 'blur') focused = false;
      if (event.type === 'focus') focused = true;
      for (const listener of [...listeners.get(event.type) || []]) listener(event);
      return true;
    },
  };
  const context = createContext({
    window, document, location, URL, URLSearchParams, Blob, AbortController, DOMException,
    console, navigator: { clipboard: { writeText: async () => {} } },
    history: { replaceState() {} },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    setTimeout(callback, delay) { const timer = setTimeout(callback, delay); timer.unref(); timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); clearTimeout(timer); },
    fetch: async (input, init = {}) => {
      const endpoint = String(input).split('/').pop();
      const data = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ endpoint, data });
      if (endpoint === 'builtin') return json({ sources: [SOURCE] });
      return json(await respond(endpoint, data, calls));
    },
  });
  runInContext(sourcesClient, context, { filename: 'sources-client.js' });
  t.after(() => { for (const timer of timers) clearTimeout(timer); });
  async function settle() { for (let index = 0; index < 12; index++) await new Promise(resolve => setImmediate(resolve)); }
  const apiCalls = endpoint => calls.filter(call => call.endpoint === endpoint);
  const byId = id => document.getElementById(id);
  const dispatch = (node, type) => node.dispatchEvent(new dom.Event(type, { bubbles: true, cancelable: true }));
  async function submitWebsite(url = ORIGIN + '/') {
    byId('add-source').click();
    byId('import-website').value = url;
    dispatch(byId('import-form'), 'submit');
    await settle();
  }
  async function returnFromOriginal(link) {
    link.click();
    window.dispatchEvent(new dom.Event('blur'));
    document.hidden = true; document.visibilityState = 'hidden';
    document.dispatchEvent(new dom.Event('visibilitychange'));
    document.hidden = false; document.visibilityState = 'visible';
    document.dispatchEvent(new dom.Event('visibilitychange'));
    window.dispatchEvent(new dom.Event('focus'));
    await settle();
  }
  await settle();
  return { document, window, dom, calls, byId, dispatch, settle, apiCalls, submitWebsite, returnFromOriginal };
}

test('website access restriction offers safe recovery without initiating additional requests', async t => {
  const app = await page(t, async () => restricted(ORIGIN + '/'));
  await app.submitWebsite();
  const panel = app.byId('import-status').querySelector('.access-recovery');
  assert.ok(panel, 'access restriction should have recovery controls');
  const link = panel.querySelector('.access-original');
  assert.equal(link.href, ORIGIN + '/');
  assert.equal(link.target, '_blank');
  assert.match(link.rel, /noopener/);
  assert.match(link.rel, /noreferrer/);
  assert.equal(panel.querySelector('.access-auto-retry').checked, true);
  assert.equal(app.apiCalls('discover').length, 1);
  app.window.dispatchEvent(new app.dom.Event('focus'));
  await app.settle();
  assert.equal(app.apiCalls('discover').length, 1, 'focus alone must not retry');
  panel.querySelector('.access-retry').click();
  await app.settle();
  assert.equal(app.apiCalls('discover').length, 2, 'manual retry runs the original operation once');
});

test('returning from original site retries only once, even if access remains restricted', async t => {
  const app = await page(t, async () => restricted(ORIGIN + '/'));
  await app.submitWebsite();
  await app.returnFromOriginal(app.byId('import-status').querySelector('.access-original'));
  assert.equal(app.apiCalls('discover').length, 2);
  for (let index = 0; index < 3; index++) {
    app.window.dispatchEvent(new app.dom.Event('blur'));
    app.window.dispatchEvent(new app.dom.Event('focus'));
  }
  await app.settle();
  assert.equal(app.apiCalls('discover').length, 2, 'a newly rendered error must not arm another retry');
  assert.ok(app.byId('import-status').querySelector('.access-recovery'));
});

test('automatic return retry can be disabled', async t => {
  const app = await page(t, async () => restricted(ORIGIN + '/'));
  await app.submitWebsite();
  app.byId('import-status').querySelector('.access-auto-retry').checked = false;
  await app.returnFromOriginal(app.byId('import-status').querySelector('.access-original'));
  assert.equal(app.apiCalls('discover').length, 1);
  app.byId('import-status').querySelector('.access-retry').click();
  await app.settle();
  assert.equal(app.apiCalls('discover').length, 2, 'manual retry remains usable when automatic retry is disabled');
});

test('changing the website or closing import dialog invalidates an armed retry', async t => {
  for (const action of ['edit', 'close']) {
    await t.test(action, async st => {
      const app = await page(st, async () => restricted(ORIGIN + '/'));
      await app.submitWebsite();
      const link = app.byId('import-status').querySelector('.access-original');
      link.click();
      app.window.dispatchEvent(new app.dom.Event('blur'));
      if (action === 'edit') {
        app.byId('import-website').value = ORIGIN + '/another/';
        app.dispatch(app.byId('import-website'), 'input');
      } else app.byId('import-dialog').close();
      assert.equal(app.byId('import-status').querySelector('.access-recovery'), null);
      app.window.dispatchEvent(new app.dom.Event('focus'));
      await app.settle();
      assert.equal(app.apiCalls('discover').length, 1, 'obsolete import must not run');
    });
  }
});

test('ordinary failures do not display access verification controls', async t => {
  const app = await page(t, async () => ({ error: { code: 'NETWORK_ERROR', message: '无法连接网站。' } }));
  await app.submitWebsite();
  assert.match(app.byId('import-status').textContent, /无法连接网站/);
  assert.equal(app.byId('import-status').querySelector('.access-recovery'), null);
});

test('successful manual retry clears the obsolete recovery controls', async t => {
  let attempts = 0;
  const app = await page(t, async () => ++attempts === 1 ? restricted(ORIGIN + '/') : {
    sources: [SOURCE], discovery: { sampleBookTitle: '合成作品', chapterCount: 200, firstChapterWordCount: 1500 },
  });
  await app.submitWebsite();
  app.byId('import-status').querySelector('.access-retry').click();
  await app.settle();
  assert.equal(app.apiCalls('discover').length, 2);
  assert.equal(app.byId('import-status').querySelector('.access-recovery'), null);
  assert.equal(app.byId('import-dialog').open, false);
});

test('untrusted recovery URLs cannot create an executable or credentialed external link', async t => {
  for (const unsafe of ['javascript:alert(1)', 'data:text/html,evil', 'https://name:secret@novels.readers.org/', 'https://another.readers.org/']) {
    await t.test(unsafe.split(':')[0], async st => {
      const app = await page(st, async () => restricted(unsafe));
      await app.submitWebsite();
      assert.equal(app.byId('import-status').querySelector('.access-original'), null);
      for (const link of app.byId('import-status').querySelectorAll('.access-original')) {
        const url = new URL(link.href);
        assert.ok(['https:', 'http:'].includes(url.protocol));
        assert.equal(url.username, '');
        assert.equal(url.password, '');
      }
    });
  }
});

test('search and dedicated book failures preserve access recovery controls', async t => {
  await t.test('search', async st => {
    const app = await page(st, async () => restricted(ORIGIN + '/search'));
    app.byId('search-query').value = '合成作品';
    app.dispatch(app.byId('search-form'), 'submit');
    await app.settle();
    assert.equal(app.apiCalls('search').length, 1);
    assert.ok(app.byId('search-status').querySelector('.access-recovery'));
  });
  await t.test('book', async st => {
    const path = '/book?' + new URLSearchParams({ source: SOURCE.id, url: BOOK });
    const app = await page(st, async () => restricted(BOOK), path);
    assert.equal(app.apiCalls('book').length, 1);
    assert.equal(app.byId('search-status').querySelector('.access-original').href, BOOK);
  });
});

test('editing a search query invalidates an armed recovery without issuing another search', async t => {
  const app = await page(t, async () => restricted(ORIGIN + '/search'));
  app.byId('tab-search').click();
  app.byId('search-query').value = '合成作品';
  app.dispatch(app.byId('search-form'), 'submit');
  await app.settle();
  app.byId('search-status').querySelector('.access-original').click();
  app.window.dispatchEvent(new app.dom.Event('blur'));
  app.byId('search-query').value = '另一本作品';
  app.dispatch(app.byId('search-query'), 'input');
  assert.equal(app.byId('search-status').querySelector('.access-recovery'), null);
  app.window.dispatchEvent(new app.dom.Event('focus'));
  await app.settle();
  assert.equal(app.apiCalls('search').length, 1);
});

test('switching away from search prevents its armed retry on return', async t => {
  const app = await page(t, async () => restricted(ORIGIN + '/search'));
  app.byId('tab-search').click();
  app.byId('search-query').value = '合成作品';
  app.dispatch(app.byId('search-form'), 'submit');
  await app.settle();
  app.byId('search-status').querySelector('.access-original').click();
  app.window.dispatchEvent(new app.dom.Event('blur'));
  app.byId('tab-manage').click();
  app.window.dispatchEvent(new app.dom.Event('focus'));
  await app.settle();
  assert.equal(app.apiCalls('search').length, 1);
});

test('chapter access failure shows recovery and keeps verification HTML out of the reader', async t => {
  const path = '/book?' + new URLSearchParams({ source: SOURCE.id, url: BOOK });
  const app = await page(t, async endpoint => endpoint === 'book' ? catalog() : restricted(BOOK + '1.html'), path);
  app.byId('book-detail').querySelector('.chapter-button').click();
  await app.settle();
  assert.equal(app.apiCalls('chapter').length, 1);
  assert.ok(app.byId('reader-status').querySelector('.access-recovery'));
  assert.equal(app.byId('reader-content').textContent, '');
});

test('chapter verification stops a three-chapter check and never marks unfinished targets passed', async t => {
  const app = await page(t, async endpoint => endpoint === 'book' ? catalog() : restricted(BOOK + '1.html'));
  app.byId('check-book-url').value = BOOK;
  app.dispatch(app.byId('check-form'), 'submit');
  await app.settle();
  assert.equal(app.apiCalls('book').length, 1);
  assert.equal(app.apiCalls('chapter').length, 1, 'blocked source should not request chapters 100 and 200');
  assert.ok(app.byId('check-progress').querySelector('.access-recovery'));
  assert.equal(app.byId('check-results').querySelectorAll('.badge.good').length, 0);
  assert.doesNotMatch(app.byId('check-progress').textContent, /三章全部通过/);
  assert.equal(app.byId('check-submit').disabled, false);
});

test('chapter 100 access restriction preserves first chapter result and does not request chapter 200', async t => {
  const app = await page(t, async (endpoint, data) => {
    if (endpoint === 'book') return catalog();
    if (data.chapterUrl === BOOK + '1.html') return { chapter: { content: '春'.repeat(1500),
      validation: { passed: true, wordCount: 1500, readableCount: 1500, issues: [] } } };
    return restricted(data.chapterUrl);
  });
  app.byId('tab-check').click();
  app.byId('check-book-url').value = BOOK;
  app.dispatch(app.byId('check-form'), 'submit');
  await app.settle();
  assert.deepEqual(app.apiCalls('chapter').map(call => call.data.chapterUrl), [BOOK + '1.html', BOOK + '100.html']);
  assert.equal(app.byId('check-results').querySelectorAll('.badge.good').length, 1);
  assert.match(app.byId('check-row-200').textContent, /未完成|尚未|停止/);
  assert.match(app.byId('check-progress').textContent, /1 \/ 3/);
  assert.ok(app.byId('check-progress').querySelector('.access-recovery'));
  assert.doesNotMatch(app.byId('check-progress').textContent, /三章全部通过/);
});

test('a restricted catalog stops before requesting target chapters', async t => {
  const app = await page(t, async () => restricted(BOOK));
  app.byId('tab-check').click();
  app.byId('check-book-url').value = BOOK;
  app.dispatch(app.byId('check-form'), 'submit');
  await app.settle();
  assert.equal(app.apiCalls('book').length, 1);
  assert.equal(app.apiCalls('chapter').length, 0);
  assert.ok(app.byId('check-progress').querySelector('.access-recovery'));
  assert.equal(app.byId('check-results').querySelectorAll('.badge.good').length, 0);
  assert.match(app.byId('check-progress').textContent, /未完成|未通过/);
});

test('continuing to a different chapter removes the first chapter armed retry', async t => {
  const path = '/book?' + new URLSearchParams({ source: SOURCE.id, url: BOOK });
  const app = await page(t, async (endpoint, data) => endpoint === 'book' ? catalog() : restricted(data.chapterUrl), path);
  app.byId('book-detail').querySelector('.chapter-button').click();
  await app.settle();
  app.byId('reader-status').querySelector('.access-original').click();
  app.window.dispatchEvent(new app.dom.Event('blur'));
  app.byId('reader-next').click();
  await app.settle();
  app.window.dispatchEvent(new app.dom.Event('focus'));
  await app.settle();
  assert.deepEqual(app.apiCalls('chapter').map(call => call.data.chapterUrl), [BOOK + '1.html', BOOK + '2.html']);
});

test('changing the check URL after a restricted result prevents the old check from resuming', async t => {
  const app = await page(t, async () => restricted(BOOK));
  app.byId('tab-check').click();
  app.byId('check-book-url').value = BOOK;
  app.dispatch(app.byId('check-form'), 'submit');
  await app.settle();
  app.byId('check-progress').querySelector('.access-original').click();
  app.window.dispatchEvent(new app.dom.Event('blur'));
  app.byId('check-book-url').value = ORIGIN + '/book/43/';
  app.dispatch(app.byId('check-book-url'), 'input');
  app.window.dispatchEvent(new app.dom.Event('focus'));
  await app.settle();
  assert.equal(app.apiCalls('book').length, 1);
});
