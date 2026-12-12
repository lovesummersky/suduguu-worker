import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SourceError, getBuiltinSources, normalizeSource, importSources, validatePublicUrl,
  validateChapterContent, normalizeContent, parsePixivReference, parsePixivNovel,
  parsePixivSeries, searchBooks, getBook, getChapter, checkBook, handleSourceApi,
} from '../src/sources.js';

const validText = '春'.repeat(1001);
const publicDns = async () => ['104.16.123.96', '2606:4700::6810:7b60'];
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const custom = {
  schemaVersion: 1, name: '测试书源', type: 'json', baseUrl: 'https://books.readers.org',
  search: { url: '/api/search?q={{query}}&page={{page}}', items: 'data.books', fields: { title: 'name', author: 'writer', bookUrl: 'url' } },
  book: { url: '{{bookUrl}}', fields: { title: 'data.name', author: 'data.writer' }, chapters: { items: 'data.chapters', fields: { title: 'name', url: 'url' } } },
  chapter: { url: '{{chapterUrl}}', fields: { title: 'data.name', content: 'data.text' } },
};
const bookUrl = 'https://books.readers.org/book/1';
const chapterUrl = 'https://books.readers.org/chapter/1';

test('strictly more than 1000 Unicode non-whitespace code points are required', () => {
  const short = validateChapterContent('汉'.repeat(1000));
  assert.equal(short.passed, false);
  assert.equal(short.wordCount, 1000);
  assert.ok(short.issues.some(issue => issue.code === 'TOO_SHORT'));
  assert.equal(validateChapterContent('汉'.repeat(1001)).passed, true);
  assert.equal(validateChapterContent('汉'.repeat(1000) + ' \n\t\u3000').wordCount, 1000);
  const astral = validateChapterContent('𠮷'.repeat(1001));
  assert.equal(astral.passed, true);
  assert.equal(astral.wordCount, 1001);
  assert.equal(astral.readableCount, 1001);
});

test('invisible Unicode format and control characters cannot inflate the 1000-character boundary', () => {
  for (const suffix of ['\u200b'.repeat(3), '\u200c\u200d\u2060', '\u202a\u202c\u00ad', '\u0000\u0001\u0080']) {
    const validation = validateChapterContent('文'.repeat(999) + suffix);
    assert.equal(validation.wordCount, 999);
    assert.equal(validation.passed, false);
    assert.ok(validation.issues.some(issue => issue.code === 'TOO_SHORT'));
  }
  assert.equal(validateChapterContent('文'.repeat(998) + '\u200b\u200c\u200d').passed, false);
  assert.equal(validateChapterContent('文'.repeat(1000) + '\u200b').wordCount, 1000);
  assert.equal(validateChapterContent('文'.repeat(1001) + '\u200b').wordCount, 1001);
  assert.equal(validateChapterContent('文'.repeat(1001) + '\u202a').diagnostics.formatCount, 1);
});

test('anomalous replacement/private-use/control characters and common mojibake fail', () => {
  for (const [extra, code] of [['�', 'REPLACEMENT_CHARACTERS'], ['\ue000', 'PRIVATE_USE_CHARACTERS'], ['\u0000', 'CONTROL_CHARACTERS'], ['锟斤拷', 'POSSIBLE_MOJIBAKE'], ['Ã¤Ã¶', 'POSSIBLE_MOJIBAKE']]) {
    const result = validateChapterContent(validText + extra);
    assert.equal(result.passed, false, code);
    assert.ok(result.issues.some(issue => issue.code === code), code);
    assert.ok(result.preview.length > 0);
  }
  assert.equal(validateChapterContent('😀'.repeat(1100)).passed, false);
  assert.equal(validateChapterContent('1'.repeat(1100)).passed, false);
  assert.equal(validateChapterContent(validText + '\u200b'.repeat(100)).passed, false);
  assert.match(validateChapterContent(validText).fontNote, /不能保证/);
});

test('normalization extracts safe text, decodes Unicode entities and Pixiv markup', () => {
  assert.equal(normalizeContent('<p>春&amp;秋<br>夏&#x20bb7;</p><script>evil()</script><style>font-face</style>'), '春&秋\n夏𠮷');
  assert.equal(normalizeContent('[chapter:开篇][newpage][[rb:星空 > ほし]][pixivimage:123]', true), '开篇\n\n星空');
  assert.equal(normalizeContent('[uploadedimage:abc]正文', true), '正文');
});

