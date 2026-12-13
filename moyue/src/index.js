import { MoyueLibrary } from './library.js';

export { MoyueLibrary };

const SESSION_COOKIE = '__Host-moyue-session';
const BODY_LIMIT = 650_000;
const STYLE_NONCE_PLACEHOLDER = '__MOYUE_STYLE_NONCE__';
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function contentSecurityPolicy(styleNonce) {
  const stylePolicy = styleNonce
    ? `style-src 'self' 'nonce-${styleNonce}'; style-src-attr 'none';`
    : "style-src 'self';";
  return `default-src 'self'; script-src 'self'; ${stylePolicy} img-src 'self' https: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'`;
}

function json(value, status = 200, headers) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}

function readSession(request) {
  const values = (request.headers.get('Cookie') || '').split(';')
    .map(part => part.trim()).filter(part => part.startsWith(SESSION_COOKIE + '='));
  if (values.length !== 1) return null;
  const value = values[0].slice(SESSION_COOKIE.length + 1);
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
}

function createSession() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('');
}

function createStyleNonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
}

async function addStyleNonce(response, nonce) {
  if (!response.ok || !/^text\/html\b/i.test(response.headers.get('Content-Type') || '')) return null;
  const html = await response.clone().text();
  if (!html.includes(STYLE_NONCE_PLACEHOLDER)) return null;
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  headers.delete('Content-Encoding');
  headers.delete('ETag');
  headers.set('Cache-Control', 'no-cache');
  return new Response(html.replaceAll(STYLE_NONCE_PLACEHOLDER, nonce), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function setSecurityHeaders(response, { api = false, session, head = false, styleNonce } = {}) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  headers.set('Content-Security-Policy', contentSecurityPolicy(styleNonce));
  if (api) headers.set('Cache-Control', 'no-store');
  if (session) headers.append('Set-Cookie', `${SESSION_COOKIE}=${session}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=31536000`);
  return new Response(head ? null : response.body, {
    status: response.status, statusText: response.statusText, headers,
  });
}

function isSameOrigin(request, url) {
  if (request.headers.get('Sec-Fetch-Site')?.toLowerCase() === 'cross-site') return false;
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try { return new URL(origin).origin === url.origin; } catch { return false; }
}

async function boundedBody(request) {
  const declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > BODY_LIMIT)) {
    return { error: json({ error: '请求内容超过 650000 字节限制。' }, 413) };
  }
  if (!request.body) return { body: undefined };
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) {
    return { error: json({ error: '请求内容必须使用 application/json。' }, 415) };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT) {
        await reader.cancel();
        return { error: json({ error: '请求内容超过 650000 字节限制。' }, 413) };
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  if (size) {
    try { JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
    catch { return { error: json({ error: '请求内容不是有效的 UTF-8 JSON。' }, 400) }; }
  }
  return { body: size ? body : undefined };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const api = url.pathname.startsWith('/api/');
    const head = request.method === 'HEAD';
    const finish = (response, options = {}) => setSecurityHeaders(response, { api, head, ...options });
    if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
      return finish(json({ error: '不支持此请求方法。' }, 405, { Allow: api ? 'GET, HEAD, POST' : 'GET, HEAD' }));
    }
    if (!api) {
      if (!['GET', 'HEAD'].includes(request.method)) return finish(json({ error: '页面仅支持 GET 或 HEAD。' }, 405, { Allow: 'GET, HEAD' }));
      if (!env.ASSETS) return finish(json({ error: '静态资源尚未配置。' }, 503));
      const assetUrl = new URL(url);
      const isDocument = ['/', '/book', '/book/'].includes(url.pathname);
      if (isDocument) assetUrl.pathname = '/index.html';
      const assetHeaders = new Headers(request.headers);
      if (isDocument) {
        // The document includes a per-response style nonce. Force a fresh asset
        // body instead of reusing a conditional response with an older nonce.
        assetHeaders.delete('If-None-Match');
        assetHeaders.delete('If-Modified-Since');
      }
      const response = await env.ASSETS.fetch(new Request(assetUrl, { method: request.method, headers: assetHeaders }));
      if (isDocument && request.method === 'GET') {
        const nonce = createStyleNonce();
        const document = await addStyleNonce(response, nonce);
        if (document) return finish(document, { styleNonce: nonce });
      }
      return finish(response);
    }
    if (url.pathname === '/api/health') {
      if (request.method === 'POST') return finish(json({ error: '健康检查仅支持 GET 或 HEAD。' }, 405, { Allow: 'GET, HEAD' }));
      return finish(json({ ok: true, name: '墨阅', version: 'workers-1.0.0', runtime: 'Cloudflare Workers', storage: 'SQLite Durable Objects', time: new Date().toISOString() }));
    }
    if (!isSameOrigin(request, url)) return finish(json({ error: '不接受跨站访问私人书源、书架或任务。' }, 403));
    if (url.searchParams.has('session') || url.searchParams.has('sessionId')) {
      return finish(json({ error: '会话只能由网站 Cookie 提供。' }, 400));
    }
    const existing = readSession(request);
    const session = existing || createSession();
    const cookie = existing ? undefined : session;
    if (url.pathname === '/api/session') {
      if (request.method === 'POST') return finish(json({ error: '会话信息仅支持 GET 或 HEAD。' }, 405, { Allow: 'GET, HEAD' }));
      return finish(json({ ok: true, storage: 'durable', isolated: true, accountSync: false, tasksContinueAfterClose: true }), { session: cookie });
    }
    if (!env.LIBRARY) return finish(json({ error: '书库持久存储尚未配置。' }, 503));
    let body;
    if (request.method === 'POST') {
      const read = await boundedBody(request);
      if (read.error) return finish(read.error);
      body = read.body;
    }
    const headers = new Headers(request.headers);
    headers.delete('Cookie');
    headers.delete('Content-Length');
    const forwarded = new Request(url, { method: head ? 'GET' : request.method, headers, body });
    try {
      const stub = env.LIBRARY.get(env.LIBRARY.idFromName(session));
      return finish(await stub.fetch(forwarded), { session: cookie });
    } catch {
      return finish(json({ error: '持久书库暂时无法连接，请稍后重试。' }, 503), { session: cookie });
    }
  },
};
