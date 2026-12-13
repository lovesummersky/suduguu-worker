import test from 'node:test';
import assert from 'node:assert/strict';
import { SourceError, normalizeContent, validateChapterContent } from '../src/sources.js';
import { normalizeHtmlSource, getSuduguSource, discoverHtmlSource, getHtmlBook, getHtmlChapter, searchHtmlBooks } from '../src/html-source.js';

const ORIGIN = 'https://novels.readers.org';
const BOOK = ORIGIN + '/book/42/';
const CHAPTER = ORIGIN + '/book/42/1.html';
const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const prose = '春山暮雨，少年踏上漫长的修行之路。'.repeat(90);
const source = () => ({
  schemaVersion: 1, name: '合成小说站', type: 'html', baseUrl: ORIGIN,
  sampleBookUrl: BOOK,
  search: { url: ORIGIN + '/find?keyword={{query}}', links: 'h3 a' },
  book: { title: 'h1', author: '.author', description: '.des', chapters: '#list a' },
  chapter: { title: 'h1', content: '#content', nextPage: '.prenext a' },
});
const title = '第一章 远行';
const bookHtml = (extra = '') => page('合成作品', `<h1>合成作品</h1><p class="author">作者：山风</p><div class="des">作品简介</div>
  <div id="list"><a href="1.html">${title}</a><a href="2.html">上架感言</a><a href="3.html">第二章 入山</a></div>${extra}`);
const chapterHtml = (body = prose, extra = '', chapterTitle = title) => page(chapterTitle, `<h1>${chapterTitle}</h1><div id="content"><p>${body}</p><script>globalThis.executed = true</script><style>.evil{}</style></div>${extra}`);
const tocUrl = number => number === 1 ? BOOK : BOOK + `p-${number}.html`;
function tocHtml(number, total, entries, { previous, next, selected = number, bookTitle = '合成作品', author = '山风' } = {}) {
  const options = Array.from({ length: total }, (_, index) => `<option value="${index ? index + 1 : 'index-42'}"${index + 1 === selected ? ' selected="selected"' : ''}>第${index + 1}页</option>`).join('');
  const before = previous === undefined ? number > 1 ? `<a href="${tocUrl(number - 1)}#dir">上一页</a>` : '<span>上一页</span>' : previous;
  const after = next === undefined ? number < total ? `<a href="p-${number + 1}.html#dir">下一页</a>` : '<span>下一页</span>' : next;
  const anchors = entries.map(([url, label]) => `<a href="${url}">${label}</a>`).join('');
  return page(bookTitle, `<h1>${bookTitle}</h1><p class="author">作者：${author}</p><div id="list">${anchors}</div><div id="pages" class="pages">${before}<select id="pageSelect" onchange="neverExecute()">${options}</select>${after}</div>`);
}
const tocEntries = (start, count) => Array.from({ length: count }, (_, index) => [`${start + index}.html`, `第${start + index}章 修行`]);

function helpersFor(map, requested = []) {
  return {
    SourceError, normalizeContent, validateChapterContent,
    validatePublicUrl: (input, base) => {
      const url = new URL(input, base);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || /^(?:localhost|127\.)/.test(url.hostname)) throw new SourceError('UNSAFE_URL', '不安全网址', 400);
      url.hash = ''; return url;
    },
    fetchPage: async (url, options, origin) => {
      requested.push(url);
      assert.equal(new URL(url).origin, origin);
      assert.ok(!options.deadline || options.deadline > Date.now());
      if (!Object.hasOwn(map, url)) throw new SourceError('NOT_FOUND', '合成页面不存在', 404);
      const value = map[url];
      if (value instanceof Error) throw value;
      return typeof value === 'string' ? { text: value, url, contentType: 'text/html' } : value;
    },
  };
}
function discoveryMap() {
  return {
    [ORIGIN + '/']: page('合成小说站-在线阅读', '<a href="/search">搜索小说</a><h3><a href="/book/42/">合成作品</a></h3>'),
    [BOOK]: bookHtml(),
    [CHAPTER]: chapterHtml(),
    [ORIGIN + '/search']: page('搜索', '<form method="get" action="find"><input type="text" name="keyword"></form>'),
    [ORIGIN + '/find?keyword=' + encodeURIComponent('合成作品')]: page('搜索结果', '<h3><a href="/book/42/">合成作品</a></h3>'),
  };
}

