import test from 'node:test';
import assert from 'node:assert/strict';
import { MoyueLibrary, VALIDATION_POLICY, LIMITS } from '../moyue/src/library.js';
import { getBuiltinSources } from '../src/sources.js';

class Storage {
  constructor() { this.data = new Map(); this.nextAlarm = null; this.transactionTail = Promise.resolve(); }
  async get(key) { return structuredClone(this.data.get(key)); }
  async put(key, value) {
    assert.ok(Buffer.byteLength(JSON.stringify(value)) < 128 * 1024, 'storage values must fit DO limits');
    this.data.set(key, structuredClone(value));
  }
  async delete(key) { for (const item of Array.isArray(key) ? key : [key]) this.data.delete(item); }
  async list({ prefix = '' } = {}) { return new Map([...this.data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)])); }
  async setAlarm(time) { this.nextAlarm = time; }
  async deleteAlarm() { this.nextAlarm = null; }
  async transaction(fn) {
    const previousTransaction = this.transactionTail;
    let release;
    this.transactionTail = new Promise(resolve => { release = resolve; });
    await previousTransaction;
    const previous = structuredClone(this.data);
    try { return await fn(this); } catch (error) { this.data = previous; throw error; } finally { release(); }
  }
}
const source = {
  schemaVersion: 1, name: '测试玄幻源', type: 'json', baseUrl: 'https://novels.publicsite.net',
  search: { url: '/search?q={{query}}&p={{page}}', items: 'books', fields: { title: 'title', bookUrl: 'url' } },
  book: { url: '{{bookUrl}}', fields: { title: 'title' }, chapters: { items: 'chapters', fields: { title: 'title', url: 'url' } } },
  chapter: { url: '{{chapterUrl}}', fields: { title: 'title', content: 'content' } },
};
const content = '山间风起，少年开始修行，天地灵气缓缓汇入经脉。'.repeat(70);
function engineFixture({ count = 200, failChapter, chapterContent = content, pauseChapter } = {}) {
  const calls = [];
  const engine = async (action, payload) => {
    calls.push([action, structuredClone(payload)]);
    if (action === 'search') return { books: [{ title: '仙山', author: '山人', bookUrl: source.baseUrl + '/book/1' }], page: 1, hasMore: false };
    if (action === 'book') return { book: { title: '仙山', author: '山人', chapters: Array.from({ length: count }, (_, index) => ({ title: index === 99 ? '第一万章 标题不得改变位置' : '章节 ' + (index + 1), url: source.baseUrl + '/chapter/' + (index + 1), index: index + 1 })) } };
    if (action === 'chapter') {
      const number = Number(payload.chapterUrl.split('/').pop());
      if (pauseChapter) await pauseChapter(number);
      if (failChapter === number) throw new Error('源站访问失败');
      return { chapter: { title: '章节 ' + number, content: typeof chapterContent === 'function' ? chapterContent(number) : chapterContent } };
    }
    if (action === 'import') return { sources: [source] };
    if (action === 'discover') return { sources: [source], discovery: { status: 'partial', warnings: ['只测首章'] } };
    throw new Error('Unexpected action ' + action);
  };
  return { engine, calls };
}
function create(storage = new Storage(), fixture = engineFixture()) {
  return { storage, fixture, library: new MoyueLibrary({ storage, blockConcurrencyWhile: fn => fn() }, { ENGINE: fixture.engine }) };
}
async function request(library, path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await library.fetch(new Request('https://reader.workers.dev' + path, { method, ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) }));
  const data = await res.json();
  return { res, data };
}
async function drain(state, id, max = 100) {
  let library = state.library;
  for (let i = 0; i < max; i++) {
    const job = (await request(library, '/api/jobs/' + id)).data;
    if (job.status !== 'running') return job;
    await library.alarm();
    // Simulate process eviction: no JS instance or in-memory work survives.
    library = create(state.storage, state.fixture).library;
  }
  assert.fail('Task did not complete');
}
async function addSource(state) {
  const imported = await request(state.library, '/api/import', { json: source });
  assert.equal(imported.res.status, 200);
  const done = await drain(state, imported.data.id);
  assert.equal(done.status, 'completed');
  return done.results[0].sourceId;
}
async function findBook(state) {
  const sourceId = await addSource(state);
  const search = await request(state.library, '/api/search', { sourceIds: [sourceId], scope: 'all', query: '修仙' });
  const job = await drain(state, search.data.id);
  assert.equal(job.status, 'completed');
  const book = job.results[0];
  const toc = await request(state.library, '/api/books/' + book.id + '/toc');
  assert.equal(toc.res.status, 200);
  return { sourceId, book: toc.data.book, chapters: toc.data.chapters };
}

