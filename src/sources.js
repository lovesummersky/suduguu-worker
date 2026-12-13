import { getOpenLibrarySources, normalizeOpenLibrarySource, searchOpenLibrary, getOpenLibraryBook, getOpenLibraryChapter } from './open-library.js';
import { getHuabenSource, normalizeHuabenSource, searchHuaben, getHuabenBook, getHuabenChapter } from './huaben.js';
import { getJiuxiaoSource, normalizeJiuxiaoSource, searchJiuxiao, getJiuxiaoBook, getJiuxiaoChapter } from './jiuxiao.js';
import { getLinpxSources, normalizeLinpxSource } from './linpx.js';
import { normalizeLightNovelSource, searchLightNovel, getLightNovelBook, getLightNovelChapter } from './lightnovel.js';
import { normalizeAuwxwSource, searchAuwxw, getAuwxwBook, getAuwxwChapter } from './auwxw.js';
import { getSuduguSource, normalizeHtmlSource, discoverHtmlSource, searchHtmlBooks, getHtmlBook, getHtmlChapter } from './html-source.js';
import { BROWSER_INPUT_LIMIT, parseBrowserRequest } from './browser-source.js';

// Source definitions are data. Remote Legado JavaScript/Java is never evaluated.
const PIXIV_ORIGIN = 'https://www.pixiv.net';
const SOURCE_URL = 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/pixiv.json';
const LINPX_SOURCE_URL = 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/linpx.json';
const INPUT_LIMIT = 650_000;
const RESPONSE_LIMIT = 2_000_000;
const CHAPTER_TARGETS = [1, 100, 200];
const DNS_CACHE = new Map();
const JSON_PATH = /^(?:[A-Za-z_$][\w$]*|\d+)(?:(?:\.[A-Za-z_$][\w$]*)|(?:\[\d+\]))*$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export class SourceError extends Error {
  constructor(code, message, status = 400, details) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function problem(code, message, status = 400, details) {
  throw new SourceError(code, message, status, details);
}

function asText(value, max = 1000) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, max) : '';
}

function stableId(value) {
  let hash = 2166136261;
  for (const ch of value) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  return `source-${(hash >>> 0).toString(16)}`;
}

function checkObject(value, depth = 0, state = { nodes: 0 }) {
  if (depth > 24 || ++state.nodes > 25_000) problem('INVALID_SOURCE', '书源 JSON 结构过深或字段过多。');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) problem('INVALID_SOURCE', `书源包含禁止的字段：${key}`);
    checkObject(child, depth + 1, state);
  }
}

function parseJson(text, label = '书源') {
  let value;
  try { value = JSON.parse(text); } catch { problem('INVALID_JSON', `${label}不是有效 JSON。`); }
  checkObject(value);
  return value;
}

export function validatePublicUrl(input, base) {
  let url;
  try { url = new URL(input, base); } catch { problem('INVALID_URL', '请输入有效的 HTTPS 网址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    problem('UNSAFE_URL', '仅允许不含账号密码、使用标准端口的 HTTPS 公开网址。');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // Reject all IP literals, including non-canonical IPv4 forms normalized by URL.
  if (!host.includes('.') || host.includes(':') || /^\d+(?:\.\d+){3}$/.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|test|example|invalid|onion)$/.test(host) ||
      /(?:^|\.)localhost\./.test(host)) {
    problem('UNSAFE_URL', '不允许本机、私网、保留域名或 IP 地址书源。');
  }
  url.hostname = host;
  url.hash = '';
  return url;
}

function isPublicAddress(address) {
  if (typeof address !== 'string') return false;
  if (address.includes(':')) {
    const ip = address.toLowerCase();
    // Only globally routable unicast IPv6. Reject documentation, Teredo, 6to4,
    // mapped IPv4, unique-local and link-local ranges by allowing 2000::/3 only.
    return /^[23][0-9a-f]{0,3}:/.test(ip) && !/^(?:2001:(?:db8|0|00):|2002:)/.test(ip);
  }
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168 || b === 2)) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0));
}

async function readLimited(response, limit = RESPONSE_LIMIT) {
  const declared = Number(response.headers.get('content-length'));
  if (declared > limit) { response.body?.cancel().catch(() => {}); problem('RESPONSE_TOO_LARGE', '远程响应超过大小限制。', 502); }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        problem('RESPONSE_TOO_LARGE', '远程响应超过大小限制。', 502);
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } finally { reader.releaseLock(); }
}

async function ensurePublicDns(host, options, signal) {
  // Tests can provide an explicit resolver. Production resolution uses a fixed
  // DoH endpoint and checks every returned A/AAAA address before each fetch.
  const now = Date.now();
  if (!options.resolveHost && DNS_CACHE.get(host) > now) return;
  let addresses;
  if (options.resolveHost) {
    addresses = await options.resolveHost(host);
  } else {
    const fetcher = options.fetch || ((input, init) => globalThis.fetch(input, init));
    const answers = await Promise.all(['A', 'AAAA'].map(async type => {
      const response = await fetcher(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: 'application/dns-json' }, redirect: 'manual', signal,
      });
      if (!response.ok) problem('DNS_FAILED', '无法验证书源域名的公开网络地址。', 502);
      const text = await readLimited(response, 65_536);
      let result;
      try { result = JSON.parse(text); } catch { problem('DNS_FAILED', '域名验证返回格式异常。', 502); }
      return (result.Answer || []).filter(entry => entry.type === 1 || entry.type === 28).map(entry => entry.data);
    }));
    addresses = answers.flat();
  }
  if (!Array.isArray(addresses) || !addresses.length) problem('DNS_FAILED', '书源域名没有可验证的公开地址。', 502);
  if (addresses.some(address => !isPublicAddress(address))) problem('UNSAFE_URL', '书源域名指向私网或保留地址，已阻止访问。');
  if (!options.resolveHost) {
    if (DNS_CACHE.size >= 128) DNS_CACHE.delete(DNS_CACHE.keys().next().value);
    DNS_CACHE.set(host, now + 60_000);
  }
}

