// Public GET endpoint shapes reviewed from tickmao/Novel (MIT).
// Copyright (c) 2026 Tickmao. Its licence covers configuration, not novels.
// Imported scripts, cookies, authentication and challenge bypasses are not used.
const ORIGIN = 'https://jiuxiaozw.com';
const REVISION = '0bed91e06818597258271229ff9748e44b1df695';
const REPOSITORY = 'https://github.com/tickmao/Novel';
const ID = /^[a-f0-9]{24}$/;
const PAGE_SIZE = 2048;
const MAX_CHAPTERS = 10_000;
const CATALOGUES = new WeakMap();
const UPSTREAM_NOTICE = '上游接口可能插入站点提示或出现错字；字符检测不证明正文纯净、校对准确或全书完整。';
const text = (value, max = 1000) => typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, max) : '';
let nextRequestAt = 0;

export function getJiuxiaoSource() {
  return {
    schemaVersion: 1, id: 'jiuxiao-public', name: '九霄中文网 · 玄幻修仙', type: 'jiuxiao', baseUrl: ORIGIN,
    sourceUrl: `${REPOSITORY}/blob/${REVISION}/sources/legado/full.json`, repositoryUrl: REPOSITORY,
    license: 'MIT', licenseUrl: `${REPOSITORY}/blob/${REVISION}/LICENSE`,
    attribution: 'Copyright (c) 2026 Tickmao', originalFormat: 'Legado', revision: REVISION,
    exampleBookUrl: `${ORIGIN}/book/6aa9b7803fdb95f2110b1d5b`,
    sampleBookUrl: `${ORIGIN}/book/6aa9b7803fdb95f2110b1d5b`,
    compatibility: {
      supported: true, mode: 'native-jiuxiao', issues: [],
      limitations: [
        '公开 HTTPS GET JSON 专用适配器；不执行原源脚本，不发送导入请求头、Cookie 或凭据。',
        '搜索“玄幻”浏览真实玄幻分类，搜索“修仙”或“仙侠”浏览真实仙侠分类；其他词按书名、作者搜索。',
        '目录严格保留原数组顺序和标题，分页必须完整；遇到缺项或不连续序号直接报错，最多 10000 项。单个运行实例的请求间隔至少 350 毫秒。',
        UPSTREAM_NOTICE,
        '开源许可只适用于书源配置，不代表作品正文授权；站点访问限制会直接报告。',
      ],
    },
  };
}

export function normalizeJiuxiaoSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.type === 'jiuxiao') {
    if (raw.id !== 'jiuxiao-public' || (raw.baseUrl !== undefined && ![ORIGIN, ORIGIN + '/'].includes(raw.baseUrl))) return null;
    return getJiuxiaoSource();
  }
  if (![ORIGIN, ORIGIN + '/'].includes(raw.bookSourceUrl) || (raw.id !== undefined && raw.id !== 'jiuxiao-public')) return null;
  return getJiuxiaoSource();
}

function fail(helpers, code, message, status = 422) {
  throw new helpers.SourceError(code, message, status);
}

function registered(source, helpers) {
  if (!normalizeJiuxiaoSource(source)) fail(helpers, 'INVALID_SOURCE', '这不是已登记的九霄中文网书源。', 400);
}

function checkedUrl(input, helpers, chapter = false) {
  // Reject noncanonical input before URL parsing can erase dot paths or ports.
  if (typeof input !== 'string' || !input.startsWith(ORIGIN + '/') || /(?:^|\/)(?:\.{1,2}|%2e(?:%2e|\.)?|\.%2e)(?:\/|$)/i.test(input)) {
    fail(helpers, 'INVALID_JIUXIAO_URL', '只接受九霄中文网的规范作品或章节 HTTPS 链接。');
  }
  let url;
  try { url = new URL(input); } catch { fail(helpers, 'INVALID_JIUXIAO_URL', '请输入有效的九霄作品或章节 HTTPS 链接。'); }
  if (url.origin !== ORIGIN || url.username || url.password || url.hash || url.href !== input ||
      (url.search && (!chapter || !/^\?bookId=[a-f0-9]{24}$/.test(url.search)))) {
    fail(helpers, 'INVALID_JIUXIAO_URL', '九霄链接必须使用固定站点且不能包含附加参数。');
  }
  return url;
}

function bookId(input, helpers) {
  const path = checkedUrl(input, helpers).pathname;
  const match = path.match(/^\/(?:book\/([a-f0-9]{24})|api\/books\/([a-f0-9]{24})\/detail)$/);
  if (!match) fail(helpers, 'INVALID_JIUXIAO_URL', '请使用九霄 /book/作品ID 或 /api/books/作品ID/detail 链接。');
  return match[1] || match[2];
}

async function pace(helpers, options) {
  const now = Date.now();
  const start = Math.max(now, nextRequestAt);
  if (start >= Math.min(options.deadline || Infinity, now + 8000)) fail(helpers, 'TIMEOUT', '九霄请求等待已达到时限，请稍后单独重试。', 504);
  nextRequestAt = start + 350;
  if (start > now) await new Promise(resolve => setTimeout(resolve, start - now));
}

