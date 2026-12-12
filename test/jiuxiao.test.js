import test from 'node:test';
import assert from 'node:assert/strict';
import { getJiuxiaoSource, normalizeJiuxiaoSource, searchJiuxiao, getJiuxiaoBook, getJiuxiaoChapter } from '../src/jiuxiao.js';
import { SourceError, normalizeContent, validateChapterContent } from '../src/sources.js';

const origin = 'https://jiuxiaozw.com';
const source = getJiuxiaoSource();
const id = '111111111111111111111111';
const chapterId = index => index.toString(16).padStart(24, '0');
const bookUrl = `${origin}/book/${id}`;
const chapterUrl = index => `${origin}/api/chapters/${chapterId(index)}?bookId=${id}`;
const row = index => ({ id: chapterId(index), title: `原标题${index}`, chapter_number: index });
const body = '春'.repeat(1001);

function fixture({ rows = [row(1)], content = body, detail, catalog, chapter, search } = {}) {
  const calls = [];
  const helpers = {
    SourceError, normalizeContent, validateChapterContent,
    fetchText: async (url, options) => {
      calls.push({ url, options });
      if (url === `${origin}/api/books/${id}/detail`) return JSON.stringify(detail ?? { book: { id, title: '修仙作品', author: '作者', category: '仙侠' } });
      if (url.startsWith(`${origin}/api/books/${id}/catalog?`)) {
        const offset = Number(new URL(url).searchParams.get('offset'));
        return JSON.stringify(typeof catalog === 'function' ? catalog(offset) : catalog ?? { total: rows.length, offset, version: 'v1', rows: rows.slice(offset, offset + 2048) });
      }
      if (url.startsWith(`${origin}/api/chapters/`)) {
        const index = parseInt(url.split('/').at(-1), 16);
        return JSON.stringify(chapter ?? { id: chapterId(index), bookId: id, title: `原标题${index}`, chapter_number: index, content });
      }
      if (url.startsWith(`${origin}/api/books?`)) return JSON.stringify(search ?? [{ id, title: '修仙作品', author: '作者', description: '<p>公开简介</p>', category: '仙侠' }]);
      throw new Error('Unexpected request ' + url);
    },
  };
  return { calls, helpers };
}

test('jiuxiao has a fixed MIT identity and normalization discards executable rules and headers', () => {
  assert.equal(source.license, 'MIT');
  assert.equal(source.id, 'jiuxiao-public');
  assert.match(source.sourceUrl, /0bed91e06818597258271229ff9748e44b1df695/);
  assert.match(source.compatibility.limitations.join(' '), /错字/);
  assert.deepEqual(normalizeJiuxiaoSource({ ...source, name: 'fake', headers: { cookie: 'secret' }, ruleContent: '@js:eval(x)' }), source);
  assert.deepEqual(normalizeJiuxiaoSource({ bookSourceUrl: origin, bookSourceName: '九霄中文网', jsLib: 'remote()' }), source);
  for (const raw of [{ ...source, id: 'unknown' }, { ...source, baseUrl: 'https://example.org' }, { bookSourceUrl: origin + '/other' }, null, []]) {
    assert.equal(normalizeJiuxiaoSource(raw), null);
  }
});

test('jiuxiao uses encoded public keyword search and real xianxia/xuanhuan categories', async () => {
  const { calls, helpers } = fixture();
  const searched = await searchJiuxiao(source, '春&秋', 2, helpers);
  assert.equal(calls[0].url, `${origin}/api/books?q=%E6%98%A5%26%E7%A7%8B&limit=20&page=2`);
  assert.equal(searched.books[0].bookUrl, bookUrl);
  assert.equal(searched.books[0].description, '公开简介');
  for (const [query, category] of [['修仙', '仙侠'], ['仙侠', '仙侠'], ['玄幻', '玄幻']]) {
    const result = await searchJiuxiao(source, query, 1, helpers);
    assert.equal(new URL(calls.at(-1).url).searchParams.get('category'), category);
    assert.match(result.notice, new RegExp(category));
    assert.match(result.notice, /真实分类/);
    assert.equal(result.hasMore, false);
  }
});