async function safeFetch(input, options = {}, constraints = {}) {
  let url = validatePublicUrl(input);
  const controller = new AbortController();
  const remaining = options.deadline ? options.deadline - Date.now() : 8000;
  if (remaining <= 0) problem('TIMEOUT', '检测已达到时间限制，请单独重试这一章。', 504);
  const timer = setTimeout(() => controller.abort(), Math.min(8000, remaining));
  const fetcher = options.fetch || ((input, init) => globalThis.fetch(input, init));
  try {
    for (let redirects = 0; redirects <= 3; redirects++) {
      if (constraints.origin && url.origin !== constraints.origin) problem('UNSAFE_URL', '书源只能请求其 baseUrl 同一站点的接口。');
      await ensurePublicDns(url.hostname, options, controller.signal);
      const response = await fetcher(url.href, {
        method: 'GET', redirect: 'manual', signal: controller.signal,
        headers: { accept: constraints.html ? 'text/html, application/xhtml+xml;q=0.9' : 'application/json, text/plain;q=0.9', ...(url.origin === PIXIV_ORIGIN ? { referer: `${PIXIV_ORIGIN}/novel/` } : {}) },
      });
      if (response.headers.get('cf-mitigated')?.trim().toLowerCase() === 'challenge') {
        response.body?.cancel().catch(() => {});
        accessProblem(url.href, response.status, { accessKind: 'challenge', provider: 'cloudflare' });
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        response.body?.cancel().catch(() => {});
        if (!location || redirects === 3) problem('REDIRECT_LIMIT', '书源重定向过多或目标不完整。', 502);
        url = validatePublicUrl(location, url);
        continue;
      }
      if (!response.ok) {
        response.body?.cancel().catch(() => {});
        if ([401, 403].includes(response.status)) accessProblem(url.href, response.status, { accessKind: 'restricted' });
        if (response.status === 404) problem('NOT_FOUND', '上游没有找到这本书或这一章（404）。', 404);
        if (response.status === 429) problem('RATE_LIMITED', '上游请求过于频繁（429），请稍后重试。', 502);
        problem('UPSTREAM_ERROR', `上游请求失败（${response.status}）。`, 502, { upstreamStatus: response.status });
      }
      const text = await readLimited(response, constraints.limit || RESPONSE_LIMIT);
      // Inspect actual HTML, not JSON strings that happen to quote markup from a novel.
      if (/^[\s\uFEFF]*<(?:!doctype|html|head|body|title|form|div|main|script|section)\b/i.test(text)) {
        const access = accessPageInfo(text);
        if (access) accessProblem(url.href, response.status, access);
      }
      return { text, url: url.href, contentType: response.headers.get('content-type') || '', status: response.status };
    }
  } catch (error) {
    if (error instanceof SourceError) throw error;
    if (controller.signal.aborted || error?.name === 'AbortError') problem('TIMEOUT', '上游请求超时，请稍后重试。', 504);
    console.warn('Source upstream request failed', {
      name: asText(error?.name, 80),
      message: asText(error?.message, 300).replace(/https?:\/\/\S+/gi, '[url]'),
    });
    problem('NETWORK_ERROR', '无法连接上游站点，请检查书源地址或稍后重试。', 502);
  } finally { clearTimeout(timer); }
}

function accessProblem(url, upstreamStatus, access) {
  const challenge = access.accessKind === 'challenge';
  problem('ACCESS_RESTRICTED', challenge
    ? '上游返回人机或访问验证页面，请在原网站自行完成验证后再重新检测；浏览器验证不保证服务器可以访问。'
    : `上游访问受限${upstreamStatus === 401 || upstreamStatus === 403 ? `（${upstreamStatus}）` : ''}，可能需要登录、验证或阅读权限。`,
  502, { upstreamStatus, ...access, accessUrl: url });
}