async function readJson(url, helpers, options) {
  await pace(helpers, options);
  let data;
  try { data = JSON.parse(await helpers.fetchText(url, options)); }
  catch (error) {
    if (error instanceof helpers.SourceError) throw error;
    fail(helpers, 'UPSTREAM_FORMAT', '九霄接口未返回预期 JSON，可能访问受限或接口已变更。', 502);
  }
  if (!data || typeof data !== 'object') fail(helpers, 'UPSTREAM_FORMAT', '九霄接口没有返回有效的数据对象。', 502);
  if (!Array.isArray(data) && (data.error || data.success === false || (data.code !== undefined && data.code !== 0 && data.code !== 200))) {
    fail(helpers, 'JIUXIAO_ERROR', '九霄接口返回错误，未将错误响应作为作品内容。', 502);
  }
  return data;
}

function publicRecord(record, helpers) {
  if (record.deletedAt != null || (record.visibility !== undefined && record.visibility !== 'public') ||
      record.available === false || record.isPaid === true || record.isVip === true || record.locked === true) {
    fail(helpers, 'ACCESS_RESTRICTED', '上游将作品或章节标为删除、受限或不可公开读取。', 403);
  }
}

function recordId(record, expected, helpers) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      !ID.test(String(record.id ?? record._id)) || String(record.id ?? record._id) !== expected ||
      (record.id !== undefined && record._id !== undefined && record.id !== record._id)) {
    fail(helpers, 'UPSTREAM_FORMAT', '九霄接口返回的作品或章节身份与请求不一致。', 502);
  }
  publicRecord(record, helpers);
}

async function loadCatalogue(id, helpers, options) {
  const rows = [], seen = new Set();
  let total, version, offset = 0;
  do {
    const data = await readJson(`${ORIGIN}/api/books/${id}/catalog?offset=${offset}&limit=${PAGE_SIZE}`, helpers, options);
    if (!Number.isInteger(data.total) || data.total < 1 || data.total > MAX_CHAPTERS ||
        data.offset !== offset || !Array.isArray(data.rows) || !data.rows.length || data.rows.length > PAGE_SIZE) {
      fail(helpers, data.total > MAX_CHAPTERS ? 'TOO_MANY_CHAPTERS' : 'INCOMPLETE_TOC', '九霄目录不完整或超过 10000 项，未截断或重排章节。', 502);
    }
    if (total === undefined) { total = data.total; version = data.version; }
    if (data.total !== total || (version !== undefined && data.version !== version) || offset + data.rows.length > total) {
      fail(helpers, 'INCOMPLETE_TOC', '分页期间九霄目录版本或总数发生变化，请重新加载。', 502);
    }
    for (const row of data.rows) {
      const entryId = row?.id ?? row?._id;
      if (!row || typeof row !== 'object' || !ID.test(String(entryId)) || seen.has(String(entryId)) ||
          (row.id !== undefined && row._id !== undefined && row.id !== row._id) ||
          (row.bookId !== undefined && row.bookId !== id) ||
          !Number.isInteger(row.chapter_number) || row.chapter_number < 1 || row.chapter_number > MAX_CHAPTERS ||
          (rows.length && row.chapter_number <= rows[rows.length - 1].chapter_number)) {
        fail(helpers, 'UPSTREAM_FORMAT', '九霄目录包含无效、重复、乱序或属于其他作品的章节。', 502);
      }
      if (row.chapter_number !== rows.length + 1) {
        fail(helpers, 'INCOMPLETE_TOC', '九霄目录序号不连续，无法确认原目录第 1、100、200 项，未补造、跳过或重排章节。', 502);
      }
      seen.add(String(entryId));
      rows.push({ ...row, id: entryId });
    }
    offset = rows.length;
  } while (offset < total);
  return rows;
}

function readCatalogue(id, helpers, options) {
  // The cache belongs to a single server-created operation/options object.
  // JSON input cannot seed it, and it never stores chapter bodies.
  let cache = CATALOGUES.get(options);
  if (!cache) { cache = new Map(); CATALOGUES.set(options, cache); }
  if (!cache.has(id)) cache.set(id, loadCatalogue(id, helpers, options));
  return cache.get(id);
}

function summary(record, helpers) {
  return {
    title: text(record.title, 300), author: text(record.author, 200),
    description: helpers.normalizeContent(text(record.description, 3000)), coverUrl: '',
    bookUrl: `${ORIGIN}/book/${record.id ?? record._id}`,
  };
}