test('builtins match all three imported source names and clearly mark unsupported manga', async () => {
  const original = [
    { bookSourceName: '🅿️ Pixiv 小说', bookSourceUrl: 'https://www.pixiv.net/novel', bookSourceType: 0, ruleContent: { content: '@js:java.ajax(url)' } },
    { bookSourceName: '🅿️ Pixiv 小说备用', bookSourceUrl: 'https://www.pixiv.net', bookSourceType: 0 },
    { bookSourceName: '🅿️ Pixiv 漫画', bookSourceUrl: 'https://www.pixiv.net/manga', bookSourceType: 2 },
  ];
  const builtin = getBuiltinSources().filter(source => source.type === 'pixiv' || source.id === 'pixiv-manga');
  assert.equal(builtin.length, 3);
  assert.deepEqual(builtin.map(source => source.name), original.map(source => source.bookSourceName));
  const imported = await importSources({ json: original });
  assert.equal(imported.sources.length, 3);
  assert.equal(new Set(imported.sources.map(source => source.id)).size, 3);
  assert.equal(imported.sources[0].compatibility.mode, 'native-pixiv');
  assert.ok(imported.sources[0].compatibility.restrictedRules.length > 0);
  assert.equal(imported.sources[2].compatibility.supported, false);
  assert.match(imported.sources[0].compatibility.issues.join(''), /不执行/);
});

test('Legado JavaScript is retained as unsupported compatibility information and never run', async () => {
  globalThis.__remoteSourceExecuted = false;
  const result = await importSources({ json: { bookSourceName: '脚本源', bookSourceUrl: 'https://novels.readers.org', searchUrl: '@js:globalThis.__remoteSourceExecuted = true; java.ajax(url)' } });
  assert.equal(result.sources[0].type, 'unsupported');
  assert.deepEqual(result.sources[0].compatibility.restrictedRules, ['searchUrl']);
  assert.equal(globalThis.__remoteSourceExecuted, false);
  await assert.rejects(() => getBook(result.sources[0], 'https://novels.readers.org/book/1'), error => error.code === 'UNSUPPORTED_SOURCE');
  delete globalThis.__remoteSourceExecuted;
});

test('URL validation rejects local/private literals, obfuscated IPv4, credentials and reserved names', () => {
  for (const url of ['http://books.readers.org', 'https://127.0.0.1', 'https://127.1', 'https://2130706433', 'https://0x7f000001', 'https://10.0.0.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://localhost', 'https://service.local', 'https://internal.test', 'https://foo.home', 'https://user:secret@books.readers.org', 'https://books.readers.org:8443']) {
    assert.throws(() => validatePublicUrl(url), error => error instanceof SourceError, url);
  }
  assert.equal(validatePublicUrl('/novel?id=1#hash', 'https://books.readers.org').href, 'https://books.readers.org/novel?id=1');
});

test('malicious JSON keys, unsafe templates, script paths and credential configuration are rejected', async () => {
  for (const raw of ['{"__proto__":{"polluted":true}}', '{"constructor":{"prototype":{"polluted":true}}}']) {
    await assert.rejects(() => importSources({ json: raw }), error => error.code === 'INVALID_SOURCE');
  }
  assert.equal({}.polluted, undefined);
  assert.throws(() => normalizeSource({ ...custom, chapter: { ...custom.chapter, url: 'https://evil.readers.org/{{chapterUrl}}' } }), error => error.code === 'UNSAFE_URL');
  assert.throws(() => normalizeSource({ ...custom, search: { ...custom.search, items: 'data.__proto__.books' } }), error => error.code === 'INVALID_SOURCE');
  assert.throws(() => normalizeSource({ ...custom, chapter: { ...custom.chapter, url: '@js:java.ajax(url)' } }), error => error.code === 'UNSUPPORTED_RULE');
  assert.throws(() => normalizeSource({ ...custom, headers: { Authorization: 'secret' } }), error => error.code === 'UNSUPPORTED_RULE');
  assert.throws(() => normalizeSource({ ...custom, chapter: { ...custom.chapter, url: '/chapter/{{unknown}}' } }), error => error.code === 'INVALID_SOURCE');
});

