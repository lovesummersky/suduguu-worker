import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSourceApi, normalizeSource, getBook, getChapter, searchBooks, checkBook, importSources } from '../src/sources.js';

const ORIGIN = 'https://www.69shuba.com';
const BOOK = `${ORIGIN}/book/88724/`;
const CHAPTER = `${ORIGIN}/txt/88724/39943182`;
const prose = '少年踏入山门，沿着石阶静静修行。'.repeat(100);
const html = (body, title = '合成小说') => `<!doctype html><html><head><meta charset="GBK"><title>${title}</title></head><body>${body}</body></html>`;
const chapterHtml = (content = prose, title = '第1章 山门') => html(`<div class="txtnav"><h1>${title}</h1><div class="txtinfo">作者信息</div><div id="txtright">${'广告'.repeat(600)}</div><p>${content}</p><script>neverExecute()</script></div>`, title);
const tocHtml = () => html(`<div id="catalog"><h1><a href="/book/88724.htm">合成小说最新章节</a></h1><ul>${Array.from({ length: 201 }, (_, index) => `<li><a href="/txt/88724/${39943182 + index}">${index === 127 ? '上架感言' : `第${index + 1}章 修行`}</a></li>`).join('')}</ul></div>`);
const snapshot = (url = CHAPTER, text = chapterHtml(), status = 200, contentType = 'text/html; charset=utf-8') => ({ url, text, status, contentType });
const noNetwork = { fetch: () => assert.fail('Browser snapshot transport must not fetch upstream'), resolveHost: () => assert.fail('Browser snapshot transport must not resolve upstream') };

