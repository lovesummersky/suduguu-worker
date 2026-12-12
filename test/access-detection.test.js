import test from 'node:test';
import assert from 'node:assert/strict';
import { getChapter, discoverSource, handleSourceApi, checkBook } from '../src/sources.js';

const origin = 'https://books.access-check.org';
const bookUrl = `${origin}/book/1`;
const chapterUrl = `${origin}/chapter/1`;
const publicDns = async () => ['104.16.123.96'];
const body = '春'.repeat(1001);
const source = {
  schemaVersion: 1, name: '检测书源', type: 'json', baseUrl: origin,
  search: { url: '/search?q={{query}}', items: 'books', fields: { title: 'title', bookUrl: 'url' } },
  book: { url: '{{bookUrl}}', fields: { title: 'title' }, chapters: { items: 'chapters', fields: { title: 'title', url: 'url' } } },
  chapter: { url: '{{chapterUrl}}', fields: { title: 'title', content: 'content' } },
};
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const optionsFor = fetch => ({ resolveHost: publicDns, fetch });

test('Cloudflare challenge header takes priority on every status without reading or retrying', async () => {
  for (const status of [200, 403, 503, 429]) {
    let calls = 0, reads = 0;
    const options = optionsFor(async () => {
      calls++;
      return {
        status, ok: status === 200,
        headers: new Headers({ 'cf-mitigated': 'challenge' }),
        body: { cancel: async () => {}, getReader() { reads++; assert.fail('A header-confirmed challenge must not read its body'); } },
      };
    });
    await assert.rejects(() => getChapter(source, chapterUrl, options), error => {
      assert.equal(error.code, 'ACCESS_RESTRICTED');
      assert.deepEqual(error.details, { upstreamStatus: status, accessKind: 'challenge', provider: 'cloudflare', accessUrl: chapterUrl });
      return true;
    });
    assert.equal(calls, 1);
    assert.equal(reads, 0);
  }
});

test('a challenge header on a redirect prevents following its location', async () => {
  let calls = 0;
  await assert.rejects(() => getChapter(source, chapterUrl, optionsFor(async () => {
    calls++;
    return new Response(null, { status: 302, headers: { 'cf-mitigated': 'challenge', location: `${origin}/verification` } });
  })), error => error.code === 'ACCESS_RESTRICTED' && error.details.accessUrl === chapterUrl && error.details.upstreamStatus === 302);
  assert.equal(calls, 1);
});

test('generic forbidden responses remain restrictions rather than claiming a solvable challenge', async () => {
  for (const status of [401, 403]) {
    let calls = 0;
    await assert.rejects(() => getChapter(source, chapterUrl, optionsFor(async () => {
      calls++;
      return new Response('denied', { status });
    })), error => {
      assert.deepEqual(error.details, { upstreamStatus: status, accessKind: 'restricted', accessUrl: chapterUrl });
      return error.code === 'ACCESS_RESTRICTED';
    });
    assert.equal(calls, 1);
  }
});

test('ordinary rate limits and service errors retain their own error types without retrying', async () => {
  for (const [status, code] of [[429, 'RATE_LIMITED'], [503, 'UPSTREAM_ERROR']]) {
    let calls = 0;
    await assert.rejects(() => getChapter(source, chapterUrl, optionsFor(async () => {
      calls++;
      return new Response('unavailable', { status });
    })), error => error.code === code);
    assert.equal(calls, 1);
  }
});

test('the recovery link follows only the final validated same-origin redirect', async () => {
  const canonical = `${origin}/chapter/canonical`;
  const calls = [];
  await assert.rejects(() => getChapter(source, chapterUrl, optionsFor(async url => {
    calls.push(url);
    return url === chapterUrl
      ? new Response(null, { status: 302, headers: { location: canonical } })
      : new Response(null, { status: 403, headers: { 'cf-mitigated': 'challenge' } });
  })), error => error.code === 'ACCESS_RESTRICTED' && error.details.accessUrl === canonical);
  assert.deepEqual(calls, [chapterUrl, canonical]);
});