function accessPageInfo(text) {
  const sample = text.slice(0, 50_000);
  if (/^[\s\uFEFF]*[\[{]/.test(sample)) return null;
  const cloudflare = /<(?:script|iframe|form)\b[^>]*\b(?:src|action)\s*=\s*["']?[^\s"'>]*\/cdn-cgi\/challenge(?:-platform)?(?:\/|\?)/i.test(sample) ||
    /<[^>]+\b(?:id|class)\s*=\s*["'][^"']*\bcf-chl-/i.test(sample);
  const widget = /<[^>]+\b(?:id|class)\s*=\s*["'][^"']*\b(?:g-recaptcha|hcaptcha|h-captcha|turnstile-wrapper)\b/i.test(sample);
  const title = (sample.match(/<title\b[^>]*>([^<]*)<\/title\s*>/i)?.[1] || '').trim();
  const challengeTitle = /^(?:just a moment\b|attention required\b|captcha\b|verify you are human\b|security verification\b|人机验证|访问验证)/i.test(title) || /^(?:请稍候|正在进行安全验证)[.…。\s]*$/.test(title);
  if (cloudflare || widget || challengeTitle) return { accessKind: 'challenge', ...(cloudflare ? { provider: 'cloudflare' } : {}) };
  if (/^(?:login\b|sign in\b|access denied\b|登录|ログイン)/i.test(title) || /<[^>]+\bid\s*=\s*["']login-form["']/i.test(sample)) return { accessKind: 'restricted' };
  return null;
}

function looksLikeAccessPage(text) {
  return !!accessPageInfo(text);
}

function rejectAccessPage(text, url, status = 200) {
  const access = accessPageInfo(text);
  if (access) accessProblem(url, status, access);
}

function looksLikeErrorPage(text) {
  const sample = text.slice(0, 50_000);
  return /<title[^>]*>[^<]*(?:\b(?:401|403|404|429|500|502|503|504)\b|bad gateway|service unavailable|internal server error|not found|出错|错误|メンテナンス)/i.test(sample) ||
    /^(?:\s*<(?:!doctype|html|head|body)\b)/i.test(sample) ||
    /^(?:\s*)(?:\d{3}\s+(?:forbidden|bad gateway|service unavailable)|bad gateway|service temporarily unavailable|the upstream service is temporarily unavailable|internal server error|too many requests)\b/i.test(sample);
}

async function remoteJson(url, options, constraints = {}) {
  const result = await safeFetch(url, options, constraints);
  let data;
  try { data = JSON.parse(result.text); } catch { problem('UPSTREAM_FORMAT', '上游未返回预期的 JSON；可能是登录页、验证码或接口已变更。', 502); }
  return data;
}

function findRestrictedRules(value, paths = [], prefix = '') {
  if (!value || typeof value !== 'object') return paths;
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof child === 'string' && /@js:|<js>|\bjava\.|\bJavaImporter\b|\bPackages\.|\beval\s*\(/i.test(child)) paths.push(path);
    else if (child && typeof child === 'object') findRestrictedRules(child, paths, path);
  }
  return paths;
}

function pixivSource(name = '🅿️ Pixiv 小说', provenance = SOURCE_URL, restrictedRules = [], baseUrl = `${PIXIV_ORIGIN}/novel`) {
  return {
    id: new URL(baseUrl).pathname === '/' ? 'pixiv-novel-alt' : 'pixiv-novel', name, type: 'pixiv', baseUrl, sourceUrl: provenance,
    originalFormat: 'Legado',
    compatibility: {
      supported: true, mode: 'native-pixiv',
      issues: ['原书源使用 Legado JavaScript/Java 规则；本应用不执行这些规则，改用专用 Pixiv 小说适配器。'],
      limitations: ['仅尝试读取 Pixiv 公开且非 R18 的小说、系列与安全搜索。', '登录、验证码、地区或站点访问限制会直接显示错误，不会绕过。', '原源的登录、互动、订阅、发现与漫画功能未移植。'],
      restrictedRules,
    },
  };
}

export function getBuiltinSources() {
  return [
    getJiuxiaoSource(),
    getSuduguSource(),
    ...getOpenLibrarySources(),
    getHuabenSource(),
    ...getLinpxSources(),
    pixivSource(),
    pixivSource('🅿️ Pixiv 小说备用', SOURCE_URL, [], PIXIV_ORIGIN),
    { id: 'pixiv-manga', name: '🅿️ Pixiv 漫画', type: 'unsupported', baseUrl: `${PIXIV_ORIGIN}/manga`, sourceUrl: SOURCE_URL, originalFormat: 'Legado', compatibility: { supported: false, mode: 'unsupported', issues: ['这是 Pixiv 漫画源；本应用当前仅适配小说。'], limitations: ['不执行原源的 Legado JavaScript/Java 规则。'] } },
  ];
}

function validatePath(path, field, required = true) {
  if (!required && (path === undefined || path === '')) return undefined;
  if (typeof path !== 'string' || path.length > 180 || !JSON_PATH.test(path) || path.split(/[.\[\]]/).some(part => FORBIDDEN_KEYS.has(part))) {
    problem('INVALID_SOURCE', `${field} 必须是简单 JSON 字段路径，例如 data.books 或 data.chapters[0].title。`);
  }
  return path;
}

function normalizeFields(value, required, allowed, prefix) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) problem('INVALID_SOURCE', `缺少 ${prefix}.fields。`);
  const fields = {};
  for (const key of allowed) {
    const path = validatePath(value[key], `${prefix}.fields.${key}`, required.includes(key));
    if (path !== undefined) fields[key] = path;
  }
  return fields;
}

function normalizeTemplate(value, field, baseUrl, variables) {
  if (typeof value !== 'string' || !value || value.length > 2000) problem('INVALID_SOURCE', `${field} 需要 GET 网址模板。`);
  if (/@js:|<js>|\bjava\.|\beval\s*\(/i.test(value)) problem('UNSUPPORTED_RULE', `${field} 包含不可执行的脚本规则。`);
  const names = [...value.matchAll(/\{\{([^{}]+)\}\}/g)].map(match => match[1]);
  if (names.some(name => !variables.includes(name)) || /[{}]/.test(value.replace(/\{\{(?:query|page|bookUrl|chapterUrl)\}\}/g, ''))) {
    problem('INVALID_SOURCE', `${field} 包含不支持的模板变量。`);
  }
  const sample = value.replace(/\{\{query\}\}/g, 'example').replace(/\{\{page\}\}/g, '1').replace(/\{\{(?:bookUrl|chapterUrl)\}\}/g, new URL('/sample', baseUrl).href);
  const url = validatePublicUrl(sample, baseUrl);
  if (url.origin !== new URL(baseUrl).origin) problem('UNSAFE_URL', `${field} 必须与 baseUrl 位于同一站点。`);
  return value;
}

export function normalizeSource(raw, provenance = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) problem('INVALID_SOURCE', '每个书源必须是 JSON 对象。');
  checkObject(raw);
  const linpx = normalizeLinpxSource(raw);
  if (linpx) return linpx;
  const lightNovel = normalizeLightNovelSource(raw);
  if (lightNovel) return lightNovel;
  if (raw.type === 'lightnovel') problem('INVALID_SOURCE', '轻小说机翻机器人只支持原站公开接口。');
  const auwxw = normalizeAuwxwSource(raw);
  if (auwxw) return auwxw;
  if (raw.type === 'auwxw') problem('INVALID_SOURCE', '哎呦文学只支持原站公开页面。');
  if (raw.type === 'html') return normalizeHtmlSource(raw, htmlHelpers());
  if (raw.type === 'github-catalog') {
    const source = normalizeOpenLibrarySource(raw);
    if (!source) problem('INVALID_SOURCE', '未识别的 GitHub 书源，请使用网站提供的开源书源配置。');
    return source;
  }
  if (raw.type === 'huaben') {
    const source = normalizeHuabenSource(raw);
    if (!source) problem('INVALID_SOURCE', '未识别的话本书源，请使用网站提供的公开章节配置。');
    return source;
  }
  if (raw.type === 'jiuxiao') {
    const source = normalizeJiuxiaoSource(raw);
    if (!source) problem('INVALID_SOURCE', '未识别的九霄书源，请使用网站提供的公开章节配置。');
    return source;
  }
  const rawBase = raw.baseUrl || raw.bookSourceUrl;
  const base = validatePublicUrl(rawBase);
  const name = asText(raw.name || raw.bookSourceName, 120).trim() || base.hostname;
  if (base.hostname === 'www.ihuaben.com' && /话本/.test(name)) {
    const source = normalizeHuabenSource(raw);
    if (source) return source;
  }
  if (base.hostname === 'jiuxiaozw.com' && /九霄/.test(name)) {
    const source = normalizeJiuxiaoSource(raw);
    if (source) return source;
  }
  if (base.hostname === 'www.pixiv.net' || base.hostname === 'pixiv.net') {
    if (Number(raw.bookSourceType) === 2 || /\/manga(?:\/|$)/.test(base.pathname)) {
      return { id: 'pixiv-manga', name, type: 'unsupported', baseUrl: base.href, sourceUrl: provenance || coverLink(raw.sourceUrl) || '', compatibility: { supported: false, mode: 'unsupported', issues: ['这是 Pixiv 漫画源；本应用当前仅适配小说。'], limitations: [] } };
    }
    return pixivSource(name, provenance || coverLink(raw.sourceUrl) || SOURCE_URL, findRestrictedRules(raw), base.href);
  }
  if (raw.type !== 'json' || raw.schemaVersion !== 1) {
    const restrictedRules = findRestrictedRules(raw);
    return {
      id: stableId(`${base.href}|${name}`), name, type: 'unsupported', baseUrl: base.href, sourceUrl: provenance,
      compatibility: { supported: false, mode: 'unsupported', issues: [restrictedRules.length ? '此源依赖 Legado JavaScript/Java 规则，当前环境不会执行，暂不能读取。' : '暂不支持此书源格式；请使用 schemaVersion: 1 的声明式 JSON API 书源。'], limitations: ['未实现 Legado CSS/XPath、远程脚本、登录脚本或 Cookie 功能。'], restrictedRules },
    };
  }
  if (raw.headers || raw.cookie || raw.authorization || raw.loginUrl) problem('UNSUPPORTED_RULE', '自定义书源仅支持公开 GET JSON 接口，不接受凭据、Cookie 或登录脚本。');
  const search = raw.search || {}, book = raw.book || {}, chapter = raw.chapter || {};
  const source = {
    schemaVersion: 1, id: stableId(`${base.href}|${name}`), name, type: 'json', baseUrl: base.href, sourceUrl: provenance || coverLink(raw.sourceUrl),
    search: {
      url: normalizeTemplate(search.url, 'search.url', base.href, ['query', 'page']),
      items: validatePath(search.items, 'search.items'),
      fields: normalizeFields(search.fields, ['title', 'bookUrl'], ['title', 'author', 'bookUrl', 'description', 'coverUrl'], 'search'),
    },
    book: {
      url: normalizeTemplate(book.url, 'book.url', base.href, ['bookUrl']),
      fields: normalizeFields(book.fields, ['title'], ['title', 'author', 'description', 'coverUrl'], 'book'),
      chapters: {
        items: validatePath(book.chapters?.items, 'book.chapters.items'),
        fields: normalizeFields(book.chapters?.fields, ['title', 'url'], ['title', 'url'], 'book.chapters'),
      },
    },
    chapter: {
      url: normalizeTemplate(chapter.url, 'chapter.url', base.href, ['chapterUrl']),
      fields: normalizeFields(chapter.fields, ['content'], ['title', 'content'], 'chapter'),
    },
    compatibility: { supported: true, mode: 'declarative-json', issues: [], limitations: ['仅支持同站点 HTTPS GET JSON、简单字段路径和文本正文；不执行脚本。', '目录需一次返回完整章节，暂不自动跟随分页。'] },
  };
  return source;
}

export async function importSources(payload, options = {}) {
  let input = payload.json;
  let provenance = '';
  if (payload.url) {
    if (input !== undefined) problem('INVALID_REQUEST', 'url 与 json 请只提供一项。');
    const importUrl = validatePublicUrl(payload.url);
    provenance = importUrl.origin === 'https://pixivsource.pages.dev' &&
      importUrl.pathname.replace(/\/$/, '') === '/Linpx' && !importUrl.search
      ? LINPX_SOURCE_URL : importUrl.href;
    const result = await safeFetch(provenance, options, { limit: INPUT_LIMIT });
    input = parseJson(result.text);
  } else if (typeof input === 'string') {
    if (new TextEncoder().encode(input).byteLength > INPUT_LIMIT) problem('SOURCE_TOO_LARGE', '书源 JSON 超过 650 KB。', 413);
    input = parseJson(input);
  }
  if (input === undefined || input === null) problem('INVALID_REQUEST', '请提供书源 JSON 或 HTTPS 导入链接。');
  checkObject(input);
  const list = Array.isArray(input) ? input : [input];
  if (!list.length || list.length > 50) problem('INVALID_SOURCE', '一次可导入 1 至 50 个书源。');
  return { sources: list.map(source => {
    const normalized = normalizeSource(source, provenance);
    if (typeof source.enabled === 'boolean') normalized.enabled = source.enabled;
    return normalized;
  }) };
}

function sourceFrom(value) {
  const source = typeof value === 'string' ? getBuiltinSources().find(item => item.id === value) : value;
  if (!source) problem('INVALID_SOURCE', '请先选择或导入书源。');
  const normalized = normalizeSource(source);
  if (!normalized.compatibility.supported) problem('UNSUPPORTED_SOURCE', normalized.compatibility.issues.join(' '), 422, { compatibility: normalized.compatibility });
  if (normalized.transport === 'browser') problem('BROWSER_REQUIRED', '此书源需要安装并连接浏览器助手，请使用网站的浏览器辅助入口。', 409);
  return normalized;
}

function openLibraryHelpers() {
  return {
    fetchText: async (url, options) => {
      const result = await safeFetch(url, options, { origin: 'https://raw.githubusercontent.com' });
      const { text } = result;
      rejectAccessPage(text, result.url, result.status);
      if (looksLikeErrorPage(text)) problem('INVALID_CONTENT', 'GitHub 返回完整网页或错误页面，未将其作为正文。', 502);
      return text;
    },
    normalizeContent, validateChapterContent, SourceError,
  };
}

function huabenHelpers() {
  return {
    fetchText: async (url, options) => {
      const target = validatePublicUrl(url);
      if (!['https://www.ihuaben.com', 'https://cdncn.ihuaben.com'].includes(target.origin)) problem('UNSAFE_URL', '话本适配器只能访问其固定公开站点。');
      const result = await safeFetch(target.href, options, { origin: target.origin });
      const { text } = result;
      rejectAccessPage(text, result.url, result.status);
      return text;
    },
    normalizeContent, validateChapterContent, SourceError,
  };
}

function jiuxiaoHelpers() {
  return {
    fetchText: async (url, options) => {
      const result = await safeFetch(url, options, { origin: 'https://jiuxiaozw.com' });
      const { text } = result;
      rejectAccessPage(text, result.url, result.status);
      if (looksLikeErrorPage(text)) problem('INVALID_CONTENT', '九霄返回完整网页或服务错误页面，未将其作为作品内容。', 502);
      return text;
    },
    normalizeContent, validateChapterContent, SourceError,
  };
}

function lightNovelHelpers() {
  return {
    fetchText: async (url, options) => {
      const result = await safeFetch(url, options, { origin: 'https://n.novelia.cc' });
      if (result.url !== url) problem('UNSAFE_URL', '轻小说接口返回了其他地址。', 502);
      rejectAccessPage(result.text, result.url, result.status);
      return result.text;
    },
    normalizeContent, validateChapterContent, SourceError,
  };
}

function htmlHelpers() {
  return {
    fetchPage: async (url, options, origin) => {
      const result = await safeFetch(url, options, { origin, html: true });
      rejectAccessPage(result.text, result.url, result.status);
      if (/<title[^>]*>[^<]*(?:\b(?:401|403|404|429|500|502|503|504)\b|bad gateway|service unavailable|internal server error|not found|出错|错误)/i.test(result.text.slice(0, 50_000))) {
        problem('INVALID_CONTENT', '网站返回错误页面，未将其作为作品内容。', 502);
      }
      if (result.contentType && !/(?:text\/html|application\/xhtml\+xml)/i.test(result.contentType)) {
        problem('UPSTREAM_FORMAT', '网站未返回 HTML 网页，请使用 JSON 书源导入方式。', 422);
      }
      const charset = (result.contentType.match(/charset\s*=\s*["']?([^\s;"']+)/i) || result.text.slice(0, 4096).match(/<meta[^>]+charset\s*=\s*["']?([^\s;"'/>]+)/i))?.[1];
      if (charset && !/^utf-?8$/i.test(charset)) problem('UNSUPPORTED_ENCODING', '网站未使用 UTF-8 编码，当前自动识别暂不支持此字符编码。', 422);
      return result;
    },
    validatePublicUrl, normalizeContent, validateChapterContent, SourceError, rejectAccessPage, accessProblem,
  };
}

export async function discoverSource(payload, options = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.url !== 'string' || !payload.url.trim()) {
    problem('INVALID_REQUEST', '请提供要识别的网站 HTTPS 网址。');
  }
  if (Object.keys(payload).some(key => key !== 'url')) problem('INVALID_REQUEST', '网站识别只接受 url 字段；不接受脚本、Cookie 或自定义请求头。');
  validatePublicUrl(payload.url);
  const bounded = { ...options, deadline: Math.min(options.deadline || Infinity, Date.now() + 32_000) };
  return discoverHtmlSource(payload, htmlHelpers(), bounded);
}

function pathValue(data, path) {
  if (!path) return undefined;
  const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  let value = data;
  for (const part of parts) {
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, part)) return undefined;
    value = value[part];
  }
  return value;
}

function mapFields(data, fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, path]) => [key, pathValue(data, path)]));
}

function sourceLink(input, source, required = true) {
  if (!input && !required) return '';
  if (typeof input !== 'string' || !input.trim()) problem('INVALID_URL', '书源规则没有提供有效的书籍或章节链接。');
  const url = validatePublicUrl(input, source.baseUrl);
  if (url.origin !== new URL(source.baseUrl).origin) problem('UNSAFE_URL', '书籍或章节链接跨越书源站点，已阻止访问。');
  return url.href;
}

function coverLink(input, base) {
  if (!input || typeof input !== 'string') return '';
  try { return validatePublicUrl(input, base).href; } catch { return ''; }
}

function renderTemplate(template, values, source) {
  const replaced = template.replace(/\{\{(query|page|bookUrl|chapterUrl)\}\}/g, (_, key) => {
    if (key === 'bookUrl' || key === 'chapterUrl') return values[key];
    return encodeURIComponent(String(values[key] ?? ''));
  });
  return sourceLink(replaced, source);
}

export function decodeEntities(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', hellip: '…', mdash: '—', ndash: '–', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', copy: '©' };
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()] ?? match;
    const point = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\ufffd';
  });
}