test('HTML source discovery validates real search, preserves full TOC and reads only prose', async () => {
  const requested = [];
  const result = await discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(discoveryMap(), requested));
  assert.equal(result.sources.length, 1);
  const discovered = result.sources[0];
  assert.equal(discovered.type, 'html');
  assert.equal(discovered.compatibility.supported, true);
  assert.equal(discovered.compatibility.searchSupported, true);
  assert.equal(result.discovery.status, 'ready');
  assert.equal(result.discovery.searchVerified, true);
  assert.equal(result.discovery.sampleBookTitle, '合成作品');
  assert.equal(result.discovery.sampleBookUrl, BOOK);
  assert.equal(result.discovery.chapterCount, 3);
  assert.equal(result.discovery.firstChapterWordCount, validateChapterContent(prose).wordCount);
  assert.ok(requested.length <= 6, 'discovery caches the sample chapter fetch');
  assert.deepEqual(normalizeHtmlSource(JSON.parse(JSON.stringify(discovered)), helpersFor({})), discovered);
  const { book } = await getHtmlBook(discovered, BOOK, helpersFor(discoveryMap()));
  assert.deepEqual(book.chapters.map(ch => ch.title), [title, '上架感言', '第二章 入山']);
  assert.deepEqual(book.chapters.map(ch => ch.index), [1, 2, 3]);
  const { chapter } = await getHtmlChapter(discovered, CHAPTER, helpersFor(discoveryMap()));
  assert.equal(chapter.content, prose);
  assert.equal(chapter.validation.passed, true);
  assert.doesNotMatch(chapter.content, /executed|evil/);
});

test('HTML discovery does not pretend an unverified search is available', async () => {
  const map = discoveryMap();
  delete map[ORIGIN + '/search'];
  const result = await discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(map));
  assert.equal(result.discovery.status, 'partial');
  assert.equal(result.discovery.searchVerified, false);
  assert.equal(result.sources[0].search, null);
  assert.equal(result.sources[0].compatibility.searchSupported, false);
  await assert.rejects(() => searchHtmlBooks(result.sources[0], '关键词', 1, helpersFor(map)), error => error.code === 'SEARCH_NOT_AVAILABLE');
  const direct = await searchHtmlBooks(result.sources[0], BOOK, 1, helpersFor(map));
  assert.equal(direct.books[0].title, '合成作品');
});

test('discovery verifies a public GET search entry inside a hidden responsive menu', async () => {
  const map = discoveryMap(), requested = [];
  map[ORIGIN + '/'] = page('合成小说站', '<nav style="display:none"><a href="https://evil.readers.org/search">搜索小说</a><a href="/search">搜索小说</a></nav><h3><a href="/book/42/">合成作品</a></h3>');
  const result = await discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(map, requested));
  assert.equal(result.discovery.status, 'ready');
  assert.equal(result.discovery.searchVerified, true);
  assert.ok(requested.includes(ORIGIN + '/search'), 'the hidden menu entry is followed to its public GET form');
  assert.ok(requested.includes(ORIGIN + '/find?keyword=' + encodeURIComponent('合成作品')), 'the generated search template is verified with the sample title');
  assert.ok(requested.every(url => new URL(url).origin === ORIGIN));
});

test('hidden chapter text never contributes to the minimum content length', async () => {
  for (const attributes of ['hidden', 'aria-hidden="true"', 'style="display:none"', 'style="visibility:hidden"']) {
    const map = discoveryMap();
    map[CHAPTER] = chapterHtml('春'.repeat(600) + `<span ${attributes}>${'秋'.repeat(700)}</span>`);
    const result = await getHtmlChapter(source(), CHAPTER, helpersFor(map));
    assert.equal(result.chapter.content, '春'.repeat(600));
    assert.equal(result.chapter.wordCount, 600);
    assert.equal(result.chapter.validation.passed, false);
    await assert.rejects(() => discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(map)), error => error.code === 'SAMPLE_VALIDATION_FAILED' && error.details.wordCount === 600);
  }
});