test('jiuxiao reads every catalogue page and reuses only operation-local catalogue data', async () => {
  const rows = Array.from({ length: 2050 }, (_, i) => row(i + 1));
  const { calls, helpers } = fixture({ rows });
  const options = { deadline: Date.now() + 20000 };
  const { book } = await getJiuxiaoBook(source, bookUrl, helpers, options);
  assert.equal(book.totalChapters, 2050);
  assert.equal(book.chapters[2048].title, '原标题2049');
  assert.deepEqual(calls.filter(call => call.url.includes('/catalog?')).map(call => new URL(call.url).searchParams.get('offset')), ['0', '2048']);
  await Promise.all([getJiuxiaoChapter(source, chapterUrl(1), helpers, options), getJiuxiaoChapter(source, chapterUrl(100), helpers, options), getJiuxiaoChapter(source, chapterUrl(200), helpers, options)]);
  assert.equal(calls.filter(call => call.url.includes('/catalog?')).length, 2);
  assert.equal(calls.filter(call => call.url.includes('/api/chapters/')).length, 3);
});

test('jiuxiao preserves original array order and titles including unavailable entries', async () => {
  const { helpers } = fixture({ rows: [row(1), { ...row(2), title: '第99章 原始标题' }, { ...row(3), visibility: 'private' }] });
  const { book } = await getJiuxiaoBook(source, `${origin}/api/books/${id}/detail`, helpers);
  assert.equal(book.totalChapters, 3);
  assert.deepEqual(book.chapters.map(chapter => [chapter.index, chapter.available]), [[1, true], [2, true], [3, false]]);
  assert.equal(book.chapters[1].title, '第99章 原始标题');
  assert.equal(book.chapters[0].url, chapterUrl(1));
});

test('jiuxiao refuses incomplete, unstable, duplicate, reordered and oversized catalogues', async () => {
  const cases = [
    { total: 2, offset: 0, rows: [] },
    { total: 10001, offset: 0, rows: [row(1)] },
    { total: 2, offset: 1, rows: [row(1), row(2)] },
    { total: 2, offset: 0, rows: [row(1), row(1)] },
    { total: 2, offset: 0, rows: [row(2), row(1)] },
    { total: 2, offset: 0, rows: [row(1), row(3)] },
    { total: 1, offset: 0, rows: [{ ...row(1), bookId: chapterId(999) }] },
    offset => offset === 0 ? { total: 2, offset, version: 'v1', rows: [row(1)] } : { total: 2, offset, version: 'v2', rows: [row(2)] },
  ];
  for (const catalog of cases) {
    const { helpers } = fixture({ catalog });
    await assert.rejects(() => getJiuxiaoBook(source, bookUrl, helpers), error => ['INCOMPLETE_TOC', 'TOO_MANY_CHAPTERS', 'UPSTREAM_FORMAT'].includes(error.code));
  }
});

test('jiuxiao only accepts canonical fixed-origin URLs before making requests', async () => {
  const { calls, helpers } = fixture();
  for (const url of [bookUrl.replace('https:', 'http:'), bookUrl.replace('jiuxiaozw.com', 'jiuxiaozw.com.evil.org'), bookUrl + '?x=1', bookUrl + '#fragment', bookUrl.replace('https://', 'https://user@'), bookUrl.replace('/book/', '/x/../book/'), bookUrl.replace('jiuxiaozw.com/', 'jiuxiaozw.com:443/'), origin + '/api/books/not-an-id/detail']) {
    await assert.rejects(() => getJiuxiaoBook(source, url, helpers), error => error.code === 'INVALID_JIUXIAO_URL');
  }
  await assert.rejects(() => getJiuxiaoChapter(source, chapterUrl(1) + '?paid=false', helpers), error => error.code === 'INVALID_JIUXIAO_URL');
  await assert.rejects(() => getJiuxiaoChapter(source, chapterUrl(1).split('?')[0], helpers), error => error.code === 'INVALID_JIUXIAO_URL');
  assert.equal(calls.length, 0);
});