export function normalizeContent(input, pixiv = false) {
  let text = typeof input === 'string' ? input : '';
  if (/<\/?(?:p|div|br|span|script|html|body|article|section|h[1-6])\b/i.test(text)) {
    text = text.replace(/<(script|style|noscript|template|iframe|form|nav|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<(?:br|hr)\b[^>]*\/?\s*>/gi, '\n').replace(/<\/(?:p|div|h[1-6]|section|article|li)\s*>/gi, '\n\n')
      .replace(/<[^>]*>/g, '');
  }
  text = decodeEntities(text);
  if (pixiv) {
    text = text.replace(/\[newpage\]/gi, '\n\n').replace(/\[chapter:([^\]]+)\]/gi, '\n\n$1\n\n')
      .replace(/\[\[(?:rb|ruby):([^>\]]+)\s*>\s*[^\]]+\]\]/gi, '$1')
      .replace(/\[ruby:([^>\]]+)\s*>\s*[^\]]+\]/gi, '$1')
      .replace(/\[\[jumpuri:([^>\]]+)\s*>\s*[^\]]+\]\]/gi, '$1')
      .replace(/\[(?:pixivimage|uploadedimage|jump):[^\]]*\]/gi, '');
  }
  return text.replace(/\r\n?/g, '\n').replace(/[\t\u00a0\u3000]+/g, ' ').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function validateChapterContent(content) {
  content = String(content || '');
  const points = [...content];
  let wordCount = 0, readableCount = 0, replacementCount = 0, privateUseCount = 0, controlCount = 0, zeroWidthCount = 0, formatCount = 0;
  for (const ch of points) {
    const point = ch.codePointAt(0);
    if (!/[\s\p{Cf}\p{Cc}]/u.test(ch)) wordCount++;
    if (/\p{L}/u.test(ch)) readableCount++;
    if (point === 0xfffd) replacementCount++;
    if ((point >= 0xe000 && point <= 0xf8ff) || (point >= 0xf0000 && point <= 0xffffd) || (point >= 0x100000 && point <= 0x10fffd)) privateUseCount++;
    if ((point < 32 && ![9, 10, 13].includes(point)) || (point >= 0x7f && point <= 0x9f)) controlCount++;
    if (/\p{Cf}/u.test(ch)) formatCount++;
    if ([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff].includes(point)) zeroWidthCount++;
  }
  const mojibakeMatches = content.match(/锟斤拷|烫烫烫|屯屯屯|(?:Ã[^\s]|Â[^\s]|â€[^\s]|ðŸ[^\s]|ï¿½){2,}/g) || [];
  const issues = [];
  if (wordCount <= 1000) issues.push({ code: 'TOO_SHORT', message: `正文有效字符 ${wordCount}（不计空白、控制与不可见格式字符），要求严格大于 1000。` });
  if (readableCount < 100 || (wordCount && readableCount / wordCount < 0.45)) issues.push({ code: 'LOW_TEXT_RATIO', message: '可识别文字偏少或符号占比过高，需人工核对正文。' });
  if (replacementCount) issues.push({ code: 'REPLACEMENT_CHARACTERS', message: `发现 ${replacementCount} 个 Unicode 替换字符（�），可能有解码损坏。` });
  if (privateUseCount) issues.push({ code: 'PRIVATE_USE_CHARACTERS', message: `发现 ${privateUseCount} 个私有区字符，可能依赖站点自定义字体映射。` });
  if (controlCount) issues.push({ code: 'CONTROL_CHARACTERS', message: `发现 ${controlCount} 个异常控制字符。` });
  if (zeroWidthCount > Math.max(10, wordCount * 0.02)) issues.push({ code: 'INVISIBLE_CHARACTERS', message: '发现大量不可见字符，需人工核对。' });
  if (mojibakeMatches.length) issues.push({ code: 'POSSIBLE_MOJIBAKE', message: '发现常见乱码片段，需核对原文编码。' });
  if (looksLikeAccessPage(content) || /^(?:请(?:您)?(?:先)?登录|您(?:尚未|还未)登录|需要登录后|ログインしてください|sign in to (?:read|continue)|please log in|access denied|verify you are human|人机验证|captcha)/i.test(content.trim())) {
    issues.push({ code: 'ACCESS_PAGE', message: '疑似登录或访问验证提示，不能作为正文通过。' });
  }
  if (looksLikeErrorPage(content)) issues.push({ code: 'ERROR_PAGE', message: '疑似服务错误页面或整页 HTML，不能作为正文通过。' });
  return {
    passed: issues.length === 0, wordCount, readableCount, issues,
    preview: points.slice(0, 280).join(''),
    diagnostics: { replacementCount, privateUseCount, controlCount, zeroWidthCount, formatCount, mojibakeMatches: mojibakeMatches.slice(0, 5), readableRatio: wordCount ? Math.round(readableCount / wordCount * 1000) / 1000 : 0 },
    fontNote: '此结果检查抓取到的 Unicode 文本；不能保证识别所有乱码。CSS、字体缺字或字体映射仍需在阅读预览中人工核对。',
  };
}