test('search discovery verifies an exact-title redirect and retains support for result lists', async () => {
  const map = discoveryMap();
  const detail = bookHtml().replace('<h1>合成作品</h1>', `<div class="itemtxt"><h1><a href="${BOOK}">合成作品</a></h1></div>`);
  map[BOOK] = detail;
  map[ORIGIN + '/find?keyword=' + encodeURIComponent('合成作品')] = { text: detail, url: BOOK };
  const result = await discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(map));
  assert.equal(result.discovery.searchVerified, true);
  assert.equal(result.sources[0].search.links, '.itemtxt h3 a,.itemtxt h1 a');
  const query = '修仙';
  map[ORIGIN + '/find?keyword=' + encodeURIComponent(query)] = page('结果', `<div class="itemtxt"><h3><a href="${BOOK}">合成作品</a></h3></div>`);
  const search = await searchHtmlBooks(result.sources[0], query, 1, helpersFor(map));
  assert.equal(search.books.length, 1);
  assert.equal(search.books[0].bookUrl, BOOK);
});

test('search discovery selects the title rule when cover and unrelated same-book links appear first', async () => {
  const map = discoveryMap();
  const input = ORIGIN + '/find?keyword=' + encodeURIComponent('合成作品');
  map[input] = page('搜索结果', `<div class="itemtxt"><a href="${BOOK}"><img src="/cover.jpg" alt="合成作品"></a><a href="${BOOK}">作者：山风</a><h2><a href="${BOOK}">山风</a></h2><h3><a href="${BOOK}">合成作品</a></h3></div>`);
  const result = await discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(map));
  assert.equal(result.discovery.searchVerified, true);
  assert.equal(result.discovery.status, 'ready');
  assert.equal(result.sources[0].search.links, '.itemtxt h3 a,.itemtxt h1 a');
  const search = await searchHtmlBooks(result.sources[0], '合成作品', 1, helpersFor(map));
  assert.equal(search.books.length, 1);
  assert.equal(search.books[0].title, '合成作品');
});

test('an image-only content container cannot turn serialized HTML or alt text into chapter prose', async () => {
  const map = discoveryMap();
  map[CHAPTER] = page(title, `<h1>${title}</h1><div id="content"><img src="/page.jpg" alt="${'春'.repeat(1500)}"></div>`);
  await assert.rejects(() => getHtmlChapter(source(), CHAPTER, helpersFor(map)), error => error.code === 'EMPTY_CONTENT');
  await assert.rejects(() => discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(map)), error => error.code === 'UNRECOGNIZED_CONTENT');
});

test('DOM text extraction removes inline tags while preserving chapter paragraph and line breaks', async () => {
  const first = '春'.repeat(600), second = '秋'.repeat(650);
  const result = await getHtmlChapter(source(), CHAPTER, helpersFor({
    [CHAPTER]: page(title, `<h1>${title}</h1><div id="content"><p><b>${first}</b></p><p><i>${second}</i><br>终</p></div>`),
  }));
  assert.equal(result.chapter.content, first + '\n\n' + second + '\n终');
  assert.equal(result.chapter.wordCount, 1251);
  assert.equal(result.chapter.validation.passed, true);
  assert.doesNotMatch(result.chapter.content, /<[^>]+>/);
});

test('discovery skips incomplete directories and invalid first chapters before choosing a sample', async () => {
  const paginated = ORIGIN + '/book/40/', short = ORIGIN + '/book/41/', fourth = ORIGIN + '/book/43/';
  const requested = [];
  const result = await discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor({
    [ORIGIN + '/']: page('合成小说站', `<h3><a href="${paginated}">分页作品</a></h3><h3><a href="${short}">短篇作品</a></h3><h3><a href="${BOOK}">合成作品</a></h3><h3><a href="${fourth}">第四作品</a></h3>`),
    [paginated]: bookHtml('<a href="p-2.html#dir">下一页</a><select id="pageSelect"><option>1</option><option>2</option></select>'),
    [short]: bookHtml(),
    [short + '1.html']: chapterHtml('春'.repeat(1000)),
    [BOOK]: bookHtml(),
    [CHAPTER]: chapterHtml(),
  }, requested));
  assert.equal(result.discovery.sampleBookUrl, BOOK);
  assert.equal(result.discovery.firstChapterWordCount, validateChapterContent(prose).wordCount);
  assert.equal(result.discovery.warnings.filter(warning => warning.startsWith('已跳过候选作品')).length, 2);
  assert.ok(result.discovery.warnings.some(warning => warning.includes('目录存在分页')));
  assert.ok(result.discovery.warnings.some(warning => warning.includes('样例首章未通过')));
  assert.ok(!requested.includes(paginated + '1.html'), 'a paginated directory is rejected before fetching its first chapter');
  assert.ok(!requested.includes(fourth), 'discovery considers at most three book candidates');
  assert.equal(requested.length, 6);
});

