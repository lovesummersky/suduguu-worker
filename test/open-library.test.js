import test from 'node:test';
import assert from 'node:assert/strict';
import catalogue from '../src/open-library-catalog.json' with { type: 'json' };
import {
  getOpenLibrarySources, normalizeOpenLibrarySource, searchOpenLibrary,
  getOpenLibraryBook, getOpenLibraryChapter,
} from '../src/open-library.js';
import { SourceError, normalizeContent, validateChapterContent } from '../src/sources.js';

const sources = getOpenLibrarySources();
const myth = sources.find(source => source.id === 'github-classics-myth');
const history = sources.find(source => source.id === 'github-classics-history');
const cases = sources.find(source => source.id === 'github-classics-cases');
const ji = catalogue.find(book => book.title === '济公全传');
const readHelpers = fetchText => ({ fetchText, SourceError, normalizeContent, validateChapterContent });
const infoFor = book => ({ name: book.title, intro: book.intro, catalogues: book.chapters, catalogueTotal: book.chapters.length });

test('three reviewed GitHub catalogues preserve provenance, immutable revision and export/import identity', () => {
  assert.equal(sources.length, 3);
  assert.equal(new Set(sources.map(source => source.id)).size, 3);
  assert.ok(sources.every(source => source.license === 'MIT' && source.compatibility.supported));
  assert.equal(myth.exampleBookUrl, myth.sampleBookUrl);
  const tampered = { ...myth, baseUrl: 'https://evil.invalid', sourceUrl: 'https://evil.invalid', name: '冒充书源' };
  const normalized = normalizeOpenLibrarySource(tampered);
  assert.equal(normalized.name, myth.name);
  assert.equal(normalized.baseUrl, myth.baseUrl);
  assert.equal(normalized.sourceUrl, myth.sourceUrl);
  assert.equal(normalizeOpenLibrarySource({ ...myth, id: history.id }), null);
  assert.equal(normalizeOpenLibrarySource({ ...myth, catalogId: 'unknown' }), null);
  assert.equal(normalizeOpenLibrarySource({ ...myth, type: 'json' }), null);
  normalized.compatibility.limitations[0] = 'altered';
  assert.notEqual(getOpenLibrarySources()[1].compatibility.limitations[0], 'altered');
});

test('local catalogue search matches titles, authors and category without remote requests', async () => {
  const result = await searchOpenLibrary(myth, '济公', 1);
  assert.equal(result.books.length, 1);
  assert.equal(result.books[0].title, '济公全传');
  assert.match(result.books[0].bookUrl, /\/info\.json$/);
  assert.equal((await searchOpenLibrary(history, '罗贯中')).books[0].title, '三国演义');
  assert.equal((await searchOpenLibrary(cases, '谴责公案')).books.length, 2);
  assert.equal((await searchOpenLibrary(myth, '不存在')).books.length, 0);
  assert.equal((await searchOpenLibrary(myth, '济公', 2)).books.length, 0);
});

test('book catalogue preserves exact upstream order and reports count-field disagreement', async () => {
  const options = { deadline: 1234 };
  const calls = [];
  const helpers = readHelpers(async (url, passedOptions) => {
    calls.push(url);
    assert.equal(passedOptions, options);
    return JSON.stringify({ ...infoFor(ji), catalogueTotal: 12 });
  });
  const { book } = await getOpenLibraryBook(myth, myth.sampleBookUrl, helpers, options);
  assert.equal(calls.length, 1);
  assert.equal(book.totalChapters, 240);
  assert.equal(book.chapters[0].index, 1);
  assert.equal(book.chapters[99].title, ji.chapters[99]);
  assert.match(book.chapters[0].url, /\/0\.html$/);
  assert.match(book.chapters[99].url, /\/99\.html$/);
  assert.match(book.chapters[199].url, /\/199\.html$/);
  assert.ok(book.chapters.every(chapter => chapter.available));
  assert.match(book.notice, /真实目录的 240/);
});

test('malformed, incomplete and wrong-book metadata fail instead of creating a partial catalogue', async () => {
  for (const info of [
    '<html>Bad Gateway</html>', JSON.stringify({ ...infoFor(ji), name: '其他作品' }),
    JSON.stringify({ ...infoFor(ji), catalogues: ji.chapters.slice(1) }),
    JSON.stringify({ ...infoFor(ji), catalogues: ji.chapters.map((title, index) => index === 99 ? '' : title) }),
    JSON.stringify({ ...infoFor(ji), catalogues: [...ji.chapters].reverse() }),
  ]) {
    await assert.rejects(() => getOpenLibraryBook(myth, myth.sampleBookUrl, readHelpers(async () => info)), error => error.code === 'UPSTREAM_FORMAT');
  }
});

test('only registered source, revision, book and integer chapter URLs can trigger a fetch', async () => {
  let fetched = 0;
  const helpers = readHelpers(async () => { fetched++; return '<p>' + '文'.repeat(1001) + '</p>'; });
  const valid = myth.sampleBookUrl.replace(/info\.json$/, '199.html');
  const invalid = [
    valid.replace('https:', 'http:'), valid.replace('raw.githubusercontent.com', 'example.org'),
    valid.replace('/aecdc1a1b8153011f3446ebc5a0d89c3a24fc122/', '/master/'),
    valid.replace('/199.html', '/240.html'), valid.replace('/199.html', '/0199.html'),
    valid.replace('/199.html', '/-1.html'), valid.replace('/199.html', '/1.5.html'),
    valid + '?ignored=1', valid + '#fragment', valid.replace('/199.html', '/x/../199.html'),
    valid.replace('/199.html', '/x/%2e%2e/199.html'), history.sampleBookUrl.replace(/info\.json$/, '0.html'),
  ];
  for (const url of invalid) await assert.rejects(() => getOpenLibraryChapter(myth, url, helpers), error => error instanceof SourceError);
  await assert.rejects(() => getOpenLibraryBook(myth, history.sampleBookUrl, helpers), error => error.code === 'INVALID_BOOK_URL');
  assert.equal(fetched, 0);
  const { chapter } = await getOpenLibraryChapter(myth, valid, helpers);
  assert.equal(fetched, 1);
  assert.equal(chapter.title, ji.chapters[199]);
  assert.equal(chapter.validation.passed, true);
});

test('upstream HTML fragments become readable text while error pages and short bodies cannot pass', async () => {
  const url = myth.sampleBookUrl.replace(/info\.json$/, '0.html');
  const result = await getOpenLibraryChapter(myth, url, readHelpers(async () => `<p>${'文'.repeat(1001)}</p><script>unsafe()</script>`));
  assert.equal(result.chapter.wordCount, 1001);
  assert.equal(result.chapter.validation.passed, true);
  assert.doesNotMatch(result.chapter.content, /script|unsafe/);
  const short = await getOpenLibraryChapter(myth, url, readHelpers(async () => '<p>正文过短</p>'));
  assert.equal(short.chapter.validation.passed, false);
  for (const text of ['<!doctype html><html><body>' + 'Bad Gateway'.repeat(200) + '</body></html>', '<div class="cf-chl-test">' + '文'.repeat(2000) + '</div>']) {
    await assert.rejects(() => getOpenLibraryChapter(myth, url, readHelpers(async () => text)), error => error.code === 'INVALID_CONTENT');
  }
});