export function parsePixivReference(input) {
  const value = asText(input, 2000).trim();
  if (/^\d{1,16}$/.test(value)) return { type: 'novel', id: value };
  const url = validatePublicUrl(value);
  if (!['www.pixiv.net', 'pixiv.net'].includes(url.hostname)) problem('INVALID_PIXIV_URL', '请输入 pixiv.net 小说或系列的网址。');
  const series = url.pathname.match(/^\/(?:ajax\/)?novel\/series\/(\d+)(?:\/|$)/);
  if (series) return { type: 'series', id: series[1] };
  const novel = url.pathname.match(/^\/(?:ajax\/)?novel\/(\d+)(?:\/|$)/);
  if (novel) return { type: 'novel', id: novel[1] };
  if (/^\/novel\/show\.php$/.test(url.pathname) && /^\d{1,16}$/.test(url.searchParams.get('id') || '')) return { type: 'novel', id: url.searchParams.get('id') };
  problem('INVALID_PIXIV_URL', '仅支持 Pixiv 小说 ID、novel/show.php?id=… 或 novel/series/… 地址。');
}

function novelUrl(id) { return `${PIXIV_ORIGIN}/novel/show.php?id=${id}`; }
function seriesUrl(id) { return `${PIXIV_ORIGIN}/novel/series/${id}`; }