test('jiuxiao chapters must match payload identity and current real catalogue', async () => {
  const { helpers } = fixture();
  const { chapter } = await getJiuxiaoChapter(source, chapterUrl(1), helpers);
  assert.equal(chapter.wordCount, 1001);
  assert.equal(chapter.validation.passed, true);
  for (const chapter of [
    { id: chapterId(2), bookId: id, chapter_number: 1, title: '原标题1', content: body },
    { id: chapterId(1), bookId: 'not-id', chapter_number: 1, title: '原标题1', content: body },
    { id: chapterId(1), bookId: chapterId(999), chapter_number: 1, title: '原标题1', content: body },
    { id: chapterId(1), bookId: id, chapter_number: 2, title: '原标题1', content: body },
    { id: chapterId(1), bookId: id, chapter_number: 1, title: '另一个标题', content: body },
    { id: chapterId(1), bookId: id, chapter_number: 1, title: '原标题1', content: body, visibility: 'private' },
  ]) {
    const { helpers } = fixture({ chapter });
    await assert.rejects(() => getJiuxiaoChapter(source, chapterUrl(1), helpers), error => ['UPSTREAM_FORMAT', 'ACCESS_RESTRICTED'].includes(error.code));
  }
  const absent = fixture({ rows: [{ ...row(1), id: chapterId(2) }] });
  await assert.rejects(() => getJiuxiaoChapter(source, chapterUrl(1), absent.helpers), error => error.code === 'CHAPTER_NOT_FOUND');
  assert.ok(absent.calls.every(call => !call.url.includes('/api/chapters/')));
  const restricted = fixture({ rows: [{ ...row(1), visibility: 'private' }] });
  await assert.rejects(() => getJiuxiaoChapter(source, chapterUrl(1), restricted.helpers), error => error.code === 'ACCESS_RESTRICTED');
  assert.ok(restricted.calls.every(call => !call.url.includes('/api/chapters/')));
});

test('jiuxiao binds a chapter to the expected book rather than a payload-selected book', async () => {
  const foreignBook = '222222222222222222222222';
  const { calls, helpers } = fixture({ chapter: { id: chapterId(1), bookId: foreignBook, title: '原标题1', chapter_number: 1, content: body } });
  await assert.rejects(() => getJiuxiaoChapter(source, chapterUrl(1), helpers), error => error.code === 'UPSTREAM_FORMAT');
  assert.ok(calls[0].url.includes(`/api/books/${id}/catalog?`));
  assert.ok(calls.every(call => !call.url.includes(`/api/books/${foreignBook}/`)));
  assert.equal(calls[1].url, `${origin}/api/chapters/${chapterId(1)}`);
  assert.equal(new URL(calls[1].url).search, '');
});

test('jiuxiao rejects HTML/error/login payloads and reports short or corrupted Unicode bodies', async () => {
  for (const content of [`<!doctype html><p>${body}</p>`, `<html><body>${body}</body></html>`, '请先登录' + body, `<script src="/cdn-cgi/challenge-platform/a.js"></script>${body}`, 'Bad Gateway\n' + body]) {
    const { helpers } = fixture({ content });
    await assert.rejects(() => getJiuxiaoChapter(source, chapterUrl(1), helpers), error => ['INVALID_CONTENT', 'ACCESS_RESTRICTED'].includes(error.code));
  }
  for (const content of ['春'.repeat(1000), body + '\ufffd', body + '\ue000']) {
    const { helpers } = fixture({ content });
    const { chapter } = await getJiuxiaoChapter(source, chapterUrl(1), helpers);
    assert.equal(chapter.validation.passed, false);
  }
});