test('builtin sources start unchecked or unsupported; no fake verified evidence', async () => {
  const state = create();
  const { data, res } = await request(state.library, '/api/sources');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(data.stats.verified, 0);
  assert.ok(data.sources.some(s => s.status === 'unsupported'));
  assert.ok(data.sources.every(s => !s.raw));
});

test('v1 libraries receive missing readers once without losing custom rules, disabled sources, evidence or progress', async () => {
  const storage = new Storage();
  const state = create(storage);
  await state.library.ready;
  const customId = await addSource(state);
  const original = new Set(getBuiltinSources().map(s => s.id));
  for (const [key, saved] of await storage.list({ prefix: 'source:' })) {
    if (!original.has(saved.id) && saved.id !== customId) await storage.delete(key);
  }
  const before = await storage.get('source:sudugu520');
  before.enabled = false;
  before.raw.name = '用户修改过的规则';
  before.evidence = { policy: VALIDATION_POLICY, checks: [{ chapterNumber: 1, chars: 899 }] };
  before.status = 'failed';
  await storage.put('source:sudugu520', before);
  await storage.put('book:saved', { sourceId: before.id, progress: 57, chapterCount: 250 });
  await storage.put('schema', 1);
  const upgraded = create(storage);
  const { data } = await request(upgraded.library, '/api/sources');
  assert.ok(data.sources.some(s => s.id === 'lightnovel-fishhawk' && s.enabled && s.status === 'unchecked'));
  assert.ok(data.sources.some(s => s.id === 'auwxw-public' && s.enabled));
  assert.ok(data.sources.some(s => s.id === customId));
  assert.equal(data.stats.verified, 0);
  assert.equal((await storage.get('book:saved')).progress, 57);
  assert.deepEqual(await storage.get('source:sudugu520'), before);
  const snapshot = structuredClone(storage.data);
  await create(storage).library.ready;
  assert.deepEqual(storage.data, snapshot);
});

test('a full v1 library keeps all 60 sources and can still be opened', async () => {
  const storage = new Storage();
  await storage.put('schema', 1);
  for (let i = 0; i < LIMITS.sources; i++) await storage.put('source:custom' + i, { name: '自定义' + i, id: 'custom' + i, enabled: false, groups: [] });
  const state = create(storage);
  const { data } = await request(state.library, '/api/sources');
  assert.equal(data.stats.total, LIMITS.sources);
  assert.ok(data.sources.every(s => s.id.startsWith('custom')));
});

