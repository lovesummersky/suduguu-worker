import catalogue from './open-library-catalog.json' with { type: 'json' };

// A small, reviewed catalogue of public-domain novels. Pinning the revision also
// pins catalogue order: chapter 100 always refers to the same upstream file.
const REVISION = 'aecdc1a1b8153011f3446ebc5a0d89c3a24fc122';
const REPOSITORY = 'https://github.com/luoxuhai/chinese-novel';
const RAW_ROOT = `https://raw.githubusercontent.com/luoxuhai/chinese-novel/${REVISION}/`;
const GROUPS = [
  { id: 'github-classics-history', category: '历史演义', name: 'GitHub 古典小说 · 历史演义' },
  { id: 'github-classics-myth', category: '鬼怪神魔', name: 'GitHub 古典小说 · 神魔故事' },
  { id: 'github-classics-cases', category: '谴责公案', name: 'GitHub 古典小说 · 公案侠义' },
];
const rawUrl = path => RAW_ROOT + path.split('/').map(encodeURIComponent).join('/');
const bookUrl = book => rawUrl(book.path);
const chapterUrl = (book, index) => rawUrl(book.path.replace(/info\.json$/, `${index}.html`));
const chapterSets = new Map(catalogue.map(book => [book.path, new Set(book.availableIndices)]));

function fail(helpers, code, message, status = 422) {
  if (helpers?.SourceError) throw new helpers.SourceError(code, message, status);
  const error = new Error(message);
  error.code = code;
  error.status = status;
  throw error;
}

function sourceDefinition(group) {
  const books = catalogue.filter(book => book.category === group.category);
  return {
    schemaVersion: 1, id: group.id, catalogId: group.id, type: 'github-catalog', name: group.name,
    baseUrl: RAW_ROOT, sourceUrl: REPOSITORY, revision: REVISION,
    license: 'MIT', licenseUrl: `${REPOSITORY}/blob/${REVISION}/LICENSE`,
    attribution: 'Copyright (c) 2019 Darkce · luoxuhai/chinese-novel · MIT',
    exampleBookUrl: bookUrl(books[0]), sampleBookUrl: bookUrl(books[0]),
    compatibility: {
      supported: true, mode: 'github-catalog', issues: [],
      limitations: [
        `精选 ${books.length} 部古典小说：${books.map(book => book.title).join('、')}。`,
        '直接读取 GitHub 固定版本的公开目录与正文，不执行外部书源脚本。',
        '检测按原目录顺序；不足 200 章的作品不会通过全部三章检测。',
        '开源数据可能有校对或缺章问题，检测结果不证明全文完整。',
      ],
    },
  };
}

export function getOpenLibrarySources() {
  return GROUPS.map(sourceDefinition);
}

export function normalizeOpenLibrarySource(raw) {
  if (!raw || raw.type !== 'github-catalog') return null;
  const group = GROUPS.find(item => item.id === raw.catalogId && item.id === raw.id);
  return group ? sourceDefinition(group) : null;
}

function booksFor(source, helpers) {
  const registered = normalizeOpenLibrarySource(source);
  if (!registered) fail(helpers, 'INVALID_SOURCE', '这不是已登记的 GitHub 古典小说书源。', 400);
  const group = GROUPS.find(item => item.id === registered.id);
  return catalogue.filter(book => book.category === group.category);
}

function checkedUrl(input, helpers) {
  if (typeof input !== 'string' || /(?:^|\/)(?:\.{1,2}|%2e(?:%2e|\.)?|\.%2e)(?:\/|$)/i.test(input)) {
    fail(helpers, 'UNSAFE_URL', '只允许书源目录中已登记的作品和章节链接。', 400);
  }
  let url;
  try { url = new URL(input); } catch { fail(helpers, 'INVALID_URL', '请输入本书源作品或章节的完整 HTTPS 链接。', 400); }
  if (url.protocol !== 'https:' || url.origin !== 'https://raw.githubusercontent.com' || url.username || url.password || url.search || url.hash) {
    fail(helpers, 'UNSAFE_URL', '只允许 GitHub 固定版本的公开作品链接。', 400);
  }
  return url;
}

