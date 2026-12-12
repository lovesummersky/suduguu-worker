// Public endpoints reviewed from tickmao/Novel (MIT), Copyright (c) 2026 Tickmao.
// The repository's licence covers its source configuration, not upstream novels.
// Imported JavaScript, headers and credentials are never executed or forwarded.
const WEB = 'https://www.ihuaben.com';
const CDN = 'https://cdncn.ihuaben.com';
const REVISION = '0bed91e06818597258271229ff9748e44b1df695';
const SOURCE_URL = `https://github.com/tickmao/Novel/blob/${REVISION}/sources/legado/full.json`;
const ID = /^\d{1,16}$/;
const MAX_CHAPTERS = 10_000;
const text = (value, max = 1000) => typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, max) : '';

export function getHuabenSource() {
  return {
    id: 'huaben-public', name: '话本小说 · 公开免费章节', type: 'huaben', baseUrl: WEB,
    sourceUrl: SOURCE_URL, repositoryUrl: 'https://github.com/tickmao/Novel',
    license: 'MIT', attribution: 'Copyright (c) 2026 Tickmao', originalFormat: 'Legado', revision: REVISION,
    exampleBookUrl: `${WEB}/book/11397155.html`,
    compatibility: {
      supported: true, mode: 'native-huaben', issues: [],
      limitations: ['使用专用公开 GET 适配器，不执行原源脚本或导入请求头。', '只读取目录明确标为 FREE 且已发布的章节；其他章节保留序号并标为不可读。', '开源许可仅适用于书源配置，不代表作品正文的授权。访问限制会直接报告。'],
    },
  };
}

export function normalizeHuabenSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.type === 'huaben') {
    if (raw.id !== 'huaben-public' || (raw.baseUrl !== undefined && ![WEB, WEB + '/'].includes(raw.baseUrl))) return null;
    return getHuabenSource();
  }
  if (typeof raw.bookSourceUrl !== 'string' || !text(raw.bookSourceName).includes('话本')) return null;
  try {
    const url = new URL(raw.bookSourceUrl);
    if (url.origin !== WEB || url.pathname !== '/' || url.search || url.username || url.password) return null;
    return getHuabenSource();
  } catch { return null; }
}

function fail(helpers, code, message, status = 422) {
  throw new helpers.SourceError(code, message, status);
}

function publicUrl(input, origin, helpers) {
  let url;
  try { url = new URL(input); } catch { fail(helpers, 'INVALID_HUABEN_URL', '请输入有效的话本作品或章节 HTTPS 链接。'); }
  if (url.origin !== origin || url.username || url.password || url.search || url.hash) {
    fail(helpers, 'INVALID_HUABEN_URL', '话本适配器仅接受指定站点、不含附加参数的作品或章节链接。');
  }
  return url;
}

function bookId(input, helpers) {
  const url = publicUrl(input, WEB, helpers);
  const match = url.pathname.match(/^\/book\/(\d{1,16})\.html$/);
  if (!match) fail(helpers, 'INVALID_HUABEN_URL', '作品链接格式应为 https://www.ihuaben.com/book/作品ID.html。');
  return match[1];
}

async function readJson(url, helpers, options) {
  let data;
  try { data = JSON.parse(await helpers.fetchText(url, options)); }
  catch (error) {
    if (error instanceof helpers.SourceError) throw error;
    fail(helpers, 'UPSTREAM_FORMAT', '话本接口未返回预期 JSON，可能访问受限或接口已变更。', 502);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.code !== 0) {
    fail(helpers, 'HUABEN_ERROR', '话本接口返回错误，未将错误响应作为作品内容。', 502);
  }
  return data;
}

function publishedFree(entry) {
  return entry.chapterType === 'FREE' && entry.status === 'PUBLISHED';
}

async function readCatalogue(id, helpers, options) {
  const data = await readJson(`${CDN}/cdn/chapters/${id}/${Date.now()}`, helpers, options);
  const items = data.modelData?.chapters;
  if (!Array.isArray(items) || !items.length) fail(helpers, 'UPSTREAM_FORMAT', '话本未返回完整的章节目录。', 502);
  if (items.length > MAX_CHAPTERS) fail(helpers, 'TOO_MANY_CHAPTERS', '目录超过 10000 章限制。');
  const seen = new Set();
  for (const entry of items) {
    if (!entry || typeof entry !== 'object' || String(entry.bookId) !== id ||
        !ID.test(String(entry.chapterId)) || !ID.test(String(entry.updateTime)) || Number(entry.updateTime) <= 0 ||
        seen.has(String(entry.chapterId))) {
      fail(helpers, 'UPSTREAM_FORMAT', '话本目录包含无效、重复或不属于此作品的章节，无法确认真实序号。', 502);
    }
    seen.add(String(entry.chapterId));
  }
  return items;
}

function entryUrl(entry) {
  return `${CDN}/cdn/chapter/${entry.bookId}/${entry.chapterId}/${entry.updateTime}`;
}

function assertChapterPayload(raw, helpers) {
  // Inspect raw markup before normalization can remove document or challenge
  // markers. A legitimate chapter may still contain simple paragraphs and brs.
  if (/<\s*(?:!doctype\b|\/?(?:html|head|body)\b)/i.test(raw)) {
    fail(helpers, 'INVALID_CONTENT', '话本正文接口返回了完整网页，未将网页内容作为章节。');
  }
  const issues = helpers.validateChapterContent(raw).issues;
  if (issues.some(issue => issue.code === 'ACCESS_PAGE')) {
    fail(helpers, 'ACCESS_RESTRICTED', '话本正文接口返回登录或访问验证内容，未将其作为正文。', 502);
  }
  if (issues.some(issue => issue.code === 'ERROR_PAGE')) {
    fail(helpers, 'INVALID_CONTENT', '话本正文接口返回服务错误内容，未将其作为章节。');
  }
}

