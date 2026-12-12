import { normalizeHtmlSource, getHtmlBook, getHtmlChapter, searchHtmlBooks } from './html-source.js';

// This transport parses user-browser snapshots. It never fetches an upstream
// page or accepts cookies, authentication headers, scripts, or validation flags.
export const BROWSER_INPUT_LIMIT = 8 * 1024 * 1024;
const PAGE_LIMIT = 2 * 1024 * 1024;
const MAX_SNAPSHOTS = 24;
const ORIGIN = 'https://www.69shuba.com';
const ENCODER = new TextEncoder();
const PAYLOAD_KEYS = new Set(['operation', 'source', 'bookUrl', 'chapterUrl', 'title', 'query', 'page', 'snapshots']);
const SNAPSHOT_KEYS = new Set(['url', 'text', 'status', 'contentType']);
const PROVENANCE = '目录与正文来自已连接浏览器的页面快照；服务器根据快照解析和检测，未独立访问原站。';

function fail(helpers, code, message, status = 400, details) {
  throw new helpers.SourceError(code, message, status, details);
}

function onlyKeys(value, keys, helpers, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(helpers, 'INVALID_REQUEST', `${label}必须是对象。`);
  for (const key of Object.keys(value)) if (!keys.has(key)) fail(helpers, 'INVALID_REQUEST', `${label}不接受字段 ${key}。`);
}

function browserUrl(input, helpers, kind) {
  if (typeof input !== 'string' || !input || input.length > 2000) fail(helpers, 'INVALID_URL', '请提供69书吧的公开作品或章节 HTTPS 网址。');
  const url = helpers.validatePublicUrl(input, ORIGIN);
  if (url.origin !== ORIGIN || url.search || !/^\/(?:book\/[1-9]\d*(?:\.htm|\/)|txt\/[1-9]\d*\/[1-9]\d*)?$/.test(url.pathname)) {
    fail(helpers, 'UNSAFE_URL', '浏览器助手仅支持69书吧公开作品目录和章节，不接受登录、账户、搜索接口或其他站点。');
  }
  if (kind === 'book') {
    const match = url.pathname.match(/^\/book\/([1-9]\d*)(?:\.htm|\/)$/);
    if (!match) fail(helpers, 'INVALID_BOOK_URL', '请输入69书吧作品链接或完整目录链接。');
    url.pathname = `/book/${match[1]}/`;
  } else if (kind === 'chapter' && !/^\/txt\/[1-9]\d*\/[1-9]\d*$/.test(url.pathname)) {
    fail(helpers, 'INVALID_CHAPTER_URL', '请输入69书吧公开章节链接。');
  }
  return url.href;
}

export function getBrowserSource(helpers) {
  return normalizeHtmlSource({
    schemaVersion: 1, name: '69书吧 · 浏览器辅助', type: 'html', transport: 'browser', baseUrl: ORIGIN,
    sampleBookUrl: `${ORIGIN}/book/88724/`,
    book: { title: '#catalog h1 a', chapters: '#catalog li a' },
    chapter: { title: '.txtnav h1', content: '.txtnav', exclude: 'h1,.txtinfo,#txtright' },
    search: null,
  }, helpers);
}

function checkedSource(raw, helpers) {
  const expected = getBrowserSource(helpers);
  if (raw === undefined) return expected;
  if (!raw || typeof raw !== 'object' || raw.transport !== 'browser' || raw.baseUrl !== ORIGIN) {
    fail(helpers, 'BROWSER_SOURCE_UNSUPPORTED', '浏览器助手当前仅支持网站提供的69书吧配置，请重新连接并添加该书源。', 422);
  }
  const source = normalizeHtmlSource(raw, helpers);
  if (source.transport !== 'browser' || source.baseUrl !== ORIGIN || JSON.stringify(source.book) !== JSON.stringify(expected.book) ||
      JSON.stringify(source.chapter) !== JSON.stringify(expected.chapter) || source.search !== null) {
    fail(helpers, 'BROWSER_SOURCE_UNSUPPORTED', '浏览器助手当前仅支持网站提供的69书吧配置，请重新连接并添加该书源。', 422);
  }
  return { ...expected, name: source.name, ...(typeof source.enabled === 'boolean' ? { enabled: source.enabled } : {}) };
}