test('all failed discovery candidates retain their specific reasons and do not try a fourth book', async () => {
  const paginated = ORIGIN + '/book/40/', missing = ORIGIN + '/book/41/', fourth = ORIGIN + '/book/43/';
  const requested = [];
  await assert.rejects(() => discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor({
    [ORIGIN + '/']: page('合成小说站', `<h3><a href="${paginated}">分页作品</a></h3><h3><a href="${missing}">丢失作品</a></h3><h3><a href="${BOOK}">短篇作品</a></h3><h3><a href="${fourth}">第四作品</a></h3>`),
    [paginated]: bookHtml('<a href="p-2.html">下一页</a>'),
    [BOOK]: bookHtml(),
    [CHAPTER]: chapterHtml('春'.repeat(1000)),
  }, requested)), error => {
    assert.equal(error.code, 'PAGINATED_TOC');
    assert.equal(error.status, 422);
    assert.deepEqual(error.details.candidates.map(item => item.code), ['PAGINATED_TOC', 'NOT_FOUND', 'SAMPLE_VALIDATION_FAILED']);
    assert.deepEqual(error.details.candidates.map(item => item.url), [paginated, missing, BOOK]);
    return true;
  });
  assert.ok(!requested.includes(fourth));
});

test('source normalization rejects scripts, credentials, hostile selectors and cross-origin templates', () => {
  const helpers = helpersFor({});
  for (const change of [
    { headers: { Cookie: 'session' } }, { cookie: 'secret' }, { loginUrl: ORIGIN + '/login' },
    { chapter: { title: 'h1', content: 'body' } },
    { chapter: { title: 'h1', content: 'div:has(*)' } },
    { chapter: { title: 'h1', content: '@js:evil()' } },
    { chapter: { title: 'h1', content: '#x'.repeat(100) } },
    { search: { url: 'https://another.readers.org/?q={{query}}', links: 'h3 a' } },
    { search: { url: ORIGIN + '/?q={{secret}}', links: 'h3 a' } },
    { search: { url: ORIGIN + '/?q={{query}}', links: 'h3 a', script: 'evil' } },
  ]) assert.throws(() => normalizeHtmlSource({ ...source(), ...change }, helpers), error => error instanceof SourceError);
  assert.equal(normalizeHtmlSource({ ...source(), book: { ...source().book, title: 'meta[property="og:novel:book_name"]' } }, helpers).book.title, 'meta[property="og:novel:book_name"]');
});

test('HTML search encodes query as one parameter and deduplicates result links', async () => {
  const query = '山风 & 秋? = +';
  const input = ORIGIN + '/find?keyword=' + encodeURIComponent(query);
  const requested = [];
  const result = await searchHtmlBooks(source(), query, 1, helpersFor({
    [input]: page('结果', '<h3><a href="/book/42/">合成作品</a></h3><h3><a href="/book/42/">重复</a></h3><h3><a href="https://evil.readers.org/book">外站</a></h3>'),
  }, requested));
  assert.equal(new URL(requested[0]).searchParams.get('keyword'), query);
  assert.equal(result.books.length, 1);
  assert.equal(result.books[0].bookUrl, BOOK);
});

test('same chapter pagination is merged before the strict 1000-character check', async () => {
  const first = '春'.repeat(600), second = '秋'.repeat(650);
  const next = ORIGIN + '/book/42/1-2.html';
  const result = await getHtmlChapter(source(), CHAPTER, helpersFor({
    [CHAPTER]: chapterHtml(first, '<div class="prenext"><a href="1-2.html">下一页</a></div>'),
    [next]: chapterHtml(second, '<div class="prenext"><a href="2.html">下一章</a></div>', title + '(2)'),
  }));
  assert.equal(result.chapter.wordCount, 1250);
  assert.equal(result.chapter.validation.passed, true);
  assert.equal(result.chapter.pageCount, 2);
  assert.equal(result.chapter.content, first + '\n\n' + second);
});

