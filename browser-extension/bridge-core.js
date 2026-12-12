(() => {
  'use strict';
  const READER_ORIGIN = 'https://suduguu-reader.summer-f86.workers.dev';
  const SOURCE_ORIGIN = 'https://www.69shuba.com';
  const CHANNEL = 'slow-reader-browser-v1';
  const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
  const ACTIONS = new Set(['status', 'connect', 'read', 'disconnect', 'cancel']);
  const MAX_BYTES = 2 * 1024 * 1024;
  function error(code, message, details) {
    const value = new Error(message);
    value.code = code;
    if (details) value.details = details;
    return value;
  }
  function publicUrl(input) {
    let url;
    try { url = new URL(input); } catch { throw error('UNSAFE_URL', '浏览器助手只接受69书吧的公开 HTTPS 目录或章节链接。'); }
    if (typeof input !== 'string' || input !== url.href || url.origin !== SOURCE_ORIGIN || url.username || url['pass' + 'word'] || url.search || url.hash ||
        !/^(?:\/|\/book\/[1-9]\d*(?:\.htm|\/)|\/txt\/[1-9]\d*\/[1-9]\d*)$/.test(url.pathname)) {
      throw error('UNSAFE_URL', '浏览器助手只接受69书吧的公开目录或章节；登录、账户和其他站点链接均不可读取。');
    }
    return url;
  }
  function readerUrl(input) {
    try {
      const url = new URL(input);
      return url.origin === READER_ORIGIN && !url.username && !url['pass' + 'word'];
    } catch { return false; }
  }
  function validRequest(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.channel !== CHANNEL || data.direction !== 'request' ||
        typeof data.id !== 'string' || !ID.test(data.id) || !ACTIONS.has(data.action)) return false;
    const keys = new Set(['channel', 'direction', 'id', 'action', ...(data.action === 'read' || data.action === 'connect' ? ['url'] : []), ...(data.action === 'cancel' ? ['targetId'] : [])]);
    if (Object.keys(data).some(key => !keys.has(key))) return false;
    if (data.action === 'read' && typeof data.url !== 'string') return false;
    if (data.action === 'connect' && data.url !== undefined && typeof data.url !== 'string') return false;
    if (data.action === 'cancel' && (typeof data.targetId !== 'string' || !ID.test(data.targetId))) return false;
    return true;
  }
  function serializedError(value) {
    const allowed = new Set(['UNSAFE_URL', 'INVALID_REQUEST', 'BROWSER_DISCONNECTED', 'BROWSER_NOT_READY', 'BROWSER_BUSY', 'BROWSER_TIMEOUT',
      'ACCESS_RESTRICTED', 'PAGE_TOO_LARGE', 'UPSTREAM_ERROR', 'UPSTREAM_FORMAT', 'UNSUPPORTED_ENCODING', 'ABORTED']);
    const code = allowed.has(value?.code) ? value.code : 'BROWSER_NOT_READY';
    const result = { code, message: allowed.has(value?.code) ? String(value.message).slice(0, 600) : '浏览器助手暂时无法读取，请确认原站标签页已加载并重试连接。' };
    if (value?.details && typeof value.details === 'object') {
      try {
        const safe = publicUrl(value.details.accessUrl);
        result.details = { accessUrl: safe.href, accessKind: value.details.accessKind === 'challenge' ? 'challenge' : 'restricted' };
        if (Number.isInteger(value.details.upstreamStatus)) result.details.upstreamStatus = value.details.upstreamStatus;
        if (value.details.provider === 'cloudflare') result.details.provider = 'cloudflare';
      } catch { /* Never forward arbitrary URLs or extension internals. */ }
    }
    return result;
  }
  function assertDocument(document, url) {
    const title = document.querySelector('title')?.textContent?.trim() || '';
    const cloudflare = document.querySelector('script[src*="/cdn-cgi/challenge"],iframe[src*="/cdn-cgi/challenge"],form[action*="/cdn-cgi/challenge"],[id^="cf-chl-"]');
    if (cloudflare || document.querySelector('.g-recaptcha,.hcaptcha,.h-captcha,.turnstile-wrapper') ||
        /^(?:just a moment|请稍候|稍等|access denied|captcha|attention required|login\b|sign in\b|登录|人机验证|访问验证|security verification|verify you are human)/i.test(title)) {
      throw error('ACCESS_RESTRICTED', '原站当前页面需要访问验证或登录，请在原站自行处理后重试。',
        { accessUrl: url, accessKind: cloudflare || /just a moment|请稍候|captcha|人机验证|访问验证/i.test(title) ? 'challenge' : 'restricted', ...(cloudflare ? { provider: 'cloudflare' } : {}) });
    }
  }
  function decodeHtml(bytes, contentType = '') {
    const headerCharset = contentType.match(/charset\s*=\s*["']?([^\s;"']+)/i)?.[1];
    const ascii = new TextDecoder('windows-1252').decode(bytes.subarray(0, 4096));
    const metaCharset = ascii.match(/<meta\b[^>]*charset\s*=\s*["']?([^\s;"'/>]+)/i)?.[1];
    let label = String(headerCharset || metaCharset || 'utf-8').toLowerCase();
    if (['gb2312', 'gbk', 'x-gbk'].includes(label)) label = 'gb18030';
    if (!['utf-8', 'utf8', 'gb18030', 'big5'].includes(label)) throw error('UNSUPPORTED_ENCODING', '浏览器助手暂不支持此网页编码。');
    try { return new TextDecoder(label, { fatal: true }).decode(bytes); }
    catch { throw error('UNSUPPORTED_ENCODING', '网页编码无法正确解码，未将乱码作为正文。'); }
  }
  globalThis.SlowReaderHelperCore = Object.freeze({ READER_ORIGIN, SOURCE_ORIGIN, CHANNEL, MAX_BYTES, ID, error, publicUrl, readerUrl,
    validRequest, serializedError, assertDocument, decodeHtml });
})();