test('curated collections deduplicate by reader and do not replace a custom reader at a matching URL', async () => {
  const state = create();
  const { data: initial } = await request(state.library, '/api/sources');
  const member = initial.sources.find(s => s.url === 'https://www.bqquge.org');
  const saved = await state.storage.get('source:' + member.id);
  saved.raw.chapter.content = '#custom-body';
  saved.enabled = false;
  await state.storage.put('source:' + member.id, saved);
  await state.storage.put('book:keep', { sourceId: member.id, progress: 35 });
  await state.storage.delete('source:auwxw-public');
  const bundle = initial.collections.find(c => c.id === 'tickmao');
  const viaUrl = await request(state.library, '/api/import', { url: bundle.url });
  const result = await drain(state, viaUrl.data.id);
  assert.equal(result.created, 1);
  assert.equal(result.unchanged, bundle.count - 1);
  const second = await request(state.library, '/api/import', { collectionId: 'fantasy' });
  const duplicate = await drain(state, second.data.id);
  assert.equal(duplicate.unchanged, duplicate.total);
  assert.deepEqual(await state.storage.get('source:' + member.id), saved);
  assert.equal((await state.storage.get('book:keep')).progress, 35);
  const filtered = await request(state.library, '/api/sources?query=TiCkMaO');
  assert.equal(filtered.data.sources.length, bundle.count);
  assert.equal(filtered.data.stats.total, initial.stats.total);
  assert.equal(filtered.data.stats.enabled, initial.stats.enabled - 1);
  const byGenre = await request(state.library, '/api/sources?query=修仙');
  assert.ok(byGenre.data.sources.some(s => s.id === member.id && s.collections.includes('玄幻修仙精选')));
  assert.equal((await request(state.library, '/api/import', { collectionId: 'unknown' })).res.status, 400);
  assert.equal((await request(state.library, '/api/import', { collectionId: 'normal' })).res.status, 422);
});

test('disabled verified readers remain verified but do not inflate the searchable verified count', async () => {
  const state = create();
  const id = await addSource(state);
  const checked = await request(state.library, '/api/check', { sourceIds: [id] });
  await drain(state, checked.data.id);
  assert.equal((await state.library.sources()).stats.enabledVerified, 1);
  await request(state.library, '/api/sources/' + id, { enabled: false });
  const { stats } = await state.library.sources();
  assert.equal(stats.enabledVerified, 0);
  assert.equal(stats.verified, 1);
});

test('unsupported Legado scripts are imported with explicit compatibility failure', async () => {
  const state = create();
  const result = await request(state.library, '/api/import', { json: { bookSourceName: '复杂脚本', bookSourceUrl: source.baseUrl, ruleContent: { content: '@js:java.ajax(url)' } } });
  const job = await drain(state, result.data.id);
  assert.equal(job.status, 'completed');
  const listed = (await request(state.library, '/api/sources')).data.sources.find(s => s.id === job.results[0].sourceId);
  assert.equal(listed.status, 'unsupported'); assert.equal(listed.enabled, false);
  assert.match(listed.statusDetail, /JavaScript|脚本/);
});

test('check resumes across evictions and selects positions 1,100,200 regardless of titles', async () => {
  const state = create(); const sourceId = await addSource(state);
  const started = await request(state.library, '/api/check', { sourceIds: [sourceId], keyword: '修仙' });
  const job = await drain(state, started.data.id);
  assert.equal(job.status, 'completed'); assert.equal(job.success, 1);
  assert.deepEqual(state.fixture.calls.filter(([action]) => action === 'chapter').map(([, p]) => Number(p.chapterUrl.split('/').pop())), [1, 100, 200]);
  const result = job.results[0];
  assert.equal(result.status, 'verified'); assert.equal(result.evidence.policy, VALIDATION_POLICY);
  assert.deepEqual(result.evidence.checks.map(c => [c.chapterNumber, c.index, c.selection, c.status]), [[1, 0, 'position', 'passed'], [100, 99, 'position', 'passed'], [200, 199, 'position', 'passed']]);
  assert.ok(result.evidence.checks.every(c => c.chars > 1000));
});

test('missing chapter 200 is skipped evidence and source cannot be verified', async () => {
  const state = create(new Storage(), engineFixture({ count: 150 })); const id = await addSource(state);
  const started = await request(state.library, '/api/check', { sourceIds: [id] });
  const job = await drain(state, started.data.id);
  assert.equal(job.results[0].status, 'failed');
  assert.equal(job.results[0].evidence.checks[2].status, 'skipped');
  assert.equal(job.success, 0);
});