test('numeric extensionless chapter URLs only merge consecutive pages of the same book and chapter', async () => {
  const start = ORIGIN + '/121/113983';
  const first = href => chapterHtml('春'.repeat(600), `<div class="prenext"><a href="${href}">下一页</a></div>`);
  const result = await getHtmlChapter(source(), start, helpersFor({
    [start]: first('/121/113983-2'), [start + '-2']: chapterHtml('秋'.repeat(650), '', title + '(2)'),
  }));
  assert.equal(result.chapter.wordCount, 1250);
  assert.equal(result.chapter.pageCount, 2);
  for (const href of ['/121/113983-3', '/122/113983-2', '/121/113984-2', '/121/113983-2.html', '/121/113983-2?x=1']) {
    await assert.rejects(() => getHtmlChapter(source(), start, helpersFor({ [start]: first(href) })), { code: 'UNVERIFIED_CHAPTER_PAGINATION' });
  }
});

test('chapter pagination rejects cross-origin targets, different chapter identity, duplicate body and unconfirmed filename', async () => {
  const cases = [
    { href: 'https://evil.readers.org/1-2.html', code: 'UNSAFE_URL' },
    { href: '2.html', code: 'UNVERIFIED_CHAPTER_PAGINATION' },
    { href: '1-2.html', next: chapterHtml(prose, '', '第二章 入山(2)'), code: 'CHAPTER_IDENTITY_MISMATCH' },
    { href: '1-2.html', next: chapterHtml(prose, '', title + '(2)'), code: 'INCOMPLETE_CHAPTER' },
    { href: '1-2.html', next: { text: chapterHtml(prose, '', title + '(3)'), url: ORIGIN + '/book/42/1-3.html' }, code: 'UNVERIFIED_CHAPTER_PAGINATION' },
  ];
  for (const item of cases) {
    const map = { [CHAPTER]: chapterHtml(prose, `<div class="prenext"><a href="${item.href}">下一页</a></div>`) };
    if (item.next) map[ORIGIN + '/book/42/1-2.html'] = item.next;
    await assert.rejects(() => getHtmlChapter(source(), CHAPTER, helpersFor(map)), error => error.code === item.code);
  }
});

test('the first chapter redirect cannot change page number, extension, query or an unrecognized identity', async () => {
  const cases = [
    [CHAPTER, ORIGIN + '/book/42/1-2.html'],
    [CHAPTER, ORIGIN + '/book/42/1.xml'],
    [CHAPTER + '?edition=1', CHAPTER + '?edition=2'],
    [ORIGIN + '/chapters/first', ORIGIN + '/chapters/renamed'],
  ];
  for (const [input, redirected] of cases) {
    await assert.rejects(() => getHtmlChapter(source(), input, helpersFor({
      [input]: { text: chapterHtml(), url: redirected },
    })), error => error.code === 'INVALID_CONTENT');
  }
  const result = await getHtmlChapter(source(), CHAPTER, helpersFor({
    [CHAPTER]: { text: chapterHtml(), url: ORIGIN + '/book/42/1-1.html' },
  }));
  assert.equal(result.chapter.validation.passed, true, 'an equivalent first-page identity may be canonicalized');
  assert.equal(result.chapter.pageCount, 1);
});

test('a missing chapter page and the 12-page ceiling never return partial prose as success', async () => {
  await assert.rejects(() => getHtmlChapter(source(), CHAPTER, helpersFor({
    [CHAPTER]: chapterHtml(prose, '<div class="prenext"><a href="1-2.html">下一页</a></div>'),
  })), error => error.code === 'NOT_FOUND');
  const map = {};
  for (let number = 1; number <= 12; number++) {
    const url = number === 1 ? CHAPTER : ORIGIN + `/book/42/1-${number}.html`;
    map[url] = chapterHtml('春'.repeat(120) + number, `<div class="prenext"><a href="1-${number + 1}.html">下一页</a></div>`, title + (number === 1 ? '' : `(${number})`));
  }
  await assert.rejects(() => getHtmlChapter(source(), CHAPTER, helpersFor(map)), error => error.code === 'INCOMPLETE_CHAPTER');
});

test('HTML directory never drops special entries, follows external links or silently truncates pagination', async () => {
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: bookHtml('<a href="?page=2">下一页</a>'),
  })), error => error.code === 'PAGINATED_TOC');
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: bookHtml().replace('href="2.html"', 'href="https://evil.readers.org/2.html"'),
  })), error => error.code === 'UNSAFE_URL');
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: bookHtml().replace('href="2.html"', 'href="1.html"'),
  })), error => error.code === 'INVALID_TOC');
});