test('declarative source search maps fields and safely encodes user queries', async () => {
  let requested;
  const result = await searchBooks(custom, '春 & 秋', 2, { resolveHost: publicDns, fetch: async url => {
    requested = new URL(url);
    return json({ data: { books: [{ name: '书名', writer: '作者', url: '/book/1' }] } });
  } });
  assert.equal(requested.searchParams.get('q'), '春 & 秋');
  assert.equal(requested.searchParams.get('page'), '2');
  assert.equal(result.books[0].bookUrl, bookUrl);
  assert.equal(result.books[0].author, '作者');
});

test('declarative source reads real mapped book metadata and chapter body', async () => {
  const options = { resolveHost: publicDns, fetch: async url => url === bookUrl
    ? json({ data: { name: '真实作品', writer: '作者', chapters: [{ name: '正文', url: '/chapter/1' }] } })
    : json({ data: { name: '正文', text: `<p>${validText}</p>` } }) };
  const { book } = await getBook(custom, bookUrl, options);
  assert.equal(book.title, '真实作品');
  assert.equal(book.chapters[0].index, 1);
  assert.equal(book.chapters[0].url, chapterUrl);
  const { chapter } = await getChapter(custom, chapterUrl, options);
  assert.equal(chapter.content, validText);
  assert.equal(chapter.validation.passed, true);
  assert.equal(chapter.wordCount, 1001);
});

test('missing chapter URLs and cross-origin chapter links cannot silently become baseUrl', async () => {
  for (const url of [undefined, 'https://another.readers.org/chapter/1']) {
    await assert.rejects(() => getBook(custom, bookUrl, { resolveHost: publicDns, fetch: async () => json({ data: { name: '书', chapters: [{ name: '正文', url }] } }) }), error => ['INVALID_URL', 'UNSAFE_URL'].includes(error.code));
  }
});

test('missing chapters 100 and 200 remain uncovered and cannot make overall report pass', async () => {
  const report = await checkBook(custom, bookUrl, { resolveHost: publicDns, fetch: async url => url === bookUrl
    ? json({ data: { name: '只有一章', chapters: [{ name: '正文', url: '/chapter/1' }] } })
    : json({ data: { text: validText } }) });
  assert.equal(report.passed, false);
  assert.equal(report.status, 'incomplete');
  assert.deepEqual(report.results.map(result => result.status), ['passed', 'uncovered', 'uncovered']);
});

test('100 chapters still cannot cover chapter 200; 200 chapters are checked exactly at 1,100,200', async () => {
  for (const count of [100, 200]) {
    const requested = [];
    const report = await checkBook(custom, bookUrl, { resolveHost: publicDns, fetch: async url => {
      if (url === bookUrl) return json({ data: { name: '系列', chapters: Array.from({ length: count }, (_, i) => ({ name: `第${i + 1}章`, url: `/chapter/${i + 1}` })) } });
      requested.push(url);
      return json({ data: { text: validText } });
    } });
    assert.deepEqual(requested, [1, 100, ...(count === 200 ? [200] : [])].map(number => `https://books.readers.org/chapter/${number}`));
    assert.equal(report.passed, count === 200);
  }
});

test('one short or corrupt target chapter makes full check fail', async () => {
  const report = await checkBook(custom, bookUrl, { resolveHost: publicDns, fetch: async url => url === bookUrl
    ? json({ data: { name: '系列', chapters: Array.from({ length: 200 }, (_, i) => ({ name: `第${i + 1}章`, url: `/chapter/${i + 1}` })) } })
    : json({ data: { text: url.endsWith('/100') ? '春'.repeat(1000) : validText } }) });
  assert.equal(report.passed, false);
  assert.equal(report.status, 'failed');
  assert.deepEqual(report.results.map(result => result.status), ['passed', 'failed', 'passed']);
});

test('DNS resolution and every redirect are checked before fetching target', async () => {
  let requests = 0;
  await assert.rejects(() => getChapter(custom, chapterUrl, { resolveHost: async () => ['127.0.0.1'], fetch: async () => { requests++; return json({}); } }), error => error.code === 'UNSAFE_URL');
  assert.equal(requests, 0);
  await assert.rejects(() => importSources({ url: 'https://books.readers.org/source' }, { resolveHost: publicDns, fetch: async () => { requests++; return new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } }); } }), error => error.code === 'UNSAFE_URL');
  assert.equal(requests, 1);
  await assert.rejects(() => getChapter(custom, chapterUrl, { resolveHost: publicDns, fetch: async () => new Response(null, { status: 302, headers: { location: 'https://evil.readers.org/redirect' } }) }), error => error.code === 'UNSAFE_URL');
});

