import test from 'node:test';
import assert from 'node:assert/strict';
import { getHuabenSource, normalizeHuabenSource, searchHuaben, getHuabenBook, getHuabenChapter } from '../src/huaben.js';
import { SourceError, normalizeContent, validateChapterContent } from '../src/sources.js';

const source = getHuabenSource();
const web = 'https://www.ihuaben.com';
const cdn = 'https://cdncn.ihuaben.com';
const bookUrl = `${web}/book/123.html`;
const body = '春'.repeat(1001);
const meta = '<meta content="测试&amp;作品" property="og:novel:book_name"><meta property="og:novel:author" content="作者"><meta property="og:description" content="公开简介">';
const entry = (id, type = 'FREE') => ({ bookId: 123, chapterId: id, updateTime: 1700000000000, title: `章节${id}`, chapterType: type, status: 'PUBLISHED' });
const chapterUrl = id => `${cdn}/cdn/chapter/123/${id}/1700000000000`;

function fixtures({ entries = [entry(1)], content = body, chapterData, tocData, searchData, html = meta } = {}) {
  const calls = [];
  const helpers = {
    SourceError, normalizeContent, validateChapterContent,
    fetchText: async (url, options) => {
      calls.push({ url, options });
      if (url === bookUrl) return html;
      if (url.startsWith(`${cdn}/cdn/chapters/123/`)) return JSON.stringify(tocData ?? { code: 0, modelData: { chapters: entries } });
      if (url.startsWith(`${cdn}/cdn/chapter/`)) return JSON.stringify(chapterData ?? { code: 0, modelData: { content } });
      if (url.startsWith(`${web}/app/search?`)) return JSON.stringify(searchData ?? { code: 0, pageUtil: { pageList: [{ bookid: 123, bookname: '测试作品', authorname: '作者', bookinfo: '<p>简介</p>' }], hasNextPage: 'true' } });
      throw new Error('Unexpected fetch ' + url);
    },
  };
  return { calls, helpers };
}

test('huaben registration is fixed and rejects unknown native sources', () => {
  assert.equal(source.license, 'MIT');
  assert.equal(normalizeHuabenSource({ type: 'huaben', id: 'huaben-public', baseUrl: web, headers: { cookie: 'ignored' } }).baseUrl, web);
  assert.equal(normalizeHuabenSource({ type: 'huaben', id: 'unknown', baseUrl: web }), null);
  assert.equal(normalizeHuabenSource({ type: 'huaben', id: source.id, baseUrl: 'https://evil.com' }), null);
  const imported = normalizeHuabenSource({ bookSourceUrl: web + '#🎃', bookSourceName: '话本小说', ruleContent: { content: '@js:evil()' } });
  assert.equal(imported.id, 'huaben-public');
  assert.equal(imported.ruleContent, undefined);
  assert.equal(imported.headers, undefined);
});

test('huaben search uses a fixed encoded GET endpoint and maps public metadata', async () => {
  const { helpers, calls } = fixtures();
  const result = await searchHuaben(source, '春&秋', 2, helpers, { deadline: 123 });
  assert.equal(calls[0].url, `${web}/app/search?indexName=book&keyword=%E6%98%A5%26%E7%A7%8B&page=2`);
  assert.equal(calls[0].options.deadline, 123);
  assert.equal(result.books[0].bookUrl, bookUrl);
  assert.equal(result.books[0].description, '简介');
  assert.equal(result.hasMore, true);
});

test('huaben preserves original chapter indices including non-free and unpublished chapters', async () => {
  const entries = [entry(1), entry(2, 'VIP'), { ...entry(3), status: 'DRAFT' }, entry(4)];
  const { helpers } = fixtures({ entries });
  const { book } = await getHuabenBook(source, bookUrl, helpers);
  assert.equal(book.title, '测试&作品');
  assert.equal(book.totalChapters, 4);
  assert.deepEqual(book.chapters.map(item => [item.index, item.available]), [[1, true], [2, false], [3, false], [4, true]]);
});

test('huaben chapter first verifies the live catalogue and applies shared validation', async () => {
  const { helpers, calls } = fixtures();
  const { chapter } = await getHuabenChapter(source, chapterUrl(1), helpers);
  assert.match(calls[0].url, /\/cdn\/chapters\/123\/\d+$/);
  assert.equal(calls[1].url, chapterUrl(1));
  assert.equal(chapter.validation.passed, true);
  assert.equal(chapter.wordCount, 1001);
});

test('huaben refuses non-FREE and unpublished chapters before requesting content', async () => {
  for (const restricted of [entry(1, 'VIP'), entry(1, 'UNKNOWN'), { ...entry(1), status: 'DRAFT' }]) {
    const { helpers, calls } = fixtures({ entries: [restricted] });
    await assert.rejects(() => getHuabenChapter(source, chapterUrl(1), helpers), error => error.code === 'ACCESS_RESTRICTED');
    assert.equal(calls.length, 1);
  }
});