async function pixivJson(path, options) {
  const data = await remoteJson(`${PIXIV_ORIGIN}${path}`, options, { origin: PIXIV_ORIGIN });
  if (!data || typeof data !== 'object' || data.error || data.body === undefined) {
    const message = asText(data?.message, 300);
    if (/ログイン|login|log in|permission|権限|閲覧|公開|年齢|年龄|登录/i.test(message)) problem('ACCESS_RESTRICTED', `Pixiv 限制了访问：${message || '需要登录或阅读权限。'}`, 502);
    problem('PIXIV_ERROR', `Pixiv 接口返回错误${message ? `：${message}` : '，可能已变更或作品不可用。'}`, 502);
  }
  return data.body;
}

function assertSafePixiv(data) {
  if (Number(data?.xRestrict || data?.x_restrict || 0) > 0 || data?.isR18 === true || data?.isR18G === true) problem('AGE_RESTRICTED', '此作品有 R18/R18G 限制，当前适配器只显示全年龄公开小说。', 422);
  if (data?.isMasked || data?.isUnlisted || data?.isPrivate || data?.isLoginRequired || data?.isLoginOnly) problem('ACCESS_RESTRICTED', '此 Pixiv 作品不可公开读取或需要登录。', 502);
}

export function parsePixivNovel(body, requestedId) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) problem('UPSTREAM_FORMAT', 'Pixiv 小说响应格式异常。', 502);
  assertSafePixiv(body);
  if (typeof body.content !== 'string') problem('ACCESS_RESTRICTED', 'Pixiv 未提供小说正文，可能需要登录或没有阅读权限。', 502);
  const content = normalizeContent(body.content, true);
  const validation = validateChapterContent(content);
  return { title: asText(body.title, 300) || `Pixiv 小说 ${requestedId}`, content, url: novelUrl(requestedId), wordCount: validation.wordCount, readableCount: validation.readableCount, validation };
}

export function parsePixivSeries(detail, titles, id) {
  if (!detail || typeof detail !== 'object' || !Array.isArray(titles)) problem('UPSTREAM_FORMAT', 'Pixiv 系列或目录返回格式异常。', 502);
  assertSafePixiv(detail);
  if (titles.length > 10_000) problem('TOO_MANY_CHAPTERS', '系列目录超过 10000 章限制。', 422);
  const chapters = titles.map((entry, index) => {
    if (!entry || !/^\d{1,16}$/.test(String(entry.id))) problem('UPSTREAM_FORMAT', 'Pixiv 目录包含无效章节 ID。', 502);
    assertSafePixiv(entry);
    return { title: asText(entry.title, 300) || `第 ${index + 1} 章`, url: novelUrl(entry.id), index: index + 1, available: entry.available !== false };
  });
  const declaredTotal = Number(detail.total || detail.publishedContentCount || chapters.length);
  if (declaredTotal > chapters.length) problem('INCOMPLETE_TOC', `Pixiv 只返回 ${chapters.length}/${declaredTotal} 章，无法确认第 100/200 章的真实序号。`, 502, { availableChapters: chapters.length, declaredTotal });
  return {
    title: asText(detail.title, 300) || `Pixiv 系列 ${id}`, author: asText(detail.userName || detail.authorName || detail.user?.name, 200),
    description: normalizeContent(asText(detail.caption || detail.description, 20_000)), coverUrl: coverLink(detail.cover?.urls?.original || detail.cover?.urls?.regular || detail.coverUrl || detail.url, PIXIV_ORIGIN),
    bookUrl: seriesUrl(id), chapters, totalChapters: chapters.length,
  };
}