test('default fetch retains the global receiver for both DNS and upstream requests in workerd', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const source = { ...custom, baseUrl: 'https://books.fetch-context.org' };
  try {
    globalThis.fetch = function (url, init) {
      assert.equal(this, globalThis, 'runtime global fetch must retain its global receiver');
      assert.equal(init.redirect, 'manual', 'workerd supports manual redirects without extra compatibility flags');
      calls.push(url);
      if (new URL(url).hostname === 'cloudflare-dns.com') {
        return Promise.resolve(json({ Answer: [{ type: 1, data: '104.16.123.96' }] }));
      }
      return Promise.resolve(json({ data: { name: '正文', text: validText } }));
    };
    const result = await getChapter(source, 'https://books.fetch-context.org/chapter/1');
    assert.equal(result.chapter.validation.passed, true);
    assert.equal(calls.filter(url => new URL(url).hostname === 'cloudflare-dns.com').length, 2);
    assert.equal(calls.filter(url => new URL(url).hostname === 'books.fetch-context.org').length, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test('access-limited responses, captcha HTML and mapped login pages are never accepted as content', async () => {
  for (const status of [401, 403]) {
    await assert.rejects(() => getChapter(custom, chapterUrl, { resolveHost: publicDns, fetch: async () => new Response('denied', { status }) }), error => error.code === 'ACCESS_RESTRICTED' && error.details.upstreamStatus === status);
  }
  await assert.rejects(() => getChapter(custom, chapterUrl, { resolveHost: publicDns, fetch: async () => new Response('<title>Just a moment</title><div id="cf-chl-check">captcha</div>') }), error => error.code === 'ACCESS_RESTRICTED');
  await assert.rejects(() => getChapter(custom, chapterUrl, { resolveHost: publicDns, fetch: async () => json({ data: { text: `<html><title>登录</title><form>${validText}</form></html>` } }) }), error => error.code === 'ACCESS_RESTRICTED');
  const result = await getChapter(custom, chapterUrl, { resolveHost: publicDns, fetch: async () => json({ data: { text: '请先登录' + validText } }) });
  assert.equal(result.chapter.validation.passed, false);
  assert.ok(result.chapter.validation.issues.some(issue => issue.code === 'ACCESS_PAGE'));
});

test('response size limits apply to both content-length and streamed bodies', async () => {
  await assert.rejects(() => getChapter(custom, chapterUrl, { resolveHost: publicDns, fetch: async () => new Response('{}', { headers: { 'content-length': '9000000' } }) }), error => error.code === 'RESPONSE_TOO_LARGE');
  await assert.rejects(() => importSources({ url: 'https://books.readers.org/source' }, { resolveHost: publicDns, fetch: async () => new Response('x'.repeat(650_001)) }), error => error.code === 'RESPONSE_TOO_LARGE');
});

test('complete HTML error documents cannot pass as a long chapter', async () => {
  for (const text of [
    `<html><head><title>502 Bad Gateway</title></head><body><p>${'The upstream service is temporarily unavailable. Please try again in a few minutes. '.repeat(30)}</p></body></html>`,
    `<html><head><title>阅读网站</title></head><body>${validText}</body></html>`,
    'The upstream service is temporarily unavailable. '.repeat(40),
  ]) {
    await assert.rejects(() => getChapter(custom, chapterUrl, { resolveHost: publicDns, fetch: async () => json({ data: { text } }) }), error => error.code === 'INVALID_CONTENT');
  }
});

test('Pixiv references parse novels, series and numeric IDs while rejecting unrelated URLs', () => {
  assert.deepEqual(parsePixivReference('123'), { type: 'novel', id: '123' });
  assert.deepEqual(parsePixivReference('https://www.pixiv.net/novel/show.php?id=123'), { type: 'novel', id: '123' });
  assert.deepEqual(parsePixivReference('https://www.pixiv.net/novel/series/456'), { type: 'series', id: '456' });
  assert.throws(() => parsePixivReference('https://pixiv.net.evil.org/novel/show.php?id=123'), error => error.code === 'INVALID_PIXIV_URL');
  assert.throws(() => parsePixivReference('https://www.pixiv.net/users/123'), error => error.code === 'INVALID_PIXIV_URL');
});

test('Pixiv public content works with noLoginData metadata, but login and R18 restrictions fail', () => {
  const chapter = parsePixivNovel({ title: '作品', content: validText, xRestrict: 0, isLoginOnly: false, noLoginData: { breadcrumbs: {} } }, '123');
  assert.equal(chapter.validation.passed, true);
  assert.equal(chapter.content, validText);
  for (const body of [{ xRestrict: 1 }, { xRestrict: 2 }, { isLoginOnly: true }, { isMasked: true }, {}]) {
    assert.throws(() => parsePixivNovel({ title: '受限', ...body }, '123'), error => ['AGE_RESTRICTED', 'ACCESS_RESTRICTED'].includes(error.code));
  }
});

test('Pixiv series preserves unavailable chapter indices and refuses incomplete catalogues', () => {
  const book = parsePixivSeries({ title: '系列', total: 3, xRestrict: 0 }, [{ id: '10', title: '一', available: true }, { id: '11', title: '二', available: false }, { id: '12', title: '三', available: true }], '5');
  assert.equal(book.chapters.length, 3);
  assert.equal(book.chapters[1].index, 2);
  assert.equal(book.chapters[1].available, false);
  assert.equal(book.chapters[2].index, 3);
  assert.throws(() => parsePixivSeries({ total: 200 }, [{ id: '10' }], '5'), error => error.code === 'INCOMPLETE_TOC');
});

test('Pixiv adapters use exact safe GET endpoints and filter unknown/adult search results', async () => {
  const calls = [];
  const options = { resolveHost: publicDns, fetch: async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'manual');
    const path = new URL(url).pathname;
    if (path.includes('/search/')) return json({ error: false, body: { novel: { total: 3, data: [{ id: '1', title: '公开', xRestrict: 0 }, { id: '2', title: '限制', xRestrict: 1 }, { id: '3', title: '未知' }] } } });
    if (path.endsWith('/content_titles')) return json({ error: false, body: [{ id: '1', title: '第一章', available: true }] });
    if (path.endsWith('/series/5')) return json({ error: false, body: { title: '系列', total: 1 } });
    return json({ error: false, body: { title: '第一章', content: validText, xRestrict: 0 } });
  } };
  const results = await searchBooks('pixiv-novel', '猫', 1, options);
  assert.equal(results.books.length, 1);
  assert.equal(new URL(calls[0]).searchParams.get('mode'), 'safe');
  const { book } = await getBook('pixiv-novel', 'https://www.pixiv.net/novel/series/5', options);
  assert.equal(book.chapters.length, 1);
  assert.ok(calls.includes('https://www.pixiv.net/ajax/novel/series/5/content_titles'));
  const { chapter } = await getChapter('pixiv-novel', book.chapters[0].url, options);
  assert.equal(chapter.validation.passed, true);
});

test('API returns consistent errors without stacks and honors method/content-type boundaries', async () => {
  const notOurs = await handleSourceApi(new Request('https://reader.org/'));
  assert.equal(notOurs, null);
  const builtin = await handleSourceApi(new Request('https://reader.org/api/sources/builtin'));
  assert.equal((await builtin.json()).sources.length, 11);
  assert.equal(builtin.headers.get('cache-control'), 'no-store');
  const wrongMethod = await handleSourceApi(new Request('https://reader.org/api/sources/import'));
  assert.equal(wrongMethod.status, 405);
  const wrongType = await handleSourceApi(new Request('https://reader.org/api/sources/import', { method: 'POST', body: '{}' }));
  assert.equal(wrongType.status, 415);
  const invalid = await handleSourceApi(new Request('https://reader.org/api/sources/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' }));
  const failure = await invalid.json();
  assert.equal(failure.error.code, 'INVALID_JSON');
  assert.equal(failure.error.stack, undefined);
});

