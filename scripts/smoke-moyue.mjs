// Exercises the published facade using a private, temporary browser identity.
// It never writes to another user's library or enables a billing plan.
import { writeFile } from 'node:fs/promises';

const target = new URL(process.argv[2] || 'http://127.0.0.1:18181');
if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Expected an HTTP deployment URL');
const origin = target.origin;
let cookie = '';
const records = [];
const check = (value, message) => { if (!value) throw new Error(message); };
async function request(path, body, overrides = {}) {
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json', origin }), ...overrides.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60000), redirect: 'manual',
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'headers')),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const type = response.headers.get('content-type') || '';
  const data = /application\/json/.test(type) ? await response.json() : await response.text();
  return { response, data };
}
async function api(path, body) {
  const { response, data } = await request(path, body);
  check(response.ok, `${path}: ${response.status} ${typeof data.error === 'string' ? data.error : data.error?.message || ''}`);
  check(response.headers.get('cache-control') === 'no-store', path + ': private API must not be cached');
  return data;
}
async function done(job, budget = 180000) {
  const started = Date.now();
  while (job.status === 'running' && Date.now() - started < budget) {
    await new Promise(resolve => setTimeout(resolve, 1100));
    job = await api('/api/jobs/' + job.id);
  }
  check(job.status !== 'running', `Job ${job.kind} did not finish in ${budget}ms`);
  return job;
}
async function run(name, fn) {
  const started = Date.now();
  try {
    const details = await fn(); records.push({ name, passed: true, durationMs: Date.now() - started, details });
    console.log('PASS ' + name + ': ' + JSON.stringify(details));
  } catch (error) {
    records.push({ name, passed: false, durationMs: Date.now() - started, error: error.message });
    console.error('FAIL ' + name + ': ' + error.message);
  }
}

await run('pages, assets and deep links', async () => {
  for (const [path, type] of [['/', 'text/html'], ['/book', 'text/html'], ['/app.js', 'javascript'], ['/styles.css', 'text/css']]) {
    const { response, data } = await request(path);
    check(response.ok && response.headers.get('content-type')?.includes(type), path + ': bad route');
    check(data.length > 100, path + ': empty asset');
    check(response.headers.get('x-content-type-options') === 'nosniff', path + ': missing security header');
  }
  const health = await api('/api/health'); check(health.ok, 'Health failed');
  await api('/api/session'); check(cookie, 'Session cookie was not established');
  return { health, routes: 4 };
});

let source;
await run('persistent source catalogue and evidence policy', async () => {
  const data = await api('/api/sources');
  check(data.sources?.length >= 8 && data.stats?.total === data.sources.length, 'Missing source catalogue');
  check(data.stats.verified === 0, 'Fresh library must not fabricate verification');
  check(data.sources.some(item => item.status === 'unsupported'), 'Unsupported scripts must be explicit');
  source = data.sources.find(item => item.id === 'sudugu520');
  check(source, 'Missing fantasy website source');
  return { total: data.stats.total, verified: data.stats.verified, unsupported: data.stats.unsupported };
});

let book;
await run('real fantasy search and persistent book record', async () => {
  const job = await done(await api('/api/search', { query: '苟在两界修仙', scope: 'all' }));
  check(job.status === 'completed', 'Search failed: ' + (job.message || ''));
  book = job.results.find(item => item.sourceId === source?.id && item.title.includes('苟在两界修仙')) || job.results.find(item => item.sourceId === source?.id);
  check(book?.id && book.url, 'No actual fantasy book returned: ' + JSON.stringify(job.errors));
  const toc = await api('/api/books/' + encodeURIComponent(book.id) + '/toc');
  check(toc.complete && toc.chapters?.length >= 200, 'Incomplete real directory');
  book = toc.book;
  return { title: book.title, source: book.sourceName, chapters: toc.chapters.length, errors: job.errors };
});

await run('real chapter, progress and isolation', async () => {
  check(book?.id, 'Previous search did not provide a book');
  const chapter = await api(`/api/books/${book.id}/chapters/0`);
  check(typeof chapter.content === 'string' && chapter.content.length > 1000, 'Actual chapter is missing');
  await api(`/api/books/${book.id}/progress`, { index: 1 });
  const library = await api('/api/library');
  check(library.books.some(item => item.id === book.id && (item.progress?.index ?? item.progress) === 1), 'Reading progress not persisted');
  const ownCookie = cookie;
  cookie = '';
  try {
    await api('/api/session');
    const other = await api('/api/library'); check(!other.books.some(item => item.id === book.id), 'Library leaked to another identity');
    const response = await request('/api/books/' + book.id + '/toc'); check(response.response.status === 404, 'Another identity accessed a private book');
  } finally { cookie = ownCookie; }
  return { title: chapter.title, chars: chapter.content.replace(/\s/gu, '').length, progress: 1, isolation: true };
});

await run('strict source check with durable alarm steps', async () => {
  check(source, 'Missing source');
  const job = await done(await api('/api/check', { sourceIds: [source.id], keyword: '苟在两界修仙' }));
  check(job.status === 'completed', 'Source check failed: ' + (job.message || ''));
  const { sources } = await api('/api/sources');
  const checked = sources.find(item => item.id === source.id);
  check(checked.evidence?.policy === 'positions-1-100-200-v1', 'Wrong detection policy');
  const checks = checked.evidence.checks || checked.evidence.chapterChecks;
  check(JSON.stringify(checks?.map(item => item.index)) === '[0,99,199]', 'Wrong catalogue positions');
  check(checked.status === 'verified' && checks.every(item => item.status === 'passed' && item.chars > 1000), 'Actual source did not pass: ' + JSON.stringify(checks));
  return { status: checked.status, checks: checks.map(({ chapterNumber, index, chars, status }) => ({ chapterNumber, index, chars, status })) };
});

await run('complete short-range TXT download', async () => {
  check(book?.id, 'Missing book');
  const job = await done(await api('/api/downloads', { bookId: book.id, start: 0, end: 1 }));
  check(job.status === 'completed' && job.downloadUrl && job.done === 2, 'TXT task failed: ' + (job.message || ''));
  const file = await request(job.downloadUrl);
  check(file.response.ok && /attachment/.test(file.response.headers.get('content-disposition') || ''), 'Missing attachment');
  check(file.data.length > 2000 && file.data.includes(book.title), 'TXT content incomplete');
  return { chapters: job.done, filename: job.fileName, bytes: new TextEncoder().encode(file.data).length };
});

await run('cross-site writes and unknown APIs', async () => {
  const rejected = await request('/api/search', { query: 'test', scope: 'all' }, { headers: { origin: 'https://other.example', 'sec-fetch-site': 'cross-site' } });
  check(rejected.response.status === 403, 'Cross-site request was accepted');
  const unknown = await request('/api/missing'); check(unknown.response.status === 404, 'Unknown API was not rejected');
  return { crossSiteStatus: 403, unknownStatus: 404 };
});

if (process.env.MOYUE_REPORT) await writeFile(process.env.MOYUE_REPORT, JSON.stringify({ generatedAt: new Date().toISOString(), origin, records }, null, 2));
if (records.some(item => !item.passed)) process.exitCode = 1;