test('exactly 1000 effective characters fails the strict threshold', async () => {
  const state = create(new Storage(), engineFixture({ chapterContent: '仙'.repeat(1000) })); const id = await addSource(state);
  const started = await request(state.library, '/api/check', { sourceIds: [id] });
  const job = await drain(state, started.data.id);
  assert.equal(job.results[0].status, 'failed');
  assert.ok(job.results[0].evidence.checks.every(check => check.chars === 1000 && check.status === 'failed'));
});

test('a fresh check does not reuse formerly readable cached chapter bodies', async () => {
  let upstreamBroken = false;
  const state = create(new Storage(), engineFixture({ chapterContent: () => upstreamBroken ? '仙'.repeat(500) : content }));
  const id = await addSource(state);
  let started = await request(state.library, '/api/check', { sourceIds: [id] });
  assert.equal((await drain(state, started.data.id)).results[0].status, 'verified');
  upstreamBroken = true;
  started = await request(state.library, '/api/check', { sourceIds: [id] });
  const checked = await drain(state, started.data.id);
  assert.equal(checked.results[0].status, 'failed');
  assert.ok(checked.results[0].evidence.checks.every(item => item.chars === 500));
  assert.equal(state.fixture.calls.filter(([action]) => action === 'chapter').length, 6);
});

test('a partial directory never becomes a complete cached directory', async () => {
  const state = create(); const { book } = await findBook(state);
  assert.equal((await state.library.readToc(book.id)).length, 200);
  await state.storage.delete('toc:' + book.id + ':00010');
  assert.deepEqual(await state.library.readToc(book.id), []);
  const before = state.fixture.calls.filter(([action]) => action === 'book').length;
  const result = await request(state.library, '/api/books/' + book.id + '/toc');
  assert.equal(result.res.status, 200); assert.equal(result.data.chapters.length, 200); assert.equal(result.data.cached, false);
  assert.equal(state.fixture.calls.filter(([action]) => action === 'book').length, before + 1);
});

test('a failed directory transaction preserves the previous complete directory', async () => {
  const state = create(); const { book } = await findBook(state);
  const originalPut = state.storage.put.bind(state.storage);
  let shouldFail = true;
  state.storage.put = async (key, value) => {
    if (shouldFail && key === 'toc:' + book.id + ':00010') { shouldFail = false; throw new Error('模拟写入失败'); }
    return originalPut(key, value);
  };
  const result = await request(state.library, '/api/books/' + book.id + '/toc?refresh=true');
  assert.equal(result.res.status, 500);
  assert.equal((await state.library.readToc(book.id)).length, 200);
});

test('a delayed directory cannot resurrect a removed book or commit against a changed source', async () => {
  for (const change of ['book', 'source']) {
    const fixture = engineFixture();
    const state = create(new Storage(), fixture);
    const { book, sourceId } = await findBook(state);
    let began, release;
    const upstreamBegan = new Promise(resolve => { began = resolve; });
    const originalEngine = fixture.engine;
    state.library.env.ENGINE = async (action, payload) => {
      if (action === 'book') {
        began();
        await new Promise(resolve => { release = resolve; });
      }
      return originalEngine(action, payload);
    };
    const pending = request(state.library, '/api/books/' + book.id + '/toc?refresh=true');
    await upstreamBegan;
    if (change === 'book') await state.library.removeBook(book.id);
    else {
      const saved = await state.storage.get('source:' + sourceId);
      saved.raw.book.fields.title = 'updatedTitle';
      await state.storage.put('source:' + sourceId, saved);
    }
    const snapshot = structuredClone(state.storage.data);
    release();
    const result = await pending;
    assert.equal(result.res.status, 409, change);
    assert.match(result.data.error, /书籍或书源已更新/);
    assert.deepEqual(state.storage.data, snapshot, 'no book, TOC or cache writes after ' + change + ' changed');
    if (change === 'book') {
      assert.equal(await state.storage.get('book:' + book.id), undefined);
      assert.equal((await state.storage.list({ prefix: 'toc:' + book.id + ':' })).size, 0);
    }
  }
});