test('website discovery API uses safe HTML fetch and returns an importable source with sample evidence', async () => {
  const origin = 'https://novels.readers.org';
  const pages = new Map([
    [origin + '/', '<html><head><title>山间书库</title></head><body><form action="/find"><input name="q"></form><h3><a href="/book/7/">山中修行</a></h3></body></html>'],
    [origin + '/book/7/', '<html><body><h1>山中修行</h1><div id="list"><a href="1.html">第一章 入山</a><a href="2.html">第二章 修行</a></div></body></html>'],
    [origin + '/book/7/1.html', '<html><body><h1>第一章 入山</h1><div id="content"><p>' + validText + '</p></div></body></html>'],
    [origin + '/find?q=' + encodeURIComponent('山中修行'), '<html><body><h3><a href="/book/7/">山中修行</a></h3></body></html>'],
  ]);
  const calls = [];
  const options = { resolveHost: publicDns, fetch: async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'manual');
    assert.match(init.headers.accept, /text\/html/);
    assert.ok(pages.has(url), url);
    return new Response(pages.get(url), { headers: { 'content-type': 'text/html; charset=utf-8' } });
  } };
  const request = new Request('https://reader.org/api/sources/discover', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: origin + '/' }),
  });
  const response = await handleSourceApi(request, undefined, options);
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.discovery.status, 'ready');
  assert.equal(result.discovery.firstChapterWordCount, 1001);
  assert.equal(result.discovery.searchVerified, true);
  assert.equal(result.discovery.chapterCount, 2);
  const imported = await importSources({ json: result.sources });
  assert.deepEqual(imported.sources, result.sources);
  const report = await checkBook(result.sources[0], result.discovery.sampleBookUrl, options);
  assert.equal(report.passed, false, 'A validated first chapter must not imply chapters 100/200 exist');
  assert.equal(report.results[0].status, 'passed');
  assert.ok(report.results.slice(1).every(row => row.status === 'uncovered'));
  assert.ok(calls.length <= 6);
});