function metadata(html, helpers) {
  const values = new Map();
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const attributes = {};
    for (const match of tag.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
      const key = match[1].toLowerCase();
      if (['property', 'name', 'content'].includes(key)) attributes[key] = match[2] ?? match[3] ?? match[4];
    }
    const key = attributes.property || attributes.name;
    if (key && typeof attributes.content === 'string') values.set(key.toLowerCase(), helpers.normalizeContent(attributes.content));
  }
  const title = text(values.get('og:novel:book_name') || values.get('og:title'), 300).trim();
  if (!title || !values.has('og:novel:author')) fail(helpers, 'UPSTREAM_FORMAT', '话本作品页没有匹配到书名和作者，可能是登录或验证页面。', 502);
  return { title, author: text(values.get('og:novel:author'), 200), description: text(values.get('og:description'), 3000), coverUrl: '' };
}

export async function searchHuaben(source, query, page, helpers, options = {}) {
  if (/^https:\/\//i.test(query)) {
    const { book } = await getHuabenBook(source, query, helpers, options);
    return { books: [{ ...book, chapters: undefined }], page, hasMore: false };
  }
  const data = await readJson(`${WEB}/app/search?indexName=book&keyword=${encodeURIComponent(query)}&page=${page}`, helpers, options);
  const items = data.pageUtil?.pageList;
  if (!Array.isArray(items) || items.length > 500) fail(helpers, 'UPSTREAM_FORMAT', '话本搜索列表格式异常。', 502);
  const books = items.filter(entry => entry && ID.test(String(entry.bookid)) && text(entry.bookname).trim()).map(entry => ({
    title: text(entry.bookname, 300), author: text(entry.authorname, 200),
    description: helpers.normalizeContent(text(entry.bookinfo, 3000)), coverUrl: '', bookUrl: `${WEB}/book/${entry.bookid}.html`,
  }));
  return { books, page, hasMore: data.pageUtil.hasNextPage === true || data.pageUtil.hasNextPage === 'true', notice: '仅尝试读取公开免费章节；付费或其他受限章节会保留目录位置并报告不可读。' };
}

export async function getHuabenBook(source, input, helpers, options = {}) {
  const id = bookId(input, helpers);
  const canonical = `${WEB}/book/${id}.html`;
  const [html, entries] = await Promise.all([helpers.fetchText(canonical, options), readCatalogue(id, helpers, options)]);
  const detail = metadata(html, helpers);
  const chapters = entries.map((entry, index) => ({
    title: text(entry.title, 300) || `第 ${index + 1} 章`, url: entryUrl(entry), index: index + 1, available: publishedFree(entry),
  }));
  return { book: { ...detail, bookUrl: canonical, chapters, totalChapters: chapters.length,
    notice: '只读取目录标为 FREE 且已发布的章节；章节序号按原目录保留，不以免费章节重新编号。' } };
}

export async function getHuabenChapter(source, input, helpers, options = {}) {
  const url = publicUrl(input, CDN, helpers);
  const match = url.pathname.match(/^\/cdn\/chapter\/(\d{1,16})\/(\d{1,16})\/(\d{1,16})$/);
  if (!match) fail(helpers, 'INVALID_CHAPTER_URL', '话本章节链接格式无效。');
  const [, id, chapterId, timestamp] = match;
  const entries = await readCatalogue(id, helpers, options);
  const entry = entries.find(item => String(item.chapterId) === chapterId);
  if (!entry) fail(helpers, 'CHAPTER_NOT_FOUND', '这一章不在上游当前真实目录中。', 404);
  if (!publishedFree(entry)) fail(helpers, 'ACCESS_RESTRICTED', '此章节没有同时标为 FREE 和已发布，未请求受限正文。', 403);
  if (String(entry.updateTime) !== timestamp || entryUrl(entry) !== url.href) {
    fail(helpers, 'INVALID_CHAPTER_URL', '章节链接与真实目录不一致，请重新加载作品目录。');
  }
  const data = await readJson(entryUrl(entry), helpers, options);
  if (typeof data.modelData?.content !== 'string' || !data.modelData.content.trim()) fail(helpers, 'ACCESS_RESTRICTED', '话本没有提供可公开读取的正文。', 502);
  assertChapterPayload(data.modelData.content, helpers);
  const content = helpers.normalizeContent(data.modelData.content.replace(/\[img:[^\]\r\n]{1,2000}\]/g, ''));
  const validation = helpers.validateChapterContent(content);
  if (validation.issues.some(issue => issue.code === 'ACCESS_PAGE')) fail(helpers, 'ACCESS_RESTRICTED', '话本返回登录或访问验证提示，未将其作为正文。', 502);
  if (validation.issues.some(issue => issue.code === 'ERROR_PAGE')) fail(helpers, 'INVALID_CONTENT', '话本返回服务错误提示，未将其作为正文。');
  return { chapter: { title: text(entry.title, 300), content, url: entryUrl(entry), wordCount: validation.wordCount, readableCount: validation.readableCount, validation } };
}
