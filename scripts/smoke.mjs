// Read-only deployment checks. Fixtures are public upstream works and may change.
const base = process.argv[2] || process.env.WORKER_URL;
if (!base || !/^https?:\/\//.test(base)) {
  console.error('Usage: node scripts/smoke.mjs https://your-worker.workers.dev');
  process.exit(2);
}
const origin = new URL(base).origin;
const post = async (action, payload) => {
  const response = await fetch(`${origin}/api/sources/${action}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(45_000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${action}: ${data.error?.code || response.status} — ${data.error?.message || 'Request failed'}`);
  return data;
};
const check = (condition, message) => { if (!condition) throw new Error(message); };
const checks = [
  ['routes', async () => {
    await Promise.all([
      ['/', 'text/html'], ['/sources', 'text/html'],
      ['/sources.css', 'text/css'], ['/sources-client.js', 'text/javascript'],
    ].map(async ([path, type]) => {
      const response = await fetch(origin + path, { signal: AbortSignal.timeout(15_000) });
      check(response.ok && response.headers.get('content-type')?.startsWith(type), `${path}: incorrect status or content type`);
      check((await response.text()).length > 100, `${path}: empty response`);
    }));
    const response = await fetch(`${origin}/api/sources/builtin`);
    const { sources } = await response.json();
    check(sources.length === 3 && sources.filter(source => source.compatibility.supported).length === 2, 'Expected two novel sources and one unsupported manga source');
    return { sources: sources.length };
  }],
  ['upstream import', async () => {
    const { sources } = await post('import', { url: 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/pixiv.json' });
    check(sources?.length === 3, 'Expected three imported upstream entries');
    return { names: sources.map(source => source.name) };
  }],
  ['real chapter', async () => {
    const { chapter } = await post('chapter', {
      source: 'pixiv-novel', chapterUrl: process.env.SMOKE_CHAPTER_URL || 'https://www.pixiv.net/novel/show.php?id=29463994',
    });
    check(chapter?.content?.length > 0 && typeof chapter.validation?.passed === 'boolean', 'Missing actual text or validation');
    return { title: chapter.title, wordCount: chapter.wordCount, passed: chapter.validation.passed };
  }],
  ['missing-chapter report', async () => {
    const report = await post('check', {
      source: 'pixiv-novel', bookUrl: 'https://www.pixiv.net/novel/series/16783493',
    });
    check(report.book?.totalChapters > 0 && report.book.totalChapters < 100, 'Upstream test series changed; select a new short-series fixture');
    check(report.passed === false && report.results?.length === 3, 'Short series cannot pass all chapter targets');
    check(report.results.filter(result => [100, 200].includes(result.chapterNumber)).every(result => result.status === 'uncovered'), 'Missing chapters must stay uncovered');
    return { totalChapters: report.book.totalChapters, passed: report.passed, results: report.results.map(result => ({ chapter: result.chapterNumber, status: result.status })) };
  }],
];
const results = await Promise.allSettled(checks.map(async ([name, run]) => {
  const result = await run();
  console.log(`PASS ${name}: ${JSON.stringify(result)}`);
}));
results.forEach((result, index) => {
  if (result.status === 'rejected') console.error(`FAIL ${checks[index][0]}: ${result.reason.message}`);
});
if (results.some(result => result.status === 'rejected')) process.exitCode = 1;