test('complete directory pagination merges all 1758 entries in original order including special entries', async () => {
  const first = tocEntries(1, 999), second = tocEntries(1000, 759), requested = [];
  first[62][1] = '上架感言';
  second[2][1] = '中奖编号';
  const { book } = await getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: tocHtml(1, 2, first),
    [tocUrl(2)]: tocHtml(2, 2, second),
  }, requested));
  assert.equal(book.totalChapters, 1758);
  assert.equal(book.tocPageCount, 2);
  assert.deepEqual(book.chapters.map(chapter => chapter.index), Array.from({ length: 1758 }, (_, index) => index + 1));
  assert.equal(book.chapters[62].title, '上架感言');
  assert.equal(book.chapters[1001].title, '中奖编号');
  assert.equal(book.chapters[999].url, BOOK + '1000.html');
  assert.equal(book.chapters.at(-1).url, BOOK + '1758.html');
  assert.deepEqual(requested, [BOOK, tocUrl(2)]);
});

test('discovery uses the same complete directory loader and caches its initial work page', async () => {
  const map = discoveryMap(), requested = [];
  map[BOOK] = tocHtml(1, 2, [['1.html', title], ['2.html', '上架感言']]);
  map[tocUrl(2)] = tocHtml(2, 2, [['3.html', '第二章 入山']]);
  const result = await discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(map, requested));
  assert.equal(result.discovery.status, 'ready');
  assert.equal(result.discovery.chapterCount, 3);
  assert.equal(result.discovery.tocPageCount, 2);
  assert.equal(requested.filter(url => url === BOOK).length, 1);
  assert.equal(requested.filter(url => url === tocUrl(2)).length, 1);
  assert.equal(result.sources[0].sampleBookUrl, BOOK);
});

test('a middle directory page is never mistaken for a complete first page', async () => {
  const requested = [];
  await assert.rejects(() => getHtmlBook(source(), tocUrl(2), helpersFor({
    [tocUrl(2)]: tocHtml(2, 2, tocEntries(4, 2)),
  }, requested)), error => error.code === 'INCOMPLETE_TOC' && error.message.includes('作品首页'));
  assert.deepEqual(requested, [tocUrl(2)]);
});

test('directory pagination rejects jump, loop, cross-book and cross-origin navigation before fetching it', async () => {
  for (const [href, code] of [
    ['p-3.html', 'INCOMPLETE_TOC'], ['p-1.html', 'INCOMPLETE_TOC'], [BOOK, 'INCOMPLETE_TOC'],
    [ORIGIN + '/book/43/p-2.html', 'INCOMPLETE_TOC'], ['https://evil.readers.org/book/42/p-2.html', 'UNSAFE_URL'],
  ]) {
    const requested = [];
    await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
      [BOOK]: tocHtml(1, 2, tocEntries(1, 3), { next: `<a href="${href}">下一页</a>` }),
    }, requested)), error => error.code === code);
    assert.deepEqual(requested, [BOOK]);
  }
});

test('directory page metadata, selected page, previous link and terminal link must agree', async () => {
  const first = tocHtml(1, 2, tocEntries(1, 3));
  const cases = [
    [tocHtml(2, 2, tocEntries(4, 2), { selected: 1 }), 'INCOMPLETE_TOC'],
    [tocHtml(2, 3, tocEntries(4, 2)), 'INCOMPLETE_TOC'],
    [tocHtml(2, 2, tocEntries(4, 2), { previous: '<span>上一页</span>' }), 'INCOMPLETE_TOC'],
    [tocHtml(2, 2, tocEntries(4, 2), { previous: '<a href="/book/43/">上一页</a>' }), 'INCOMPLETE_TOC'],
    [tocHtml(2, 2, tocEntries(4, 2), { next: '<a href="p-3.html">下一页</a>' }), 'INCOMPLETE_TOC'],
    [tocHtml(2, 2, tocEntries(4, 2), { bookTitle: '另一本作品' }), 'BOOK_IDENTITY_MISMATCH'],
    [tocHtml(2, 2, tocEntries(4, 2), { author: '另一位作者' }), 'BOOK_IDENTITY_MISMATCH'],
    [tocHtml(2, 2, tocEntries(4, 2)).replace('第2页', '第3页'), 'PAGINATED_TOC'],
    [bookHtml(), 'INCOMPLETE_TOC'],
  ];
  for (const [html, code] of cases) {
    await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({ [BOOK]: first, [tocUrl(2)]: html })), error => error.code === code);
  }
});