test('website discovery rejects extra fields and private destinations before retrieving a page', async () => {
  for (const payload of [{ url: 'https://novels.readers.org', cookie: 'session' }, { url: 'https://127.0.0.1' }, { url: '' }]) {
    const response = await handleSourceApi(new Request('https://reader.org/api/sources/discover', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    }), undefined, { resolveHost: publicDns, fetch: async () => assert.fail('Invalid input must not fetch') });
    assert.equal(response.status, 400);
    assert.ok((await response.json()).error.code);
  }
});

test('website discovery reports unsupported encodings and blocks cross-origin redirects', async () => {
  for (const [remote, expected] of [
    [new Response('<html><body>内容</body></html>', { headers: { 'content-type': 'text/html; charset=gbk' } }), 'UNSUPPORTED_ENCODING'],
    [new Response(null, { status: 302, headers: { location: 'https://another.readers.org/' } }), 'UNSAFE_URL'],
  ]) {
    let calls = 0;
    const response = await handleSourceApi(new Request('https://reader.org/api/sources/discover', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://novels.readers.org/' }),
    }), undefined, { resolveHost: publicDns, fetch: async () => { calls++; return remote; } });
    assert.equal((await response.json()).error.code, expected);
    assert.equal(calls, 1);
  }
});

test('new native sources preserve exported disabled state on import', async () => {
  const registered = getBuiltinSources().filter(source => ['github-catalog', 'huaben', 'jiuxiao', 'html'].includes(source.type));
  const { sources } = await importSources({ json: registered.map(source => ({ ...source, enabled: false })) });
  assert.equal(sources.length, registered.length);
  assert.ok(sources.every(source => source.enabled === false));
});

test('Linpx documentation links import both separate linpx.json entries without running scripts', async () => {
  const requests = [];
  const options = { resolveHost: publicDns, fetch: async url => {
    requests.push(url);
    return json([
      { bookSourceName: '🦊 Linpx', bookSourceUrl: 'https://furrynovel.ink', searchUrl: '@js:throw new Error("never run")' },
      { bookSourceName: '🐯 兽人小说站', bookSourceUrl: 'https://furrynovel.com', jsLib: 'throw new Error("never run")' },
    ]);
  } };
  const { sources } = await importSources({ url: 'https://pixivsource.pages.dev/Linpx' }, options);
  assert.deepEqual(requests, ['https://raw.githubusercontent.com/DowneyRem/PixivSource/main/linpx.json']);
  assert.deepEqual(sources.map(source => source.id), ['linpx-novel', 'furrynovel-novel']);
  assert.ok(sources.every(source => source.compatibility.supported === false));
  assert.ok(sources.every(source => !source.jsLib && !source.searchUrl));
  for (const source of sources) {
    await assert.rejects(() => getBook(source, 'https://linpx.ink/pn/26200191'), error => error.code === 'UNSUPPORTED_SOURCE');
  }
});
