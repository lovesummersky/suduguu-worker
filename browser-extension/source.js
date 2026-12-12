(() => {
  'use strict';
  const core = globalThis.SlowReaderHelperCore;
  if (window !== window.top || location.origin !== core.SOURCE_ORIGIN) return;
  const active = new Map();
  const utf8 = new TextEncoder();
  const BLOCKED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'CANVAS',
    'FORM', 'INPUT', 'TEXTAREA', 'BUTTON', 'SELECT', 'OPTION', 'META', 'LINK', 'BASE', 'HEAD', 'NAV', 'FOOTER']);
  const PROSE_TAGS = new Set(['H1', 'P', 'DIV', 'BR', 'SPAN', 'STRONG', 'B', 'EM', 'I', 'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'UL', 'OL', 'LI']);
  const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function omitted(node) {
    return node.nodeType === 1 && (BLOCKED_TAGS.has(node.tagName) || node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true' ||
      /display\s*:\s*none|visibility\s*:\s*hidden/i.test(node.getAttribute('style') || '') ||
      node.matches('.txtinfo,#txtright,#register,.register,#bookcase,.pageheadermenu,.pagefootermenu'));
  }
  function plain(node) {
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1 || omitted(node)) return '';
    return [...node.childNodes].map(plain).join('');
  }
  function publicNode(node, root) {
    for (let current = node; current && current !== root.parentElement; current = current.parentElement) if (omitted(current)) return false;
    return true;
  }
  function publicLink(anchor, base, kind, bookId) {
    try {
      const url = core.publicUrl(new URL(anchor.getAttribute('href'), base).href);
      if (kind === 'chapter' && !/^\/txt\/[1-9]\d*\/[1-9]\d*$/.test(url.pathname)) return '';
      if (kind === 'book' && !/^\/book\/[1-9]\d*(?:\.htm|\/)$/.test(url.pathname)) return '';
      if (bookId && kind === 'chapter' && !url.pathname.startsWith('/txt/' + bookId + '/')) return '';
      if (bookId && kind === 'book' && !new RegExp('^/book/' + bookId + '(?:\\.htm|/)$').test(url.pathname)) return '';
      const label = plain(anchor).trim();
      return label ? '<a href="' + escape(url.href) + '">' + escape(label) + '</a>' : '';
    } catch { return ''; }
  }
  function prose(node, base) {
    if (node.nodeType === 3) return escape(node.textContent || '');
    if (node.nodeType !== 1 || omitted(node)) return '';
    // Drop private links entirely, including their potentially personalized label.
    if (node.tagName === 'A') return publicLink(node, base);
    const children = [...node.childNodes].map(child => prose(child, base)).join('');
    if (!PROSE_TAGS.has(node.tagName)) return children;
    const tag = node.tagName.toLowerCase();
    return tag === 'br' ? '<br>' : '<' + tag + '>' + children + '</' + tag + '>';
  }
  function snapshot(document, url) {
    core.assertDocument(document, url);
    const path = new URL(url).pathname;
    const pageLinks = [...document.querySelectorAll('a[href]')]
      .some(node => /^(?:下一页|下页|下页目录|下一頁|nextpage|next›|next»|末页|尾页)$/i.test((node.textContent || '').replace(/\s+/g, '')));
    // The fixed source supports complete single-page directories and chapters.
    // Reject pagination before minimal serialization drops unrelated controls.
    if (pageLinks || [...document.querySelectorAll('#catalog select,#pages select,.pages select')].some(node => node.querySelectorAll('option').length > 1)) {
      throw core.error('UPSTREAM_FORMAT', '此页出现尚未核验的分页，未将部分目录或部分正文交给阅读器。');
    }
    let body, title;
    if (/^\/book\//.test(path)) {
      const catalog = document.querySelector('#catalog');
      if (!catalog) throw core.error('UPSTREAM_FORMAT', '此页没有完整目录，请从原站复制完整目录链接后重试。');
      const bookId = path.match(/^\/book\/([1-9]\d*)(?:\.htm|\/)$/)?.[1];
      const heading = catalog.querySelector('h1 a');
      const headingLink = heading && publicNode(heading, catalog) && publicLink(heading, url, 'book', bookId);
      const chapters = [...catalog.querySelectorAll('li a')].map(node => {
        const link = publicNode(node, catalog) && publicLink(node, url, 'chapter', bookId);
        if (!link) throw core.error('UPSTREAM_FORMAT', '目录包含隐藏、空标题或不属于本书的公开章节链接，未跳过条目或改变第100/200项的位置。');
        return link;
      });
      if (!headingLink || !chapters.length) throw core.error('UPSTREAM_FORMAT', '此页没有可识别的公开完整目录。');
      title = plain(heading).trim();
      body = '<div id="catalog"><h1>' + headingLink + '</h1><ul>' + chapters.map(link => '<li>' + link + '</li>').join('') + '</ul></div>';
    } else if (/^\/txt\//.test(path)) {
      const content = document.querySelector('.txtnav');
      if (!content) throw core.error('UPSTREAM_FORMAT', '此页没有可识别的公开章节正文。');
      title = plain(content.querySelector('h1') || content).trim().slice(0, 300);
      body = '<div class="txtnav">' + [...content.childNodes].map(node => prose(node, url)).join('') + '</div>';
    } else {
      throw core.error('UPSTREAM_FORMAT', '浏览器助手只向阅读器传输完整目录或章节正文区域。');
    }
    // Construct a new minimal document. Never clone the page's head, arbitrary
    // attributes, account navigation or hidden state into the Worker request.
    const text = '<!doctype html>\n<html><head><meta charset="utf-8"><title>' + escape(title) + '</title></head><body>' + body + '</body></html>';
    if (utf8.encode(text).byteLength > core.MAX_BYTES) throw core.error('PAGE_TOO_LARGE', '网页超过 2 MiB，已停止读取。');
    return { url, text, status: 200, contentType: 'text/html; charset=utf-8' };
  }
  async function read(url, signal) {
    const current = core.publicUrl(location.href);
    if (current.href === url.href) return snapshot(document, url.href);
    const response = await fetch(url.href, { method: 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal });
    const finalUrl = core.publicUrl(response.url || url.href);
    if (finalUrl.href !== url.href) throw core.error('UNSAFE_URL', '原站跳转到了不同页面，已停止读取。');
    if (response.headers.get('cf-mitigated') === 'challenge' || response.status === 401 || response.status === 403) {
      throw core.error('ACCESS_RESTRICTED', '原站暂不允许读取此页，请在原站打开该章节并自行处理访问验证后重试。',
        { accessUrl: url.href, upstreamStatus: response.status, accessKind: response.headers.get('cf-mitigated') === 'challenge' ? 'challenge' : 'restricted',
          ...(response.headers.get('cf-mitigated') === 'challenge' ? { provider: 'cloudflare' } : {}) });
    }
    if (!response.ok) throw core.error('UPSTREAM_ERROR', '原站返回 HTTP ' + response.status + '，未将错误页面作为正文。');
    const contentType = response.headers.get('content-type') || '';
    if (!/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(contentType)) throw core.error('UPSTREAM_FORMAT', '原站没有返回 HTML 网页。');
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > core.MAX_BYTES) throw core.error('PAGE_TOO_LARGE', '网页超过 2 MiB，已停止读取。');
    if (!response.body) throw core.error('UPSTREAM_FORMAT', '原站没有返回网页正文。');
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        if (signal.aborted) throw core.error('ABORTED', '读取已取消。');
        const item = await reader.read();
        if (item.done) break;
        length += item.value.byteLength;
        if (length > core.MAX_BYTES) throw core.error('PAGE_TOO_LARGE', '网页超过 2 MiB，已停止读取。');
        chunks.push(item.value);
      }
    } catch (error) { await reader.cancel().catch(() => {}); throw error; }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const text = core.decodeHtml(bytes, contentType);
    // Run challenge detection before sanitization can remove its markers.
    const parsed = new DOMParser().parseFromString(text, 'text/html');
    return snapshot(parsed, url.href);
  }
  chrome.runtime.onMessage.addListener((data, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || !data || data.channel !== core.CHANNEL || !core.ID.test(data.id || '') ||
        !core.ID.test(data.owner || '')) return false;
    if (data.action === 'cancel') {
      const pending = active.get(data.targetId);
      if (pending?.owner === data.owner) pending.controller.abort();
      sendResponse({ result: { cancelled: Boolean(pending?.owner === data.owner) } });
      return false;
    }
    if (data.action !== 'read') return false;
    if (active.has(data.id) || active.size >= 4) {
      sendResponse({ error: core.serializedError(core.error('BROWSER_BUSY', '浏览器助手正在读取，请稍后重试。')) });
      return false;
    }
    let url;
    try { url = core.publicUrl(data.url); core.publicUrl(location.href); }
    catch (error) { sendResponse({ error: core.serializedError(error) }); return false; }
    const controller = new AbortController();
    active.set(data.id, { controller, owner: data.owner });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 25_000);
    read(url, controller.signal).then(result => {
      if (controller.signal.aborted) throw core.error(timedOut ? 'BROWSER_TIMEOUT' : 'ABORTED', timedOut ? '读取原站超过 25 秒，请检查原站后重试。' : '读取已取消。');
      sendResponse({ result });
    }).catch(error => sendResponse({ error: core.serializedError(controller.signal.aborted
      ? core.error(timedOut ? 'BROWSER_TIMEOUT' : 'ABORTED', timedOut ? '读取原站超过 25 秒，请检查原站后重试。' : '读取已取消。') : error) }))
      .finally(() => { clearTimeout(timer); active.delete(data.id); });
    return true;
  });
})();