test('missing directory pages, redirects and repeated chapter links never return partial success', async () => {
  const first = tocHtml(1, 2, tocEntries(1, 3));
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({ [BOOK]: first })), error => error.code === 'NOT_FOUND');
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: tocHtml(1, 2, tocEntries(1, 3), { next: '<span>下一页</span>' }),
  })), error => error.code === 'INCOMPLETE_TOC');
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: first, [tocUrl(2)]: tocHtml(2, 2, [['3.html', '重复章节']]),
  })), error => error.code === 'INVALID_TOC');
  for (const redirect of [tocUrl(3), ORIGIN + '/book/43/p-2.html', 'https://evil.readers.org/book/42/p-2.html']) {
    await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
      [BOOK]: first, [tocUrl(2)]: { text: tocHtml(2, 2, tocEntries(4, 2)), url: redirect },
    })), error => ['INCOMPLETE_TOC', 'UNSAFE_URL'].includes(error.code));
  }
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: { text: first, url: ORIGIN + '/book/43/' },
  })), error => error.code === 'INCOMPLETE_TOC');
});

test('directory pagination enforces 12 pages and 10000 combined entries without truncating', async () => {
  const map = {}, requested = [];
  for (let number = 1; number <= 12; number++) map[tocUrl(number)] = tocHtml(number, 12, tocEntries(number, 1));
  const { book } = await getHtmlBook(source(), BOOK, helpersFor(map, requested));
  assert.equal(book.tocPageCount, 12);
  assert.equal(book.totalChapters, 12);
  assert.equal(requested.length, 12);
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: tocHtml(1, 13, tocEntries(1, 1)),
  })), error => error.code === 'TOC_PAGE_LIMIT');
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({
    [BOOK]: tocHtml(1, 2, tocEntries(1, 5001)),
    [tocUrl(2)]: tocHtml(2, 2, tocEntries(5002, 5000)),
  })), error => error.code === 'TOO_MANY_CHAPTERS');
});

test('a short or corrupt sample cannot produce an enabled book source', async () => {
  for (const body of ['春'.repeat(1000), '春'.repeat(1001) + '�', '春'.repeat(1001) + '\ue000']) {
    const map = discoveryMap(); map[CHAPTER] = chapterHtml(body);
    await assert.rejects(() => discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor(map)), error => error.code === 'SAMPLE_VALIDATION_FAILED');
  }
});

test('unknown sites, challenge pages and cross-origin redirects remain failures', async () => {
  await assert.rejects(() => discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor({ [ORIGIN + '/']: page('普通网站', '<h1>欢迎</h1><p>没有小说目录。</p>') })), error => error.code === 'UNRECOGNIZED_SITE');
  await assert.rejects(() => discoverHtmlSource({ url: ORIGIN + '/' }, helpersFor({ [ORIGIN + '/']: page('Just a moment', '<div>访问验证</div>') })), error => error.code === 'ACCESS_RESTRICTED');
  await assert.rejects(() => getHtmlBook(source(), BOOK, helpersFor({ [BOOK]: { text: bookHtml(), url: 'https://evil.readers.org/book/42/' } })), error => error.code === 'UNSAFE_URL');
});

test('Sudugu built-in is a plain normalized HTML configuration with stable id', () => {
  const builtin = getSuduguSource();
  const normalized = normalizeHtmlSource(builtin, helpersFor({}));
  assert.equal(normalized.id, 'sudugu520');
  assert.equal(normalized.chapter.content, '.con');
  assert.equal(normalized.chapter.nextPage, '.prenext a');
  assert.equal(normalized.sampleBookUrl, 'https://www.sudugu520.com/102/');
  assert.equal(normalized.compatibility.searchSupported, true);
});

test('Sudugu built-in search reads both h3 result lists and an h1 exact-match detail redirect', async () => {
  const builtin = getSuduguSource(), bookUrl = builtin.sampleBookUrl;
  const query = '苟在两界修仙';
  const input = builtin.search.url.replace('{{query}}', encodeURIComponent(query));
  for (const heading of ['h3', 'h1']) {
    const html = page('搜索', `<div class="itemtxt"><${heading}><a href="${bookUrl}">${query}</a></${heading}></div>`);
    const result = await searchHtmlBooks(builtin, query, 1, helpersFor({
      [input]: { text: html, url: heading === 'h1' ? bookUrl : input },
    }));
    assert.equal(result.books.length, 1);
    assert.equal(result.books[0].title, query);
    assert.equal(result.books[0].bookUrl, bookUrl);
  }
});
