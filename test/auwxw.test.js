import test from 'node:test';
import assert from 'node:assert/strict';
import { getAuwxwSource, normalizeAuwxwSource } from '../src/auwxw.js';
import { checkBook, getBook, getChapter, normalizeSource, searchBooks } from '../src/sources.js';

const source = getAuwxwSource();
const origin = 'https://www.auwxw.com';
const bookUrl = `${origin}/aubook/17.html`;
const chapterPath = index => `/auread/17_${index}.html`;
const back = '<a href="/aubook/17.html">山中</a>';
const detail = `<meta property="og:novel:book_name" content="山中">
  <meta property="og:novel:author" content="林舟">
  <a href="/auchapter/17.html">阅读目录</a>`;
const entry = number => `<span><a href="${chapterPath(number)}">第${number}章</a></span>`;
const body = '松'.repeat(1001);

function fixture(pages) {
  const calls = [];
  return {
    calls,
    resolveHost: async host => {
      assert.equal(host, 'www.auwxw.com');
      return ['93.184.216.34'];
    },
    fetch: async (url, init) => {
      assert.equal(init.method, 'GET');
      assert.ok(url.startsWith(origin + '/'));
      const path = url.slice(origin.length);
      calls.push(path);
      assert.ok(Object.hasOwn(pages, path), `Unexpected page ${path}`);
      return new Response(`<html><head></head><body>${pages[path]}</body></html>`, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  };
}

test('auwxw maps the public Legado origin to the fixed adapter and limits requests to canonical paths', async () => {
  const raw = { bookSourceUrl: origin, bookSourceName: '哎呦文学网', jsLib: 'remote()', header: 'arbitrary' };
  assert.deepEqual(normalizeSource(raw), source);
  assert.equal(normalizeAuwxwSource({ ...source, baseUrl: origin + '.example.org' }), null);
  const options = fixture({});
  for (const invalid of [bookUrl + '?x=1', bookUrl + '#toc', bookUrl.replace('/aubook/', '/a/../aubook/'), `https://www.auwxw.com.example.org/aubook/17.html`]) {
    await assert.rejects(getBook(source, invalid, options), { code: 'INVALID_AUWXW_URL' });
  }
  await assert.rejects(getChapter(source, bookUrl, options), { code: 'INVALID_AUWXW_URL' });
  assert.deepEqual(options.calls, []);
});

test('auwxw uses the real category pagination links and accepts only same-site book results', async () => {
  const result = `<div class="right_wid"><div class="margin0h5">
    <a href="/aubook/17.html" class="fonttext">山中</a><a href="/aulist/林舟.html">林舟</a>
    <a href="https://example.org/aubook/22.html" class="fonttext">站外</a>
    </div><div class="neirongh5">简介</div></div>`;
  const key = encodeURIComponent('修仙');
  const options = fixture({
    [`/aulist/${key}.html`]: result + `<a href="/aulist/topall_修仙_2.html">下一页</a>`,
    [`/aulist/topall_${key}_2.html`]: result,
  });
  const first = await searchBooks(source, '修仙', 1, options);
  assert.deepEqual(first.books, [{ title: '山中', author: '林舟', description: '简介', coverUrl: '', bookUrl }]);
  assert.equal(first.hasMore, true);
  assert.equal((await searchBooks(source, '修仙', 2, options)).hasMore, false);
});

test('auwxw checks directory positions 1/100/200 without counting the latest-chapter shortcut', async () => {
  const chapters = Array.from({ length: 200 }, (_, index) => entry(index + 1));
  const latest = `<span>最新章节：<a href="${chapterPath(200)}">第200章</a></span>`;
  const pages = { '/aubook/17.html': detail, '/auchapter/17.html': back + latest + chapters.join('') };
  for (const number of [1, 100, 200]) {
    pages[chapterPath(number)] = `${back}<h1 id="ChapterTitle">第${number}章</h1>
      <div id="Lab_Contents"><p id="txt_0">${body}</p><p></p><script>irrelevant()</script></div>页脚`;
  }
  const options = fixture(pages);
  const report = await checkBook(source, bookUrl, options);
  assert.equal(report.book.totalChapters, 200);
  assert.equal(report.passed, true);
  assert.deepEqual(report.results.map(item => item.chapter.title), ['第1章', '第100章', '第200章']);
  assert.ok(report.results.every(item => item.validation.wordCount === 1001));
});

test('auwxw rejects duplicate, foreign and incomplete catalogues and restricted or split chapter bodies', async () => {
  for (const [markup, code] of [
    [entry(1) + entry(1), 'INVALID_TOC'],
    [entry(1).replace('17_', '18_'), 'INVALID_TOC'],
    [entry(1) + '<a href="/more">下一页</a>', 'INCOMPLETE_TOC'],
    [`<span>最新章节：<a href="${chapterPath(2)}">第2章</a></span>` + entry(1), 'INCOMPLETE_TOC'],
  ]) {
    const options = fixture({ '/aubook/17.html': detail, '/auchapter/17.html': back + markup });
    await assert.rejects(getBook(source, bookUrl, options), { code });
  }
  for (const [markup, code] of [
    ['请先登录' + body, 'ACCESS_RESTRICTED'],
    [body + '<a href="/more">下一页</a>', 'INCOMPLETE_CHAPTER'],
    ['', 'INVALID_CONTENT'],
  ]) {
    const page = `${back}<h1 id="ChapterTitle">第一章</h1><div id="Lab_Contents">${markup}</div>`;
    const options = fixture({ [chapterPath(1)]: page });
    await assert.rejects(getChapter(source, origin + chapterPath(1), options), { code });
  }
});
