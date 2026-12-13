import {
  normalizeSource, importSources, discoverSource,
  searchBooks, getBook, getChapter, validateChapterContent,
} from '../../src/sources.js';
import { CATALOG, COLLECTIONS, catalogueLabels, collectionEntries } from './collections.js';

export const SCHEMA_VERSION = 2;
export const VALIDATION_POLICY = 'positions-1-100-200-v1';
export const LIMITS = Object.freeze({
  sources: 60, books: 100, jobs: 40, activeJobs: 3, sourceBytes: 65_536,
  chapters: 10_000, tocBytes: 1_000_000, chapterBytes: 100_000,
  cacheBytes: 2_000_000, cacheChapters: 200, downloadChapters: 2_000, downloadBytes: 20_000_000,
  downloadFiles: 2, fileAgeMs: 7 * 24 * 60 * 60 * 1000,
});
const TARGETS = [1, 100, 200];
const STATUSES = ['unchecked', 'checking', 'verified', 'failed', 'unsupported', 'blocked'];
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const ENCODER = new TextEncoder();
const stamp = () => new Date().toISOString();
const bytes = value => ENCODER.encode(typeof value === 'string' ? value : JSON.stringify(value)).byteLength;
const message = error => String(error?.message || error || '操作失败，请重试').slice(0, 1000);
const safeName = value => String(value || '小说').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80);
const publicSource = source => { const { raw, ...view } = source; return { ...view, ...catalogueLabels(source) }; };
const publicJob = job => { const { input, sourceIds, ...view } = job; return view; };

class HttpError extends Error {
  constructor(status, text) { super(text); this.status = status; }
}
function fail(status, text) { throw new HttpError(status, text); }
function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '请求必须为 JSON 对象');
  return value;
}
function integer(value, fallback) {
  const result = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(result)) fail(400, '章节序号必须为整数');
  return result;
}
function response(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...headers,
  } });
}
async function identity(value) {
  const digest = await crypto.subtle.digest('SHA-256', ENCODER.encode(value));
  return [...new Uint8Array(digest)].slice(0, 12).map(x => x.toString(16).padStart(2, '0')).join('');
}
function statusFor(error) {
  return /UNSUPPORTED|BROWSER_REQUIRED/.test(error?.code || '') ? 'unsupported'
    : /ACCESS_RESTRICTED|RATE_LIMITED/.test(error?.code || '') ? 'blocked' : 'failed';
}
function validChapter(result) {
  const chapter = result?.chapter || result;
  if (typeof chapter?.content !== 'string' || !chapter.content.trim()) fail(502, '章节正文为空');
  if (bytes(chapter.content) > LIMITS.chapterBytes) fail(413, '单章正文超过 100 KB 存储上限，请在原站阅读');
  const validation = validateChapterContent(chapter.content);
  if (validation.issues.some(issue => ['ACCESS_PAGE', 'ERROR_PAGE'].includes(issue.code))) fail(502, '源站返回验证、登录或错误页面');
  return { title: String(chapter.title || '').slice(0, 300), content: chapter.content, validation };
}