function findBook(source, input, helpers) {
  const url = checkedUrl(input, helpers);
  const book = booksFor(source, helpers).find(item => bookUrl(item) === url.href);
  if (!book) fail(helpers, 'INVALID_BOOK_URL', '作品不在此书源的精选目录中，请从搜索结果打开。', 400);
  return book;
}

function findChapter(source, input, helpers) {
  const url = checkedUrl(input, helpers);
  for (const book of booksFor(source, helpers)) {
    const prefix = bookUrl(book).replace(/info\.json$/, '');
    if (!url.href.startsWith(prefix)) continue;
    const match = /^(0|[1-9]\d*)\.html$/.exec(url.href.slice(prefix.length));
    if (!match) break;
    const index = Number(match[1]);
    if (!Number.isSafeInteger(index) || index >= book.chapters.length || chapterUrl(book, index) !== url.href) break;
    if (!chapterSets.get(book.path).has(index)) fail(helpers, 'CHAPTER_UNAVAILABLE', '上游目录中的这一章没有对应正文文件。', 404);
    return { book, index };
  }
  fail(helpers, 'INVALID_CHAPTER_URL', '章节不在此书源已登记的原目录中。', 400);
}

function summary(book) {
  return { title: book.title, author: book.author, description: book.intro, bookUrl: bookUrl(book), coverUrl: '' };
}

export async function searchOpenLibrary(source, query, page = 1) {
  const books = booksFor(source);
  const needle = String(query).trim().toLocaleLowerCase();
  const matches = books.filter(book => [book.title, book.author, book.category].join(' ').toLocaleLowerCase().includes(needle));
  return {
    books: page === 1 ? matches.map(summary) : [], page, hasMore: false,
    notice: `此精选书源共 ${books.length} 部作品，可按书名、作者或分类搜索；正文来自 GitHub 固定版本。`,
  };
}

export async function getOpenLibraryBook(source, input, helpers, options = {}) {
  const book = findBook(source, input, helpers);
  const text = await helpers.fetchText(bookUrl(book), options);
  let info;
  try { info = JSON.parse(text); } catch { fail(helpers, 'UPSTREAM_FORMAT', 'GitHub 作品目录不是有效 JSON。', 502); }
  if (!info || info.name !== book.title || !Array.isArray(info.catalogues) || !info.catalogues.length ||
      info.catalogues.length !== book.chapters.length ||
      info.catalogues.some((title, index) => typeof title !== 'string' || !title.trim() || title !== book.chapters[index])) {
    fail(helpers, 'UPSTREAM_FORMAT', 'GitHub 作品目录与已登记版本不一致，未跳过或重排章节。', 502);
  }
  const chapters = info.catalogues.map((title, index) => ({
    title, url: chapterUrl(book, index), index: index + 1, available: chapterSets.get(book.path).has(index),
  }));
  const mismatch = Number(info.catalogueTotal) !== chapters.length;
  return { book: {
    ...summary(book), description: helpers.normalizeContent(typeof info.intro === 'string' ? info.intro : book.intro),
    chapters, totalChapters: chapters.length,
    notice: '按上游目录条目顺序编号，保留楔子、续回与原始标题；标题回数可能与条目序号不同。' +
      (mismatch ? ` 上游 catalogueTotal 标为 ${String(info.catalogueTotal).slice(0, 30)}，本次以真实目录的 ${chapters.length} 个条目为准。` : ''),
  } };
}

export async function getOpenLibraryChapter(source, input, helpers, options = {}) {
  const { book, index } = findChapter(source, input, helpers);
  const url = chapterUrl(book, index);
  const text = await helpers.fetchText(url, options);
  if (/<(?:!doctype|html|head|body)\b/i.test(text) || /(?:cf-chl-|challenge-platform|g-recaptcha|hcaptcha)/i.test(text)) {
    fail(helpers, 'INVALID_CONTENT', '上游返回了完整网页或访问验证页，未将其当作章节正文。', 502);
  }
  const content = helpers.normalizeContent(text);
  const validation = helpers.validateChapterContent(content);
  return { chapter: {
    title: book.chapters[index], content, url, wordCount: validation.wordCount,
    readableCount: validation.readableCount, validation,
  } };
}