function snapshotMap(input, helpers) {
  if (!Array.isArray(input) || input.length > MAX_SNAPSHOTS) fail(helpers, 'INVALID_REQUEST', '浏览器一次最多提交24张页面快照。');
  const map = new Map();
  let total = 0;
  for (const snapshot of input) {
    onlyKeys(snapshot, SNAPSHOT_KEYS, helpers, '页面快照');
    const url = browserUrl(snapshot.url, helpers);
    if (url !== snapshot.url || map.has(url)) fail(helpers, 'INVALID_REQUEST', '页面快照地址必须是规范、无片段且不重复的 HTTPS 网址。');
    if (typeof snapshot.text !== 'string' || !snapshot.text.trim()) fail(helpers, 'INVALID_REQUEST', '页面快照需要非空 HTML 文本。');
    const bytes = ENCODER.encode(snapshot.text).byteLength;
    total += bytes;
    if (bytes > PAGE_LIMIT || total > BROWSER_INPUT_LIMIT) fail(helpers, 'REQUEST_TOO_LARGE', '浏览器快照超过单页2 MiB或总计8 MiB的限制。', 413);
    if (!Number.isInteger(snapshot.status) || snapshot.status < 200 || snapshot.status > 599 ||
        typeof snapshot.contentType !== 'string' || snapshot.contentType.length > 200 ||
        !/^(?:text\/html|application\/xhtml\+xml)(?:\s*;[^\r\n]*)?$/i.test(snapshot.contentType)) {
      fail(helpers, 'INVALID_REQUEST', '页面快照需要有效 HTTP 状态和 HTML 内容类型。');
    }
    map.set(url, { ...snapshot, url });
  }
  return map;
}

export async function parseBrowserRequest(payload, helpers, options = {}) {
  onlyKeys(payload, PAYLOAD_KEYS, helpers, '浏览器读取请求');
  if (!['source', 'book', 'chapter', 'search'].includes(payload.operation)) fail(helpers, 'INVALID_REQUEST', '浏览器读取操作不受支持。');
  if (payload.operation === 'source') {
    if (Object.keys(payload).some(key => key !== 'operation')) fail(helpers, 'INVALID_REQUEST', '获取浏览器书源只接受 operation 字段。');
    return { source: getBrowserSource(helpers) };
  }
  const source = checkedSource(payload.source, helpers);
  const snapshots = snapshotMap(payload.snapshots ?? [], helpers);
  const browserHelpers = {
    ...helpers,
    fetchPage: async input => {
      if (options.deadline && options.deadline <= Date.now()) fail(helpers, 'TIMEOUT', '浏览器读取已达到时间限制，请重试当前操作。', 504);
      const url = browserUrl(input, helpers);
      const result = snapshots.get(url);
      if (!result) fail(helpers, 'BROWSER_PAGE_REQUIRED', '需要由已连接的浏览器读取页面。', 409, { url });
      // HTML is decoded in the source browser before submission. Its original
      // meta charset may still say GBK; interpreting that text as bytes again
      // would corrupt it. Access checks still run before any prose parsing.
      helpers.rejectAccessPage(result.text, url, result.status);
      if ([401, 403].includes(result.status)) helpers.accessProblem(url, result.status, { accessKind: 'restricted' });
      if (result.status === 429) fail(helpers, 'RATE_LIMITED', '原站请求过于频繁（429），请稍后重试。', 502);
      if (result.status === 404) fail(helpers, 'NOT_FOUND', '原站没有找到这本书或这一章（404）。', 404);
      if (result.status < 200 || result.status >= 300) fail(helpers, 'UPSTREAM_ERROR', `浏览器页面请求失败（${result.status}）。`, 502, { upstreamStatus: result.status });
      return result;
    },
  };
  let result;
  if (payload.operation === 'book') result = await getHtmlBook(source, browserUrl(payload.bookUrl, helpers, 'book'), browserHelpers, options);
  else if (payload.operation === 'chapter') result = await getHtmlChapter(source, browserUrl(payload.chapterUrl, helpers, 'chapter'), browserHelpers, options);
  else {
    const query = typeof payload.query === 'string' ? payload.query.trim() : '';
    if (!/^https:\/\//i.test(query)) fail(helpers, 'SEARCH_NOT_AVAILABLE', '69书吧浏览器书源暂不支持关键词搜索，请从原站复制作品链接并直接打开。', 422);
    const page = payload.page === undefined ? 1 : Number(payload.page);
    if (page !== 1) fail(helpers, 'INVALID_PAGE', '作品链接仅支持第1页。');
    result = await searchHtmlBooks(source, browserUrl(query, helpers, 'book'), 1, browserHelpers, options);
  }
  for (const item of [result.book, result.chapter, ...(result.books || [])].filter(Boolean)) {
    if (result.book || result.books) item.title = item.title.replace(/最新章节\s*$/, '').trim();
    item.provenance = 'browser-snapshot';
    item.notice = `${PROVENANCE}${item.notice || ''}`;
  }
  return { ...result, provenance: 'browser-snapshot' };
}