/** One isolated library per server-selected, unguessable browser cookie. */
export class MoyueLibrary {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.storage = ctx.storage;
    this.env = env || {};
    this.ready = ctx.blockConcurrencyWhile ? ctx.blockConcurrencyWhile(() => this.initialize()) : this.initialize();
  }

  async initialize() {
    if ((await this.storage.get('schema') ?? 0) >= SCHEMA_VERSION) return;
    // Existing libraries may already have their own rules for the same site.
    // Never replace a rule, re-enable a source, or evict data to make room.
    await this.storage.transaction(async txn => {
      const existing = await txn.list({ prefix: 'source:' });
      for (const source of CATALOG) {
        if (existing.size >= LIMITS.sources) break;
        const key = 'source:' + source.id;
        if (existing.has(key)) continue;
        const record = this.sourceRecord(source, '内置书源');
        await txn.put(key, record);
        existing.set(key, record);
      }
      await txn.put('schema', SCHEMA_VERSION);
    });
  }

  async engine(action, payload) {
    // This test-only dependency is an object binding, never accepted from HTTP.
    if (typeof this.env.ENGINE === 'function') return this.env.ENGINE(action, payload);
    const options = { deadline: Date.now() + (action === 'discover' ? 30_000 : 22_000) };
    if (action === 'search') return searchBooks(payload.source, payload.query, payload.page || 1, options);
    if (action === 'book') return getBook(payload.source, payload.bookUrl, options);
    if (action === 'chapter') return getChapter(payload.source, payload.chapterUrl, options);
    if (action === 'import') return importSources(payload, options);
    if (action === 'discover') return discoverSource(payload, options);
    fail(400, '不支持的引擎操作');
  }

  async records(prefix) { return [...(await this.storage.list({ prefix })).values()]; }

  sourceRecord(normalized, collection, old, changed = true) {
    const supported = normalized.compatibility?.supported === true && normalized.transport !== 'browser';
    return {
      id: normalized.id, name: normalized.name, url: normalized.baseUrl,
      groups: [], collection,
      enabled: supported && (old ? old.enabled : normalized.enabled !== false),
      status: changed ? supported ? 'unchecked' : 'unsupported' : old.status,
      statusDetail: changed ? supported ? '尚未按目录第 1、100、200 项及超过 1000 有效字符检测'
        : normalized.transport === 'browser' ? '此书源需要浏览器助手；持久后台任务不执行浏览器验证'
          : (normalized.compatibility?.issues || ['当前运行时不支持此规则']).join(' ') : old.statusDetail,
      checkedAt: changed ? null : old.checkedAt, evidence: changed ? {} : old.evidence,
      compatibility: normalized.compatibility, updatedAt: stamp(), raw: normalized,
    };
  }

  async saveSource(raw, collection = '自定义导入', preserve = false) {
    const normalized = normalizeSource(raw);
    if (bytes(normalized) > LIMITS.sourceBytes) fail(413, '单条书源超过 64 KiB 上限');
    const old = await this.storage.get('source:' + normalized.id);
    if (old && preserve) return { source: publicSource(old), created: false, changed: false };
    if (!old && (await this.records('source:')).length >= LIMITS.sources) fail(409, '每个书房最多保存 60 个书源');
    const changed = !old || JSON.stringify(old.raw) !== JSON.stringify(normalized);
    const result = this.sourceRecord(normalized, collection, old, changed);
    await this.storage.put('source:' + result.id, result);
    if (changed && old) {
      const books = (await this.records('book:')).filter(book => book.sourceId === old.id);
      for (const book of books) await this.removeBook(book.id);
    }
    return { source: publicSource(result), created: !old, changed };
  }

  async sources(params = new URLSearchParams()) {
    let all = (await this.records('source:')).map(publicSource);
    const stats = { total: all.length, enabled: all.filter(s => s.enabled).length,
      enabledVerified: all.filter(s => s.enabled && s.status === 'verified').length };
    for (const status of STATUSES) stats[status] = all.filter(s => s.status === status).length;
    const q = (params.get('query') || '').trim().toLowerCase();
    if (q) all = all.filter(s => [s.name, s.url, s.collection, ...s.collections, ...s.groups].join(' ').toLowerCase().includes(q));
    if (STATUSES.includes(params.get('status'))) all = all.filter(s => s.status === params.get('status'));
    return { sources: all.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')), stats, collections: COLLECTIONS };
  }

  async selected(body, search = false) {
    if (body.sourceIds !== undefined && (!Array.isArray(body.sourceIds) || body.sourceIds.length > LIMITS.sources || body.sourceIds.some(id => typeof id !== 'string'))) fail(400, 'sourceIds 必须是书源 ID 数组');
    let sources = await this.records('source:');
    if (body.sourceIds?.length) {
      const wanted = new Set(body.sourceIds);
      sources = sources.filter(source => wanted.has(source.id));
      if (sources.length !== wanted.size) fail(404, '选择的书源不存在');
    }
    if (search) sources = sources.filter(s => s.enabled && s.raw.compatibility?.supported && s.raw.transport !== 'browser' && (body.scope === 'all' || s.status === 'verified'));
    return sources;
  }

  async job(id) {
    const job = await this.storage.get('job:' + id);
    if (!job) fail(404, '任务不存在或已被清理');
    return job;
  }

  async newJob(kind, fields, work) {
    await this.cleanup();
    const job = {
      id: crypto.randomUUID(), kind, status: 'running', total: 0, done: 0, success: 0, failed: 0,
      results: [], errors: [], message: '任务已持久保存，等待执行', createdAt: stamp(), updatedAt: stamp(), ...fields,
    };
    await this.storage.transaction(async txn => {
      const jobs = [...(await txn.list({ prefix: 'job:' })).values()];
      if (jobs.filter(item => item.status === 'running').length >= LIMITS.activeJobs) fail(409, '最多同时执行 3 个任务，请等待或取消当前任务');
      await txn.put('job:' + job.id, job);
      await txn.put('work:' + job.id, work);
    });
    await this.schedule();
    return publicJob(job);
  }

  async schedule() {
    const running = (await this.records('job:')).some(job => job.status === 'running');
    if (running) await this.storage.setAlarm(Date.now() + 1000);
    else if (typeof this.storage.deleteAlarm === 'function') await this.storage.deleteAlarm();
  }

  async startImport(body) {
    if (body.collectionId !== undefined && (body.url !== undefined || body.json !== undefined)) fail(400, '请选择一种书源导入方式');
    if (body.url && body.json !== undefined) fail(400, '网址与 JSON 只能提供一项');
    const collection = COLLECTIONS.find(c => body.collectionId !== undefined ? c.id === body.collectionId : c.url && c.url === body.url);
    if (body.collectionId !== undefined && !collection) fail(400, '书源合集不存在');
    if (collection) {
      const entries = collectionEntries(collection.id);
      if (!entries.length) fail(422, '该合集目前仅提供发布页链接，还没有适配的书源');
      return this.newJob('import', { collection: collection.name, total: entries.length, created: 0, updated: 0, unchanged: 0 },
        { stage: 'entries', entries, cursor: 0 });
    }
    if (!body.url && body.json === undefined) fail(400, '请提供书源网址或 JSON');
    if (body.url && (typeof body.url !== 'string' || body.url.length > 2000)) fail(400, '书源网址格式无效');
    if (body.json !== undefined) {
      let raw = body.json;
      if (typeof raw === 'string') { try { raw = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { fail(400, 'JSON 格式无效'); } }
      const entries = Array.isArray(raw) ? raw : Array.isArray(raw?.sources) ? raw.sources : [raw];
      if (!entries.length || entries.length > 50 || bytes(entries) > 650_000) fail(413, '一次最多导入 50 个书源且总计不超过 650 KB');
      // Work items are separate so no storage value exceeds the per-value limit.
      for (const entry of entries) if (bytes(entry) > LIMITS.sourceBytes) fail(413, '单条书源超过 64 KiB 上限');
      const job = await this.newJob('import', { collection: 'JSON 导入', total: entries.length, created: 0, updated: 0, unchanged: 0 }, { stage: 'items', cursor: 0 });
      for (let i = 0; i < entries.length; i++) await this.storage.put('import:' + job.id + ':' + i, entries[i]);
      return job;
    }
    return this.newJob('import', { collection: '网址导入', created: 0, updated: 0, unchanged: 0 }, { stage: 'remote', url: body.url, cursor: 0 });
  }

  async startCheck(body) {
    const sources = await this.selected(body);
    const jobs = await this.records('job:');
    const busy = new Set(jobs.filter(j => j.kind === 'check' && j.status === 'running').flatMap(j => j.sourceIds || []));
    if (sources.some(source => busy.has(source.id))) fail(409, '所选书源正在检测，请等待或取消原任务');
    if (!sources.length) fail(400, '没有可验证的书源');
    const keyword = typeof body.keyword === 'string' ? body.keyword.trim().slice(0, 100) : '';
    return this.newJob('check', { total: sources.length, sourceIds: sources.map(s => s.id), keyword }, { cursor: 0, stage: 'source', keyword, sourceIds: sources.map(s => s.id) });
  }

  async startSearch(body) {
    if (typeof body.query !== 'string' || !body.query.trim() || body.query.length > 100) fail(400, '请输入 1 至 100 字的书名、作者或作品 HTTPS 链接');
    const sources = await this.selected(body, true);
    if (!sources.length) fail(400, body.scope === 'all' ? '没有已启用且兼容的书源' : '还没有通过验证的书源，请先验证或选择全部已启用书源');
    return this.newJob('search', { query: body.query.trim(), total: sources.length }, { cursor: 0, sourceIds: sources.map(s => s.id), query: body.query.trim() });
  }

  async putBook(hit, source, protectedIds = []) {
    const url = String(hit.bookUrl || hit.url || '');
    if (!hit.title || !url) fail(502, '搜索结果缺少书名或链接');
    const id = await identity(source.id + '\n' + url);
    return this.storage.transaction(async txn => {
      const old = await txn.get('book:' + id);
      if (!old) {
        const all = [...(await txn.list({ prefix: 'book:' })).values()];
        if (all.length >= LIMITS.books) {
          const protectedBooks = new Set(protectedIds);
          for (const job of (await txn.list({ prefix: 'job:' })).values()) {
            if (job.status === 'running' || job.downloadUrl) {
              if (job.bookId) protectedBooks.add(job.bookId);
              if (job.kind === 'search') for (const result of job.results || []) protectedBooks.add(result.id);
            }
          }
          const victim = all.filter(book => !protectedBooks.has(book.id)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
          if (!victim) fail(409, '书架空间已满，正在使用的搜索结果和下载书籍已保留，请稍后重试');
          await this.removeBook(victim.id, txn);
        }
      }
      const book = {
        id, sourceId: source.id, sourceName: source.name, title: String(hit.title).slice(0, 300), author: String(hit.author || '').slice(0, 200),
        url, intro: String(hit.description || hit.intro || '').slice(0, 5000), cover: String(hit.coverUrl || hit.cover || '').slice(0, 2000),
        chapterCount: old?.chapterCount ?? null, progress: old?.progress ?? 0, updatedAt: stamp(),
      };
      await txn.put('book:' + id, book);
      return book;
    });
  }

  async bookSource(id) {
    const book = await this.storage.get('book:' + id);
    if (!book) fail(404, '书籍不存在或已被清理，请重新搜索');
    const source = await this.storage.get('source:' + book.sourceId);
    if (!source) fail(404, '书源不存在');
    if (!source.enabled) fail(409, '书源已停用，请先在书源管理中启用');
    return { book, source };
  }

  async deletePrefix(prefix, storage = this.storage) {
    const keys = [...(await storage.list({ prefix })).keys()];
    for (let i = 0; i < keys.length; i += 100) await storage.delete(keys.slice(i, i + 100));
  }

  async removeBook(id, storage = this.storage) {
    await this.deletePrefix('toc:' + id + ':', storage);
    await storage.delete('toc-meta:' + id);
    await this.deletePrefix('chapter:' + id + ':', storage);
    await storage.delete('book:' + id);
    const meta = await storage.get('cache-meta') || [];
    const next = meta.filter(item => item.bookId !== id);
    if (next.length !== meta.length) await storage.put('cache-meta', next);
  }

  async readToc(id) {
    const meta = await this.storage.get('toc-meta:' + id);
    if (!meta?.complete) return [];
    const parts = await this.storage.list({ prefix: 'toc:' + id + ':' });
    const chapters = [...parts.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, value]) => value);
    if (chapters.length !== meta.count || parts.size !== meta.parts) return [];
    return chapters;
  }

  async toc(id, refresh = false) {
    let { book, source } = await this.bookSource(id);
    const cached = refresh ? [] : await this.readToc(id);
    if (cached.length) return { book, chapters: cached, complete: true, cached: true };
    const result = await this.engine('book', { source: source.raw, bookUrl: book.url });
    const remote = result?.book;
    const entries = remote?.chapters;
    if (!Array.isArray(entries) || !entries.length || entries.length > LIMITS.chapters || bytes(entries) > LIMITS.tocBytes) fail(502, '完整目录为空或超过 10000 项 / 1 MB 上限');
    const chapters = entries.map((entry, index) => {
      if (!entry || !String(entry.title || '').trim() || typeof entry.url !== 'string' || !entry.url || entry.url.length > 2000) fail(502, '目录含无效条目，未跳过或重新排列');
      return { index, title: String(entry.title).slice(0, 300), url: entry.url, locked: entry.available === false || entry.locked === true };
    });
    // Duplicate positions are invalid rather than silently deduplicated.
    if (new Set(chapters.map(entry => entry.url)).size !== chapters.length) fail(502, '目录含重复章节链接，无法确认原始顺序');
    const previous = await this.readToc(id);
    const changed = JSON.stringify(previous) !== JSON.stringify(chapters);
    book = { ...book, title: String(remote.title || book.title).slice(0, 300), author: String(remote.author || book.author).slice(0, 200),
      intro: String(remote.description || book.intro).slice(0, 5000), cover: String(remote.coverUrl || book.cover).slice(0, 2000),
      chapterCount: chapters.length, progress: Math.min(book.progress || 0, chapters.length - 1), updatedAt: stamp() };
    // A directory is committed with its completeness metadata and book. An
    // eviction during the transaction cannot publish a partial nonempty TOC.
    await this.storage.transaction(async txn => {
      const latestBook = await txn.get('book:' + id);
      const latestSource = latestBook && await txn.get('source:' + latestBook.sourceId);
      if (!latestBook || latestBook.url !== book.url || latestBook.sourceId !== source.id
        || !latestSource?.enabled || JSON.stringify(latestSource.raw) !== JSON.stringify(source.raw)) {
        fail(409, '书籍或书源已更新，请重新搜索并打开目录');
      }
      const oldParts = [...(await txn.list({ prefix: 'toc:' + id + ':' })).keys()];
      for (let i = 0; i < oldParts.length; i += 100) await txn.delete(oldParts.slice(i, i + 100));
      if (changed) {
        const cacheKeys = [...(await txn.list({ prefix: 'chapter:' + id + ':' })).keys()];
        for (let i = 0; i < cacheKeys.length; i += 100) await txn.delete(cacheKeys.slice(i, i + 100));
        const meta = await txn.get('cache-meta') || [];
        await txn.put('cache-meta', meta.filter(item => item.bookId !== id));
      }
      // Ten entries fit a storage value even with long chapter URLs.
      for (let i = 0; i < chapters.length; i += 10) await txn.put('toc:' + id + ':' + String(i).padStart(5, '0'), chapters.slice(i, i + 10));
      await txn.put('toc-meta:' + id, { complete: true, count: chapters.length, parts: Math.ceil(chapters.length / 10) });
      await txn.put('book:' + id, { ...book, progress: Math.min(latestBook?.progress ?? book.progress, chapters.length - 1) });
    });
    return { book, chapters, complete: true, cached: false };
  }

  async cacheChapter(bookId, index, result, association) {
    const key = 'chapter:' + bookId + ':' + index;
    await this.storage.transaction(async txn => {
      const book = await txn.get('book:' + bookId);
      const source = book && await txn.get('source:' + book.sourceId);
      const toc = await txn.get('toc-meta:' + bookId);
      const offset = Math.floor(index / 10) * 10;
      const part = await txn.get('toc:' + bookId + ':' + String(offset).padStart(5, '0'));
      const entry = part?.[index % 10];
      if (!book || book.url !== association.bookUrl || book.sourceId !== association.sourceId
        || !source?.enabled || JSON.stringify(source.raw) !== association.sourceRaw
        || !toc?.complete || index >= toc.count || entry?.index !== index || entry.url !== result.url || entry.locked) {
        fail(409, '目录或书源已更新，请重新打开章节');
      }
      const meta = (await txn.get('cache-meta') || []).filter(item => item.key !== key);
      meta.push({ key, bookId, bytes: bytes(result), time: Date.now() });
      let size = meta.reduce((sum, item) => sum + item.bytes, 0);
      while ((size > LIMITS.cacheBytes || meta.length > LIMITS.cacheChapters) && meta.length > 1) {
        const removed = meta.shift(); size -= removed.bytes; await txn.delete(removed.key);
      }
      await txn.put(key, result);
      await txn.put('cache-meta', meta);
    });
  }

  async chapter(id, index, { fresh = false } = {}) {
    if (!Number.isSafeInteger(index) || index < 0) fail(400, '章节序号无效');
    const { book, source } = await this.bookSource(id);
    const chapters = await this.readToc(id);
    const entry = chapters[index];
    if (!entry) fail(404, '章节不存在，请先取得完整目录');
    if (entry.locked) fail(403, '此章未标记为公开可读，请前往原站');
    const key = 'chapter:' + id + ':' + index;
    const cached = fresh ? null : await this.storage.get(key);
    if (cached && cached.url === entry.url) return { ...cached, cached: true, total: book.chapterCount };
    const result = validChapter(await this.engine('chapter', { source: source.raw, chapterUrl: entry.url }));
    const saved = { index, title: result.title || entry.title, content: result.content, url: entry.url, validation: result.validation };
    await this.cacheChapter(id, index, saved, { bookUrl: book.url, sourceId: source.id, sourceRaw: JSON.stringify(source.raw) });
    return { ...saved, cached: false, total: book.chapterCount };
  }

  async startDownload(body) {
    if (typeof body.bookId !== 'string') fail(400, '请选择书籍');
    const { book } = await this.bookSource(body.bookId);
    const start = integer(body.start, 0), end = body.end === undefined ? null : integer(body.end);
    if (start < 0 || (end !== null && end < start)) fail(400, '下载章节范围无效');
    const jobs = await this.records('job:');
    if (jobs.some(j => j.kind === 'download' && j.status === 'running' && j.bookId === book.id)) fail(409, '这本书已有下载任务');
    return this.newJob('download', { bookId: book.id, bookTitle: book.title, start, end }, { stage: 'toc' });
  }

  async cancel(id) {
    const job = await this.job(id);
    if (job.status === 'running') {
      job.status = 'cancelled'; job.message = '已取消；未完成内容不会生成文件'; job.finishedAt = stamp(); job.updatedAt = stamp();
      delete job.downloadUrl;
      await this.storage.put('job:' + id, job);
      await this.releaseCheck(job);
      await this.clearWork(id);
      await this.schedule();
    }
    return publicJob(job);
  }

  async clearWork(id) {
    await this.storage.delete('work:' + id);
    await this.deletePrefix('import:' + id + ':');
    await this.deletePrefix('download-toc:' + id + ':');
    const job = await this.storage.get('job:' + id);
    if (job?.status !== 'completed' || !job.downloadUrl) await this.deletePrefix('part:' + id + ':');
  }

  async releaseCheck(job) {
    if (job.kind !== 'check') return;
    for (const id of job.sourceIds || []) {
      const source = await this.storage.get('source:' + id);
      if (source?.checkingJob === job.id) {
        source.status = 'unchecked'; source.statusDetail = '检测已中断，请重新验证'; delete source.checkingJob;
        await this.storage.put('source:' + id, source);
      }
    }
  }

  async cleanup() {
    let jobs = (await this.records('job:')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const files = jobs.filter(j => j.kind === 'download' && j.status === 'completed' && j.downloadUrl);
    for (let i = 0; i < files.length; i++) {
      const job = files[i];
      if (i >= LIMITS.downloadFiles || Date.now() - Date.parse(job.finishedAt || job.createdAt) > LIMITS.fileAgeMs) {
        await this.deletePrefix('part:' + job.id + ':'); delete job.downloadUrl;
        job.message = 'TXT 已超过保留期限或文件数量上限，请重新生成'; job.fileExpired = true;
        await this.storage.put('job:' + job.id, job);
      }
    }
    jobs = (await this.records('job:')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const job of jobs.slice(LIMITS.jobs - 1)) {
      if (TERMINAL.has(job.status)) { await this.clearWork(job.id); await this.deletePrefix('part:' + job.id + ':'); await this.storage.delete('job:' + job.id); }
    }
  }

  async saveStep(job, work) {
    // Jobs are independent keys. Atomic checkpoint updates also make repeated
    // alarm delivery safe and let cancellation win while an upstream is slow.
    while (bytes(job) > 90_000 && (job.results.length || job.errors.length)) {
      if (job.results.length) job.results.shift(); else job.errors.shift();
      job.resultsTruncated = true;
    }
    const sourceResult = work?.sourceResult;
    if (work) delete work.sourceResult;
    const committed = await this.storage.transaction(async txn => {
      const latest = await txn.get('job:' + job.id);
      if (!latest || latest.status !== 'running') return false;
      if (sourceResult) {
        const latestSource = await txn.get('source:' + sourceResult.id);
        if (latestSource && JSON.stringify(latestSource.raw) === JSON.stringify(sourceResult.raw)) {
          await txn.put('source:' + sourceResult.id, { ...sourceResult, enabled: latestSource.enabled });
        }
      }
      job.updatedAt = stamp();
      if (job.status !== 'running') job.finishedAt = stamp();
      await txn.put('job:' + job.id, job);
      if (job.status === 'running') await txn.put('work:' + job.id, work);
      else await txn.delete('work:' + job.id);
      return true;
    });
    if (!committed || job.status !== 'running') await this.clearWork(job.id);
    return committed;
  }

  async requireActive(id) {
    const job = await this.storage.get('job:' + id);
    if (job?.status !== 'running') fail(409, '任务已取消或结束');
  }

  async completeSourceCheck(job, work, source, status, detail) {
    const latestJob = await this.storage.get('job:' + job.id);
    const latestSource = await this.storage.get('source:' + source.id);
    if (latestJob?.status !== 'running') return;
    const evidence = { policy: VALIDATION_POLICY, checkedAt: stamp(), keyword: work.keyword,
      bookTitle: work.bookTitle || '', chapterCount: work.chapterCount || 0,
      checks: work.checks || [], chapterChecks: work.checks || [],
      method: '固定原目录第 1、100、200 项；每项严格超过 1000 有效字符及 Unicode 可读性检测。缺项不算通过。' };
    if (latestSource && JSON.stringify(latestSource.raw) === JSON.stringify(source.raw)) {
      const saved = { ...latestSource, status, statusDetail: detail, evidence, checkedAt: stamp(), updatedAt: stamp() };
      delete saved.checkingJob;
      // Publish proof in the same transaction as the job checkpoint. A cancel
      // between the final upstream response and the commit cannot verify it.
      work.sourceResult = saved;
    }
    job.results.push({ sourceId: source.id, sourceName: source.name, status, statusDetail: detail, evidence });
    job.done++; status === 'verified' ? job.success++ : job.failed++;
    if (status !== 'verified') job.errors.push({ sourceId: source.id, sourceName: source.name, message: detail });
    work.cursor++; work.stage = 'source';
    delete work.source; delete work.bookId; delete work.bookUrl; delete work.bookTitle; delete work.chapterCount; delete work.checks;
    job.message = '已验证 ' + job.done + '/' + job.total + '，通过 ' + job.success + '，其他 ' + job.failed;
    if (job.done === job.total) job.status = 'completed';
  }

  async stepCheck(job, work) {
    let source = work.source || await this.storage.get('source:' + work.sourceIds[work.cursor]);
    if (!source) fail(404, '待检测书源不存在');
    if (work.stage === 'source') {
      work.source = source; work.checks = [];
      if (!source.raw.compatibility?.supported || source.raw.transport === 'browser') {
        await this.completeSourceCheck(job, work, source, 'unsupported', source.statusDetail || '当前 Worker 不执行此书源规则'); return;
      }
      source = { ...source, status: 'checking', statusDetail: '正在按原目录第 1、100、200 项检测', checkingJob: job.id };
      await this.storage.transaction(async txn => {
        const active = await txn.get('job:' + job.id);
        if (active?.status !== 'running') fail(409, '任务已取消或结束');
        await txn.put('source:' + source.id, source);
      });
      work.source = source;
      const direct = /^https:\/\//i.test(work.keyword || '') ? work.keyword : !work.keyword ? source.raw.sampleBookUrl || source.raw.exampleBookUrl : '';
      if (direct) { work.bookUrl = direct; work.stage = 'book'; }
      else work.stage = 'search';
      return;
    }
    if (work.stage === 'search') {
      const result = await this.engine('search', { source: source.raw, query: work.keyword || '修仙', page: 1 });
      await this.requireActive(job.id);
      const hit = result?.books?.[0];
      if (!hit?.bookUrl) fail(502, '搜索未取得作品，不能验证目录和正文');
      const book = await this.putBook(hit, source);
      work.bookId = book.id; work.bookUrl = book.url; work.stage = 'book'; return;
    }
    if (work.stage === 'book') {
      if (!work.bookId) {
        const book = await this.putBook({ title: source.name + ' · 检测作品', bookUrl: work.bookUrl }, source);
        work.bookId = book.id;
      }
      const result = await this.toc(work.bookId, true);
      work.bookTitle = result.book.title; work.chapterCount = result.chapters.length;
      work.stage = 'chapter'; work.target = 0; return;
    }
    const chapterNumber = TARGETS[work.target];
    const chapters = await this.readToc(work.bookId);
    const entry = chapters[chapterNumber - 1];
    let check = { chapterNumber, index: chapterNumber - 1, selection: 'position', kind: chapterNumber === 1 ? 'early' : 'deep', chars: 0 };
    if (!entry) check = { ...check, status: 'skipped', message: '原目录不足第 ' + chapterNumber + ' 项，该项未检测，不能判定通过' };
    else {
      try {
        const result = await this.chapter(work.bookId, chapterNumber - 1, { fresh: true });
        const validation = validateChapterContent(result.content);
        check = { ...check, title: entry.title, url: entry.url, chars: validation.wordCount, status: validation.passed ? 'passed' : 'failed',
          message: validation.passed ? '超过 1000 有效字符并通过 Unicode 可读性检查；字体显示仍需阅读时核对' : validation.issues.map(issue => issue.message).join(' '),
          diagnostics: validation.diagnostics, preview: validation.preview };
      } catch (error) { check = { ...check, title: entry.title, url: entry.url, status: 'failed', message: message(error) }; }
    }
    work.checks.push(check); work.target++;
    if (work.target === TARGETS.length) {
      const passed = work.checks.length === 3 && work.checks.every(check => check.status === 'passed');
      await this.completeSourceCheck(job, work, source, passed ? 'verified' : 'failed', passed ? '目录第 1、100、200 项均超过 1000 有效字符并通过可读性检测' : '三项检测未全部通过；缺项、访问失败或正文不足均不计作通过');
    }
  }

  async stepImport(job, work) {
    if (work.stage === 'remote' || work.stage === 'discover') {
      const result = await this.engine(work.stage === 'discover' ? 'discover' : 'import', { url: work.url });
      await this.requireActive(job.id);
      if (!Array.isArray(result?.sources) || !result.sources.length || result.sources.length > 50) fail(502, '没有取得可导入书源，或超过每次 50 条上限');
      for (let i = 0; i < result.sources.length; i++) {
        if (bytes(result.sources[i]) > LIMITS.sourceBytes) fail(413, '单条书源超过 64 KiB 上限');
        await this.storage.put('import:' + job.id + ':' + i, result.sources[i]);
      }
      job.total = result.sources.length; work.stage = 'items';
      if (result.discovery) job.discovery = result.discovery;
      return;
    }
    const raw = work.stage === 'entries' ? work.entries[work.cursor] : await this.storage.get('import:' + job.id + ':' + work.cursor);
    if (work.stage === 'entries') job.total = work.entries.length;
    try {
      const result = await this.saveSource(raw, job.collection, work.stage === 'entries');
      if (result.created) job.created = (job.created || 0) + 1;
      else if (result.changed) job.updated = (job.updated || 0) + 1;
      else job.unchanged = (job.unchanged || 0) + 1;
      job.results.push({ sourceId: result.source.id, name: result.source.name, status: result.source.status }); job.success++;
    } catch (error) { job.failed++; job.errors.push({ message: message(error) }); }
    work.cursor++; job.done++;
    job.message = '已处理 ' + job.done + '/' + job.total + '，新增 ' + (job.created || 0) + '，不兼容规则会明确标记';
    if (job.done >= job.total) job.status = job.success ? 'completed' : 'failed';
  }

  async stepSearch(job, work) {
    const source = await this.storage.get('source:' + work.sourceIds[work.cursor]);
    try {
      if (!source?.enabled) fail(409, '书源已停用或不存在');
      const result = await this.engine('search', { source: source.raw, query: work.query, page: 1 });
      await this.requireActive(job.id);
      for (const hit of (result.books || []).slice(0, 20)) {
        if (job.results.length >= LIMITS.books) { job.resultsLimited = true; break; }
        if (!hit?.title || !(hit.bookUrl || hit.url)) continue;
        const book = await this.putBook(hit, source, job.results.map(item => item.id));
        if (!job.results.some(item => item.id === book.id)) job.results.push(book);
      }
      job.success++;
    } catch (error) { job.failed++; job.errors.push({ sourceId: source?.id, sourceName: source?.name, message: message(error) }); }
    work.cursor++; job.done++;
    job.message = '已搜索 ' + job.done + '/' + job.total + ' 个书源，找到 ' + job.results.length + ' 个结果' + (job.resultsLimited ? '（已达到 100 条保存上限）' : '');
    if (job.done >= job.total) job.status = job.success ? 'completed' : 'failed';
  }

  async stepDownload(job, work) {
    if (work.stage === 'toc') {
      const { book, chapters } = await this.toc(job.bookId);
      const end = job.end === null ? chapters.length - 1 : job.end;
      if (job.start >= chapters.length || end >= chapters.length) fail(400, '下载章节范围超出目录');
      if (end - job.start + 1 > LIMITS.downloadChapters) fail(413, '每次最多下载 2000 章，请缩小范围');
      job.end = end; job.total = end - job.start + 1; job.bytes = 0;
      job.whole = job.start === 0 && end === chapters.length - 1;
      job.fileName = safeName(book.title) + (job.whole ? '' : '_第' + (job.start + 1) + '-' + (end + 1) + '节') + '.txt';
      work.stage = 'chapters'; work.cursor = 0;
      work.header = '\uFEFF' + book.title + '\n作者：' + (book.author || '未知') + '\n来源：' + book.sourceName + '\n原站：' + book.url + '\n导出：' + stamp() + '\n章节：' + job.total + ' 节\n\n';
      work.bytes = bytes(work.header);
      const selected = chapters.slice(job.start, end + 1);
      for (let i = 0; i < selected.length; i += 10) await this.storage.put('download-toc:' + job.id + ':' + String(i).padStart(5, '0'), selected.slice(i, i + 10));
      job.message = '完整目录已保存，准备逐章读取'; return;
    }
    const page = Math.floor(work.cursor / 10) * 10;
    const selected = await this.storage.get('download-toc:' + job.id + ':' + String(page).padStart(5, '0'));
    const entry = selected?.[work.cursor % 10];
    if (!entry) fail(500, '持久下载目录缺失，请重新创建任务');
    const { source } = await this.bookSource(job.bookId);
    if (entry.locked) fail(403, '第 ' + (entry.index + 1) + ' 项未标记为公开可读，未生成不完整文件');
    const result = validChapter(await this.engine('chapter', { source: source.raw, chapterUrl: entry.url }));
    await this.requireActive(job.id);
    const text = (work.cursor === 0 ? work.header : '\n\n' + '─'.repeat(24) + '\n\n') + entry.title + '\n\n' + result.content.trim() + '\n';
    const total = work.bytes + bytes(text) - (work.cursor === 0 ? bytes(work.header) : 0);
    if (total > LIMITS.downloadBytes) fail(413, '本次 TXT 超过 20 MB 上限，未生成文件，请缩小范围');
    // Persist each chapter independently; a retry overwrites the same part.
      await this.storage.put('part:' + job.id + ':' + String(work.cursor).padStart(5, '0'), text);
    work.bytes = total; work.cursor++;
    job.done = work.cursor; job.success = work.cursor; job.bytes = total;
    job.message = '已抓取 ' + job.done + '/' + job.total + ' 节';
    if (job.done === job.total) {
      job.status = 'completed'; job.downloadUrl = '/api/downloads/' + job.id + '/file';
      job.message = job.total + ' 节全部成功，TXT 可下载（最多保留 2 个文件 / 7 天）';
    }
  }

  async alarm() {
    await this.ready;
    const jobs = (await this.records('job:')).filter(job => job.status === 'running').sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const job = jobs[0];
    if (!job) return;
    // A safety alarm survives process eviction and transient storage failures.
    await this.storage.setAlarm(Date.now() + 60_000);
    const work = await this.storage.get('work:' + job.id);
    try {
      if (!work) fail(500, '持久任务状态缺失，请重新创建任务');
      if (job.kind === 'import') await this.stepImport(job, work);
      else if (job.kind === 'search') await this.stepSearch(job, work);
      else if (job.kind === 'check') {
        try { await this.stepCheck(job, work); }
        catch (error) {
          const source = work.source || await this.storage.get('source:' + work.sourceIds[work.cursor]);
          if (!source) throw error;
          await this.completeSourceCheck(job, work, source, statusFor(error), message(error));
        }
      } else if (job.kind === 'download') await this.stepDownload(job, work);
      await this.saveStep(job, work);
    } catch (error) {
      job.status = 'failed'; job.failed++; job.message = message(error); delete job.downloadUrl;
      job.errors.push({ message: message(error), ...(job.kind === 'download' ? { chapterIndex: job.start + (work?.cursor || 0) } : {}) });
      await this.saveStep(job, work || {}); await this.releaseCheck(job);
    }
    await this.cleanup();
    await this.schedule();
  }

  async file(id) {
    await this.cleanup();
    const job = await this.job(id);
    if (job.kind !== 'download') fail(404, '下载任务不存在');
    if (job.fileExpired) fail(410, 'TXT 已被清理，请重新生成');
    if (job.status !== 'completed' || !job.downloadUrl || job.done !== job.total || job.failed) fail(409, '所有章节尚未全部成功，不能下载文件');
    for (let i = 0; i < job.total; i++) if (typeof await this.storage.get('part:' + id + ':' + String(i).padStart(5, '0')) !== 'string') fail(410, '下载内容已被清理，请重新生成');
    let cursor = 0; const storage = this.storage;
    const stream = new ReadableStream({
      async pull(controller) {
        if (cursor >= job.total) { controller.close(); return; }
        try {
          const text = await storage.get('part:' + id + ':' + String(cursor++).padStart(5, '0'));
          if (typeof text !== 'string') throw new Error('下载文件已过期');
          controller.enqueue(ENCODER.encode(text));
        } catch (error) { controller.error(error); }
      },
    });
    return new Response(stream, { headers: {
      'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="novel.txt"; filename*=UTF-8\'\'' + encodeURIComponent(job.fileName),
      'x-content-type-options': 'nosniff',
    } });
  }

  async fetch(request) {
    await this.ready;
    try {
      const url = new URL(request.url), path = url.pathname;
      let body = {};
      if (request.method === 'POST') {
        const text = await request.text();
        if (bytes(text) > 700_000) fail(413, '请求超过 700 KB 上限');
        if (text.trim()) {
          try { body = object(JSON.parse(text)); } catch (error) { if (error instanceof HttpError) throw error; fail(400, 'JSON 格式无效'); }
        } else if (!/^\/api\/jobs\/[^/]+\/cancel$/.test(path)) fail(400, '请提供 JSON 请求内容');
      }
      let result;
      if (path === '/api/health' && request.method === 'GET') result = { ok: true, name: '墨阅', version: '2.0.0-workers', time: stamp(), runtime: 'Cloudflare Durable Objects', limits: LIMITS };
      else if (path === '/api/sources' && request.method === 'GET') result = await this.sources(url.searchParams);
      else if (/^\/api\/sources\/[^/]+$/.test(path) && request.method === 'POST') {
        if (typeof body.enabled !== 'boolean' || Object.keys(body).some(key => key !== 'enabled')) fail(400, '请提供布尔 enabled 字段');
        const id = decodeURIComponent(path.split('/')[3]), source = await this.storage.get('source:' + id);
        if (!source) fail(404, '书源不存在');
        if (body.enabled && (!source.raw.compatibility?.supported || source.raw.transport === 'browser')) fail(409, '当前运行时不支持启用此书源');
        source.enabled = body.enabled; source.updatedAt = stamp(); await this.storage.put('source:' + id, source); result = publicSource(source);
      } else if (path === '/api/import' && request.method === 'POST') result = await this.startImport(body);
      else if (path === '/api/discover' && request.method === 'POST') {
        if (typeof body.url !== 'string' || !body.url || body.url.length > 2000) fail(400, '请提供网站 HTTPS 网址');
        result = await this.newJob('import', { collection: '网站自动识别', created: 0, updated: 0, unchanged: 0 }, { stage: 'discover', url: body.url, cursor: 0 });
      } else if (path === '/api/check' && request.method === 'POST') result = await this.startCheck(body);
      else if (path === '/api/search' && request.method === 'POST') result = await this.startSearch(body);
      else if (path === '/api/jobs' && request.method === 'GET') { await this.cleanup(); result = { jobs: (await this.records('job:')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicJob) }; }
      else if (/^\/api\/jobs\/[^/]+\/cancel$/.test(path) && request.method === 'POST') result = await this.cancel(path.split('/')[3]);
      else if (/^\/api\/jobs\/[^/]+$/.test(path) && request.method === 'GET') result = publicJob(await this.job(path.split('/')[3]));
      else if (/^\/api\/books\/[^/]+\/toc$/.test(path) && request.method === 'GET') result = await this.toc(path.split('/')[3], url.searchParams.get('refresh') === 'true');
      else if (/^\/api\/books\/[^/]+\/chapters\/\d+$/.test(path) && request.method === 'GET') result = await this.chapter(path.split('/')[3], Number(path.split('/')[5]));
      else if (/^\/api\/books\/[^/]+\/progress$/.test(path) && request.method === 'POST') {
        const { book } = await this.bookSource(path.split('/')[3]); const index = integer(body.index);
        if (index < 0 || index >= (book.chapterCount || 0)) fail(400, '章节进度超出目录范围');
        book.progress = index; book.updatedAt = stamp(); await this.storage.put('book:' + book.id, book); result = { ok: true };
      } else if (path === '/api/downloads' && request.method === 'POST') result = await this.startDownload(body);
      else if (/^\/api\/downloads\/[^/]+\/file$/.test(path) && request.method === 'GET') return await this.file(path.split('/')[3]);
      else if (path === '/api/library' && request.method === 'GET') result = { books: (await this.records('book:')).filter(book => book.chapterCount).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
      else if (path === '/api/collections' && request.method === 'GET') result = { collections: COLLECTIONS };
      else if (path === '/api/audit' && request.method === 'GET') result = { generatedAt: stamp(), method: '固定原目录第 1、100、200 项；每项严格超过 1000 有效字符与可读性检查，缺项不计通过', policy: VALIDATION_POLICY, ...await this.sources() };
      else fail(404, '接口不存在或请求方法不正确');
      return response(result);
    } catch (error) { return response({ error: message(error) }, error.status || error.statusCode || (error.code ? 422 : 500)); }
  }
}