test('concurrent chapter caching keeps every persisted body in bounded atomic metadata', async () => {
  const state = create(new Storage(), engineFixture({ count: LIMITS.cacheChapters + 1 }));
  const { book } = await findBook(state);
  const chapters = await Promise.all(Array.from({ length: LIMITS.cacheChapters + 1 }, (_, index) => state.library.chapter(book.id, index)));
  assert.equal(chapters.length, LIMITS.cacheChapters + 1);
  const stored = await state.storage.list({ prefix: 'chapter:' + book.id + ':' });
  const meta = await state.storage.get('cache-meta');
  assert.equal(stored.size, LIMITS.cacheChapters);
  assert.equal(meta.length, LIMITS.cacheChapters);
  assert.deepEqual(new Set(meta.map(item => item.key)), new Set(stored.keys()));
  assert.ok(meta.reduce((sum, item) => sum + item.bytes, 0) <= LIMITS.cacheBytes);
});

test('a chapter fetched against an obsolete directory or source is rejected without caching', async () => {
  for (const change of ['directory', 'source', 'book']) {
    let began, release;
    const upstreamBegan = new Promise(resolve => { began = resolve; });
    const fixture = engineFixture({ pauseChapter: async () => { began(); await new Promise(resolve => { release = resolve; }); } });
    const originalEngine = fixture.engine;
    let directoryChanged = false;
    fixture.engine = async (action, payload) => {
      const result = await originalEngine(action, payload);
      if (action === 'book' && directoryChanged) result.book.chapters[0].url += '?revision=2';
      return result;
    };
    const state = create(new Storage(), fixture);
    const { book, sourceId } = await findBook(state);
    const pending = request(state.library, '/api/books/' + book.id + '/chapters/0');
    await upstreamBegan;
    if (change === 'directory') {
      directoryChanged = true;
      assert.equal((await request(state.library, '/api/books/' + book.id + '/toc?refresh=true')).res.status, 200);
    } else if (change === 'source') {
      const saved = await state.storage.get('source:' + sourceId);
      saved.raw.chapter.fields.content = 'updatedContent';
      await state.storage.put('source:' + sourceId, saved);
    } else await state.library.removeBook(book.id);
    release();
    const result = await pending;
    assert.equal(result.res.status, 409, change);
    assert.match(result.data.error, /目录或书源已更新/);
    assert.equal(await state.storage.get('chapter:' + book.id + ':0'), undefined, change);
    assert.equal((await state.storage.get('cache-meta') || []).length, 0, change);
  }
});

test('a search with more than 100 hits retains readable book records for every published result', async () => {
  const fixture = engineFixture();
  const originalEngine = fixture.engine;
  fixture.engine = async (action, payload) => action === 'search'
    ? { books: Array.from({ length: 20 }, (_, index) => ({ title: payload.source.name + index, bookUrl: payload.source.baseUrl + '/book/' + index })) }
    : originalEngine(action, payload);
  const state = create(new Storage(), fixture);
  await state.library.ready;
  const ids = [];
  for (let index = 0; index < 6; index++) {
    const saved = await state.library.saveSource({ ...source, name: '测试源 ' + index, baseUrl: 'https://novels' + index + '.publicsite.net' });
    ids.push(saved.source.id);
  }
  const started = await request(state.library, '/api/search', { sourceIds: ids, scope: 'all', query: '修仙' });
  const job = await drain(state, started.data.id);
  assert.equal(job.status, 'completed');
  assert.equal(job.results.length, LIMITS.books);
  assert.equal(job.resultsLimited, true);
  assert.equal((await state.storage.list({ prefix: 'book:' })).size, LIMITS.books);
  for (const book of job.results) assert.ok(await state.storage.get('book:' + book.id));
  for (const book of [job.results[0], job.results.at(-1)]) {
    assert.equal((await request(state.library, '/api/books/' + book.id + '/toc')).res.status, 200);
  }
});