test('huaben rejects tampered timestamps and chapters missing from the real catalogue', async () => {
  const { helpers, calls } = fixtures();
  await assert.rejects(() => getHuabenChapter(source, chapterUrl(1).replace('1700000000000', '1700000000001'), helpers), error => error.code === 'INVALID_CHAPTER_URL');
  await assert.rejects(() => getHuabenChapter(source, chapterUrl(999), helpers), error => error.code === 'CHAPTER_NOT_FOUND');
  assert.ok(calls.every(call => call.url.includes('/cdn/chapters/')));
});

test('huaben rejects offsite, userinfo, query and malformed URLs before fetching', async () => {
  const { helpers, calls } = fixtures();
  for (const url of ['https://evil.com/book/123.html', `${web}/book/123.html?x=1`, 'https://secret@www.ihuaben.com/book/123.html', `${web}/app/search`]) {
    await assert.rejects(() => getHuabenBook(source, url, helpers), error => error.code === 'INVALID_HUABEN_URL');
  }
  await assert.rejects(() => getHuabenChapter(source, `${cdn}/cdn/chapter/123/1/1700000000000?paid=false`, helpers), error => error.code === 'INVALID_HUABEN_URL');
  assert.equal(calls.length, 0);
});

test('huaben error JSON, missing body and login text cannot pass validation', async () => {
  for (const chapterData of [{ code: 1, msg: 'Error' }, { code: 0, modelData: {} }]) {
    const { helpers } = fixtures({ chapterData });
    await assert.rejects(() => getHuabenChapter(source, chapterUrl(1), helpers), error => ['HUABEN_ERROR', 'ACCESS_RESTRICTED'].includes(error.code));
  }
  const { helpers } = fixtures({ content: '请先登录' + body });
  await assert.rejects(() => getHuabenChapter(source, chapterUrl(1), helpers), error => error.code === 'ACCESS_RESTRICTED');
});

test('huaben rejects full HTML documents before normalization while preserving ordinary paragraph content', async () => {
  for (const content of [
    `<html><body>${body}</body></html>`,
    `<!DOCTYPE html><p>${body}</p>`,
    `  <HEAD><title>Story</title></HEAD>${body}`,
    `<!-- cached -->\n<BODY>${body}</BODY>`,
  ]) {
    const { helpers } = fixtures({ content });
    helpers.normalizeContent = () => { throw new Error('Full document must be rejected before normalization'); };
    await assert.rejects(() => getHuabenChapter(source, chapterUrl(1), helpers), error => error.code === 'INVALID_CONTENT');
  }
  const { helpers } = fixtures({ content: `<p>${body}</p><p>第二段<br>正文</p>` });
  const { chapter } = await getHuabenChapter(source, chapterUrl(1), helpers);
  assert.equal(chapter.validation.passed, true);
  assert.equal(chapter.content, body + '\n\n第二段\n正文');
});

test('huaben rejects challenge markers and error pages concealed in successful JSON content', async () => {
  for (const [content, code] of [
    [`<script src="/cdn-cgi/challenge-platform/script.js"></script>${body}`, 'ACCESS_RESTRICTED'],
    [`<div class="g-recaptcha"></div>${body}`, 'ACCESS_RESTRICTED'],
    [`<title>Login to continue</title>${body}`, 'ACCESS_RESTRICTED'],
    [`<p>请先登录</p>${body}`, 'ACCESS_RESTRICTED'],
    [`<title>502 Bad Gateway</title>${body}`, 'INVALID_CONTENT'],
    [`Bad Gateway\n${body}`, 'INVALID_CONTENT'],
    [`<p>503 Service Unavailable</p>${body}`, 'INVALID_CONTENT'],
  ]) {
    const { helpers } = fixtures({ content });
    await assert.rejects(() => getHuabenChapter(source, chapterUrl(1), helpers), error => error.code === code);
  }
});

test('huaben 1000 characters exactly fails and image placeholders cannot inflate body length', async () => {
  const { helpers } = fixtures({ content: '春'.repeat(1000) + '[img:some-image.png]' });
  const { chapter } = await getHuabenChapter(source, chapterUrl(1), helpers);
  assert.equal(chapter.wordCount, 1000);
  assert.equal(chapter.validation.passed, false);
});

test('huaben rejects duplicate or wrong-book catalogue entries and metadata-less pages', async () => {
  for (const entries of [[entry(1), entry(1)], [{ ...entry(1), bookId: 456 }]]) {
    const { helpers } = fixtures({ entries });
    await assert.rejects(() => getHuabenBook(source, bookUrl, helpers), error => error.code === 'UPSTREAM_FORMAT');
  }
  const { helpers } = fixtures({ html: '<html><title>Sign in</title></html>' });
  await assert.rejects(() => getHuabenBook(source, bookUrl, helpers), error => error.code === 'UPSTREAM_FORMAT');
});