test('successful challenge HTML is detected before JSON or website discovery parsing', async () => {
  for (const html of [
    '<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>',
    '<html><head><title>网站</title></head><body><script src="/cdn-cgi/challenge-platform/script.js"></script></body></html>',
  ]) {
    for (const operation of [opts => getChapter(source, chapterUrl, opts), opts => discoverSource({ url: chapterUrl }, opts)]) {
      let calls = 0;
      await assert.rejects(() => operation(optionsFor(async () => {
        calls++;
        return new Response(html, { headers: { 'content-type': 'text/html' } });
      })), error => error.code === 'ACCESS_RESTRICTED' && error.details.accessKind === 'challenge' && error.details.accessUrl === chapterUrl);
      assert.equal(calls, 1);
    }
  }
});

test('novel text mentioning captcha, challenge-platform or Cloudflare is not itself a challenge', async () => {
  const content = `${body}\n主角提到了 captcha、challenge-platform、cf-chl- 和 Cloudflare 的故事。`;
  const { chapter } = await getChapter(source, chapterUrl, optionsFor(async () => json({ title: '第一章 captcha的故事', content })));
  assert.equal(chapter.validation.passed, true);
  assert.equal(chapter.content, content);
});

test('normal HTML pages may quote captcha words without blocking discovery', async () => {
  const page = '<html><head><title>阅读 captcha 的故事</title></head><body><h1>普通网页</h1><p>角色说 challenge-platform 和 cf-chl- 是咒语。</p></body></html>';
  await assert.rejects(() => discoverSource({ url: origin }, optionsFor(async () => new Response(page, { headers: { 'content-type': 'text/html' } }))), error => error.code === 'UNRECOGNIZED_SITE');
});

test('mapped verification HTML preserves a recoverable chapter URL', async () => {
  await assert.rejects(() => getChapter(source, chapterUrl, optionsFor(async () => json({ title: '章节', content: '<title>登录</title>' + body }))),
    error => error.code === 'ACCESS_RESTRICTED' && error.details.accessKind === 'restricted' && error.details.accessUrl === chapterUrl);
});

test('API errors expose structured recovery information without a stack or upstream body', async () => {
  const response = await handleSourceApi(new Request('https://reader.org/api/sources/chapter', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, chapterUrl }),
  }), undefined, optionsFor(async () => new Response('sensitive upstream body', { status: 403, headers: { 'cf-mitigated': 'challenge' } })));
  assert.equal(response.status, 502);
  const payload = await response.json();
  assert.equal(payload.error.code, 'ACCESS_RESTRICTED');
  assert.equal(payload.error.details.accessUrl, chapterUrl);
  assert.equal(payload.error.details.accessKind, 'challenge');
  assert.equal(payload.error.stack, undefined);
  assert.doesNotMatch(JSON.stringify(payload), /sensitive upstream body/);
});

test('chapter checks preserve access details and never treat a challenge as passing prose', async () => {
  const calls = [];
  const report = await checkBook(source, bookUrl, optionsFor(async url => {
    calls.push(url);
    if (url === bookUrl) return json({ title: '作品', chapters: Array.from({ length: 200 }, (_, index) => ({ title: `第${index + 1}章`, url: `/chapter/${index + 1}` })) });
    return new Response(null, { status: 403, headers: { 'cf-mitigated': 'challenge' } });
  }));
  assert.equal(report.passed, false);
  assert.equal(report.status, 'failed');
  assert.deepEqual(report.results.map(row => row.error.details.accessUrl), [1, 100, 200].map(number => `${origin}/chapter/${number}`));
  assert.ok(report.results.every(row => row.status === 'error' && row.error.details.accessKind === 'challenge'));
  assert.equal(new Set(calls).size, calls.length, 'Neither chapter nor catalogue requests should be retried');
});
