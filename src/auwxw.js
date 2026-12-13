import { parseHTML } from 'linkedom/worker';

// AOAOSTAR lists the site. These selectors follow the site's public HTML.
const ORIGIN = 'https://www.auwxw.com';
const SAMPLE = `${ORIGIN}/aubook/52429.html`;
const BOOK_PATH = /^\/aubook\/(\d+)\.html$/;
const CHAPTER_PATH = /^\/auread\/(\d+)_\d+\.html$/;
const MAX_CHAPTERS = 10_000;

export function getAuwxwSource() {
  return {
    schemaVersion: 1, id: 'auwxw-public', name: '哎呦文学网 · 玄幻修仙', type: 'auwxw', baseUrl: ORIGIN,
    sourceUrl: 'https://legado.aoaostar.com/sources/b778fe6b.json', originalFormat: 'Legado',
    sampleBookUrl: SAMPLE, exampleBookUrl: SAMPLE,
    compatibility: {
      supported: true, mode: 'native-auwxw', searchSupported: true, issues: [],
      limitations: ['可按书名、作者或“玄幻”“修仙”等分类搜索。', '按网站目录顺序读取，最多 10000 项，仅支持公开的单页目录和单页正文。'],
    },
  };
}

export function normalizeAuwxwSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.id !== undefined && raw.id !== 'auwxw-public') return null;
  if (raw.type === 'auwxw' && raw.id !== 'auwxw-public') return null;
  const base = raw.type === 'auwxw' ? raw.baseUrl : raw.bookSourceUrl;
  if (base !== ORIGIN && base !== ORIGIN + '/') return null;
  return getAuwxwSource();
}

function fail(helpers, code, message, status = 502) {
  throw new helpers.SourceError(code, message, status);
}

function checkedId(input, pattern, helpers) {
  const match = typeof input === 'string' && input.startsWith(ORIGIN + '/') && pattern.exec(input.slice(ORIGIN.length));
  if (!match) fail(helpers, 'INVALID_AUWXW_URL', '请使用哎呦文学网的作品或章节链接。', 400);
  return match[1];
}

async function pageAt(source, path, helpers, options) {
  if (!normalizeAuwxwSource(source)) fail(helpers, 'INVALID_SOURCE', '无法识别哎呦文学网书源。', 400);
  const url = ORIGIN + path;
  const result = await helpers.fetchPage(url, options, ORIGIN);
  if (result.url !== url) fail(helpers, 'UPSTREAM_FORMAT', '哎呦文学网返回了其他页面。');
  const { document } = parseHTML(result.text);
  if (document.querySelectorAll('*').length > 45_000) fail(helpers, 'HTML_TOO_COMPLEX', '哎呦文学网页面节点过多。');
  document.querySelectorAll('script,style,noscript,template,iframe,form,nav,footer,[hidden],[aria-hidden="true"]').forEach(node => node.remove());
  return document;
}

function text(node, limit = 300) {
  return (node?.textContent || '').trim().slice(0, limit);
}

function nextPage(document) {
  return [...document.querySelectorAll('a[href]')].find(anchor => /^(?:下一页|下页|末页|尾页)$/.test(text(anchor)));
}

function searchPath(query, page) {
  const key = encodeURIComponent(query);
  return page === 1 ? `/aulist/${key}.html` : `/aulist/topall_${key}_${page}.html`;
}

export async function searchAuwxw(source, query, page, helpers, options = {}) {
  if (/^https:\/\//i.test(query)) {
    const { book } = await getAuwxwBook(source, query, helpers, options);
    return { books: [{ ...book, chapters: undefined }], page, hasMore: false };
  }
  const document = await pageAt(source, searchPath(query, page), helpers, options);
  const books = [];
  const seen = new Set();
  for (const anchor of document.querySelectorAll('.margin0h5 a.fonttext[href]')) {
    const path = anchor.getAttribute('href');
    const title = text(anchor);
    if (!title || !BOOK_PATH.test(path) || seen.has(path)) continue;
    seen.add(path);
    const row = anchor.closest('.right_wid');
    books.push({
      title, author: text(anchor.parentElement.querySelector('a[href^="/aulist/"]'), 200),
      description: text(row?.querySelector('.neirongh5'), 3000), coverUrl: '', bookUrl: ORIGIN + path,
    });
    if (books.length >= 100) break;
  }
  if (!books.length && !document.title.includes('频道') && !/没有找到|暂无结果/.test(document.body.textContent)) {
    fail(helpers, 'UPSTREAM_FORMAT', '哎呦文学网搜索页缺少可识别的结果列表。');
  }
  const next = nextPage(document)?.getAttribute('href');
  const hasMore = next === searchPath(query, page + 1) || next === `/aulist/topall_${query}_${page + 1}.html`;
  return { books, page, hasMore };
}

