// Read-only deployment checks. Fixtures are public upstream works and may change.
const base = process.argv[2] || process.env.WORKER_URL;
if (!base || !/^https?:\/\//.test(base)) {
  console.error('Usage: node scripts/smoke.mjs https://your-worker.workers.dev [--pixiv]');
  process.exit(2);
}
const origin = new URL(base).origin;
const includePixiv = process.argv.includes('--pixiv');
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
      ['/', 'text/html'], ['/sources', 'text/html'], ['/book?source=jiuxiao-public&url=https%3A%2F%2Fjiuxiaozw.com%2Fbook%2F6aa9b7803fdb95f2110b1d5b', 'text/html'], ['/demo', 'text/html'],
      ['/sources.css', 'text/css'], ['/sources-client.js', 'text/javascript'],
    ].map(async ([path, type]) => {
      const response = await fetch(origin + path, { signal: AbortSignal.timeout(15_000) });
      check(response.ok && response.headers.get('content-type')?.startsWith(type), `${path}: incorrect status or content type`);
      check((await response.text()).length > 100, `${path}: empty response`);
    }));
    const response = await fetch(`${origin}/api/sources/builtin`);
    const { sources } = await response.json();
    check(sources.length === 11 && sources.filter(source => source.compatibility.supported).length === 8, 'Expected eleven configurations including the HTML website source');
    check(new Set(sources.map(source => source.id)).size === sources.length, 'Source IDs must be unique');
    check(sources[0].id === 'jiuxiao-public', 'Modern fantasy source must be the default reading entry');
    return { sources: sources.length };
  }],
  ['website discovery and paginated chapter targets', async () => {
    const result = await post('discover', { url: 'https://www.sudugu520.com/' });
    const source = result.sources?.[0];
    check(source?.type === 'html' && source.compatibility.supported, 'Website discovery must produce a usable HTML source');
    check(result.discovery?.searchVerified === true, 'Website search must be verified against an actual work');
    const search = await post('search', { source, query: '苟在两界修仙', page: 1 });
    const match = search.books.find(book => book.title === '苟在两界修仙');
    check(match && new URL(match.bookUrl).origin === source.baseUrl, 'Expected a real book from the discovered website');
    const report = await post('check', { source, bookUrl: match.bookUrl });
    check(report.passed && report.results.length === 3, 'Complete chapters 1,100,200 must pass after same-chapter pagination: ' + JSON.stringify(report.results?.map(item => ({ target: item.chapterNumber, status: item.status, error: item.error }))));
    return { discovery: result.discovery, title: report.book.title, totalChapters: report.book.totalChapters, results: report.results.map(item => ({ target: item.chapterNumber, status: item.status, wordCount: item.validation?.wordCount })) };
  }],
  ['complete paginated website directory', async () => {
    const report = await post('check', { source: 'sudugu520', bookUrl: 'https://www.sudugu520.com/5/' });
    check(report.book.title === '玄鉴仙族' && report.book.totalChapters > 999, 'Expected all directory pages from the reported work');
    check(report.book.chapters.length === report.book.totalChapters, 'Directory count must include every fetched page');
    check(new Set(report.book.chapters.map(chapter => chapter.url)).size === report.book.totalChapters, 'Directory must not duplicate chapters');
    check(report.book.chapters.every((chapter, index) => chapter.index === index + 1), 'Chapter positions must remain consecutive across pages');
    check(report.passed && report.results.length === 3, 'Paginated directory must support the original chapter targets: ' + JSON.stringify(report.results?.map(item => ({ target: item.chapterNumber, status: item.status, error: item.error }))));
    const nextDirectoryChapter = report.book.chapters[999];
    const { chapter } = await post('chapter', { source: 'sudugu520', chapterUrl: nextDirectoryChapter.url });
    check(chapter.validation.passed, 'A chapter from the second directory page must contain readable prose');
    return { title: report.book.title, totalChapters: report.book.totalChapters, results: report.results.map(item => ({ target: item.chapterNumber, status: item.status, wordCount: item.validation?.wordCount })), secondPageChapter: { title: chapter.title, wordCount: chapter.wordCount } };
  }],
  ['modern fantasy and xianxia', async () => {
    const response = await fetch(`${origin}/api/sources/builtin`);
    const { sources } = await response.json();
    const source = sources.find(item => item.id === 'jiuxiao-public');
    check(source?.compatibility.supported && source.exampleBookUrl, 'Missing modern xianxia source');
    const searches = [];
    for (const query of ['玄幻', '修仙']) {
      const result = await post('search', { source: source.id, query, page: 1 });
      check(result.books?.length > 0, `${query}: no real category results`);
      check(result.books.every(book => new URL(book.bookUrl).origin === source.baseUrl), 'Search results must stay on the registered source');
      searches.push({ query, titles: result.books.slice(0, 3).map(book => book.title) });
    }
    const report = await post('check', { source: source.id, bookUrl: source.exampleBookUrl });
    check(report.passed === true && report.results.length === 3, 'Expected actual xianxia chapters 1,100,200 to pass: ' + JSON.stringify(report.results?.map(item => ({ chapter: item.chapterNumber, status: item.status, error: item.error, wordCount: item.validation?.wordCount }))));
    return { searches, title: report.book.title, totalChapters: report.book.totalChapters, results: report.results.map(item => ({ chapter: item.chapterNumber, status: item.status, wordCount: item.validation?.wordCount })) };
  }],
  ['GitHub library chapter targets', async () => {
    const response = await fetch(`${origin}/api/sources/builtin`);
    const { sources } = await response.json();
    const source = sources.find(item => item.id === 'github-classics-myth');
    const report = await post('check', { source: source.id, bookUrl: source.exampleBookUrl });
    check(report.passed === true && report.results.length === 3, 'Expected actual chapters 1,100,200 to pass');
    return { title: report.book.title, results: report.results.map(item => ({ chapter: item.chapterNumber, status: item.status, wordCount: item.validation?.wordCount })) };
  }],
  ['public FREE chapter targets', async () => {
    const response = await fetch(`${origin}/api/sources/builtin`);
    const { sources } = await response.json();
    const source = sources.find(item => item.id === 'huaben-public');
    const report = await post('check', { source: source.id, bookUrl: source.exampleBookUrl });
    check(report.passed === true && report.results.length === 3, 'Expected actual public FREE chapters 1,100,200 to pass: ' + JSON.stringify(report.results?.map(item => ({ chapter: item.chapterNumber, status: item.status, error: item.error, wordCount: item.validation?.wordCount }))));
    return { title: report.book.title, results: report.results.map(item => ({ chapter: item.chapterNumber, status: item.status, wordCount: item.validation?.wordCount })) };
  }],
  ['upstream import', async () => {
    const { sources } = await post('import', { url: 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/pixiv.json' });
    check(sources?.length === 3, 'Expected three imported upstream entries');
    return { names: sources.map(source => source.name) };
  }],
  ['Linpx documentation import', async () => {
    const { sources } = await post('import', { url: 'https://pixivsource.pages.dev/Linpx' });
    check(sources?.length === 2, 'Expected both linpx.json entries');
    check(sources.every(source => source.compatibility.supported === false), 'Unverified Legado scripts must remain unsupported');
    return { names: sources.map(source => source.name), supported: false };
  }],
  ['short catalogue remains uncovered', async () => {
    const response = await fetch(`${origin}/api/sources/builtin`);
    const { sources } = await response.json();
    const source = sources.find(item => item.id === 'github-classics-history');
    const report = await post('check', { source: source.id, bookUrl: source.exampleBookUrl });
    check(report.book.totalChapters === 120 && report.passed === false, 'Short book must not pass all three targets');
    check(report.results.find(item => item.chapterNumber === 200)?.status === 'uncovered', 'Missing chapter 200 must remain uncovered');
    return { title: report.book.title, totalChapters: report.book.totalChapters, results: report.results.map(item => ({ chapter: item.chapterNumber, status: item.status })) };
  }],
  ...(includePixiv ? [
  ['Pixiv real chapter', async () => {
    const { chapter } = await post('chapter', {
      source: 'pixiv-novel', chapterUrl: process.env.SMOKE_CHAPTER_URL || 'https://www.pixiv.net/novel/show.php?id=29463994',
    });
    check(chapter?.content?.length > 0 && typeof chapter.validation?.passed === 'boolean', 'Missing actual text or validation');
    return { title: chapter.title, wordCount: chapter.wordCount, passed: chapter.validation.passed };
  }],
  ['Pixiv missing-chapter report', async () => {
    const report = await post('check', {
      source: 'pixiv-novel', bookUrl: 'https://www.pixiv.net/novel/series/16783493',
    });
    check(report.book?.totalChapters > 0 && report.book.totalChapters < 100, 'Upstream test series changed; select a new short-series fixture');
    check(report.passed === false && report.results?.length === 3, 'Short series cannot pass all chapter targets');
    check(report.results.filter(result => [100, 200].includes(result.chapterNumber)).every(result => result.status === 'uncovered'), 'Missing chapters must stay uncovered');
    return { totalChapters: report.book.totalChapters, passed: report.passed, results: report.results.map(result => ({ chapter: result.chapterNumber, status: result.status })) };
  }],
  ] : []),
];
const results = await Promise.allSettled(checks.map(async ([name, run]) => {
  const result = await run();
  console.log(`PASS ${name}: ${JSON.stringify(result)}`);
}));
results.forEach((result, index) => {
  if (result.status === 'rejected') console.error(`FAIL ${checks[index][0]}: ${result.reason.message}`);
});
if (results.some(result => result.status === 'rejected')) process.exitCode = 1;