export async function searchJiuxiao(source, query, page, helpers, options = {}) {
  registered(source, helpers);
  if (/^https:\/\//i.test(query)) {
    const { book } = await getJiuxiaoBook(source, query, helpers, options);
    return { books: [{ ...book, chapters: undefined }], page, hasMore: false, notice: UPSTREAM_NOTICE };
  }
  const category = query === '玄幻' ? '玄幻' : ['修仙', '仙侠'].includes(query) ? '仙侠' : '';
  const path = category
    ? `category=${encodeURIComponent(category)}&orderBy=weekly_views&order=desc`
    : `q=${encodeURIComponent(query)}`;
  const data = await readJson(`${ORIGIN}/api/books?${path}&limit=20&page=${page}`, helpers, options);
  if (!Array.isArray(data) || data.length > 500) fail(helpers, 'UPSTREAM_FORMAT', '九霄搜索列表格式异常。', 502);
  const books = data.filter(item => item && ID.test(String(item.id ?? item._id)) && text(item.title).trim() &&
    item.deletedAt == null && (item.visibility === undefined || item.visibility === 'public')).map(item => summary(item, helpers));
  return {
    books, page, hasMore: data.length === 20,
    notice: (category ? `按九霄“${category}”真实分类浏览${query === '修仙' ? '（修仙）' : ''}。` : '按上游书名、作者关键词搜索。') + UPSTREAM_NOTICE,
  };
}

export async function getJiuxiaoBook(source, input, helpers, options = {}) {
  registered(source, helpers);
  const id = bookId(input, helpers);
  const data = await readJson(`${ORIGIN}/api/books/${id}/detail`, helpers, options);
  recordId(data.book, id, helpers);
  if (!text(data.book.title).trim()) fail(helpers, 'UPSTREAM_FORMAT', '九霄作品详情没有提供有效书名。', 502);
  const rows = await readCatalogue(id, helpers, options);
  const chapters = rows.map((entry, index) => {
    const available = entry.deletedAt == null && (entry.visibility === undefined || entry.visibility === 'public') &&
      entry.available !== false && entry.isPaid !== true && entry.isVip !== true && entry.locked !== true;
    return { title: text(entry.title, 300) || `第 ${index + 1} 项`, url: `${ORIGIN}/api/chapters/${entry.id}?bookId=${id}`, index: index + 1, available };
  });
  return { book: {
    ...summary(data.book, helpers), chapters, totalChapters: chapters.length,
    notice: '检测序号严格使用上游原目录数组第 1、100、200 项；原标题中的章号可能不同。' + UPSTREAM_NOTICE,
  } };
}

function assertChapterPayload(raw, helpers) {
  if (/<\s*(?:!doctype\b|\/?(?:html|head|body)\b)/i.test(raw)) {
    fail(helpers, 'INVALID_CONTENT', '九霄正文接口返回完整网页，未将其作为章节。');
  }
  const issues = helpers.validateChapterContent(raw).issues;
  if (issues.some(issue => issue.code === 'ACCESS_PAGE')) fail(helpers, 'ACCESS_RESTRICTED', '九霄正文接口返回登录或访问验证内容。', 502);
  if (issues.some(issue => issue.code === 'ERROR_PAGE')) fail(helpers, 'INVALID_CONTENT', '九霄正文接口返回服务错误内容。');
}

export async function getJiuxiaoChapter(source, input, helpers, options = {}) {
  registered(source, helpers);
  const url = checkedUrl(input, helpers, true);
  const match = url.pathname.match(/^\/api\/chapters\/([a-f0-9]{24})$/);
  const expectedBookId = url.searchParams.get('bookId');
  if (!match || !ID.test(String(expectedBookId))) fail(helpers, 'INVALID_JIUXIAO_URL', '九霄章节链接必须包含目录绑定的 bookId，请重新打开作品目录。');
  const rows = await readCatalogue(expectedBookId, helpers, options);
  const entry = rows.find(item => item.id === match[1]);
  if (!entry) fail(helpers, 'CHAPTER_NOT_FOUND', '此章节不在所属作品的当前真实目录中。', 404);
  publicRecord(entry, helpers);
  // bookId is our reference binding, not an upstream query or a header. Verify
  // the expected catalogue before requesting the canonical public endpoint.
  const data = await readJson(`${ORIGIN}/api/chapters/${match[1]}`, helpers, options);
  recordId(data, match[1], helpers);
  if (data.bookId !== expectedBookId) fail(helpers, 'UPSTREAM_FORMAT', '九霄正文所属作品与请求目录不一致，未接受其他作品的正文。', 502);
  if (data.chapter_number !== entry.chapter_number || (entry.title && data.title !== entry.title)) {
    fail(helpers, 'UPSTREAM_FORMAT', '九霄正文的序号或标题与真实目录不一致，请重新加载。', 502);
  }
  if (typeof data.content !== 'string' || !data.content.trim()) fail(helpers, 'ACCESS_RESTRICTED', '九霄没有提供可公开读取的正文。', 502);
  assertChapterPayload(data.content, helpers);
  const content = helpers.normalizeContent(data.content);
  const validation = helpers.validateChapterContent(content);
  if (validation.issues.some(issue => issue.code === 'ACCESS_PAGE')) fail(helpers, 'ACCESS_RESTRICTED', '九霄返回登录或访问验证提示。', 502);
  if (validation.issues.some(issue => issue.code === 'ERROR_PAGE')) fail(helpers, 'INVALID_CONTENT', '九霄返回服务错误提示。');
  return { chapter: {
    title: text(entry.title, 300), content, url: url.href, wordCount: validation.wordCount,
    readableCount: validation.readableCount, validation, notice: UPSTREAM_NOTICE,
  } };
}
