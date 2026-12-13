// Metadata for Ji's Legado entry. The reader uses Novelia's public JSON API.
export const LIGHTNOVEL_SOURCE_URL = 'https://raw.githubusercontent.com/jiwangyihao/source-j-legado/main/fishhawk.json';
const ORIGIN = 'https://n.novelia.cc';
const PROVIDERS = ['kakuyomu', 'syosetu', 'novelup', 'hameln', 'pixiv', 'alphapolis'];
const PAGE_SIZE = 20;
const TRANSLATIONS = ['sakuraParagraphs', 'gptParagraphs', 'youdaoParagraphs', 'baiduParagraphs'];
const CATALOGUES = new WeakMap();

export function getLightNovelSource() {
  return {
    schemaVersion: 1, id: 'lightnovel-fishhawk', name: '轻小说机翻机器人 · 吉的书源集', type: 'lightnovel',
    baseUrl: ORIGIN, originalFormat: 'Legado', sourceUrl: LIGHTNOVEL_SOURCE_URL,
    repositoryUrl: 'https://github.com/jiwangyihao/source-j-legado', documentationUrl: 'https://source.jwyihao.top/',
    exampleBookUrl: `${ORIGIN}/novel/syosetu/n8211je`, sampleBookUrl: `${ORIGIN}/novel/syosetu/n8211je`,
    compatibility: {
      supported: true, mode: 'native-lightnovel', issues: [],
      limitations: [
        '支持公开网络小说的关键词搜索、作品链接、目录和章节文本。仅统计有章节编号的条目，卷名不计入章数。',
        '优先显示站点已有的中文机翻，缺译段落显示日文原文。译文可能存在错漏。',
        '仅访问免登录接口，不执行原书源脚本。文库下载、插图、登录及受限作品暂不支持。',
      ],
    },
  };
}

export function normalizeLightNovelSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.id !== undefined && raw.id !== 'lightnovel-fishhawk') return null;
  const roots = [ORIGIN, `${ORIGIN}/`];
  if (raw.baseUrl !== undefined && !roots.includes(raw.baseUrl)) return null;
  if (raw.bookSourceUrl !== undefined) {
    if (!roots.includes(raw.bookSourceUrl)) return null;
  } else if (raw.type !== 'lightnovel' || raw.id !== 'lightnovel-fishhawk') return null;
  return getLightNovelSource();
}

function fail(helpers, code, message, status = 502) {
  throw new helpers.SourceError(code, message, status);
}

function assertSource(source, helpers) {
  if (!normalizeLightNovelSource(source)) fail(helpers, 'INVALID_SOURCE', '请选择轻小说机翻机器人书源。', 400);
}

function validId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
}

function parseLink(input, helpers, chapter = false) {
  // Match the original string before a URL parser can discard path segments.
  const path = typeof input === 'string' && input.startsWith(`${ORIGIN}/`) ? input.slice(ORIGIN.length) : '';
  const match = path.match(/^\/(?:api\/)?novel\/([^/]+)\/([^/]+)(?:\/chapter\/([^/]+))?\/?$/);
  if (!match || !PROVIDERS.includes(match[1]) || !validId(match[2]) || (chapter ? !validId(match[3]) : match[3] !== undefined)) {
    fail(helpers, 'INVALID_LIGHTNOVEL_URL', `请使用 n.novelia.cc 上的网络小说${chapter ? '章节' : '作品'}链接。`, 422);
  }
  const [, providerId, novelId, chapterId] = match;
  return { providerId, novelId, chapterId, apiUrl: `${ORIGIN}/api/novel/${providerId}/${novelId}` };
}

function restricted(record) {
  const tags = Array.isArray(record.attentions) ? record.attentions : [record.attentions];
  return record.locked === true || record.available === false || record.isPaid === true || record.isVip === true ||
    record.deletedAt != null || (record.visibility !== undefined && record.visibility !== 'public') ||
    tags.some(tag => /R[- ]?18|18禁/i.test(text(tag)));
}

