import test from 'node:test';
import assert from 'node:assert/strict';
import { getLightNovelSource, normalizeLightNovelSource, LIGHTNOVEL_SOURCE_URL } from '../src/lightnovel.js';
import { checkBook, getBook, getChapter, importSources, normalizeSource, searchBooks } from '../src/sources.js';

const source = getLightNovelSource();
const origin = 'https://n.novelia.cc';
const bookUrl = `${origin}/novel/syosetu/n123abc`;
const apiUrl = `${origin}/api/novel/syosetu/n123abc`;
const chapterUrl = `${apiUrl}/chapter/1`;
const summary = { providerId: 'syosetu', novelId: 'n123abc', titleJp: '花の庭', titleZh: '花园' };
const entry = { chapterId: '1', titleJp: '春が来た', titleZh: '春来了' };
const book = { titleJp: summary.titleJp, titleZh: summary.titleZh, authors: [{ name: '一' }, { name: '二' }], toc: [{ titleJp: '第一卷' }, entry] };
const chapter = { ...entry, novelTitleJp: book.titleJp, paragraphs: ['あ', 'い'], sakuraParagraphs: ['春', '雨'] };

function fixture(respond) {
  const calls = [];
  const options = {
    resolveHost: async () => ['8.8.8.8'],
    fetch: async (url, init) => {
      calls.push({ url, init });
      const data = respond(url);
      return data instanceof Response ? data : Response.json(data);
    },
  };
  return { calls, options };
}

test('official fishhawk JSON and a saved source select the same credential-free native adapter', async () => {
  const config = { bookSourceUrl: `${origin}/`, bookSourceName: '轻小说机翻🤖', header: 'unsafe', ruleContent: { content: '@js:throw Error()' } };
  const imported = await importSources({ json: [config] });
  assert.deepEqual(imported.sources, [source]);
  assert.deepEqual(normalizeSource(source), source);
  assert.equal(source.sourceUrl, LIGHTNOVEL_SOURCE_URL);
  for (const invalid of [{ ...config, bookSourceUrl: `${origin}/other` }, { ...source, baseUrl: `${origin}.example.org` }, { ...source, id: 'unknown' }]) {
    assert.equal(normalizeLightNovelSource(invalid), null);
  }
});

test('search uses public pagination, protects query parameters and drops invalid or restricted records', async () => {
  const { calls, options } = fixture(() => ({
    items: [summary, { ...summary, novelId: '../other' }, { ...summary, providerId: 'unknown' }, { ...summary, attentions: ['R18'] }], pageNumber: 3,
  }));
  const result = await searchBooks(source, '春&level=0', 2, options);
  const request = new URL(calls[0].url);
  assert.equal(request.origin + request.pathname, `${origin}/api/novel`);
  assert.equal(request.searchParams.get('query'), '春&level=0');
  assert.deepEqual(request.searchParams.getAll('level'), ['1']);
  assert.equal(request.searchParams.get('page'), '1');
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.books.map(item => item.bookUrl), [bookUrl]);
  assert.equal(calls[0].init.method, 'GET');
  assert.deepEqual(Object.keys(calls[0].init.headers), ['accept']);
});

test('checkBook counts real chapter rows, keeps their order and shares one catalogue per operation', async () => {
  const toc = Array.from({ length: 200 }, (_, index) => ({ chapterId: `ch-${index}`, titleJp: `第${index}話` }));
  const { calls, options } = fixture(url => {
    if (url === apiUrl) return { ...book, toc: [{ titleJp: '第一卷' }, ...toc.slice(0, 40), { titleJp: '第二卷' }, ...toc.slice(40)] };
    const item = toc.find(row => url === `${apiUrl}/chapter/${row.chapterId}`);
    return { ...item, novelTitleJp: book.titleJp, paragraphs: ['あ'], youdaoParagraphs: ['花'.repeat(1001)] };
  });
  const report = await checkBook(source, bookUrl, options);
  assert.equal(report.passed, true);
  assert.equal(report.book.totalChapters, 200);
  assert.equal(report.book.author, '一、二');
  assert.deepEqual(calls.map(call => call.url), [apiUrl, ...[0, 99, 199].map(index => `${apiUrl}/chapter/ch-${index}`)]);
});

test('aligned machine translations take priority, with a clearly identified Japanese fallback', async () => {
  const { options } = fixture(url => url === apiUrl ? book : {
    ...chapter, paragraphs: ['あ', 'い', 'う', '<图片>https://example.org/a.jpg'],
    sakuraParagraphs: ['春', '', '', ''], gptParagraphs: ['错位'], youdaoParagraphs: ['另译', '雨', '', ''],
  });
  const result = await getChapter(source, chapterUrl, options);
  assert.equal(result.chapter.content, '春\n雨\nう');
  assert.match(result.chapter.notice, /1 段.*日文/);
  assert.equal(result.chapter.validation.passed, false);
});

test('canonical book links, missing or locked chapters, and duplicate IDs are checked before a chapter request', async () => {
  const { calls, options } = fixture(() => ({ ...book, toc: [{ ...entry, locked: true }] }));
  for (const bad of [bookUrl + '?level=0', bookUrl.replace('https:', 'http:'), bookUrl.replace('/novel/', '/x/../novel/'), `${origin}/wenku/12`]) {
    await assert.rejects(() => getBook(source, bad, options), { code: 'INVALID_LIGHTNOVEL_URL' });
  }
  await assert.rejects(() => getChapter(source, chapterUrl + '%2f2', options), { code: 'INVALID_LIGHTNOVEL_URL' });
  assert.equal(calls.length, 0);
  await assert.rejects(() => getChapter(source, chapterUrl, options), { code: 'ACCESS_RESTRICTED' });
  await assert.rejects(() => getChapter(source, chapterUrl + '2', options), { code: 'CHAPTER_NOT_FOUND' });
  assert.deepEqual(calls.map(call => call.url), [apiUrl]);
  const duplicate = fixture(() => ({ ...book, toc: [entry, entry] }));
  await assert.rejects(() => getBook(source, apiUrl, duplicate.options), { code: 'UPSTREAM_FORMAT' });
});

test('mismatched titles and IDs, HTML, and login responses never become chapter content', async () => {
  for (const [body, code] of [
    [{ ...chapter, novelTitleJp: '別の本' }, 'UPSTREAM_FORMAT'],
    [{ ...chapter, titleJp: '別の章' }, 'UPSTREAM_FORMAT'],
    [{ ...chapter, chapterId: '2' }, 'UPSTREAM_FORMAT'],
    [{ ...chapter, sakuraParagraphs: ['请先登录', '花'.repeat(1200)] }, 'ACCESS_RESTRICTED'],
    [{ ...chapter, sakuraParagraphs: ['<html><body>错误</body></html>', '花'.repeat(1200)] }, 'INVALID_CONTENT'],
    [new Response('Forbidden', { status: 403 }), 'ACCESS_RESTRICTED'],
  ]) {
    const { options } = fixture(url => url === apiUrl ? book : body);
    await assert.rejects(() => getChapter(source, chapterUrl, options), { code });
  }
});
