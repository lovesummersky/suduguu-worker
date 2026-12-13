import { parseHTML } from 'linkedom/worker';

// These rules only select text from public HTML. No page script is evaluated.
const MAX_NODES = 45_000;
const MAX_CHAPTERS = 10_000;
const MAX_PAGES = 12;
const MAX_TOC_PAGES = 12;
const BOOK_TITLES = ['meta[property="og:novel:book_name"]', 'meta[property="og:book:book_name"]', '.itemtxt h1 a', '#info h1', '.book-info h1', '.bookinfo h1', 'h1 a', 'h1'];
const AUTHORS = ['meta[property="og:novel:author"]', 'meta[name="author"]', '.itemtxt p a', '#info p', '.author'];
const DESCRIPTIONS = ['.des', '#intro', '.intro', '.book-intro', '.description', 'meta[property="og:description"]', 'meta[name="description"]'];
const COVERS = ['.item img', '#fmimg img', '.book-cover img', '.cover img', 'meta[property="og:image"]'];
const TOCS = ['#list', '#listmain', '#chapterlist', '#chapters', '.listmain', '.chapterlist', '.chapter-list', '.book-list', '.dir', '.catalog', '.catalogue', '.volume-list'];
const CONTENTS = ['#content', '#chaptercontent', '#chapter-content', '.con', '.read-content', '.readcontent', '.chapter-content', '.chaptercontent', '.article-content', '.content_read', 'article'];
const CHAPTER_TITLES = ['.submenu h1', '.bookname h1', '.reader-title', '.chapter-title', 'h1', 'h2'];
const SOURCE_KEYS = new Set(['schemaVersion', 'id', 'name', 'type', 'transport', 'baseUrl', 'sourceUrl', 'exampleBookUrl', 'sampleBookUrl', 'search', 'book', 'chapter', 'compatibility', 'enabled', 'originalFormat']);
const NOTICE = '自动识别基于公开网页结构；站点改版后可能需要重新识别。首章验证不代表第 1、100、200 项或全书均已通过。';
const SEARCH_LABEL = /^(?:搜索小说|搜索|站内搜索|搜书|search)$/i;
const SEARCH_ENTRIES = new WeakMap();

function fail(helpers, code, message, status = 422, details) { throw new helpers.SourceError(code, message, status, details); }
const text = (value, max = 1000) => typeof value === 'string' ? value.slice(0, max).trim() : '';
function stableId(origin) {
  let hash = 2166136261;
  for (const char of origin) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return 'html-' + (hash >>> 0).toString(16);
}
function onlyKeys(value, allowed, helpers, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(helpers, 'INVALID_SOURCE', `${label} 必须是对象。`, 400);
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(helpers, 'UNSUPPORTED_RULE', `${label} 不支持字段 ${key}；HTML 书源只接受声明式选择规则。`, 400);
}