async function getPixivBook(input, options) {
  const reference = parsePixivReference(input);
  if (reference.type === 'series') {
    const [detail, titles] = await Promise.all([pixivJson(`/ajax/novel/series/${reference.id}`, options), pixivJson(`/ajax/novel/series/${reference.id}/content_titles`, options)]);
    return parsePixivSeries(detail, titles, reference.id);
  }
  const body = await pixivJson(`/ajax/novel/${reference.id}`, options);
  assertSafePixiv(body);
  const chapter = parsePixivNovel(body, reference.id);
  return {
    title: chapter.title, author: asText(body.userName, 200), description: normalizeContent(asText(body.description, 20_000)),
    coverUrl: coverLink(body.coverUrl, PIXIV_ORIGIN), bookUrl: chapter.url,
    chapters: [{ title: chapter.title, url: chapter.url, index: 1 }], totalChapters: 1,
    ...(body.seriesNavData?.seriesId ? { seriesUrl: seriesUrl(body.seriesNavData.seriesId), notice: '当前地址是单篇小说；检测系列第 100/200 章，请使用所属系列地址。' } : {}),
  };
}

export async function searchBooks(sourceInput, query, page = 1, options = {}) {
  const source = sourceFrom(sourceInput);
  query = asText(query, 101).trim();
  if (!query || query.length > 100) problem('INVALID_QUERY', '搜索关键词需要 1 至 100 个字符。');
  page = Number(page);
  if (!Number.isInteger(page) || page < 1 || page > 100) problem('INVALID_PAGE', '页码必须在 1 至 100 之间。');
  if (source.type === 'github-catalog') return searchOpenLibrary(source, query, page);
  if (source.type === 'huaben') return searchHuaben(source, query, page, huabenHelpers(), options);
  if (source.type === 'jiuxiao') return searchJiuxiao(source, query, page, jiuxiaoHelpers(), options);
  if (source.type === 'lightnovel') return searchLightNovel(source, query, page, lightNovelHelpers(), options);
  if (source.type === 'auwxw') return searchAuwxw(source, query, page, htmlHelpers(), options);
  if (source.type === 'html') return searchHtmlBooks(source, query, page, htmlHelpers(), options);
  if (source.type === 'pixiv') {
    if (/^(?:https:\/\/|\d+$)/i.test(query)) {
      const book = await getPixivBook(query, options);
      return { books: [{ ...book, chapters: undefined }], page, hasMore: false };
    }
    const body = await pixivJson(`/ajax/search/novels/${encodeURIComponent(query)}?word=${encodeURIComponent(query)}&order=date_d&mode=safe&p=${page}&s_mode=s_tag&gs=0&lang=zh`, options);
    const items = body.novel?.data || body.novels?.data;
    if (!Array.isArray(items)) problem('UPSTREAM_FORMAT', 'Pixiv 搜索接口格式变更或需要登录。', 502);
    const books = items.filter(item => item && item.type !== 'ad' && /^\d+$/.test(String(item.id)) && Number(item.xRestrict) === 0 && !item.isMasked).map(item => ({
      title: asText(item.title, 300), author: asText(item.userName, 200), description: normalizeContent(asText(item.description, 2000)), coverUrl: coverLink(item.url || item.coverUrl, PIXIV_ORIGIN), bookUrl: novelUrl(item.id),
      ...(item.seriesId ? { seriesUrl: seriesUrl(item.seriesId) } : {}),
    }));
    return { books, page, hasMore: Number(body.novel?.total || body.novels?.total || 0) > page * items.length && items.length > 0, notice: '仅显示明确标记为全年龄的公开小说。可直接粘贴小说或系列网址读取。' };
  }
  const url = renderTemplate(source.search.url, { query, page }, source);
  const data = await remoteJson(url, options, { origin: new URL(source.baseUrl).origin });
  const items = pathValue(data, source.search.items);
  if (!Array.isArray(items)) problem('RULE_MISMATCH', '搜索列表字段没有匹配到数组，请检查 search.items。', 422);
  if (items.length > 500) problem('TOO_MANY_RESULTS', '单次搜索最多允许 500 项。', 422);
  const books = items.map(item => {
    const mapped = mapFields(item, source.search.fields);
    return { title: asText(mapped.title, 300), author: asText(mapped.author, 200), description: normalizeContent(asText(mapped.description, 3000)), coverUrl: coverLink(mapped.coverUrl, source.baseUrl), bookUrl: sourceLink(mapped.bookUrl, source) };
  });
  return { books, page, hasMore: false, notice: '此声明式书源未提供总页数，可自行切换下一页。' };
}

export async function getBook(sourceInput, bookUrl, options = {}) {
  const source = sourceFrom(sourceInput);
  if (source.type === 'github-catalog') return getOpenLibraryBook(source, bookUrl, openLibraryHelpers(), options);
  if (source.type === 'huaben') return getHuabenBook(source, bookUrl, huabenHelpers(), options);
  if (source.type === 'jiuxiao') return getJiuxiaoBook(source, bookUrl, jiuxiaoHelpers(), options);
  if (source.type === 'lightnovel') return getLightNovelBook(source, bookUrl, lightNovelHelpers(), options);
  if (source.type === 'auwxw') return getAuwxwBook(source, bookUrl, htmlHelpers(), options);
  if (source.type === 'html') return getHtmlBook(source, bookUrl, htmlHelpers(), options);
  if (source.type === 'pixiv') return { book: await getPixivBook(bookUrl, options) };
  bookUrl = sourceLink(bookUrl, source);
  const data = await remoteJson(renderTemplate(source.book.url, { bookUrl }, source), options, { origin: new URL(source.baseUrl).origin });
  const mapped = mapFields(data, source.book.fields);
  const items = pathValue(data, source.book.chapters.items);
  if (!Array.isArray(items)) problem('RULE_MISMATCH', '章节目录字段没有匹配到数组，请检查 book.chapters.items。', 422);
  if (items.length > 10_000) problem('TOO_MANY_CHAPTERS', '目录超过 10000 章限制。', 422);
  const chapters = items.map((item, index) => {
    const chapter = mapFields(item, source.book.chapters.fields);
    return { title: asText(chapter.title, 300) || `第 ${index + 1} 章`, url: sourceLink(chapter.url, source), index: index + 1 };
  });
  if (!asText(mapped.title).trim()) problem('RULE_MISMATCH', '书名字段没有匹配到文字，请检查 book.fields.title。', 422);
  return { book: { title: asText(mapped.title, 300), author: asText(mapped.author, 200), description: normalizeContent(asText(mapped.description, 20_000)), coverUrl: coverLink(mapped.coverUrl, source.baseUrl), bookUrl, chapters, totalChapters: chapters.length } };
}