async function readJson(url, helpers, options) {
  const raw = await helpers.fetchText(url, options);
  let data;
  try { data = JSON.parse(raw); } catch { fail(helpers, 'UPSTREAM_FORMAT', '轻小说机翻机器人没有返回有效的 JSON。'); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.error || data.success === false ||
      (data.code !== undefined && data.code !== 0 && data.code !== 200)) {
    fail(helpers, 'UPSTREAM_FORMAT', '轻小说机翻机器人接口返回了错误或无效数据。');
  }
  if (restricted(data)) fail(helpers, 'ACCESS_RESTRICTED', '该作品或章节未公开提供阅读。', 403);
  return data;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function title(record) {
  return (text(record?.titleZh) || text(record?.titleJp)).slice(0, 300);
}

function summary(record, { providerId, novelId }, helpers) {
  const authors = Array.isArray(record.authors) ? record.authors.map(author => text(author?.name) || text(author)) : [];
  const description = text(record.introductionZh) || text(record.introductionJp) || text(record.titleJp);
  return {
    title: title(record), author: authors.filter(Boolean).join('、').slice(0, 200),
    description: helpers.normalizeContent(description.slice(0, 20_000)), coverUrl: '',
    bookUrl: `${ORIGIN}/novel/${providerId}/${novelId}`,
  };
}

export async function searchLightNovel(source, query, page, helpers, options = {}) {
  assertSource(source, helpers);
  if (/^https?:\/\//i.test(query)) {
    const { book } = await getLightNovelBook(source, query, helpers, options);
    return { books: [{ ...book, chapters: undefined }], page, hasMore: false };
  }
  const params = new URLSearchParams({
    page: page - 1, pageSize: PAGE_SIZE, query, provider: PROVIDERS.join(','), level: 1, type: 0, translate: 0, sort: 0,
  });
  const data = await readJson(`${ORIGIN}/api/novel?${params}`, helpers, options);
  if (!Array.isArray(data.items) || data.items.length > PAGE_SIZE || !Number.isInteger(data.pageNumber) || data.pageNumber < 0) {
    fail(helpers, 'UPSTREAM_FORMAT', '轻小说机翻机器人的搜索结果格式异常。');
  }
  const books = data.items.filter(item => title(item) && PROVIDERS.includes(item.providerId) && validId(item.novelId) && !restricted(item))
    .map(item => summary(item, item, helpers));
  return { books, page, hasMore: page < data.pageNumber, notice: '仅搜索公开网络小说，可粘贴 n.novelia.cc 作品链接。' };
}

function verifyIdentity(data, ref, helpers) {
  for (const key of ['providerId', 'novelId', 'chapterId']) {
    if (data[key] !== undefined && data[key] !== ref[key]) fail(helpers, 'UPSTREAM_FORMAT', '作品或章节编号与请求不一致。');
  }
}

async function loadCatalogue(ref, helpers, options) {
  const data = await readJson(ref.apiUrl, helpers, options);
  verifyIdentity(data, { ...ref, chapterId: undefined }, helpers);
  if (!title(data) || !Array.isArray(data.toc)) fail(helpers, 'UPSTREAM_FORMAT', '轻小说机翻机器人缺少书名或目录。');
  const entries = new Map();
  const chapters = [];
  for (const row of data.toc) {
    if (!title(row)) fail(helpers, 'UPSTREAM_FORMAT', '作品目录中有缺少标题的条目。');
    if (row.chapterId == null) continue; // Section headings have titles but no chapter ID.
    if (!validId(row.chapterId) || entries.has(row.chapterId)) fail(helpers, 'UPSTREAM_FORMAT', '作品目录包含无效或重复的章节编号。');
    if (entries.size >= 10_000) fail(helpers, 'TOO_MANY_CHAPTERS', '目录超过 10000 章限制。', 422);
    verifyIdentity(row, { ...ref, chapterId: row.chapterId }, helpers);
    entries.set(row.chapterId, row);
    chapters.push({
      title: title(row), index: entries.size, available: !restricted(row), url: `${ref.apiUrl}/chapter/${row.chapterId}`,
    });
  }
  if (!chapters.length) fail(helpers, 'INCOMPLETE_TOC', '作品目录中没有可识别的章节。', 422);
  const book = { ...summary(data, ref, helpers), chapters, totalChapters: chapters.length, notice: '卷名不计入章数，章节按原目录顺序排列。' };
  return { book, entries, data };
}

function catalogue(ref, helpers, options) {
  // A single checkBook operation shares one catalogue across its three chapter reads.
  const cached = CATALOGUES.get(options);
  if (cached?.url === ref.apiUrl) return cached.pending;
  const pending = loadCatalogue(ref, helpers, options);
  CATALOGUES.set(options, { url: ref.apiUrl, pending });
  return pending;
}

export async function getLightNovelBook(source, input, helpers, options = {}) {
  assertSource(source, helpers);
  const { book } = await catalogue(parseLink(input, helpers), helpers, options);
  return { book };
}

function matchesTitle(entry, japanese, chinese) {
  if (text(entry.titleJp) && text(japanese)) return text(entry.titleJp) === text(japanese);
  return !!text(chinese) && text(entry.titleZh) === text(chinese);
}

function readParagraphs(data, helpers) {
  const original = data.paragraphs;
  if (!Array.isArray(original) || !original.length || original.some(value => typeof value !== 'string')) {
    fail(helpers, 'UPSTREAM_FORMAT', '该章节缺少有效正文段落。');
  }
  const translations = TRANSLATIONS.map(key => data[key]).filter(rows => Array.isArray(rows) && rows.length === original.length);
  let originalCount = 0;
  const lines = original.map((line, index) => {
    if (line.trim().startsWith('<图片>')) return '';
    for (const rows of translations) {
      const translated = text(rows[index]);
      if (translated && !translated.startsWith('<图片>')) return translated;
    }
    if (line.trim()) originalCount++;
    return line;
  });
  const raw = lines.join('\n');
  const content = helpers.normalizeContent(raw);
  if (!content) fail(helpers, 'INVALID_CONTENT', '该章节没有可显示的正文。', 422);
  const validation = helpers.validateChapterContent(content);
  const issues = raw === content ? validation.issues : [...validation.issues, ...helpers.validateChapterContent(raw).issues];
  if (issues.some(issue => issue.code === 'ACCESS_PAGE')) fail(helpers, 'ACCESS_RESTRICTED', '该章节返回登录或访问验证提示。');
  if (issues.some(issue => issue.code === 'ERROR_PAGE')) fail(helpers, 'INVALID_CONTENT', '该章节返回了网页或服务错误提示。');
  const notice = originalCount ? `有 ${originalCount} 段缺少机翻，已显示日文原文。` : '正文采用站点提供的中文机翻。';
  return { content, validation, notice, wordCount: validation.wordCount, readableCount: validation.readableCount };
}

export async function getLightNovelChapter(source, input, helpers, options = {}) {
  assertSource(source, helpers);
  const ref = parseLink(input, helpers, true);
  const { entries, data: novel } = await catalogue(ref, helpers, options);
  const entry = entries.get(ref.chapterId);
  if (!entry) fail(helpers, 'CHAPTER_NOT_FOUND', '在当前作品目录中找不到此章节。', 404);
  if (restricted(entry)) fail(helpers, 'ACCESS_RESTRICTED', '该章节在目录中标记为受限。', 403);
  const url = `${ref.apiUrl}/chapter/${ref.chapterId}`;
  const data = await readJson(url, helpers, options);
  verifyIdentity(data, ref, helpers);
  if (!matchesTitle(novel, data.novelTitleJp, data.novelTitleZh) || !matchesTitle(entry, data.titleJp, data.titleZh)) {
    fail(helpers, 'UPSTREAM_FORMAT', '正文章节的书名或标题与当前目录不一致，请重新打开作品。');
  }
  return { chapter: { title: title(entry), url, ...readParagraphs(data, helpers) } };
}