function catalogue(document, id, helpers) {
  if (!document.querySelector(`a[href="/aubook/${id}.html"]`)) {
    fail(helpers, 'BOOK_IDENTITY_MISMATCH', '哎呦文学网目录与请求的作品不一致。');
  }
  if (nextPage(document)) fail(helpers, 'INCOMPLETE_TOC', '哎呦文学网的目录存在分页，无法确认完整目录。');
  const chapters = [];
  const seen = new Set();
  let latest;
  for (const anchor of document.querySelectorAll('a[href^="/auread/"]')) {
    const path = anchor.getAttribute('href');
    // The header repeats the latest chapter before the ordered list.
    if (/^最新章节\s*[:：]/.test(text(anchor.parentElement))) {
      latest = path;
      continue;
    }
    const title = text(anchor);
    if (CHAPTER_PATH.exec(path)?.[1] !== id || !title || seen.has(path)) {
      fail(helpers, 'INVALID_TOC', '哎呦文学网目录含跨书、重复或无效的章节。');
    }
    if (chapters.length >= MAX_CHAPTERS) fail(helpers, 'TOO_MANY_CHAPTERS', '哎呦文学网目录超过 10000 项。');
    seen.add(path);
    chapters.push({ title, url: ORIGIN + path, index: chapters.length + 1 });
  }
  if (!chapters.length || (latest && !seen.has(latest))) {
    fail(helpers, 'INCOMPLETE_TOC', '哎呦文学网未返回包含最新章节的完整目录。');
  }
  return chapters;
}

export async function getAuwxwBook(source, input, helpers, options = {}) {
  const id = checkedId(input, BOOK_PATH, helpers);
  const detail = await pageAt(source, `/aubook/${id}.html`, helpers, options);
  const meta = key => detail.querySelector(`meta[property="og:${key}"]`)?.getAttribute('content')?.trim() || '';
  const title = meta('novel:book_name').slice(0, 300);
  const tocPath = `/auchapter/${id}.html`;
  if (!title || !detail.querySelector(`a[href="${tocPath}"]`)) {
    fail(helpers, 'UPSTREAM_FORMAT', '哎呦文学网没有返回对应的书名和目录链接。');
  }
  const toc = await pageAt(source, tocPath, helpers, options);
  const chapters = catalogue(toc, id, helpers);
  const cover = `/images/auid/${id}.jpg`;
  return { book: {
    title, author: meta('novel:author').slice(0, 200), description: helpers.normalizeContent(meta('description').slice(0, 3000)),
    coverUrl: detail.querySelector(`img[src="${cover}"]`) ? ORIGIN + cover : '',
    bookUrl: input, chapters, totalChapters: chapters.length, tocPageCount: 1,
  } };
}

export async function getAuwxwChapter(source, input, helpers, options = {}) {
  const id = checkedId(input, CHAPTER_PATH, helpers);
  const document = await pageAt(source, input.slice(ORIGIN.length), helpers, options);
  if (!document.querySelector(`a[href="/aubook/${id}.html"]`)) {
    fail(helpers, 'BOOK_IDENTITY_MISMATCH', '哎呦文学网正文与请求的作品不一致。');
  }
  if (nextPage(document)) fail(helpers, 'INCOMPLETE_CHAPTER', '哎呦文学网本章有后续分页，正文不完整。');
  const title = text(document.querySelector('#ChapterTitle'));
  const body = document.querySelector('#Lab_Contents');
  const content = helpers.normalizeContent(body?.innerHTML || '');
  if (!title || !content) fail(helpers, 'INVALID_CONTENT', '哎呦文学网没有返回有效的章节标题和正文。');
  const validation = helpers.validateChapterContent(content);
  if (validation.issues.some(issue => issue.code === 'ACCESS_PAGE')) fail(helpers, 'ACCESS_RESTRICTED', '哎呦文学网要求登录或验证。');
  if (validation.issues.some(issue => issue.code === 'ERROR_PAGE')) fail(helpers, 'INVALID_CONTENT', '哎呦文学网返回了错误提示。');
  return { chapter: {
    title, content, url: input, pageCount: 1, wordCount: validation.wordCount, readableCount: validation.readableCount, validation,
  } };
}