export async function getChapter(sourceInput, chapterUrl, options = {}) {
  const source = sourceFrom(sourceInput);
  if (source.type === 'github-catalog') return getOpenLibraryChapter(source, chapterUrl, openLibraryHelpers(), options);
  if (source.type === 'huaben') return getHuabenChapter(source, chapterUrl, huabenHelpers(), options);
  if (source.type === 'jiuxiao') return getJiuxiaoChapter(source, chapterUrl, jiuxiaoHelpers(), options);
  if (source.type === 'lightnovel') return getLightNovelChapter(source, chapterUrl, lightNovelHelpers(), options);
  if (source.type === 'auwxw') return getAuwxwChapter(source, chapterUrl, htmlHelpers(), options);
  if (source.type === 'html') return getHtmlChapter(source, chapterUrl, htmlHelpers(), options);
  if (source.type === 'pixiv') {
    const reference = parsePixivReference(chapterUrl);
    if (reference.type !== 'novel') problem('INVALID_CHAPTER_URL', '章节需要单篇小说地址，不能使用系列地址。');
    return { chapter: parsePixivNovel(await pixivJson(`/ajax/novel/${reference.id}`, options), reference.id) };
  }
  chapterUrl = sourceLink(chapterUrl, source);
  const data = await remoteJson(renderTemplate(source.chapter.url, { chapterUrl }, source), options, { origin: new URL(source.baseUrl).origin });
  const mapped = mapFields(data, source.chapter.fields);
  if (typeof mapped.content !== 'string') problem('RULE_MISMATCH', '正文路径没有匹配到字符串，请检查 chapter.fields.content。', 422);
  rejectAccessPage(mapped.content, chapterUrl);
  if (looksLikeErrorPage(mapped.content)) problem('INVALID_CONTENT', '正文规则选中了完整网页或服务错误页面。请将 content 路径指向章节文本。', 422);
  const content = normalizeContent(mapped.content);
  const validation = validateChapterContent(content);
  return { chapter: { title: asText(mapped.title, 300), content, url: chapterUrl, wordCount: validation.wordCount, readableCount: validation.readableCount, validation } };
}

export function buildCheckReport(book, results) {
  const passed = CHAPTER_TARGETS.every(number => results.some(result => result.chapterNumber === number && result.status === 'passed'));
  return { book, targets: CHAPTER_TARGETS, results, passed, status: passed ? 'passed' : results.some(result => result.status === 'failed' || result.status === 'error') ? 'failed' : 'incomplete' };
}

export async function checkBook(sourceInput, bookUrl, options = {}) {
  const bounded = { ...options, deadline: Math.min(options.deadline || Infinity, Date.now() + 24_000) };
  const { book } = await getBook(sourceInput, bookUrl, bounded);
  const results = await Promise.all(CHAPTER_TARGETS.map(async chapterNumber => {
    const entry = book.chapters[chapterNumber - 1];
    if (!entry) return { chapterNumber, status: 'uncovered', message: `目录只有 ${book.chapters.length} 章，未覆盖第 ${chapterNumber} 章，不能判定通过。` };
    if (entry.available === false) return { chapterNumber, status: 'error', error: { code: 'ACCESS_RESTRICTED', message: '目录将这一章标为不可公开访问，未跳过或替换章节。' } };
    try {
      const { chapter } = await getChapter(sourceInput, entry.url, bounded);
      return { chapterNumber, status: chapter.validation.passed ? 'passed' : 'failed', chapter: { title: chapter.title || entry.title, url: chapter.url }, validation: chapter.validation };
    } catch (error) {
      return { chapterNumber, status: 'error', error: errorPayload(error) };
    }
  }));
  return buildCheckReport(book, results);
}

function errorPayload(error) {
  return error instanceof SourceError ? { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } : { code: 'INTERNAL_ERROR', message: '处理书源时发生异常，请检查规则或稍后重试。' };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

export async function handleSourceApi(request, url = new URL(request.url), options = {}) {
  if (!url.pathname.startsWith('/api/sources/')) return null;
  try {
    const action = url.pathname.slice('/api/sources/'.length);
    if (action === 'builtin') {
      if (request.method !== 'GET') problem('METHOD_NOT_ALLOWED', '此接口仅支持 GET。', 405);
      return jsonResponse({ sources: getBuiltinSources() });
    }
    if (!['import', 'discover', 'search', 'book', 'chapter', 'check', 'browser'].includes(action)) problem('NOT_FOUND', '没有这个书源接口。', 404);
    if (request.method !== 'POST') problem('METHOD_NOT_ALLOWED', '此接口仅支持 POST。', 405);
    if (!request.headers.get('content-type')?.toLowerCase().includes('application/json')) problem('CONTENT_TYPE', '请使用 application/json 请求。', 415);
    const inputLimit = action === 'browser' ? BROWSER_INPUT_LIMIT : INPUT_LIMIT;
    const sizeMessage = action === 'browser' ? '浏览器读取请求超过8 MiB。' : '请求超过 650 KB。';
    if (Number(request.headers.get('content-length')) > inputLimit) problem('REQUEST_TOO_LARGE', sizeMessage, 413);
    const body = await readLimited(request, inputLimit).catch(error => {
      if (error instanceof SourceError && error.code === 'RESPONSE_TOO_LARGE') problem('REQUEST_TOO_LARGE', sizeMessage, 413);
      throw error;
    });
    const payload = parseJson(body, '请求');
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) problem('INVALID_REQUEST', '请求必须是 JSON 对象。');
    let result;
    if (action === 'browser') result = await parseBrowserRequest(payload, htmlHelpers(), options);
    else if (action === 'import') result = await importSources(payload, options);
    else if (action === 'discover') result = await discoverSource(payload, options);
    else if (action === 'search') result = await searchBooks(payload.source, payload.query, payload.page ?? 1, options);
    else if (action === 'book') result = await getBook(payload.source, payload.bookUrl, options);
    else if (action === 'chapter') result = await getChapter(payload.source, payload.chapterUrl, options);
    else result = await checkBook(payload.source, payload.bookUrl, options);
    return jsonResponse(result);
  } catch (error) { return jsonResponse({ error: errorPayload(error) }, error instanceof SourceError ? error.status : 500); }
}
