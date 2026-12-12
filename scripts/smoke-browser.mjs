// Read-only deployment checks using synthetic snapshots, never the source site.
// Usage: node scripts/smoke-browser.mjs <baseURL>
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';

let target;
try {
  target = new URL(process.argv[2]);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error();
} catch {
  console.error('Usage: node scripts/smoke-browser.mjs <baseURL>');
  process.exit(2);
}
const origin = target.origin;
const SOURCE_ORIGIN = 'https://www.69shuba.com';
const BOOK = SOURCE_ORIGIN + '/book/88724/';
const CHAPTER = SOURCE_ORIGIN + '/txt/88724/1';
const check = (condition, message) => { if (!condition) throw new Error(message); };
const fetchLocal = (pathname, init = {}) => {
  const url = new URL(pathname, origin);
  check(url.origin === origin, 'Smoke checks may only request the supplied deployment');
  return fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(15000) });
};
const post = async (action, payload) => {
  const response = await fetchLocal('/api/sources/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  check(/^application\/json\b/i.test(response.headers.get('content-type') || ''), action + ': expected JSON response');
  check(response.headers.get('cache-control') === 'no-store', action + ': API response must not be cached');
  return { response, data: await response.json() };
};
const expectSuccess = result => {
  check(result.response.ok && !result.data.error, 'Expected success, received ' + (result.data.error?.code || result.response.status));
  return result.data;
};
let sourcePromise;
const getSource = () => sourcePromise ??= post('browser', { operation: 'source' }).then(expectSuccess).then(data => data.source);
const snapshot = (url, text) => ({ url, text, status: 200, contentType: 'text/html; charset=utf-8' });
const html = (title, body) => `<!doctype html><html><head><meta charset="GBK"><title>${title}</title></head><body>${body}</body></html>`;
const chapterHtml = content => html('合成验收章节', `<div class="txtnav"><h1>合成验收第一章</h1><div class="txtinfo">元数据${'噪'.repeat(100)}</div><div id="txtright">广告${'噪'.repeat(100)}</div><p>${content}</p></div>`);
const parseChapter = async content => post('browser', {
  operation: 'chapter', source: await getSource(), chapterUrl: CHAPTER, snapshots: [snapshot(CHAPTER, chapterHtml(content))],
});

const checks = [
  ['page entry, script order and CSP', async () => {
    for (const pathname of ['/', '/sources', '/book?' + new URLSearchParams({ source: 'browser-smoke', url: BOOK })]) {
      const response = await fetchLocal(pathname);
      check(response.status === 200 && /^text\/html\b/i.test(response.headers.get('content-type') || ''), pathname + ': expected HTML');
      const body = await response.text();
      check(body.includes('id="browser-assist"') && body.includes('id="browser-connect"') && body.includes('href="/browser-helper.zip"'), pathname + ': helper setup entry missing');
      const scripts = [...body.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map(match => match[1]);
      check(scripts.indexOf('/browser-client.js') >= 0 && scripts.indexOf('/browser-client.js') < scripts.indexOf('/sources-client.js'), pathname + ': browser client must precede source client');
      check(scripts.every(src => src.startsWith('/') && !src.startsWith('//')), pathname + ': unexpected remote script');
      const policy = response.headers.get('content-security-policy') || '';
      check(/(?:^|;)\s*script-src 'self'\s*(?:;|$)/.test(policy), pathname + ': script policy must remain self only');
      check(/(?:^|;)\s*connect-src 'self'\s*(?:;|$)/.test(policy), pathname + ': connection policy must remain self only');
      check(/frame-ancestors 'none'/.test(policy) && response.headers.get('x-frame-options') === 'DENY', pathname + ': frame protection missing');
    }
    return { pages: 3, evidence: 'deployment assets' };
  }],
  ['client assets MIME and syntax', async () => {
    for (const pathname of ['/browser-client.js', '/sources-client.js']) {
      const response = await fetchLocal(pathname);
      check(response.status === 200 && /^text\/javascript\b/i.test(response.headers.get('content-type') || ''), pathname + ': incorrect JavaScript MIME');
      check(response.headers.get('x-content-type-options') === 'nosniff', pathname + ': nosniff missing');
      const body = await response.text();
      check(body.length > 100, pathname + ': script empty');
      new Script(body, { filename: pathname });
    }
    return { scripts: 2 };
  }],
  ['helper ZIP magic and current package bytes', async () => {
    // Read the current generated module at check time; never print its archive.
    const moduleText = await readFile(new URL('../src/browser-extension-package.js', import.meta.url), 'utf8');
    const encoded = moduleText.match(/export const browserExtensionBase64\s*=\s*("[A-Za-z0-9+/=]+")\s*;/)?.[1];
    check(encoded, 'Generated helper archive is missing');
    const expected = Buffer.from(JSON.parse(encoded), 'base64');
    const response = await fetchLocal('/browser-helper.zip');
    check(response.status === 200 && /^application\/zip\b/i.test(response.headers.get('content-type') || ''), 'ZIP GET has incorrect status or MIME');
    check(/attachment;\s*filename="[^"\r\n]+\.zip"/.test(response.headers.get('content-disposition') || ''), 'ZIP download filename missing');
    check(response.headers.get('x-content-type-options') === 'nosniff', 'ZIP nosniff missing');
    const actual = Buffer.from(await response.arrayBuffer());
    check(actual.length > 4 && actual.readUInt32LE(0) === 0x04034b50, 'ZIP local-file signature missing');
    check(actual.equals(expected), 'Deployed ZIP differs from the current generated local package');
    return { bytes: actual.length, sha256: createHash('sha256').update(actual).digest('hex') };
  }],
  ['helper ZIP HEAD and mutation rejection', async () => {
    const head = await fetchLocal('/browser-helper.zip', { method: 'HEAD' });
    check(head.status === 200 && /^application\/zip\b/i.test(head.headers.get('content-type') || ''), 'ZIP HEAD has incorrect status or MIME');
    check((await head.arrayBuffer()).byteLength === 0, 'ZIP HEAD returned a body');
    const postResponse = await fetchLocal('/browser-helper.zip', { method: 'POST', body: '{}' });
    check(postResponse.status === 405 && postResponse.headers.get('allow') === 'GET, HEAD', 'ZIP POST must reject mutation methods');
    await postResponse.arrayBuffer();
    return { head: 200, post: 405 };
  }],
  ['browser source configuration', async () => {
    const source = await getSource();
    check(source?.type === 'html' && source.transport === 'browser' && source.baseUrl === SOURCE_ORIGIN, 'Expected declared browser HTML source');
    check(source.compatibility?.supported === true && source.compatibility.mode === 'browser-html', 'Browser source compatibility missing');
    check(source.search === null && source.book?.chapters === '#catalog li a' && source.chapter?.content === '.txtnav', 'Browser source rules changed');
    check(source.chapter.exclude?.includes('h1') && source.chapter.exclude.includes('.txtinfo'), 'Chapter metadata exclusion missing');
    check(!Object.keys(source).some(key => /cookie|authorization|login|headers/i.test(key)), 'Browser configuration must not contain credentials or request headers');
    return { id: source.id, transport: source.transport, supported: true };
  }],
  ['missing snapshot requests canonical directory', async () => {
    const result = await post('browser', { operation: 'book', source: await getSource(), bookUrl: SOURCE_ORIGIN + '/book/88724.htm', snapshots: [] });
    check(result.response.status === 409 && result.data.error?.code === 'BROWSER_PAGE_REQUIRED', 'Missing snapshot must return BROWSER_PAGE_REQUIRED / 409');
    check(result.data.error.details?.url === BOOK, 'Missing page must request the canonical directory URL');
    check(!result.data.book, 'A missing directory must not produce a partial book');
    return { status: 409, code: result.data.error.code, canonicalUrl: result.data.error.details.url, evidence: 'synthetic request' };
  }],
  ['synthetic directory order and provenance', async () => {
    const entries = Array.from({ length: 200 }, (_, index) => `<li><a href="/txt/88724/${index + 1}">${index === 1 ? '上架感言' : `合成目录第${index + 1}项`}</a></li>`).join('');
    const document = html('合成验收作品', `<div id="catalog"><h1><a>合成验收作品最新章节</a></h1><ul>${entries}</ul></div>`);
    const data = expectSuccess(await post('browser', { operation: 'book', source: await getSource(), bookUrl: BOOK, snapshots: [snapshot(BOOK, document)] }));
    check(data.book?.title === '合成验收作品' && data.book.totalChapters === 200 && data.book.chapters?.length === 200, 'Synthetic book or directory count incorrect');
    check(data.book.chapters[1].title === '上架感言' && data.book.chapters.every((entry, index) => entry.index === index + 1), 'Original synthetic directory order was changed');
    check([1, 100, 200].every(number => data.book.chapters[number - 1].url === SOURCE_ORIGIN + `/txt/88724/${number}`), 'Exact original directory targets were changed');
    check(data.provenance === 'browser-snapshot' && data.book.provenance === 'browser-snapshot' && data.book.notice?.includes('快照'), 'Browser provenance missing');
    return { evidence: 'synthetic snapshot', chapters: 200, targets: [1, 100, 200], provenance: data.provenance };
  }],
  ['synthetic chapter parsing and metadata exclusion', async () => {
    const content = '春'.repeat(1001);
    const data = expectSuccess(await parseChapter(content));
    check(data.chapter?.content === content && data.chapter.title === '合成验收第一章', 'Chapter prose contains metadata or missing content');
    check(data.chapter.validation?.passed === true && data.chapter.validation.wordCount === 1001, 'Synthetic chapter validation incorrect');
    check(data.provenance === 'browser-snapshot' && data.chapter.provenance === 'browser-snapshot' && data.chapter.notice?.includes('快照'), 'Chapter snapshot provenance missing');
    return { evidence: 'synthetic snapshot', wordCount: 1001, passed: true, provenance: data.provenance };
  }],
  ['strict 1000 versus 1001 Unicode character threshold', async () => {
    const rows = [];
    for (const count of [1000, 1001]) {
      const data = expectSuccess(await parseChapter('春'.repeat(count)));
      check(data.chapter?.validation.wordCount === count && data.chapter.validation.passed === (count > 1000), 'Strict character threshold failed at ' + count);
      rows.push({ wordCount: count, passed: data.chapter.validation.passed });
    }
    return { evidence: 'synthetic snapshots', rows };
  }],
  ['challenge snapshot rejection', async () => {
    const challenge = html('Just a moment...', '<script src="/cdn-cgi/challenge-platform/script.js"></script><p>' + '春'.repeat(1200) + '</p>');
    const result = await post('browser', { operation: 'book', source: await getSource(), bookUrl: BOOK, snapshots: [snapshot(BOOK, challenge)] });
    check(result.response.status === 502 && result.data.error?.code === 'ACCESS_RESTRICTED', 'Challenge snapshot must be rejected');
    check(result.data.error.details?.accessKind === 'challenge' && result.data.error.details.accessUrl === BOOK, 'Challenge access details missing');
    check(!result.data.book && !result.data.chapter, 'Challenge response must not contain parsed prose');
    return { evidence: 'synthetic challenge', status: 502, code: result.data.error.code };
  }],
  ['ordinary book API requires browser transport', async () => {
    const result = await post('book', { source: await getSource(), bookUrl: BOOK });
    check(result.response.status === 409 && result.data.error?.code === 'BROWSER_REQUIRED', 'Ordinary book API must reject a browser source before upstream fetching');
    return { status: 409, code: result.data.error.code };
  }],
  ['cross-origin snapshot is rejected', async () => {
    const result = await post('browser', { operation: 'book', source: await getSource(), bookUrl: BOOK, snapshots: [snapshot('https://other.readers.org/book/88724/', '<html><h1>合成页面</h1></html>')] });
    check(result.response.status === 400 && result.data.error?.code === 'UNSAFE_URL', 'Cross-origin snapshot must be rejected');
    return { evidence: 'synthetic invalid URL', status: 400, code: result.data.error.code };
  }],
];

let passed = 0;
for (const [name, run] of checks) {
  try {
    console.log('PASS ' + name + ': ' + JSON.stringify(await run()));
    passed++;
  } catch (error) {
    console.error('FAIL ' + name + ': ' + JSON.stringify({ message: error.message }));
  }
}
const failed = checks.length - passed;
console.log(JSON.stringify({ baseURL: origin, evidence: 'deployment assets and synthetic snapshots; no source-site reads', checks: checks.length, passed, failed, route: failed ? 'Engineer' : 'NoOne' }));
if (failed) process.exitCode = 1;