test('TXT task resumes across evictions and streams only a complete selected range', async () => {
  const state = create(); const { book } = await findBook(state);
  const started = await request(state.library, '/api/downloads', { bookId: book.id, start: 2, end: 4 });
  const job = await drain(state, started.data.id);
  assert.equal(job.status, 'completed'); assert.equal(job.total, 3); assert.equal(job.done, 3);
  const res = await state.library.fetch(new Request('https://reader.workers.dev' + job.downloadUrl));
  assert.equal(res.status, 200); assert.match(res.headers.get('content-disposition'), /attachment/);
  const text = await res.text();
  assert.match(text, /章节 3/); assert.match(text, /章节 4/); assert.match(text, /章节 5/);
  assert.equal(text.includes('章节 6'), false);
  assert.equal((await state.storage.list({ prefix: 'work:' })).size, 0);
});

test('a failed download never exposes a partial file', async () => {
  const state = create(new Storage(), engineFixture({ failChapter: 2 })); const { book } = await findBook(state);
  const started = await request(state.library, '/api/downloads', { bookId: book.id, start: 0, end: 2 });
  const job = await drain(state, started.data.id);
  assert.equal(job.status, 'failed'); assert.equal(job.downloadUrl, undefined);
  const file = await request(state.library, '/api/downloads/' + job.id + '/file');
  assert.equal(file.res.status, 409);
  assert.equal((await state.storage.list({ prefix: 'part:' + job.id + ':' })).size, 0);
});

test('empty POST cancels task and cannot be overwritten by delayed upstream result', async () => {
  let release; let began;
  const startedUpstream = new Promise(resolve => { began = resolve; });
  const fixture = engineFixture({ pauseChapter: async () => { began(); await new Promise(resolve => { release = resolve; }); } });
  const state = create(new Storage(), fixture); const { book } = await findBook(state);
  const started = await request(state.library, '/api/downloads', { bookId: book.id, start: 0, end: 1 });
  await state.library.alarm(); // Capture immutable directory.
  const runningAlarm = state.library.alarm();
  await startedUpstream;
  const cancelled = await request(state.library, '/api/jobs/' + started.data.id + '/cancel', undefined, 'POST');
  assert.equal(cancelled.res.status, 200); assert.equal(cancelled.data.status, 'cancelled');
  release(); await runningAlarm;
  const job = (await request(state.library, '/api/jobs/' + started.data.id)).data;
  assert.equal(job.status, 'cancelled'); assert.equal(job.downloadUrl, undefined);
  assert.equal((await state.storage.list({ prefix: 'part:' + job.id + ':' })).size, 0);
});

test('book progress survives a new instance and separate storage isolates libraries', async () => {
  const state = create(); const { book } = await findBook(state);
  assert.equal((await request(state.library, '/api/books/' + book.id + '/progress', { index: 42 })).res.status, 200);
  const recovered = create(state.storage, state.fixture);
  const library = (await request(recovered.library, '/api/library')).data.books;
  assert.equal(library.find(b => b.id === book.id).progress, 42);
  const stranger = create(); assert.deepEqual((await request(stranger.library, '/api/library')).data.books, []);
  assert.equal((await request(stranger.library, '/api/books/' + book.id + '/toc')).res.status, 404);
});

test('invalid source limits, requests and range failures remain reviewable errors', async () => {
  const state = create();
  assert.equal((await request(state.library, '/api/import', { json: Array.from({ length: 51 }, () => source) })).res.status, 413);
  assert.equal((await request(state.library, '/api/search', { query: '' })).res.status, 400);
  assert.equal((await request(state.library, '/api/jobs/no-such-job')).res.status, 404);
  assert.equal((await request(state.library, '/api/health', {})).res.status, 404);
  const { book } = await findBook(state);
  assert.equal((await request(state.library, '/api/downloads', { bookId: book.id, start: 3, end: 2 })).res.status, 400);
});