async function request(payload, action = 'browser', init = {}) {
  return handleSourceApi(new Request(`https://reader.org/api/sources/${action}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...init.headers },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload), ...init,
  }), undefined, noNetwork);
}
async function data(payload, action = 'browser') {
  const response = await request(payload, action);
  return { status: response.status, body: await response.json() };
}
async function browserSource() {
  const result = await data({ operation: 'source' });
  assert.equal(result.status, 200);
  return result.body.source;
}

test('browser source is explicit, normalized, importable and remains outside builtins', async () => {
  const source = await browserSource();
  assert.equal(source.transport, 'browser');
  assert.equal(source.baseUrl, ORIGIN);
  assert.match(source.name, /浏览器辅助/);
  assert.equal(source.search, null);
  assert.equal(source.compatibility.mode, 'browser-html');
  assert.deepEqual(normalizeSource(source), source);
  assert.deepEqual((await importSources({ json: source })).sources, [source]);
  const builtin = await handleSourceApi(new Request('https://reader.org/api/sources/builtin'));
  assert.equal((await builtin.json()).sources.length, 11);
});

test('ordinary server operations reject browser sources without network fallback', async () => {
  const source = await browserSource();
  for (const operation of [
    () => getBook(source, BOOK, noNetwork), () => getChapter(source, CHAPTER, noNetwork),
    () => searchBooks(source, '山门', 1, noNetwork), () => checkBook(source, BOOK, noNetwork),
  ]) await assert.rejects(operation, error => error.code === 'BROWSER_REQUIRED');
});

test('missing snapshots request only a canonicalized safe public URL', async () => {
  const result = await data({ operation: 'book', bookUrl: `${ORIGIN}/book/88724.htm` });
  assert.equal(result.status, 409);
  assert.deepEqual(result.body.error, { code: 'BROWSER_PAGE_REQUIRED', message: '需要由已连接的浏览器读取页面。', details: { url: BOOK } });
});

test('complete browser directory preserves original positions and marks provenance', async () => {
  const result = await data({ operation: 'book', bookUrl: `${ORIGIN}/book/88724.htm`, snapshots: [snapshot(BOOK, tocHtml())] });
  assert.equal(result.status, 200);
  const { book } = result.body;
  assert.equal(book.title, '合成小说');
  assert.equal(book.totalChapters, 201);
  assert.equal(book.chapters[99].url, `${ORIGIN}/txt/88724/39943281`);
  assert.equal(book.chapters[127].title, '上架感言');
  assert.equal(book.chapters[199].index, 200);
  assert.equal(book.provenance, 'browser-snapshot');
  assert.match(book.notice, /未独立访问原站/);
});

test('already decoded GBK snapshots pass existing prose validation and exclude metadata', async () => {
  const result = await data({ operation: 'chapter', chapterUrl: CHAPTER, snapshots: [snapshot()] });
  assert.equal(result.status, 200);
  const { chapter } = result.body;
  assert.equal(chapter.content, prose);
  assert.equal(chapter.validation.passed, true);
  assert.equal(chapter.wordCount, [...prose].length);
  assert.equal(chapter.title, '第1章 山门');
  assert.equal(chapter.provenance, 'browser-snapshot');
  assert.doesNotMatch(chapter.content, /作者|广告|neverExecute/);
});

test('metadata and ads cannot inflate a short chapter into a passing result', async () => {
  for (const length of [1000, 1001]) {
    const result = await data({ operation: 'chapter', chapterUrl: CHAPTER, snapshots: [snapshot(CHAPTER, chapterHtml('春'.repeat(length)))] });
    assert.equal(result.status, 200);
    assert.equal(result.body.chapter.wordCount, length);
    assert.equal(result.body.chapter.validation.passed, length > 1000);
  }
});

test('Chinese and English browser challenge snapshots are rejected without retries', async () => {
  for (const title of ['请稍候…', '正在进行安全验证', 'Just a moment...']) {
    const result = await data({ operation: 'chapter', chapterUrl: CHAPTER, snapshots: [snapshot(CHAPTER, html('<h1>正在进行安全验证</h1>', title))] });
    assert.equal(result.status, 502);
    assert.equal(result.body.error.code, 'ACCESS_RESTRICTED');
    assert.equal(result.body.error.details.accessKind, 'challenge');
    assert.equal(result.body.error.details.accessUrl, CHAPTER);
  }
  const result = await data({ operation: 'chapter', chapterUrl: CHAPTER, snapshots: [snapshot(CHAPTER, html('<script src="/cdn-cgi/challenge-platform/test.js"></script>'))] });
  assert.equal(result.body.error.details.provider, 'cloudflare');
});

test('browser status restrictions retain recoverable access details', async () => {
  for (const [status, code] of [[401, 'ACCESS_RESTRICTED'], [403, 'ACCESS_RESTRICTED'], [404, 'NOT_FOUND'], [429, 'RATE_LIMITED'], [302, 'UPSTREAM_ERROR'], [503, 'UPSTREAM_ERROR']]) {
    const result = await data({ operation: 'chapter', chapterUrl: CHAPTER, snapshots: [snapshot(CHAPTER, chapterHtml(), status)] });
    assert.equal(result.body.error.code, code);
    if (status === 401 || status === 403) assert.equal(result.body.error.details.accessUrl, CHAPTER);
  }
});

test('browser query URLs use full directory while keyword search is explicitly unsupported', async () => {
  const result = await data({ operation: 'search', query: `${ORIGIN}/book/88724.htm`, snapshots: [snapshot(BOOK, tocHtml())] });
  assert.equal(result.status, 200);
  assert.equal(result.body.books[0].bookUrl, BOOK);
  assert.equal(result.body.books[0].title, '合成小说');
  assert.equal(result.body.books[0].chapters, undefined);
  const keywords = await data({ operation: 'search', query: '山门' });
  assert.equal(keywords.body.error.code, 'SEARCH_NOT_AVAILABLE');
});

test('browser envelope rejects unknown fields and validation flags', async () => {
  for (const payload of [
    { operation: 'source', snapshots: [] },
    { operation: 'source', cookie: 'secret' },
    { operation: 'chapter', chapterUrl: CHAPTER, validation: { passed: true } },
    { operation: 'chapter', chapterUrl: CHAPTER, snapshots: [{ ...snapshot(), validation: { passed: true } }] },
    { operation: 'check' }, [], null,
  ]) {
    const result = await data(payload);
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, 'INVALID_REQUEST');
  }
});

test('browser transport rejects other sources and selector modifications', async () => {
  const source = await browserSource();
  for (const changed of [
    { ...source, transport: undefined }, { ...source, baseUrl: 'https://other.books.org' },
    { ...source, chapter: { ...source.chapter, content: 'article' } },
  ]) {
    const result = await data({ operation: 'chapter', source: changed, chapterUrl: CHAPTER });
    assert.ok(result.status >= 400);
    assert.equal(result.body.error.code, 'BROWSER_SOURCE_UNSUPPORTED');
  }
});

test('browser requests reject account, other origin, query, private or wrong resource URLs', async () => {
  for (const url of [
    `${ORIGIN}/login.php`, `${ORIGIN}/modules/article/bookcase.php`, `${ORIGIN}/txt/88724/39943182?cookie=x`,
    'https://other.books.org/txt/88724/39943182', 'https://127.0.0.1/txt/88724/39943182',
    'http://www.69shuba.com/txt/88724/39943182', `${ORIGIN}/book/88724/`,
  ]) {
    const result = await data({ operation: 'chapter', chapterUrl: url });
    assert.equal(result.status, 400);
    assert.notEqual(result.body.error.code, 'BROWSER_PAGE_REQUIRED');
  }
});

test('snapshot metadata must be canonical, unique, bounded and well formed', async () => {
  for (const snapshots of [
    [snapshot(), snapshot()], [snapshot(CHAPTER + '#fragment')], [snapshot('https://other.books.org/txt/88724/1')],
    [snapshot(CHAPTER, '', 200)], [snapshot(CHAPTER, chapterHtml(), 0)],
    [snapshot(CHAPTER, chapterHtml(), 200.5)], [snapshot(CHAPTER, chapterHtml(), 200, 'application/json')],
    [snapshot(CHAPTER, chapterHtml(), 200, 'text/html\r\nx-unsafe: yes')], Array.from({ length: 25 }, () => snapshot()),
    {},
  ]) {
    const result = await data({ operation: 'chapter', chapterUrl: CHAPTER, snapshots });
    assert.equal(result.status, 400);
  }
});

test('browser payload only accepts matching snapshot URLs and never fetches missing content', async () => {
  const result = await data({ operation: 'chapter', chapterUrl: CHAPTER, snapshots: [snapshot(`${ORIGIN}/txt/88724/39943183`)] });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.url, CHAPTER);
});

test('per-page and overall request caps reject rather than truncate snapshots', async () => {
  const page = await data({ operation: 'chapter', chapterUrl: CHAPTER, snapshots: [snapshot(CHAPTER, '春'.repeat(750_000))] });
  assert.equal(page.status, 413);
  assert.equal(page.body.error.code, 'REQUEST_TOO_LARGE');
  const overall = await request('{"operation":"chapter","padding":"' + 'x'.repeat(8 * 1024 * 1024) + '"}');
  assert.equal(overall.status, 413);
  assert.equal((await overall.json()).error.code, 'REQUEST_TOO_LARGE');
  const advertised = await request({ operation: 'source' }, 'browser', { headers: { 'content-type': 'application/json', 'content-length': String(8 * 1024 * 1024 + 1) } });
  assert.equal(advertised.status, 413);
});

test('ordinary JSON input cap stays at650 KB and browser endpoint requires JSON POST', async () => {
  const ordinary = await request({ padding: 'x'.repeat(650_001) }, 'import');
  assert.equal(ordinary.status, 413);
  const get = await handleSourceApi(new Request('https://reader.org/api/sources/browser'), undefined, noNetwork);
  assert.equal(get.status, 405);
  const wrong = await handleSourceApi(new Request('https://reader.org/api/sources/browser', { method: 'POST', body: '{}' }), undefined, noNetwork);
  assert.equal(wrong.status, 415);
});

test('browser fields keep selector safety and allow only explicit transport values', async () => {
  const source = await browserSource();
  assert.throws(() => normalizeSource({ ...source, transport: 'proxy' }), error => error.code === 'INVALID_SOURCE');
  assert.throws(() => normalizeSource({ ...source, chapter: { ...source.chapter, exclude: 'script:has(*)' } }), error => error.code === 'INVALID_SOURCE');
});