function selector(value, helpers, label, optional = false) {
  if (optional && (value === undefined || value === '')) return undefined;
  // Bounded simple selectors: tags, classes, IDs, child/descendant relations,
  // and exact attribute matches. No pseudo-classes, universal selectors or JS.
  if (typeof value !== 'string' || !value || value.length > 180 || value.split(',').length > 4 ||
      /[*+~\\{};()\u0000-\u001f]/.test(value) ||
      !value.split(',').every(group => group.trim().split(/\s*>\s*|\s+/).every(part =>
        /^(?:[a-z][a-z0-9-]*)?(?:[.#][a-zA-Z_][\w-]*)*(?:\[[a-zA-Z_][\w-]*(?:=["'][^"'<>\[\]]{1,100}["'])?\])?$/.test(part) && part))) {
    fail(helpers, 'INVALID_SOURCE', `${label} 只允许最多 180 字符的简单 CSS 选择器。`, 400);
  }
  if (/^(?:body|html)$/i.test(value.trim()) && /content|chapters/.test(label)) fail(helpers, 'INVALID_SOURCE', `${label} 不能选择整个网页。`, 400);
  return value;
}

function sameUrl(value, base, origin, helpers, label = '网页链接') {
  if (typeof value !== 'string' || !value.trim()) fail(helpers, 'INVALID_URL', `${label}为空。`, 400);
  const url = helpers.validatePublicUrl(value, base);
  if (url.origin !== origin) fail(helpers, 'UNSAFE_URL', `${label}跨越书源站点，已阻止访问。`, 400);
  return url.href;
}

export function normalizeHtmlSource(raw, helpers) {
  onlyKeys(raw, SOURCE_KEYS, helpers, 'HTML 书源');
  if (raw.type !== 'html' || raw.schemaVersion !== 1) fail(helpers, 'INVALID_SOURCE', 'HTML 书源必须使用 schemaVersion: 1 和 type: html。', 400);
  const origin = helpers.validatePublicUrl(raw.baseUrl).origin;
  const source = {
    schemaVersion: 1, id: stableId(origin), name: text(raw.name, 120) || new URL(origin).hostname,
    type: 'html', baseUrl: origin, sourceUrl: origin, originalFormat: 'HTML',
  };
  if (raw.transport !== undefined) {
    if (raw.transport !== 'browser') fail(helpers, 'INVALID_SOURCE', 'HTML transport 只接受 browser，或省略此字段使用服务器读取。', 400);
    source.transport = 'browser';
  }
  if (raw.id === 'sudugu520' && origin === 'https://www.sudugu520.com') source.id = raw.id;
  onlyKeys(raw.book, new Set(['title', 'author', 'description', 'cover', 'chapters']), helpers, 'book');
  source.book = {};
  for (const key of ['title', 'author', 'description', 'cover', 'chapters']) {
    const rule = selector(raw.book[key], helpers, `book.${key}`, !['title', 'chapters'].includes(key));
    if (rule) source.book[key] = rule;
  }
  onlyKeys(raw.chapter, new Set(['title', 'content', 'nextPage', 'exclude']), helpers, 'chapter');
  source.chapter = {
    title: selector(raw.chapter.title, helpers, 'chapter.title'),
    content: selector(raw.chapter.content, helpers, 'chapter.content'),
  };
  if (raw.chapter.nextPage) source.chapter.nextPage = selector(raw.chapter.nextPage, helpers, 'chapter.nextPage');
  if (raw.chapter.exclude) source.chapter.exclude = selector(raw.chapter.exclude, helpers, 'chapter.exclude');
  source.search = null;
  if (raw.search != null) {
    onlyKeys(raw.search, new Set(['url', 'links']), helpers, 'search');
    if (typeof raw.search.url !== 'string' || raw.search.url.length > 1800 || !raw.search.url.includes('{{query}}') ||
        /\{\{(?!query\}\}|page\}\})/.test(raw.search.url) || /@js:|<js>|javascript:/i.test(raw.search.url)) {
      fail(helpers, 'INVALID_SOURCE', 'search.url 需包含 {{query}}，且只能使用 query/page 参数。', 400);
    }
    const probe = raw.search.url.replace(/\{\{query\}\}/g, 'sample').replace(/\{\{page\}\}/g, '1');
    sameUrl(probe, origin, origin, helpers, '搜索接口');
    source.search = { url: raw.search.url, links: selector(raw.search.links, helpers, 'search.links') };
  }
  const sample = raw.sampleBookUrl || raw.exampleBookUrl;
  if (sample) source.sampleBookUrl = source.exampleBookUrl = sameUrl(sample, origin, origin, helpers, '示例作品链接');
  source.compatibility = {
    supported: true, mode: 'declarative-html', searchSupported: Boolean(source.search), issues: [],
    limitations: ['仅读取同源公开 HTTPS HTML 和 GET 搜索；不执行远程脚本、登录或 Cookie 规则。',
      '支持可核验页码与作品身份的 p-N.html 目录分页，最多 12 页、10000 项；单章分页最多 12 页，取不全时直接报错。', NOTICE],
  };
  if (!source.search) source.compatibility.limitations.unshift('未识别可验证的 GET 搜索，可直接填写作品链接打开。');
  if (source.transport === 'browser') {
    source.compatibility.mode = 'browser-html';
    source.compatibility.limitations.unshift('需要在同一桌面浏览器安装并连接浏览器助手；目录和正文来自浏览器页面快照，服务器只解析和检测。');
  }
  if (typeof raw.enabled === 'boolean') source.enabled = raw.enabled;
  return source;
}

export function getSuduguSource() {
  return {
    schemaVersion: 1, id: 'sudugu520', name: '速读谷 · 玄幻仙侠', type: 'html', baseUrl: 'https://www.sudugu520.com',
    sourceUrl: 'https://www.sudugu520.com/', originalFormat: 'HTML',
    sampleBookUrl: 'https://www.sudugu520.com/102/', exampleBookUrl: 'https://www.sudugu520.com/102/',
    search: { url: 'https://www.sudugu520.com/i/sor.aspx?key={{query}}', links: '.itemtxt h3 a,.itemtxt h1 a' },
    book: { title: '.itemtxt h1 a', author: '.itemtxt p a', description: '.des', cover: '.item img', chapters: '#list a' },
    chapter: { title: '.submenu h1', content: '.con', nextPage: '.prenext a' },
    compatibility: { supported: true, mode: 'declarative-html', searchSupported: true, issues: [],
      limitations: ['公开网页与 GET 搜索适配；不执行网站脚本。', '目录分页完整合并，最多 12 页、10000 项；单章分页合并后再计算有效字数，最多 12 页。', NOTICE] },
  };
}

function documentFor(result, helpers) {
  if (!result || typeof result.text !== 'string') fail(helpers, 'UPSTREAM_FORMAT', '网站没有返回 HTML。', 502);
  const raw = result.text;
  if (!/<(?:!doctype|html|head|body|div|main|article|h1)\b/i.test(raw.slice(0, 3000))) fail(helpers, 'UNRECOGNIZED_SITE', '该网址没有提供可识别的小说 HTML 页面。');
  const { document } = parseHTML(raw);
  if (document.querySelectorAll('*').length > MAX_NODES) fail(helpers, 'HTML_TOO_COMPLEX', '网页节点过多，已停止自动识别。', 502);
  const title = document.querySelector('title')?.textContent || '';
  const cloudflare = document.querySelector('script[src*="/cdn-cgi/challenge"],iframe[src*="/cdn-cgi/challenge"],form[action*="/cdn-cgi/challenge"],[id^="cf-chl-"]');
  const challenge = cloudflare || document.querySelector('.g-recaptcha,.hcaptcha,.h-captcha,.turnstile-wrapper');
  const chineseChallenge = /^(?:请稍候|正在进行安全验证)[.…。\s]*$/.test(title.trim());
  if (/^(?:just a moment\b|access denied\b|captcha\b|attention required\b|login\b|sign in\b|登录|ログイン|人机验证|访问验证|security verification\b|verify you are human\b)/i.test(title.trim()) || challenge || chineseChallenge) {
    fail(helpers, 'ACCESS_RESTRICTED', '网站返回登录或访问验证页面，无法自动生成可阅读书源。', 502,
      { accessUrl: result.url, upstreamStatus: result.status || 200, accessKind: challenge || chineseChallenge || /^(?:just a moment|captcha|attention required|人机验证|访问验证|security verification|verify you are human)/i.test(title.trim()) ? 'challenge' : 'restricted', ...(cloudflare ? { provider: 'cloudflare' } : {}) });
  }
  if (/\b(?:401|403|404|429|500|502|503|504)\b|bad gateway|service unavailable|not found|页面不存在|网站维护/i.test(title)) {
    fail(helpers, 'UPSTREAM_ERROR', '网站返回错误页面，未将其作为作品内容。', 502);
  }
  document.querySelectorAll('script,style,noscript,template,iframe,object,embed,svg,canvas').forEach(node => node.remove());
  // Responsive menus may hide public search links until the menu is opened.
  // Retain only their href metadata; hidden DOM is still removed before prose extraction.
  SEARCH_ENTRIES.set(document, [...document.querySelectorAll('a[href]')]
    .filter(anchor => SEARCH_LABEL.test(linkLabel(anchor))).slice(0, 24).map(anchor => anchor.getAttribute('href')));
  document.querySelectorAll('[hidden],[aria-hidden="true"]').forEach(node => node.remove());
  // Inline display:none is common for tracking and alternate text, not prose.
  document.querySelectorAll('[style]').forEach(node => { if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(node.getAttribute('style'))) node.remove(); });
  return document;
}

async function pageAt(input, source, helpers, options) {
  const url = sameUrl(input, source.baseUrl, source.baseUrl, helpers);
  const result = await helpers.fetchPage(url, options, source.baseUrl);
  const finalUrl = sameUrl(result.url || url, url, source.baseUrl, helpers);
  return { document: documentFor(result, helpers), url: finalUrl };
}

function nodeText(node, helpers, max = 3000, exclude) {
  if (!node) return '';
  if (node.tagName === 'META') return helpers.normalizeContent(`<div>${node.getAttribute('content') || ''}</div>`).slice(0, max).trim();
  const clone = node.cloneNode(true);
  if (exclude) clone.querySelectorAll(exclude).forEach(child => child.remove());
  clone.querySelectorAll('script,style,noscript,template,iframe,form,nav,footer,button,input,select,textarea').forEach(child => child.remove());
  // Force HTML normalization even when the only child is an image or another
  // inline element; its serialized tag must never count as prose or a title.
  return helpers.normalizeContent(`<div>${clone.innerHTML || clone.textContent || ''}</div>`).slice(0, max).trim();
}
function field(document, rule, helpers, max = 3000) { return rule ? nodeText(document.querySelector(rule), helpers, max) : ''; }
function extractTitle(document, rule, helpers) {
  return field(document, rule, helpers, 500).replace(/^\s*.*?\s*[>›»]\s*(?=第)/, '')
    .replace(/\s*[（(]\s*(?:第?\s*\d+\s*页(?:\s*[/／]\s*\d+\s*页?)?|\d+(?:\s*[/／]\s*\d+)?)\s*[）)]\s*$/, '').trim();
}
function cover(document, rule, base, helpers) {
  const node = rule && document.querySelector(rule);
  const input = node && (node.getAttribute('src') || node.getAttribute('content'));
  if (!input) return '';
  try { return helpers.validatePublicUrl(input, base).href; } catch { return ''; }
}
function linkLabel(anchor) { return (anchor.textContent || '').replace(/\s+/g, '').trim(); }
function nextPageLinks(document, rule = 'a[href]') {
  return [...document.querySelectorAll(rule)].filter(anchor => /^(?:下一页|下页|nextpage|next›|next»|下一頁)$/i.test(linkLabel(anchor)));
}
function directoryPagination(document, chapters) {
  // A directory with a page switch or next-page link cannot be assumed complete.
  const last = chapters[chapters.length - 1];
  const context = last?.parentElement?.parentElement?.parentElement || document;
  return [...document.querySelectorAll('a[href]')].some(a => /^(?:下一页|下页|下页目录|下一頁|末页|尾页)$/i.test(linkLabel(a))) ||
    [...context.querySelectorAll('select')].some(node => node.querySelectorAll('option').length > 1);
}

function tocIdentity(input) {
  const url = new URL(input);
  const match = url.pathname.match(/^(.*\/)p-([1-9]\d*)\.html$/);
  if (match) return { path: match[1], page: Number(match[2]), search: url.search };
  return url.pathname.endsWith('/') ? { path: url.pathname, page: 1, search: url.search } : null;
}

function tocPageUrl(firstUrl, page) {
  const url = new URL(firstUrl);
  if (page > 1) url.pathname += `p-${page}.html`;
  return url.href;
}

function tocPagination(document, url, source, helpers) {
  const controls = [...new Set(document.querySelectorAll('#pages select,.pages select'))]
    .filter(select => select.querySelectorAll('option').length > 1);
  if (!controls.length) {
    if (directoryPagination(document, [...document.querySelectorAll(source.book.chapters)])) {
      fail(helpers, 'PAGINATED_TOC', '目录存在分页，但页码或翻页规则无法核验；未截断、补造或重排章节。');
    }
    return null;
  }
  if (controls.length !== 1) fail(helpers, 'PAGINATED_TOC', '目录存在多个分页控件，无法确认完整目录。');
  const select = controls[0], options = [...select.querySelectorAll('option')];
  if (options.length > MAX_TOC_PAGES) fail(helpers, 'TOC_PAGE_LIMIT', '目录超过 12 页，未返回部分目录。');
  const selected = options.filter(option => option.hasAttribute('selected'));
  if (selected.length !== 1 || !options.every((option, index) => linkLabel(option) === `第${index + 1}页`)) {
    fail(helpers, 'PAGINATED_TOC', '目录存在分页，但连续页码或当前选中页无法核验。');
  }
  const number = options.indexOf(selected[0]) + 1, identity = tocIdentity(url);
  if (!identity || number !== identity.page || (number === 1 && new URL(url).pathname !== identity.path)) {
    fail(helpers, 'INCOMPLETE_TOC', '目录当前页与网页地址不一致，无法确认完整目录。');
  }
  const firstUrl = new URL(url);
  firstUrl.pathname = identity.path;
  const container = select.closest('#pages,.pages');
  const navigation = (label, expected) => {
    const links = [...container.querySelectorAll('a[href]')].filter(anchor => label.test(linkLabel(anchor)));
    if (!expected) {
      if (links.length) fail(helpers, 'INCOMPLETE_TOC', '目录首页或末页的翻页链接与页码矛盾。');
      return '';
    }
    if (!links.length) fail(helpers, 'INCOMPLETE_TOC', '目录缺少连续翻页链接，未返回部分目录。');
    for (const link of links) {
      if (sameUrl(link.getAttribute('href'), url, source.baseUrl, helpers, '目录翻页链接') !== expected) {
        fail(helpers, 'INCOMPLETE_TOC', '目录翻页链接跳页、循环或指向其他作品，未返回部分目录。');
      }
    }
    return expected;
  };
  navigation(/^(?:上一页|上页|上一頁)$/i, number > 1 ? tocPageUrl(firstUrl.href, number - 1) : '');
  const next = navigation(/^(?:下一页|下页|下页目录|下一頁)$/i, number < options.length ? tocPageUrl(firstUrl.href, number + 1) : '');
  return { number, total: options.length, firstUrl: firstUrl.href, next };
}

function parseBook(document, url, source, helpers) {
  const title = field(document, source.book.title, helpers, 300);
  if (!title) fail(helpers, 'UNRECOGNIZED_BOOK', '作品页没有匹配到书名，请重新识别网站。');
  const anchors = [...document.querySelectorAll(source.book.chapters)];
  if (!anchors.length || anchors.length > MAX_CHAPTERS) fail(helpers, anchors.length > MAX_CHAPTERS ? 'TOO_MANY_CHAPTERS' : 'UNRECOGNIZED_TOC', '未找到完整目录，或目录超过 10000 项。');
  const seen = new Set();
  const chapters = anchors.map((anchor, index) => {
    const chapterTitle = nodeText(anchor, helpers, 300);
    if (!chapterTitle) fail(helpers, 'INVALID_TOC', '目录包含无标题章节，无法确认原始顺序。');
    const chapterUrl = sameUrl(anchor.getAttribute('href'), url, source.baseUrl, helpers, '章节链接');
    if (seen.has(chapterUrl) || chapterUrl === url) fail(helpers, 'INVALID_TOC', '目录包含重复章节或作品自身链接，请重新识别。');
    seen.add(chapterUrl);
    return { title: chapterTitle, url: chapterUrl, index: index + 1, available: true };
  });
  return {
    title, author: field(document, source.book.author, helpers, 200).replace(/^作者\s*[:：]\s*/, ''),
    description: field(document, source.book.description, helpers), coverUrl: cover(document, source.book.cover, url, helpers),
    bookUrl: url, chapters, totalChapters: chapters.length, notice: NOTICE,
  };
}

async function completeBook(firstPage, requestedUrl, source, helpers, options) {
  const requested = sameUrl(requestedUrl, source.baseUrl, source.baseUrl, helpers, '作品链接');
  const identity = tocIdentity(requested);
  if (identity?.page > 1) fail(helpers, 'INCOMPLETE_TOC', '请提供作品首页网址；从中间目录页读取会遗漏前面的章节。');
  const book = parseBook(firstPage.document, firstPage.url, source, helpers);
  let state = tocPagination(firstPage.document, firstPage.url, source, helpers);
  if (!state) {
    if (tocIdentity(firstPage.url)?.page > 1) fail(helpers, 'INCOMPLETE_TOC', '目录位于中间页，无法确认完整目录。');
    return { ...book, tocPageCount: 1 };
  }
  if (state.number !== 1 || firstPage.url !== requested || state.firstUrl !== firstPage.url) {
    fail(helpers, 'INCOMPLETE_TOC', '作品首页发生跨作品或跳页重定向，未返回部分目录。');
  }
  const total = state.total, seen = new Set(), chapters = [];
  const append = entries => {
    for (const entry of entries) {
      const target = tocIdentity(entry.url);
      if (seen.has(entry.url) || (target && target.path === identity?.path && target.search === identity.search)) {
        fail(helpers, 'INVALID_TOC', '目录包含跨页重复章节或目录翻页链接，无法确认原始顺序。');
      }
      if (chapters.length >= MAX_CHAPTERS) fail(helpers, 'TOO_MANY_CHAPTERS', '完整目录超过 10000 项，未返回部分目录。');
      seen.add(entry.url);
      chapters.push({ ...entry, index: chapters.length + 1 });
    }
  };
  append(book.chapters);
  let pages = 1;
  while (state.next) {
    if (pages >= MAX_TOC_PAGES) fail(helpers, 'TOC_PAGE_LIMIT', '目录超过 12 页，未返回部分目录。');
    const next = state.next;
    const page = await pageAt(next, source, helpers, options);
    if (page.url !== next) fail(helpers, 'INCOMPLETE_TOC', '目录翻页发生跳页或跨作品重定向，未返回部分目录。');
    const nextState = tocPagination(page.document, page.url, source, helpers);
    if (!nextState || nextState.number !== pages + 1 || nextState.total !== total || nextState.firstUrl !== firstPage.url) {
      fail(helpers, 'INCOMPLETE_TOC', '目录分页数量或页码发生变化，未返回部分目录。');
    }
    const part = parseBook(page.document, page.url, source, helpers);
    if (part.title !== book.title || part.author !== book.author) fail(helpers, 'BOOK_IDENTITY_MISMATCH', '目录分页的书名或作者不一致，未合并其他作品。');
    append(part.chapters);
    pages++;
    state = nextState;
  }
  if (pages !== total) fail(helpers, 'INCOMPLETE_TOC', '目录未读取至声明的末页，未返回部分目录。');
  return { ...book, chapters, totalChapters: chapters.length, tocPageCount: pages,
    notice: `已按原目录顺序合并 ${pages} 页。${NOTICE}` };
}

export async function getHtmlBook(raw, input, helpers, options = {}) {
  const source = normalizeHtmlSource(raw, helpers);
  const page = await pageAt(input, source, helpers, options);
  return { book: await completeBook(page, input, source, helpers, options) };
}

function pageIdentity(input) {
  const url = new URL(input);
  // The extensionless /book-id/chapter-id-N form uses decimal IDs only.
  const numbered = url.pathname.match(/^(\/\d+\/\d+)(?:-([1-9]\d*))?$/);
  if (numbered) return { stem: numbered[1], extension: '', page: Number(numbered[2] || 1), search: url.search };
  const match = url.pathname.match(/^(.*?)(?:[-_]([1-9]\d*))?(\.[a-zA-Z0-9]{1,8})$/);
  return match ? { stem: match[1], extension: match[3], page: match[2] ? Number(match[2]) : 1, search: url.search } : null;
}
function checkNextPage(current, next, first, helpers) {
  const prior = pageIdentity(current), target = pageIdentity(next), origin = pageIdentity(first);
  if (!prior || !target || !origin || target.stem !== origin.stem || target.extension !== origin.extension ||
      target.search !== origin.search || target.page !== prior.page + 1) {
    fail(helpers, 'UNVERIFIED_CHAPTER_PAGINATION', '下一页链接不能确认属于同一章节，未合并其他章节正文。');
  }
}
function checkFirstPageRedirect(requested, redirected, helpers) {
  const expected = pageIdentity(requested), actual = pageIdentity(redirected);
  if (!expected || !actual || actual.stem !== expected.stem || actual.extension !== expected.extension ||
      actual.search !== expected.search || actual.page !== expected.page) {
    fail(helpers, 'INVALID_CONTENT', '章节首个请求重定向到了不同页面，无法确认完整正文。');
  }
}

export async function getHtmlChapter(raw, input, helpers, options = {}) {
  const source = normalizeHtmlSource(raw, helpers);
  const firstUrl = sameUrl(input, source.baseUrl, source.baseUrl, helpers, '章节链接');
  let current = firstUrl, title = '', pages = 0;
  const contents = [], seen = new Set();
  while (current) {
    if (++pages > MAX_PAGES || seen.has(current)) fail(helpers, 'INCOMPLETE_CHAPTER', '章节分页超过限制或出现循环，未把不完整正文计为通过。');
    seen.add(current);
    const { document, url } = await pageAt(current, source, helpers, options);
    if (url !== current) {
      if (pages > 1) checkNextPage(contents.length === 1 ? firstUrl : [...seen][seen.size - 2], url, firstUrl, helpers);
      else checkFirstPageRedirect(firstUrl, url, helpers);
    }
    const pageTitle = extractTitle(document, source.chapter.title, helpers);
    if (!pageTitle || (title && title !== pageTitle)) fail(helpers, 'CHAPTER_IDENTITY_MISMATCH', '章节分页标题不一致，未拼接其他章节。');
    title ||= pageTitle;
    const node = document.querySelector(source.chapter.content);
    if (!node || /^(?:BODY|HTML)$/.test(node.tagName)) fail(helpers, 'UNRECOGNIZED_CONTENT', '没有匹配到独立正文区域，请重新识别网站。');
    const content = nodeText(node, helpers, 1_500_000, source.chapter.exclude);
    if (!content) fail(helpers, 'EMPTY_CONTENT', '正文区域为空，可能依赖脚本渲染或访问权限。');
    const pageValidation = helpers.validateChapterContent(content);
    if (pageValidation.issues.some(issue => ['ACCESS_PAGE', 'ERROR_PAGE'].includes(issue.code))) fail(helpers, 'ACCESS_RESTRICTED', '正文返回登录、验证或错误提示。', 502);
    if (contents.includes(content)) fail(helpers, 'INCOMPLETE_CHAPTER', '章节分页重复返回相同内容，已停止合并。');
    contents.push(content);
    const links = nextPageLinks(document, source.chapter.nextPage || 'a[href]');
    if (links.length > 1) {
      const targets = new Set(links.map(a => sameUrl(a.getAttribute('href'), url, source.baseUrl, helpers, '章节下一页')));
      if (targets.size > 1) fail(helpers, 'INCOMPLETE_CHAPTER', '同一章节出现不同的下一页链接，无法确认完整正文。');
    }
    if (!links.length) { current = ''; continue; }
    const next = sameUrl(links[0].getAttribute('href'), url, source.baseUrl, helpers, '章节下一页');
    checkNextPage(url, next, firstUrl, helpers);
    current = next;
  }
  const content = contents.join('\n\n');
  const validation = helpers.validateChapterContent(content);
  return { chapter: { title, content, url: firstUrl, wordCount: validation.wordCount, readableCount: validation.readableCount,
    validation, pageCount: pages, notice: pages > 1 ? `已合并本章 ${pages} 页后计算有效字数。${NOTICE}` : NOTICE } };
}

function resultBooks(document, pageUrl, source, helpers) {
  const seen = new Set(), books = [];
  for (const anchor of document.querySelectorAll(source.search.links)) {
    const title = nodeText(anchor, helpers, 300);
    if (!title || /^(?:首页|目录|作者|开始阅读|最新章节|下一页|下一章|搜索|登录)/.test(title)) continue;
    let bookUrl;
    try { bookUrl = sameUrl(anchor.getAttribute('href'), pageUrl, source.baseUrl, helpers, '搜索作品链接'); } catch { continue; }
    if (seen.has(bookUrl)) continue;
    seen.add(bookUrl);
    let container = anchor.closest('.item,.bookbox,.book-info,.result-item,li,tr') || anchor.parentElement;
    const author = [...container.querySelectorAll('a,p,span')].map(n => nodeText(n, helpers, 200)).find(t => /^作者\s*[:：]/.test(t)) || '';
    books.push({ title, author: author.replace(/^作者\s*[:：]\s*/, ''), bookUrl, description: '', coverUrl: cover(container, 'img', pageUrl, helpers) });
    if (books.length >= 100) break;
  }
  return books;
}

export async function searchHtmlBooks(raw, query, page, helpers, options = {}) {
  const source = normalizeHtmlSource(raw, helpers);
  if (/^https:\/\//i.test(query)) {
    const { book } = await getHtmlBook(source, query, helpers, options);
    return { books: [{ ...book, chapters: undefined }], page: 1, hasMore: false, notice: NOTICE };
  }
  if (!source.search) fail(helpers, 'SEARCH_NOT_AVAILABLE', '没有识别出可验证的 GET 搜索，请使用“已经有作品链接？直接打开”。');
  if (page > 1 && !source.search.url.includes('{{page}}')) fail(helpers, 'SEARCH_PAGINATION_UNSUPPORTED', '此站未提供可验证的搜索分页规则，请调整关键词搜索。');
  const input = source.search.url.replace(/\{\{query\}\}/g, encodeURIComponent(query)).replace(/\{\{page\}\}/g, String(page || 1));
  const result = await pageAt(input, source, helpers, options);
  const books = resultBooks(result.document, result.url, source, helpers);
  const paginated = nextPageLinks(result.document).length > 0;
  return { books, page: page || 1, hasMore: paginated && source.search.url.includes('{{page}}'),
    notice: (paginated && !source.search.url.includes('{{page}}') ? '当前只显示上游搜索第一页，后续页规则尚未识别；可缩小关键词。' : '') + NOTICE };
}

function firstRule(document, candidates, helpers, { min = 1, max = 5000, author = false } = {}) {
  for (const candidate of candidates) {
    const value = field(document, candidate, helpers, max);
    if (value.length >= min && (!author || /作者|author|^meta/i.test(value + candidate))) return candidate;
  }
  return undefined;
}
function inferToc(document, helpers) {
  let best, score = 0;
  for (const rule of TOCS) {
    const node = document.querySelector(rule);
    if (!node) continue;
    const anchors = [...node.querySelectorAll('a[href]')];
    const count = anchors.filter(a => /第.{1,20}[章回节卷]|序章|楔子|感言|番外|终章/.test(linkLabel(a))).length;
    if (count > score && anchors.length >= 2 && count / anchors.length > 0.5) { best = rule + ' a'; score = count; }
  }
  return best;
}
function inferBook(document, helpers) {
  const chapters = inferToc(document, helpers);
  const title = firstRule(document, BOOK_TITLES, helpers);
  if (!chapters || !title) return null;
  const result = { title, chapters };
  const author = firstRule(document, AUTHORS, helpers, { author: true });
  const description = firstRule(document, DESCRIPTIONS, helpers);
  const image = COVERS.find(rule => document.querySelector(rule));
  if (author) result.author = author;
  if (description) result.description = description;
  if (image) result.cover = image;
  return result;
}
function inferContent(document, helpers) {
  let best, bestCount = 0;
  for (const rule of CONTENTS) {
    const node = document.querySelector(rule);
    if (!node || node.querySelectorAll('a[href]').length > 8) continue;
    const content = nodeText(node, helpers, 1_500_000);
    const count = helpers.validateChapterContent(content).wordCount;
    if (count > bestCount && count > 100) { best = rule; bestCount = count; }
  }
  return best;
}
function candidateBooks(document, pageUrl, origin, helpers) {
  const candidates = [], seen = new Set();
  for (const rule of ['.itemtxt h1 a', '.itemtxt h3 a', 'h3 a', '.bookbox a', '.book-info a', 'a img', '.list a', 'h2 a']) {
    for (const node of document.querySelectorAll(rule)) {
      const a = node.tagName === 'A' ? node : node.closest('a');
      if (!a) continue;
      const title = (a.textContent || a.querySelector('img')?.getAttribute('alt') || '').trim();
      if (!title || /^(?:首页|最新更新|排行榜|阅读排行|完结|全部|小说分类|搜索)/.test(title)) continue;
      let url;
      try { url = sameUrl(a.getAttribute('href'), pageUrl, origin, helpers); } catch { continue; }
      if (seen.has(url) || url === pageUrl || /\.(?:jpe?g|png|webp|css|js)$/i.test(new URL(url).pathname)) continue;
      seen.add(url); candidates.push(url);
      if (candidates.length >= 3) return candidates;
    }
  }
  return candidates;
}
function inferSearchForm(document, pageUrl, origin, helpers) {
  for (const form of document.querySelectorAll('form')) {
    if ((form.getAttribute('method') || 'get').toLowerCase() !== 'get') continue;
    if (form.querySelector('input[type="password"],input[type="file"]')) continue;
    const fields = [...form.querySelectorAll('input[name]')];
    const query = fields.find(n => /^(?:q|query|key|keyword|searchkey|search|s|wd|searchword)$/i.test(n.getAttribute('name')) && /^(?:text|search)$/i.test(n.getAttribute('type') || 'text'));
    if (!query) continue;
    let url;
    try { url = new URL(sameUrl(form.getAttribute('action') || pageUrl, pageUrl, origin, helpers, '搜索表单')); } catch { continue; }
    for (const input of fields) {
      const name = input.getAttribute('name');
      if (input === query) { url.searchParams.set(name, '{{query}}'); continue; }
      if ((input.getAttribute('type') || '').toLowerCase() !== 'hidden') continue;
      if (/token|csrf|auth|cookie|session|password|secret/i.test(name)) { url = null; break; }
      url.searchParams.set(name, (input.getAttribute('value') || '').slice(0, 200));
    }
    if (url) return url.href.replace(/%7B%7Bquery%7D%7D/g, '{{query}}');
  }
  return null;
}
function inferSearchLinks(document, expected, expectedTitle, pageUrl, origin, helpers) {
  const label = expectedTitle.replace(/\s+/g, '');
  for (const rule of ['.itemtxt h3 a,.itemtxt h1 a', '.bookbox h3 a', '.bookbox h2 a', '.book-info h3 a', '.result-item h3 a', 'h3 a', 'h2 a', 'td a', '.bookname a', '.name a']) {
    if ([...document.querySelectorAll(rule)].some(anchor => {
      if (nodeText(anchor, helpers, 300).replace(/\s+/g, '') !== label) return false;
      try { return sameUrl(anchor.getAttribute('href'), pageUrl, origin, helpers) === expected; } catch { return false; }
    })) return rule;
  }
  return null;
}

export async function discoverHtmlSource(payload, helpers, options = {}) {
  if (!payload || typeof payload.url !== 'string') fail(helpers, 'INVALID_REQUEST', '请提供需要识别的小说网站 HTTPS 网址。', 400);
  const input = helpers.validatePublicUrl(payload.url);
  const origin = input.origin;
  const bounded = { ...options, deadline: Math.min(options.deadline || Infinity, Date.now() + 32_000) };
  let requestCount = 0;
  const cache = new Map();
  const localHelpers = { ...helpers, fetchPage: async (url, opts, expectedOrigin) => {
    if (cache.has(url)) return cache.get(url);
    if (++requestCount > 16) fail(helpers, 'DISCOVERY_LIMIT', '自动识别已达到网页请求上限，请提供具体作品链接重试。');
    const result = await helpers.fetchPage(url, bounded, expectedOrigin);
    cache.set(url, result);
    return result;
  } };
  const shell = { baseUrl: origin };
  const first = await pageAt(input.href, shell, localHelpers, bounded);
  const siteName = text(first.document.querySelector('meta[property="og:site_name"]')?.getAttribute('content'), 120) ||
    text(first.document.querySelector('.header p a,.logo,.site-name')?.textContent, 120) ||
    text(first.document.querySelector('title')?.textContent.split(/[-_|｜]/)[0], 120) || input.hostname;
  const candidates = [...new Set([
    ...(inferBook(first.document, helpers) ? [first.url] : []),
    ...candidateBooks(first.document, first.url, origin, helpers),
  ])].slice(0, 3);
  const failures = [];
  let verified, candidateError;
  for (const candidate of candidates) {
    try {
      const bookPage = candidate === first.url ? first : await pageAt(candidate, shell, localHelpers, bounded);
      const bookRules = inferBook(bookPage.document, helpers);
      if (!bookRules) fail(helpers, 'UNRECOGNIZED_BOOK', '候选作品没有匹配到书名与章节目录。');
      const raw = {
        schemaVersion: 1, name: siteName, type: 'html', baseUrl: origin, sampleBookUrl: bookPage.url,
        search: null, book: bookRules, chapter: { title: 'h1', content: '#content' },
      };
      const book = await completeBook(bookPage, candidate, raw, localHelpers, bounded);
      const chapterPage = await pageAt(book.chapters[0].url, shell, localHelpers, bounded);
      const content = inferContent(chapterPage.document, helpers);
      const title = firstRule(chapterPage.document, CHAPTER_TITLES, helpers);
      if (!content || !title) fail(helpers, 'UNRECOGNIZED_CONTENT', '找到了作品目录，但未识别出独立正文区域；该站可能依赖脚本或需要专用规则。');
      raw.chapter = { title, content };
      const next = nextPageLinks(chapterPage.document);
      if (next.length) raw.chapter.nextPage = chapterPage.document.querySelector('.prenext') ? '.prenext a' : 'a[href]';
      const source = normalizeHtmlSource(raw, helpers);
      const { chapter } = await getHtmlChapter(source, book.chapters[0].url, localHelpers, bounded);
      if (!chapter.validation.passed) fail(helpers, 'SAMPLE_VALIDATION_FAILED', '已识别目录和正文，但样例首章未通过超过 1000 有效字符及可读性检查，未保存为可用书源。', 422,
        { wordCount: chapter.wordCount, issues: chapter.validation.issues, sampleBookUrl: book.bookUrl });
      verified = { bookPage, raw, source, book, chapter };
      break;
    } catch (error) {
      if (!(error instanceof helpers.SourceError) || ['TIMEOUT', 'DISCOVERY_LIMIT', 'ACCESS_RESTRICTED', 'RATE_LIMITED'].includes(error.code)) throw error;
      failures.push({ url: candidate, code: error.code, message: error.message });
      candidateError ||= error;
    }
  }
  if (!verified) {
    if (candidateError) {
      candidateError.details = { ...candidateError.details, candidates: failures };
      throw candidateError;
    }
    fail(helpers, 'UNRECOGNIZED_SITE', '没有找到可识别的作品与完整章节目录。可改填具体作品首页；动态渲染或无法核验的分页目录暂需专用适配。');
  }
  const { bookPage, raw, book, chapter } = verified;
  let { source } = verified;
  let searchTemplate = inferSearchForm(first.document, first.url, origin, helpers) || inferSearchForm(bookPage.document, bookPage.url, origin, helpers);
  const warnings = failures.map(item => `已跳过候选作品 ${item.url}：${item.message}`);
  if (!searchTemplate) {
    let searchUrl;
    for (const page of [first, bookPage]) {
      for (const href of SEARCH_ENTRIES.get(page.document) || []) {
        try { searchUrl = sameUrl(href, page.url, origin, helpers, '搜索入口'); break; } catch { /* Ignore unsafe menu links. */ }
      }
      if (searchUrl) break;
    }
    if (searchUrl) {
      try {
        const searchPage = await pageAt(searchUrl, shell, localHelpers, bounded);
        searchTemplate = inferSearchForm(searchPage.document, searchPage.url, origin, helpers);
      } catch (error) { warnings.push(`搜索入口未识别：${error.message}`); }
    }
  }
  let searchVerified = false;
  if (searchTemplate) {
    try {
      const searchPage = await pageAt(searchTemplate.replace(/\{\{query\}\}/g, encodeURIComponent(book.title)), shell, localHelpers, bounded);
      const links = inferSearchLinks(searchPage.document, book.bookUrl, book.title, searchPage.url, origin, helpers);
      if (links) {
        raw.search = { url: searchTemplate, links };
        source = normalizeHtmlSource(raw, helpers);
        searchVerified = resultBooks(searchPage.document, searchPage.url, source, helpers).some(row => row.bookUrl === book.bookUrl);
      }
    } catch (error) { warnings.push(`搜索验证未通过：${error.message}`); }
  }
  if (!searchVerified) {
    raw.search = null; source = normalizeHtmlSource(raw, helpers);
    warnings.push('未验证 GET 搜索；已生成可直接打开作品链接的书源，关键词搜索暂不可用。');
  }
  warnings.push('仅验证样例作品目录和首章；第 1、100、200 项检测需单独运行。');
  return { sources: [source], discovery: {
    status: searchVerified ? 'ready' : 'partial', sampleBookTitle: book.title, sampleBookUrl: book.bookUrl,
    chapterCount: book.chapters.length, tocPageCount: book.tocPageCount, firstChapterWordCount: chapter.wordCount, firstChapterPageCount: chapter.pageCount,
    searchVerified, warnings, summary: searchVerified ? '已验证作品搜索、目录和样例首章。' : '已验证目录和样例首章，可直接填写作品链接阅读。',
  } };
}
