// This transport only asks the installed helper for public pages. Credentials
// and connection state never enter source configuration or localStorage.
export const browserClient = String.raw`
(() => {
  'use strict';
  const CHANNEL = 'slow-reader-browser-v1';
  const SOURCE_ORIGIN = 'https://www.69shuba.com';
  const MAX_BYTES = 8 * 1024 * 1024;
  const MAX_PAGES = 24;
  const pending = new Map();
  function failure(code, message, details) {
    const error = new Error(message); error.code = code; error.details = details; return error;
  }
  function aborted() { return new DOMException('操作已取消。', 'AbortError'); }
  function publicUrl(input) {
    let url;
    try { url = new URL(input); } catch (_) { throw failure('UNSAFE_URL', '助手收到无效的网址。'); }
    if (url.origin !== SOURCE_ORIGIN || url.username || url['pass' + 'word'] || url.port || url.search || url.hash ||
        !/^(?:\/|\/book\/[1-9]\d*(?:\.htm|\/)|\/txt\/[1-9]\d*\/[1-9]\d*)$/.test(url.pathname)) {
      throw failure('UNSAFE_URL', '浏览器助手当前只读取69书吧的公开作品目录和章节。');
    }
    return url.href;
  }
  function send(action, fields, signal, timeoutMs) {
    if (signal && signal.aborted) return Promise.reject(aborted());
    if (pending.size >= 12) return Promise.reject(failure('BROWSER_BUSY', '浏览器助手正在处理其他请求，请稍后重试。'));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const cancel = () => {
        if (action === 'read') window.postMessage({ channel: CHANNEL, direction: 'request', id: crypto.randomUUID(), action: 'cancel', targetId: id }, location.origin);
      };
      const finish = (error, result) => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        if (error) reject(error); else resolve(result);
      };
      const onAbort = () => { cancel(); finish(aborted()); };
      const timer = setTimeout(() => {
        cancel();
        finish(failure(action === 'status' ? 'BROWSER_NOT_INSTALLED' : 'BROWSER_TIMEOUT', action === 'status'
          ? '尚未检测到浏览器助手。请在当前 Chrome 或 Edge 安装助手，然后刷新本站。'
          : '浏览器助手未及时响应。请确认原站标签仍然打开，再重新连接。'));
      }, timeoutMs || 30000);
      pending.set(id, { finish });
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      window.postMessage(Object.assign({ channel: CHANNEL, direction: 'request', id, action }, fields || {}), location.origin);
    });
  }
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.channel !== CHANNEL || message.direction !== 'response' || typeof message.id !== 'string') return;
    const request = pending.get(message.id);
    if (!request) return;
    if (message.error) request.finish(failure(String(message.error.code || 'BROWSER_ERROR').slice(0, 80), String(message.error.message || '浏览器读取失败。').slice(0, 600), message.error.details));
    else if (message.result && typeof message.result === 'object') request.finish(null, message.result);
    else request.finish(failure('BROWSER_PROTOCOL', '浏览器助手返回了无效响应。'));
  });
  async function read(operation, data, parentSignal) {
    if (!['book', 'chapter', 'search'].includes(operation) || !data || data.source?.transport !== 'browser') throw failure('BROWSER_PROTOCOL', '无效的浏览器读取操作。');
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (parentSignal) {
      if (parentSignal.aborted) controller.abort();
      else parentSignal.addEventListener('abort', onAbort, { once: true });
    }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 90000);
    const snapshots = [];
    const urls = new Set();
    try {
      const connection = await send('status', {}, controller.signal, 1500);
      if (!connection.connected || connection.origin !== SOURCE_ORIGIN) throw failure('BROWSER_DISCONNECTED', '请先点击“连接浏览器助手”，并保留69书吧标签页。');
      for (let index = 0; index <= MAX_PAGES; index++) {
        if (controller.signal.aborted) throw aborted();
        const payload = Object.assign({}, data, { operation, snapshots });
        const body = JSON.stringify(payload);
        if (new Blob([body]).size > MAX_BYTES) throw failure('INPUT_TOO_LARGE', '本次浏览器页面合计超过 8 MiB，已停止读取。');
        const response = await fetch('/api/sources/browser', { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: controller.signal });
        if (!(response.headers.get('content-type') || '').includes('application/json')) throw failure('BROWSER_PROTOCOL', '页面解析接口没有返回 JSON。');
        const result = await response.json();
        if (controller.signal.aborted) throw aborted();
        if (response.ok && !result.error) return result;
        const error = result.error || {};
        if (error.code !== 'BROWSER_PAGE_REQUIRED') throw failure(error.code || 'HTTP_' + response.status, error.message || '页面解析失败。', error.details);
        const url = publicUrl(error.details?.url);
        if (urls.has(url)) throw failure('BROWSER_PROTOCOL', '解析器重复请求同一页面，已停止读取。');
        if (snapshots.length >= MAX_PAGES) throw failure('BROWSER_PAGE_LIMIT', '本次读取超过 24 页，未返回部分内容。');
        const page = await send('read', { url }, controller.signal);
        if (controller.signal.aborted) throw aborted();
        if (page.url !== url || typeof page.text !== 'string' || new Blob([page.text]).size > 2 * 1024 * 1024 ||
            !Number.isInteger(page.status) || typeof page.contentType !== 'string') throw failure('BROWSER_PROTOCOL', '助手返回的页面与请求不符或超出大小限制。');
        snapshots.push({ url, text: page.text, status: page.status, contentType: page.contentType });
        urls.add(url);
      }
      throw failure('BROWSER_PAGE_LIMIT', '本次读取页数超过限制。');
    } catch (error) {
      if (timedOut) throw failure('BROWSER_TIMEOUT', '浏览器辅助读取超过 90 秒，已停止。');
      throw error;
    } finally {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onAbort);
    }
  }
  window.SlowBrowser = Object.freeze({
    status: () => send('status', {}, undefined, 1500),
    connect: () => send('connect'),
    disconnect: () => send('disconnect'),
    read,
  });
})();
`;
