'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const STATUS = { unchecked: '待验证', checking: '验证中', verified: '已验证', failed: '验证失败', unsupported: '暂不支持', blocked: '访问受限', running: '进行中', completed: '已完成', cancelled: '已取消' };
  const KIND = { search: '聚合搜索', check: '书源验证', import: '书源导入', download: 'TXT 下载' };
  const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
  const EVIDENCE_POLICY = 'positions-1-100-200-v1';
  const LEGACY_SITE = 'https://suduguu-reader.summer-f86.workers.dev/';
  const CHAPTER_STATUS = { pending: '尚未检测', checking: '检测中', passed: '通过', failed: '失败', blocked: '访问受限', unsupported: '暂不支持', skipped: '未覆盖，未通过' };
  const CHAPTER_BADGE = { pending: 'unchecked', checking: 'checking', passed: 'verified', failed: 'failed', blocked: 'blocked', unsupported: 'unsupported', skipped: 'unchecked' };
  const storage = {
    get(key, fallback = null) { try { const value = localStorage.getItem('moyue.' + key); return value === null ? fallback : JSON.parse(value); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem('moyue.' + key, JSON.stringify(value)); } catch { /* Reading remains available when storage is full or disabled. */ } }
  };
  function normalizeReaderPalette(value) {
    if (!value || typeof value !== 'object' || !/^#[0-9a-f]{6}$/i.test(value.background || '') || !/^#[0-9a-f]{6}$/i.test(value.text || '')) return null;
    return { background: value.background, text: value.text };
  }
  const READER_PALETTES = {
    paper: { background: '#f4eedf', text: '#443d31' },
    white: { background: '#ffffff', text: '#303431' },
    green: { background: '#e8efe4', text: '#344435' },
    night: { background: '#202c24', text: '#d5dfd1' }
  };
  const state = {
    route: 'home', routeVersion: 0, routeController: null, sessionPromise: null,
    sources: [], stats: null, collections: [], selected: new Set(), sourcePage: 0, sourceLoaded: false, sourceError: '', sourceRequest: 0, sourceController: null,
    library: [], libraryLoaded: false, libraryError: '', libraryPromise: null,
    jobs: new Map(), watched: new Set(), handled: new Set(), jobsLoaded: false, jobsError: '', jobsPromise: null, sourceJobIds: [],
    searchId: null, searchQuery: '', searchCount: 0, searchRendered: new Set(), searchSignature: '',
    books: new Map(), toc: new Map(), currentBookId: null, currentIndex: 0, downloadBook: null, importTab: 'collection', importPending: false,
    pollTimer: null, polling: false, pollController: null, pollVersion: 0, pollErrors: new Set(),
    theme: storage.get('theme', 'light') === 'dark' ? 'dark' : 'light', readerPalette: normalizeReaderPalette(storage.get('readerPalette')), readerColorPanelPosition: null, fontSize: 20, progress: storage.get('progress', {})
  };
  const savedSize = Number(storage.get('fontSize', 20));
  state.fontSize = Number.isFinite(savedSize) ? Math.min(32, Math.max(16, Math.round(savedSize / 2) * 2)) : 20;
  if (!state.progress || typeof state.progress !== 'object' || Array.isArray(state.progress)) state.progress = {};

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('icon'); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name); svg.append(use); return svg;
  }
  function button(text, action, className = 'button small secondary', testId) {
    const node = el('button', className, text); node.type = 'button';
    if (action) node.addEventListener('click', action);
    if (testId) { node.dataset.testid = testId; node.dataset.focusKey = testId; }
    return node;
  }
  function link(text, href, className = '') { const node = el('a', className, text); node.href = href; return node; }
  function newPageLink(text, href, className = '') { const node = link(text, href, className); node.target = '_blank'; node.rel = 'noopener noreferrer'; node.setAttribute('aria-label', text + '（新标签页打开）'); return node; }
  function show(node, visible = true) { if (node) node.classList.toggle('hidden', !visible); }
  function text(id, value) { $(id).textContent = String(value ?? ''); }
  function safeUrl(value, sameOrigin = false) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try { const url = new URL(value, location.origin); return ['http:', 'https:'].includes(url.protocol) && (!sameOrigin || url.origin === location.origin) ? url.href : null; } catch { return null; }
  }
  function isAbort(error) { return error?.name === 'AbortError'; }
  function errorMessage(error) { return error instanceof Error ? error.message : String(error || '请求失败，请稍后重试'); }
  function count(value) { return Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value).toLocaleString('zh-CN') : '—'; }
  function dateText(value) { if (!value) return ''; const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
  function preserveFocus(container, render) {
    const active = document.activeElement;
    const key = container.contains(active) ? active?.dataset?.focusKey : null;
    render();
    if (key) { const target = [...container.querySelectorAll('[data-focus-key]')].find((node) => node.dataset.focusKey === key); target?.focus({ preventScroll: true }); }
  }
  async function api(path, { method = 'GET', body, signal, timeout = 65000 } = {}) {
    // Establish one isolated server session before concurrent application calls.
    // This also prevents the initial requests from each creating a different cookie.
    if (path !== '/api/session') {
      if (!state.sessionPromise) state.sessionPromise = api('/api/session', { timeout: 15000 }).catch((error) => { state.sessionPromise = null; throw error; });
      await state.sessionPromise;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) controller.abort(); else signal?.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    try {
      const options = { method, signal: controller.signal, credentials: 'same-origin', headers: { Accept: 'application/json' } };
      if (body !== undefined) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
      const response = await fetch(path, options);
      let payload;
      try { payload = await response.json(); } catch { throw new Error(response.ok ? '服务返回了无法解析的数据，请重试' : '请求失败（HTTP ' + response.status + '），服务未返回有效 JSON'); }
      if (!response.ok) throw new Error(String(payload?.message || payload?.error?.message || payload?.error || '请求失败（HTTP ' + response.status + '）'));
      if (payload?.error) throw new Error(String(payload.message || payload.error?.message || payload.error));
      return payload;
    } catch (error) {
      if (timedOut) throw new Error('请求超时，请检查网络后重试');
      if (isAbort(error)) throw error;
      if (error instanceof TypeError) throw new Error('暂时无法连接服务，请检查网络或重新连接');
      throw error;
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  }
  function toast(message, type = 'success') {
    const node = el('div', 'toast' + (type === 'error' ? ' error' : ''));
    node.append(icon(type === 'error' ? 'info' : 'check'), el('span', '', message));
    const close = button('×', () => node.remove(), ''); close.setAttribute('aria-label', '关闭通知'); node.append(close);
    $('toast-region').append(node); setTimeout(() => node.remove(), type === 'error' ? 9000 : 5500);
  }
  function loading(container, message = '正在加载…') { const node = el('div', 'loading-state'); node.setAttribute('role', 'status'); node.append(el('span', 'spinner'), el('span', '', message)); container.replaceChildren(node); }
  function empty(container, { title, description, iconName = 'book', actionText, action, href, home = false, error = false }) {
    const node = el('div', 'empty-state' + (home ? ' home-empty' : '') + (error ? ' error-state' : ''));
    const pictogram = el('div', 'empty-icon'); pictogram.append(icon(iconName));
    const copy = el('div', 'empty-copy'); copy.append(el('h3', '', title), el('p', '', description)); node.append(pictogram, copy);
    if (actionText) { const actionNode = href ? link(actionText, href, 'button small secondary') : button(actionText, action); node.append(actionNode); }
    container.replaceChildren(node);
  }
  function renderError(container, message, retry) { empty(container, { title: '这一页，暂时还没有打开', description: message, iconName: 'info', error: true, actionText: retry ? '重新试一次' : undefined, action: retry }); }
  function progressNode(job) {
    const progress = el('progress', 'job-progress');
    const total = Math.max(0, Number(job.total) || 0); const done = Math.max(0, Number(job.done) || 0);
    progress.max = total || 1;
    if (total > 0 || TERMINAL.has(job.status)) progress.value = total ? Math.min(done, total) : job.status === 'completed' ? 1 : 0;
    progress.setAttribute('aria-label', (KIND[job.kind] || '任务') + '进度 ' + done + '/' + total);
    return progress;
  }
  function badge(status, job = false) { return el('span', 'status-badge ' + (STATUS[status] ? status : 'unchecked'), job && status === 'failed' ? '失败' : STATUS[status] || '未知状态'); }
  function errorDetails(errors, label = '失败明细') {
    const wrap = el('div', 'error-details');
    if (!Array.isArray(errors) || !errors.length) return wrap;
    const details = el('details'); details.append(el('summary', '', label + '（' + errors.length + '）'));
    const list = el('ul');
    errors.forEach((error) => { const name = error.sourceName || error.chapterTitle || (Number.isInteger(error.chapterIndex) ? '第 ' + (error.chapterIndex + 1) + ' 章' : error.sourceId || '任务'); list.append(el('li', '', name + '：' + (error.message || '未知错误'))); });
    details.append(list); wrap.append(details); return wrap;
  }
  function bookRoute(id) { return '/book#book/' + encodeURIComponent(id); }
  function readRoute(id, index) { return '/book#read/' + encodeURIComponent(id) + '/' + Math.max(0, index); }
  function rememberBook(book) { if (book?.id) state.books.set(String(book.id), book); }
  function rememberedIndex(book) {
    const saved = state.progress[book.id]; let index = Number(book.progress?.index ?? book.progress ?? 0);
    if (saved && Number.isInteger(saved.index) && (!book.updatedAt || Number(saved.time) >= new Date(book.updatedAt).getTime())) index = saved.index;
    if (!Number.isSafeInteger(index) || index < 0) index = 0;
    if (Number(book.chapterCount) > 0) index = Math.min(index, Number(book.chapterCount) - 1);
    return index;
  }
  function coverNode(book) {
    const cover = el('div', 'book-cover'); cover.setAttribute('aria-hidden', 'true');
    cover.append(el('span', '', String(book.title || '书').slice(0, 6)));
    const coverUrl = safeUrl(book.cover);
    if (coverUrl) { const image = el('img'); image.src = coverUrl; image.alt = ''; image.loading = 'lazy'; image.referrerPolicy = 'no-referrer'; image.addEventListener('error', () => image.remove(), { once: true }); cover.append(image); }
    return cover;
  }
  function bookCard(book, library = false) {
    rememberBook(book);
    const card = el('article', 'book-card'); card.dataset.testid = 'book-card'; card.dataset.bookId = book.id;
    const main = el('div', 'book-main'); const info = el('div', 'book-info'); const title = el('h3', 'book-title');
    const titleLink = newPageLink(book.title || '未命名书籍', bookRoute(book.id)); titleLink.dataset.testid = 'book-title-link'; title.append(titleLink);
    info.append(title, el('p', 'book-author', book.author ? book.author + ' 著' : '作者未提供'), el('p', 'book-intro', book.intro || '书源暂未提供简介。'));
    const source = el('div', 'book-source'); source.append(icon('grid'), el('span', '', book.sourceName || '未知书源')); info.append(source); main.append(coverNode(book), info);
    const footer = el('div', 'book-card-footer'); const progress = rememberedIndex(book);
    footer.append(el('span', '', library ? '读至第 ' + (progress + 1) + ' 章' : book.chapterCount ? count(book.chapterCount) + ' 章' : '打开以获取目录'));
    if (library) { const read = newPageLink('继续阅读', readRoute(book.id, progress), 'button small primary'); read.dataset.testid = 'continue-reading'; footer.append(read); }
    const detail = newPageLink(library ? '书籍详情' : '查看书籍', bookRoute(book.id), 'button small secondary'); detail.dataset.testid = 'book-detail-link'; footer.append(detail); card.append(main, footer); return card;
  }

  function applyTheme() {
    document.body.classList.toggle('theme-dark', state.theme === 'dark');
    document.querySelectorAll('.theme-toggle').forEach((node) => {
      node.setAttribute('aria-label', state.theme === 'dark' ? '切换日间模式' : '切换夜间模式');
      node.setAttribute('aria-pressed', String(state.theme === 'dark'));
      const use = node.querySelector('use'); if (use) use.setAttribute('href', state.theme === 'dark' ? '#i-sun' : '#i-moon');
    });
    document.querySelector('meta[name="theme-color"]').content = state.theme === 'dark' ? '#17211e' : '#f5f5ef';
    applyReaderPalette();
  }
  function defaultReaderPalette() {
    return state.theme === 'dark' ? READER_PALETTES.night : { background: '#fffefa', text: '#3d4539' };
  }
  function applyReaderPalette() {
    const palette = state.readerPalette;
    document.body.classList.toggle('reader-custom-palette', Boolean(palette));
    const rules = [];
    if (palette) {
      rules.push(`body.reader-custom-palette .reader-paper { --reader-page-background: ${palette.background}; --reader-page-text: ${palette.text}; background: var(--reader-page-background); color: var(--reader-page-text); }`);
      rules.push('body.reader-custom-palette .chapter-content { color: var(--reader-page-text); }');
    }
    if (state.readerColorPanelPosition) {
      const position = state.readerColorPanelPosition;
      rules.push(`#reader-color-panel { top: ${position.top}px; left: ${position.left}px; right: auto; max-height: ${position.maxHeight}px; }`);
    }
    const dynamicStyle = $('reader-dynamic-style');
    if (dynamicStyle) dynamicStyle.textContent = rules.join('\n');
    const controls = palette || defaultReaderPalette();
    $('reader-background-color').value = controls.background;
    $('reader-text-color').value = controls.text;
    document.querySelectorAll('[data-reader-palette]').forEach((node) => {
      const preset = READER_PALETTES[node.dataset.readerPalette];
      node.setAttribute('aria-pressed', String(Boolean(palette && preset && palette.background === preset.background && palette.text === preset.text)));
    });
  }
  function saveReaderPalette(background, textColor, syncControls = true) {
    const palette = normalizeReaderPalette({ background, text: textColor });
    if (!palette) return;
    state.readerPalette = palette;
    storage.set('readerPalette', palette);
    applyReaderPalette();
    if (syncControls) {
      $('reader-background-color').value = palette.background;
      $('reader-text-color').value = palette.text;
    }
    document.querySelectorAll('[data-reader-palette]').forEach((node) => {
      const preset = READER_PALETTES[node.dataset.readerPalette];
      node.setAttribute('aria-pressed', String(Boolean(preset && palette.background === preset.background && palette.text === preset.text)));
    });
  }
  function positionReaderColorPanel() {
    const panel = $('reader-color-panel'); const button = $('reader-color-toggle');
    const buttonRect = button.getBoundingClientRect(); const panelWidth = panel.offsetWidth;
    const padding = 12; const gap = 8; const maxLeft = Math.max(padding, window.innerWidth - panelWidth - padding);
    const left = Math.round(Math.max(padding, Math.min(buttonRect.right - panelWidth, maxLeft)));
    const maxHeight = Math.max(160, window.innerHeight - padding * 2);
    const panelHeight = Math.min(panel.scrollHeight, maxHeight);
    const below = buttonRect.bottom + gap;
    const top = Math.round(below + panelHeight <= window.innerHeight - padding ? below : Math.max(padding, buttonRect.top - panelHeight - gap));
    state.readerColorPanelPosition = { left, top, maxHeight };
    applyReaderPalette();
  }
  function toggleReaderColorPanel(open, restoreFocus = true) {
    const visible = open ?? $('reader-color-panel').classList.contains('hidden');
    show($('reader-color-panel'), visible);
    $('reader-color-toggle').setAttribute('aria-expanded', String(visible));
    if (visible) { positionReaderColorPanel(); $('reader-background-color').focus(); }
    else { state.readerColorPanelPosition = null; applyReaderPalette(); if (restoreFocus) $('reader-color-toggle').focus(); }
  }
  function resetReaderPalette() {
    state.readerPalette = null;
    storage.set('readerPalette', null);
    applyReaderPalette();
  }
  function applyFont() {
    for (let size = 16; size <= 32; size += 2) document.body.classList.toggle('reading-size-' + size, state.fontSize === size);
    text('font-value', state.fontSize); $('font-minus').disabled = state.fontSize <= 16; $('font-plus').disabled = state.fontSize >= 32;
  }
  function changeFont(delta) { state.fontSize = Math.max(16, Math.min(32, state.fontSize + delta)); storage.set('fontSize', state.fontSize); applyFont(); }
  async function checkHealth() {
    const dot = $('connection-state').querySelector('.status-light'); dot.className = 'status-light pending'; text('connection-text', '正在连接');
    try { const health = await api('/api/health', { timeout: 10000 }); if (!health?.ok) throw new Error('服务暂未就绪'); dot.className = 'status-light'; text('connection-text', '服务已连接'); show($('connection-error'), false); }
    catch (error) { dot.className = 'status-light error'; text('connection-text', '连接中断'); $('connection-error').querySelector('span').textContent = errorMessage(error); show($('connection-error')); }
  }

  function searchHint(stats) {
    if (!stats) return '正在读取书源状态…';
    if (stats.total === 0) return '请先在书源管理中导入书源';
    if (stats.enabled === 0) return '请先在书源管理中启用书源';
    if ($('search-scope').value === 'verified') {
      if ((stats.enabledVerified ?? stats.verified) === 0) return '当前范围内有 0 个书源，可切换到「全部启用书源」';
      if (stats.enabledVerified === undefined) return '仅搜索已启用且通过验证的书源';
      return '本次搜索 ' + count(stats.enabledVerified) + ' 个已启用且通过验证的书源';
    }
    return '已启用 ' + count(stats.enabled) + ' 个书源，验证前也可搜索';
  }
  function renderStats() {
    const stats = state.stats;
    for (const key of ['total', 'enabled', 'verified', 'unchecked']) text('stat-' + key, count(stats?.[key]));
    text('nav-source-count', count(stats?.total));
    text('sidebar-imported', '已导入 ' + count(stats?.total) + ' 个书源');
    text('sidebar-verified', '已启用 ' + count(stats?.enabled) + ' · 已验证 ' + count(stats?.verified));
    text('search-source-hint', searchHint(stats));
    const cards = [
      ['已导入书源', stats?.total, 'grid', ''],
      ['已启用', stats?.enabled, 'search', ''],
      ['已验证', stats?.verified, 'shield', 'verified'],
      ['待验证', stats?.unchecked, 'refresh', ''],
      ['失败 / 受限 / 暂不支持', stats ? Number(stats.failed || 0) + Number(stats.blocked || 0) + Number(stats.unsupported || 0) : undefined, 'info', 'failed']
    ];
    $('source-summary').replaceChildren(...cards.map(([label, value, symbol, type]) => { const card = el(type === 'verified' ? 'button' : 'div', 'summary-card ' + type); if (type === 'verified') { card.type = 'button'; card.dataset.testid = 'verified-evidence'; card.setAttribute('aria-controls', 'verification-explainer'); card.setAttribute('aria-expanded', String(!$('verification-explainer').classList.contains('hidden'))); card.addEventListener('click', () => { const visible = $('verification-explainer').classList.contains('hidden'); show($('verification-explainer'), visible); card.setAttribute('aria-expanded', String(visible)); }); } const copy = el('div'); copy.append(el('p', '', label), el('strong', '', value === undefined ? '—' : count(value))); card.append(copy, icon(symbol)); return card; }));
    $('check-all').disabled = !stats?.total;
  }
  function updateSelection() {
    const visible = state.sources.slice(state.sourcePage * 50, (state.sourcePage + 1) * 50);
    const checked = visible.filter((source) => state.selected.has(source.id)).length;
    text('selected-source-label', state.selected.size ? '已选 ' + state.selected.size + ' 个' : '全选本页');
    $('select-all-sources').checked = visible.length > 0 && checked === visible.length;
    $('select-all-sources').indeterminate = checked > 0 && checked < visible.length;
    $('select-all-sources').disabled = !state.sources.length;
    $('check-selected').disabled = !state.selected.size;
  }
  function chapterCheckNode(source, chapterNumber, check, legacy = false) {
    const status = legacy ? 'unchecked' : Object.hasOwn(CHAPTER_STATUS, check?.status) ? check.status : 'pending';
    const label = '目录第' + chapterNumber + '项';
    const details = el('details', 'evidence-details'); details.dataset.testid = 'chapter-check';
    details.dataset.chapterNumber = String(chapterNumber); details.dataset.checkStatus = status; details.dataset.sourceId = source.id; details.dataset.evidenceKey = source.id + ':position:' + chapterNumber;
    const summary = el('summary'); summary.dataset.focusKey = 'chapter-check-' + source.id + '-' + chapterNumber;
    summary.append(el('span', '', label + ' · '), el('span', 'status-badge ' + (CHAPTER_BADGE[status] || 'unchecked'), legacy ? '未按新标准检查' : CHAPTER_STATUS[status]));
    if (check && !legacy && status !== 'skipped' && Number.isFinite(check.chars) && check.chars >= 0) summary.append(el('span', '', ' · ' + count(check.chars) + ' 个有效字符'));
    details.append(summary);
    if (legacy) details.append(el('p', '', '旧记录未按目录第1、100、200项且有效字符严格超过1000的标准检测，请重新验证。'));
    else if (!check) details.append(el('p', '', '尚未取得该目录项的抽验结果，请验证书源后查看。'));
    else {
      details.append(el('p', '', '固定检查书源返回目录第' + chapterNumber + '项（从1计数），不根据标题替换章节。每项须超过1000个有效字符，并通过乱码与正文检查。'));
      if (check.title) details.append(el('p', '', '实际标题：' + check.title));
      if (status === 'skipped') details.append(el('p', '', '目录未覆盖该项，未完成此项检测；书源不能据此判为已验证。'));
      if (check.message) details.append(el('p', '', (['failed', 'blocked', 'unsupported'].includes(status) ? '原因：' : '检测说明：') + check.message));
      if (Number.isFinite(check.durationMs) && check.durationMs >= 0) details.append(el('p', '', '检测耗时：' + count(check.durationMs) + ' 毫秒'));
      const url = safeUrl(check.url);
      if (url) { const paragraph = el('p'); const chapterLink = link('查看章节链接', url); chapterLink.target = '_blank'; chapterLink.rel = 'noopener noreferrer'; paragraph.append(chapterLink); details.append(paragraph); }
    }
    return details;
  }
  function sourceNode(source) {
    const row = el('article', 'source-row' + (!source.enabled ? ' disabled' : '')); row.dataset.testid = 'source-row'; row.dataset.sourceId = source.id;
    const select = el('input'); select.type = 'checkbox'; select.checked = state.selected.has(source.id); select.dataset.testid = 'source-select'; select.dataset.focusKey = 'source-select-' + source.id; select.setAttribute('aria-label', '选择书源 ' + source.name);
    select.addEventListener('change', () => { select.checked ? state.selected.add(source.id) : state.selected.delete(source.id); updateSelection(); });
    const info = el('div', 'source-info'); const title = el('div', 'source-title-row'); title.append(el('h3', 'source-title', source.name || '未命名书源'));
    const collections = Array.isArray(source.collections) && source.collections.length ? source.collections : [source.collection];
    const groups = el('div', 'source-groups');
    const seen = new Set();
    const addTag = (name, isCollection) => {
      if (typeof name !== 'string' || !name.trim()) return;
      const key = name.trim().toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const tag = el('span', 'source-group', name.trim());
      if (isCollection) { tag.classList.add('source-collection'); tag.title = '来源合集'; }
      groups.append(tag);
    };
    collections.forEach((name) => addTag(name, true));
    if (Array.isArray(source.groups)) source.groups.slice(0, 3).forEach((name) => addTag(name, false));
    if (groups.childElementCount) title.append(groups);
    info.append(title); const url = safeUrl(source.url);
    if (url) { const host = link(source.url, url, 'source-host'); host.target = '_blank'; host.rel = 'noopener noreferrer'; host.setAttribute('aria-label', '在新窗口打开书源 ' + source.name); info.append(host); } else info.append(el('span', 'source-host', source.url || '未提供地址'));
    if (source.statusDetail) info.append(el('p', 'source-detail', source.statusDetail));
    const evidence = source.evidence; const currentPolicy = evidence?.policy === EVIDENCE_POLICY;
    const hasEvidence = Boolean(evidence && Object.keys(evidence).length);
    const legacy = !currentPolicy && Boolean(hasEvidence || source.checkedAt || source.status === 'verified');
    const checks = currentPolicy && Array.isArray(evidence.checks) ? evidence.checks.filter((check) => check && typeof check === 'object') : [];
    if (hasEvidence) { const parts = []; if (evidence.keyword) parts.push('关键词：' + evidence.keyword); if (evidence.bookTitle) parts.push('命中《' + evidence.bookTitle + '》'); if (evidence.chapterCount) parts.push(count(evidence.chapterCount) + ' 章目录'); if (evidence.chars) parts.push(count(evidence.chars) + ' 字正文'); if (parts.length) info.append(el('p', 'source-detail', parts.join(' · '))); }
    if (legacy) info.append(el('p', 'source-detail', '旧记录未按目录第1、100、200项且有效字符超过1000的标准检测，请重新验证。'));
    const compatibility = source.compatibility || source.raw?.compatibility;
    if (!source.statusDetail && (compatibility?.supported === false || source.status === 'unsupported')) info.append(el('p', 'source-detail compatibility-warning', '此规则暂不兼容：复杂 JavaScript、Java 规则不会在 Workers 中执行。'));
    if (source.transport === 'browser' || source.raw?.transport === 'browser' || source.status === 'blocked') info.append(newPageLink('使用原站浏览器助手查看访问受限书源', LEGACY_SITE, 'inline-link'));
    if (hasEvidence) {
      [1, 100, 200].forEach((chapterNumber) => { const check = checks.find((item) => item.chapterNumber === chapterNumber && item.index === chapterNumber - 1); info.append(chapterCheckNode(source, chapterNumber, check, legacy)); });
      const details = el('details', 'evidence-details'); details.dataset.testid = 'source-evidence'; details.dataset.sourceId = source.id; details.dataset.evidenceKey = source.id + ':json';
      const summary = el('summary', '', '查看验证依据与原始 JSON'); summary.dataset.focusKey = 'source-evidence-' + source.id;
      details.append(summary, el('p', '', currentPolicy ? '验证方法：真实搜索、获取目录，固定抽验原目录第1、100、200项。三项均须正文正常且有效字符严格超过1000；缺项、失败或访问受限均不能通过。抽验不代表全书均可读，也不能保证字体在所有设备上相同。' : '旧记录未按当前标准检查，不能作为通过依据。以下保留原始 JSON，请重新验证。'), el('pre', '', JSON.stringify(evidence, null, 2))); info.append(details);
    }
    const status = el('div', 'source-status-cell'); status.append(badge(source.status)); if (source.checkedAt) status.append(el('span', 'source-checked-time', dateText(source.checkedAt)));
    const actions = el('div', 'source-row-actions');
    const check = button('验证', () => startCheck([source.id]), 'button small secondary', 'source-check-' + source.id); check.dataset.testid = 'source-check'; check.disabled = source.status === 'checking'; check.setAttribute('aria-label', '验证书源 ' + source.name);
    const toggle = button('', () => toggleSource(source, toggle), 'toggle', 'source-toggle-' + source.id); toggle.dataset.testid = 'source-toggle'; toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-checked', String(Boolean(source.enabled))); toggle.setAttribute('aria-label', (source.enabled ? '停用' : '启用') + '书源 ' + source.name);
    actions.append(check, toggle); row.append(select, info, status, actions); return row;
  }
  function renderSources() {
    const list = $('source-list');
    if (!state.sourceLoaded && !state.sourceError) { loading(list, '正在连接你的书源…'); return; }
    if (state.sourceError) { renderError(list, state.sourceError, () => loadSources()); return; }
    if (!state.sources.length) { empty(list, { title: state.stats?.total ? '没有找到匹配的书源' : '还没有连接书源', description: state.stats?.total ? '调整书源名、合集名或状态筛选，再试一次。' : '导入一个合集，或添加自己的书源。启用后即可搜索。', iconName: 'grid', actionText: state.stats?.total ? '清除筛选' : '导入书源', action: state.stats?.total ? () => { $('sources-filter').value = ''; $('sources-status').value = ''; loadSources(); } : openImport }); updateSelection(); return; }
    const perPage = 50; const pages = Math.ceil(state.sources.length / perPage); state.sourcePage = Math.max(0, Math.min(state.sourcePage, pages - 1));
    const openEvidence = new Set([...list.querySelectorAll('.evidence-details[open]')].map((node) => node.dataset.evidenceKey));
    preserveFocus(list, () => {
      const fragment = document.createDocumentFragment(); state.sources.slice(state.sourcePage * perPage, (state.sourcePage + 1) * perPage).forEach((source) => { const node = sourceNode(source); node.querySelectorAll('.evidence-details').forEach((details) => { if (openEvidence.has(details.dataset.evidenceKey)) details.open = true; }); fragment.append(node); });
      if (pages > 1) { const pagination = el('div', 'source-pagination'); pagination.append(el('span', '', '共 ' + state.sources.length + ' 个书源 · 第 ' + (state.sourcePage + 1) + '/' + pages + ' 页'));
        const prev = button('上一页', () => { state.sourcePage--; renderSources(); }, 'button small secondary', 'sources-page-prev'); prev.disabled = state.sourcePage === 0;
        const next = button('下一页', () => { state.sourcePage++; renderSources(); }, 'button small secondary', 'sources-page-next'); next.disabled = state.sourcePage >= pages - 1; pagination.append(prev, next); fragment.append(pagination); }
      list.replaceChildren(fragment);
    }); updateSelection();
  }
  async function loadSources({ quiet = false } = {}) {
    const version = ++state.sourceRequest; state.sourceController?.abort(); state.sourceController = new AbortController();
    const params = new URLSearchParams({ query: $('sources-filter').value.trim(), status: $('sources-status').value });
    if (!quiet && !state.sourceLoaded) loading($('source-list'), '正在连接你的书源…');
    try {
      const payload = await api('/api/sources?' + params, { signal: state.sourceController.signal }); if (version !== state.sourceRequest) return;
      if (!Array.isArray(payload.sources)) throw new Error('书源列表格式无效');
      state.sources = payload.sources; state.stats = payload.stats || {}; state.collections = Array.isArray(payload.collections) ? payload.collections : []; state.sourceLoaded = true; state.sourceError = '';
      renderStats(); renderSources(); renderCollections();
    } catch (error) { if (isAbort(error) || version !== state.sourceRequest) return; state.sourceError = errorMessage(error); renderSources(); if (!state.stats) text('search-source-hint', '书源读取失败，可前往书源管理重试'); }
  }
  async function toggleSource(source, node) {
    node.disabled = true;
    try { const result = await api('/api/sources/' + encodeURIComponent(source.id), { method: 'POST', body: { enabled: !source.enabled } }); const updated = result.source || result; state.sources = state.sources.map((item) => item.id === source.id ? { ...item, ...updated } : item); toast((updated.enabled ? '已启用' : '已停用') + '“' + source.name + '”'); renderSources(); await loadSources({ quiet: true }); }
    catch (error) { toast(errorMessage(error), 'error'); node.disabled = false; }
  }
  async function startCheck(ids) {
    const sourceIds = ids || [...state.selected];
    const keyword = $('check-keyword').value.trim();
    const body = sourceIds.length ? { sourceIds } : { all: true }; if (keyword) body.keyword = keyword;
    try { const job = await api('/api/check', { method: 'POST', body }); registerJob(job, 'check'); toast('验证任务已开始，结果将实时更新'); await loadSources({ quiet: true }); }
    catch (error) { toast(errorMessage(error), 'error'); }
  }
  function renderCollections() {
    const select = $('collection-select'); const previous = select.value; select.replaceChildren();
    if (!state.collections.length) { const option = el('option', '', state.sourceError ? '无法读取内置合集，请重新连接' : '暂时没有可用合集'); option.value = ''; select.append(option); select.disabled = true; }
    else {
      select.disabled = false;
      state.collections.forEach((collection) => {
        const hasCount = Number.isInteger(collection.count) && collection.count >= 0;
        const label = hasCount ? collection.name + ' · 可导入 ' + count(collection.count) + ' 条' : collection.name;
        const option = el('option', '', label);
        option.value = collection.id || collection.url || '';
        select.append(option);
      });
      if (state.collections.some((item) => (item.id || item.url) === previous)) select.value = previous;
    }
    collectionDescription();
  }
  function selectedCollection() {
    return state.collections.find((item) => (item.id || item.url) === $('collection-select').value);
  }
  function canImportCollection(collection) {
    return Boolean(collection?.id || collection?.url) && collection.importable !== false && collection.count !== 0;
  }
  function updateImportSubmit() {
    const unavailable = state.importTab === 'collection' && !canImportCollection(selectedCollection());
    $('import-submit').disabled = state.importPending || unavailable;
    text('import-submit-label', unavailable ? '暂不可导入' : state.importTab === 'website' ? '生成并添加书源' : '开始导入');
  }
  function collectionDescription() {
    const collection = selectedCollection();
    const available = canImportCollection(collection);
    updateImportSubmit();
    show(document.querySelector('#import-collection-panel .inline-note'), available);
    if (!collection) { text('collection-description', '也可以使用网址导入或粘贴 JSON 添加书源。'); return; }
    const fallback = available ? '导入「' + collection.name + '」中的书源。' : '该合集暂时没有可导入的书源。';
    text('collection-description', collection.description || fallback);
    const homepage = safeUrl(collection.homepage);
    const url = homepage || safeUrl(collection.url);
    if (url) {
      const sourceLink = newPageLink(homepage ? '查看发布页' : '查看书源文件', url, 'inline-link');
      sourceLink.append(icon('external'));
      $('collection-description').append(' ', sourceLink);
    }
  }
  function setImportTab(tab, focus = false) {
    state.importTab = tab;
    document.querySelectorAll('[data-import-tab]').forEach((node) => { const selected = node.dataset.importTab === tab; node.setAttribute('aria-selected', String(selected)); node.tabIndex = selected ? 0 : -1; if (selected && focus) node.focus(); });
    ['collection', 'website', 'url', 'json'].forEach((name) => show($('import-' + name + '-panel'), name === tab));
    for (const name of ['url', 'json', 'website']) {
      const input = $('import-' + name);
      input.required = tab === name;
      input.disabled = tab !== name;
    }
    updateImportSubmit();
    show($('import-status'), false);
  }
  function openImport() { renderCollections(); setImportTab(state.importTab); $('import-dialog').showModal(); }
  function formStatus(id, message, error = false) { const node = $(id); node.textContent = message; node.classList.toggle('error', error); show(node); }
  async function submitImport(event) {
    event.preventDefault();
    if (state.importPending) return;
    const tab = state.importTab;
    let body;
    try {
      if (tab === 'collection') {
        const collection = selectedCollection();
        if (!canImportCollection(collection)) return;
        body = collection.id ? { collectionId: collection.id } : { url: collection.url };
      }
      else if (tab === 'website') { const input = $('import-website').value.trim(); const url = safeUrl(input); if (!url || !input.startsWith('https://')) throw new Error('请输入以 https:// 开头的小说网站地址'); body = { url }; }
      else if (tab === 'url') { const url = safeUrl($('import-url').value.trim()); if (!url || !new RegExp('^https?://', 'i').test($('import-url').value.trim())) throw new Error('请输入以 http:// 或 https:// 开头的 JSON 地址'); body = { url }; }
      else { let json; try { json = JSON.parse($('import-json').value.trim().replace(/^﻿/, '')); } catch { throw new Error('JSON 格式无效，请检查引号、逗号和括号'); } if (!json || typeof json !== 'object') throw new Error('请粘贴书源对象或书源数组'); body = { json }; }
      state.importPending = true; updateImportSubmit(); formStatus('import-status', '正在创建导入任务…');
      const job = await api(tab === 'website' ? '/api/discover' : '/api/import', { method: 'POST', body }); registerJob(job, 'import'); $('import-dialog').close(); toast(tab === 'website' ? '网站识别任务已开始，可在任务记录查看兼容结果' : '导入任务已开始，完成后将自动更新书源'); if (state.route !== 'sources') location.hash = '#sources';
    } catch (error) { formStatus('import-status', errorMessage(error), true); }
    finally { state.importPending = false; updateImportSubmit(); }
  }

  function renderLibrary() {
    const home = $('home-library'); const list = $('library-list');
    text('library-count', state.libraryLoaded ? '(' + state.library.length + ')' : '');
    if (state.libraryError) { renderError(home, state.libraryError, () => loadLibrary(true)); renderError(list, state.libraryError, () => loadLibrary(true)); return; }
    if (!state.libraryLoaded) { loading(home, '正在整理你的书架…'); loading(list, '正在整理你的书架…'); return; }
    if (!state.library.length) {
      empty(home, { title: '你的下一段故事，从这里开始', description: '搜索一本想读的书，打开后就会出现在这里。', iconName: 'book', actionText: '发现第一本好书', home: true, action: () => { $('search-input').focus(); $('search-input').scrollIntoView({ behavior: 'smooth', block: 'center' }); } });
      empty(list, { title: '书架空着，故事正等着', description: '打开一本书，阅读进度会自动保存，下一次可以从这里继续。', iconName: 'book', actionText: '去发现好书', href: '#home' }); return;
    }
    const grid = el('div', 'book-grid home-books'); state.library.slice(0, 2).forEach((book) => grid.append(bookCard(book, true))); home.replaceChildren(grid); list.replaceChildren(...state.library.map((book) => bookCard(book, true)));
  }
  async function loadLibrary(force = false) {
    if (state.libraryPromise) return state.libraryPromise;
    if (!force && state.libraryLoaded) { renderLibrary(); return; }
    state.libraryPromise = (async () => {
      try { const result = await api('/api/library'); if (!Array.isArray(result.books)) throw new Error('书架列表格式无效'); state.library = result.books; state.library.forEach(rememberBook); state.libraryLoaded = true; state.libraryError = ''; }
      catch (error) { state.libraryError = errorMessage(error); }
      finally { state.libraryPromise = null; renderLibrary(); }
    })(); return state.libraryPromise;
  }

  function registerJob(input, kind) {
    if (!input?.id) throw new Error('服务没有返回有效的任务编号');
    const job = { status: 'running', total: 0, done: 0, results: [], errors: [], ...input, kind: input.kind || kind };
    state.jobs.set(job.id, job); state.watched.add(job.id);
    if (['check', 'import'].includes(job.kind)) { state.sourceJobIds = [job.id, ...state.sourceJobIds.filter((id) => id !== job.id)].slice(0, 8); renderSourceOperations(); }
    if (TERMINAL.has(job.status)) handleCompletedJob(job);
    renderJobCount(); if (state.route === 'downloads') renderJobs(); schedulePoll(true); return job;
  }
  function renderJobCount() { const running = [...state.jobs.values()].filter((job) => job.status === 'running').length; text('nav-job-count', running); show($('nav-job-count'), running > 0); }
  function renderSourceOperations() {
    const container = $('source-operation'); const jobs = state.sourceJobIds.map((id) => state.jobs.get(id)).filter(Boolean).slice(0, 3);
    if (!jobs.length) { show(container, false); return; }
    show(container); preserveFocus(container, () => { container.replaceChildren(); jobs.forEach((job) => {
      const wrapper = el('div', 'operation-item'); const row = el('div', 'operation-row');
      row.append(el('span', '', (KIND[job.kind] || '任务') + ' · ' + (job.message || (STATUS[job.status] || '') + ' ' + (job.done || 0) + '/' + (job.total || 0))));
      if (job.status === 'running') row.append(button('取消', () => cancelJob(job.id), 'text-button', 'cancel-operation-' + job.id)); else row.append(badge(job.status, true)); wrapper.append(row);
      if (job.status === 'running') wrapper.append(progressNode(job));
      if (job.errors?.length) wrapper.append(errorDetails(job.errors)); container.append(wrapper);
    }); });
  }
  function jobTitle(job) { return job.bookTitle || (job.kind === 'search' && job.query ? '搜索“' + job.query + '”' : job.kind === 'import' && job.collection ? job.collection : KIND[job.kind] || '后台任务'); }
  function renderJobs() {
    const container = $('jobs-list');
    if (state.jobsError) { renderError(container, state.jobsError, () => loadJobs()); return; }
    if (!state.jobsLoaded && !state.jobs.size) { loading(container, '正在读取任务记录…'); return; }
    const filter = $('jobs-filter').value;
    const jobs = [...state.jobs.values()].filter((job) => filter === 'all' || job.kind === filter).sort((a, b) => { const aRunning = a.status === 'running' ? 1 : 0; const bRunning = b.status === 'running' ? 1 : 0; return bRunning - aRunning || new Date(b.createdAt || 0) - new Date(a.createdAt || 0); });
    text('jobs-count', '(' + jobs.length + ')');
    if (!jobs.length) { empty(container, { title: '还没有' + (filter === 'all' ? '任务记录' : KIND[filter] + '任务'), description: filter === 'all' || filter === 'download' ? '打开一本书，选择章节或全本下载。完成后，TXT 文件会在这里等你。' : '导入和验证书源，或搜索好书后，任务进度会显示在这里。', iconName: 'download', actionText: '发现好书', href: '#home' }); return; }
    const openDetails = new Set([...container.querySelectorAll('details[open]')].map((node) => node.closest('[data-job-id]')?.dataset.jobId));
    preserveFocus(container, () => { container.replaceChildren(...jobs.map((job) => {
      const card = el('article', 'job-card'); card.dataset.testid = 'job-card'; card.dataset.jobId = job.id;
      const top = el('div', 'job-card-top'); const titleWrap = el('div', 'job-card-title'); const kindIcon = el('div', 'job-kind-icon'); kindIcon.append(icon(job.kind === 'download' ? 'download' : job.kind === 'search' ? 'search' : job.kind === 'import' ? 'plus' : 'shield'));
      const copy = el('div'); copy.append(el('h3', '', jobTitle(job)), el('div', 'job-card-meta', (KIND[job.kind] || '任务') + (dateText(job.createdAt) ? ' · ' + dateText(job.createdAt) : ''))); titleWrap.append(kindIcon, copy);
      const actions = el('div', 'job-card-actions'); actions.append(badge(job.status, true));
      if (job.status === 'running') { const cancel = button('取消', () => cancelJob(job.id), 'button small secondary', 'cancel-job-' + job.id); cancel.dataset.testid = 'job-cancel'; actions.append(cancel); }
      if (job.status === 'completed' && job.downloadUrl) { const url = safeUrl(job.downloadUrl, true); if (url) { const save = link('下载 TXT', url, 'button small primary'); save.prepend(icon('download')); save.download = job.fileName || (job.bookTitle || '墨阅小说') + '.txt'; save.dataset.testid = 'download-file'; actions.append(save); } }
      top.append(titleWrap, actions); card.append(top);
      if (job.message) card.append(el('p', 'job-card-message', job.message));
      if (job.resultsTruncated) card.append(el('p', 'job-card-message', '任务明细较多，部分结果或错误记录已省略。'));
      const progress = el('div', 'progress-line'); progress.append(el('span', '', '已处理 ' + count(job.done || 0) + ' / ' + count(job.total || 0)), el('span', '', '成功 ' + count(job.success || 0) + ' · 失败 ' + count(job.failed ?? job.errors?.length ?? 0))); card.append(progress, progressNode(job));
      if (job.errors?.length) { const details = errorDetails(job.errors); const detail = details.querySelector('details'); if (openDetails.has(String(job.id))) detail.open = true; card.append(details); }
      if (job.kind === 'download' && job.status === 'failed') card.append(el('p', 'job-card-message', '本次没有生成可下载文件。请查看失败章节，重试时可缩小章节范围。'));
      return card;
    })); });
  }
  async function loadJobs() {
    if (state.jobsPromise) return state.jobsPromise;
    state.jobsPromise = (async () => {
      try {
        const payload = await api('/api/jobs'); if (!Array.isArray(payload.jobs)) throw new Error('任务列表格式无效');
        payload.jobs.forEach((job) => { const previous = state.jobs.get(job.id); state.jobs.set(job.id, job); if (job.status === 'running') state.watched.add(job.id); else if (previous?.status === 'running') handleCompletedJob(job); else state.handled.add(job.id); });
        state.jobsLoaded = true; state.jobsError = ''; renderJobCount(); renderJobs(); schedulePoll();
      } catch (error) { state.jobsError = errorMessage(error); renderJobs(); }
      finally { state.jobsPromise = null; }
    })(); return state.jobsPromise;
  }
  async function cancelJob(id) {
    const nodes = [...document.querySelectorAll('[data-focus-key]')].filter((node) => node.dataset.focusKey === 'cancel-job-' + id || node.dataset.focusKey === 'cancel-operation-' + id); nodes.forEach((node) => { node.disabled = true; });
    try { const result = await api('/api/jobs/' + encodeURIComponent(id) + '/cancel', { method: 'POST' }); const job = { ...state.jobs.get(id), ...result }; state.jobs.set(id, job); if (TERMINAL.has(job.status)) handleCompletedJob(job); renderJobCount(); renderSourceOperations(); if (state.route === 'downloads') renderJobs(); if (id === state.searchId) renderSearchJob(job); toast('已请求取消任务'); }
    catch (error) { toast(errorMessage(error), 'error'); nodes.forEach((node) => { node.disabled = false; }); }
  }
  function handleCompletedJob(job) {
    if (!TERMINAL.has(job.status)) return;
    state.watched.delete(job.id);
    if (state.handled.has(job.id)) return; state.handled.add(job.id);
    if (['import', 'check'].includes(job.kind)) loadSources({ quiet: true });
    if (job.kind === 'download') toast(job.status === 'completed' && job.downloadUrl ? '《' + (job.bookTitle || '书籍') + '》TXT 已生成，可在下载任务中保存' : job.status === 'cancelled' ? '下载任务已取消' : job.message || '下载失败，请查看任务明细', job.status === 'failed' ? 'error' : 'success');
    if (job.kind === 'import') toast(job.status === 'completed' ? job.message || '书源导入完成' : job.status === 'cancelled' ? '导入任务已取消' : job.message || '导入失败，请查看任务明细', job.status === 'failed' ? 'error' : 'success');
    if (job.kind === 'check' && job.status !== 'cancelled') toast(job.status === 'failed' ? job.message || '验证任务失败' : '验证完成：通过 ' + count(job.success || 0) + '，其他 ' + count(job.failed || 0), job.status === 'failed' ? 'error' : 'success');
  }
  function pollIds() {
    const ids = new Set([...state.watched].filter((id) => !TERMINAL.has(state.jobs.get(id)?.status)));
    if (state.searchId && !TERMINAL.has(state.jobs.get(state.searchId)?.status)) ids.add(state.searchId);
    if (state.route === 'downloads') state.jobs.forEach((job) => { if (job.status === 'running') ids.add(job.id); });
    return [...ids];
  }
  function schedulePoll(immediate = false) {
    if (document.hidden || state.polling || !pollIds().length) return;
    if (state.pollTimer !== null) { if (!immediate) return; clearTimeout(state.pollTimer); }
    state.pollTimer = setTimeout(poll, immediate ? 0 : 900);
  }
  async function poll() {
    state.pollTimer = null; if (document.hidden || state.polling) return;
    const ids = pollIds(); if (!ids.length) return;
    state.polling = true; const version = state.pollVersion; state.pollController = new AbortController();
    try {
      await Promise.all(ids.map(async (id) => {
        try {
          const job = await api('/api/jobs/' + encodeURIComponent(id), { signal: state.pollController.signal, timeout: 15000 });
          if (version !== state.pollVersion) return;
          state.jobs.set(id, job); state.pollErrors.delete(id);
          if (id === state.searchId) renderSearchJob(job);
          if (job.kind === 'check' && Array.isArray(job.results)) {
            let changed = false; const updates = new Map(job.results.map((result) => [result.sourceId, result]));
            state.sources = state.sources.map((source) => { const result = updates.get(source.id); if (result && (source.status !== result.status || source.statusDetail !== result.statusDetail || JSON.stringify(source.evidence) !== JSON.stringify(result.evidence))) { changed = true; return { ...source, status: result.status, statusDetail: result.statusDetail, evidence: result.evidence }; } return source; });
            if (changed && state.route === 'sources') renderSources();
          }
          handleCompletedJob(job);
        } catch (error) {
          if (isAbort(error)) return;
          if (!state.pollErrors.has(id)) { state.pollErrors.add(id); toast('任务状态暂未更新：' + errorMessage(error) + '；正在重试', 'error'); }
          if (id === state.searchId) formStatus('search-status', '暂时无法读取搜索进度，正在重试。' + errorMessage(error), true);
        }
      }));
      if (version === state.pollVersion) { renderJobCount(); if (state.route === 'sources') renderSourceOperations(); if (state.route === 'downloads') renderJobs(); }
    } finally { state.polling = false; state.pollController = null; schedulePoll(); }
  }

  async function startSearch(event) {
    event.preventDefault(); const query = $('search-input').value.trim(); if (!query) { $('search-input').focus(); return; }
    const submit = $('search-button'); if (submit.disabled) return; submit.disabled = true;
    show($('search-section')); show($('search-status')); show($('search-cancel'), false);
    state.searchQuery = query; state.searchRendered.clear(); state.searchCount = 0; state.searchSignature = ''; state.searchId = null; text('search-result-count', ''); $('search-errors').replaceChildren(); loading($('search-results'), '正在为你寻找“' + query + '”…');
    $('search-status').classList.remove('error'); text('search-status', '正在创建搜索任务…');
    try {
      const result = await api('/api/search', { method: 'POST', body: { query, scope: $('search-scope').value } }); const job = registerJob(result, 'search'); state.searchId = job.id;
      try { sessionStorage.setItem('moyue.search', JSON.stringify({ id: job.id, query, scope: $('search-scope').value })); } catch { /* Session recovery is optional. */ }
      renderSearchJob(job); schedulePoll(true);
    } catch (error) { formStatus('search-status', errorMessage(error), true); renderError($('search-results'), errorMessage(error), () => $('search-form').requestSubmit()); }
    finally { submit.disabled = false; }
  }
  function renderSearchJob(job) {
    if (job.id !== state.searchId) return; show($('search-section')); show($('search-status')); show($('search-cancel'), job.status === 'running');
    $('search-cancel').disabled = false;
    const books = (Array.isArray(job.results) ? job.results : []).filter((book) => book?.id && book?.title);
    const signature = [job.status, job.done, job.total, books.length, job.errors?.length, job.message, job.resultsTruncated].join('|'); if (signature === state.searchSignature) return; state.searchSignature = signature;
    const status = $('search-status'); status.classList.toggle('error', job.status === 'failed');
    const row = el('div', 'progress-line'); row.append(el('span', '', job.message || (job.status === 'cancelled' ? '搜索已停止，已找到的结果仍然保留' : job.status === 'failed' ? '搜索失败' : job.status === 'completed' ? '搜索完成' : '正在搜索各个书源…')), el('span', '', (job.done || 0) + '/' + (job.total || 0) + ' 个书源')); status.replaceChildren(row, progressNode(job));
    if (job.resultsTruncated) status.append(el('p', 'job-card-message', '本次结果已截取显示；可使用更具体的书名或作者重新搜索。'));
    const results = $('search-results');
    if (books.length) {
      if (job.resultsTruncated) { state.searchRendered.clear(); results.replaceChildren(); }
      if (!state.searchRendered.size) results.replaceChildren();
      books.forEach((book) => { rememberBook(book); if (state.searchRendered.has(book.id)) return; state.searchRendered.add(book.id); results.append(bookCard(book)); });
    } else if (job.status === 'running') loading(results, '正在逐一搜索书源，结果会陆续出现在这里…');
    else empty(results, { title: job.status === 'cancelled' ? '已停止这次搜索' : job.status === 'failed' ? '这次搜索暂未完成' : '暂时没有找到这本书', description: job.status === 'failed' ? job.message || '可以查看下方失败明细，或换一个关键词再试。' : '试试更简短的书名、作者，或在书源管理中启用更多书源。', iconName: 'search', actionText: '管理书源', href: '#sources', error: job.status === 'failed' });
    state.searchCount = books.length; text('search-result-count', '(' + books.length + ')'); $('search-errors').replaceChildren(errorDetails(job.errors, '书源搜索失败明细'));
  }
  async function restoreSearch() {
    let saved; try { saved = JSON.parse(sessionStorage.getItem('moyue.search') || 'null'); } catch { return; }
    if (!saved?.id || typeof saved.query !== 'string') return;
    state.searchId = saved.id; state.searchQuery = saved.query; $('search-input').value = saved.query; if (['verified', 'all'].includes(saved.scope)) { $('search-scope').value = saved.scope; renderStats(); }
    try { const job = await api('/api/jobs/' + encodeURIComponent(saved.id)); state.jobs.set(job.id, job); if (job.status === 'running') state.watched.add(job.id); else state.handled.add(job.id); renderSearchJob(job); schedulePoll(); }
    catch { state.searchId = null; }
  }

  async function getToc(id, signal, force = false) {
    if (!force && state.toc.has(id)) return state.toc.get(id);
    const payload = await api('/api/books/' + encodeURIComponent(id) + '/toc' + (force ? '?refresh=true' : ''), { signal });
    if (!payload.book || !Array.isArray(payload.chapters)) throw new Error('书籍目录格式无效');
    const chapters = payload.chapters.filter((chapter) => Number.isInteger(chapter.index) && chapter.index >= 0).sort((a, b) => a.index - b.index);
    const result = { ...payload, chapters }; state.toc.set(id, result); rememberBook(payload.book); return result;
  }
  function chapterList(chapters, bookId, filter = '', compact = false) {
    const query = filter.trim().toLowerCase(); const matching = chapters.filter((chapter) => !query || String(chapter.title || '').toLowerCase().includes(query) || String(chapter.index + 1) === query);
    const fragment = document.createDocumentFragment();
    if (!matching.length) { const holder = el('div', 'toc-empty'); empty(holder, { title: query ? '没有匹配的章节' : '还没有取得章节', description: query ? '试试章节名称中的其他文字。' : '请刷新目录后再试。', iconName: 'list' }); fragment.append(holder); return fragment; }
    matching.forEach((chapter) => {
      const node = chapter.locked ? el('div', 'chapter-link locked') : link('', readRoute(bookId, chapter.index), 'chapter-link');
      node.dataset.testid = compact ? 'reader-chapter-link' : 'chapter-link'; node.dataset.chapterIndex = chapter.index;
      if (state.route === 'read' && state.currentBookId === bookId && state.currentIndex === chapter.index) { node.classList.add('current'); node.setAttribute('aria-current', 'page'); }
      node.append(el('span', 'chapter-num', String(chapter.index + 1).padStart(2, '0')), el('span', 'chapter-title', chapter.title || '第 ' + (chapter.index + 1) + ' 章')); node.title = chapter.title || '';
      if (chapter.locked) { node.setAttribute('aria-disabled', 'true'); node.append(el('span', 'chapter-lock', '锁定')); }
      fragment.append(node);
    }); return fragment;
  }
  function renderBookDetail(data) {
    const { book, chapters } = data; const container = $('book-detail'); const hero = el('div', 'book-detail-hero'); hero.append(coverNode(book));
    const info = el('div', 'book-detail-info'); const title = el('h1', '', book.title || '未命名书籍'); title.id = 'book-title'; title.dataset.testid = 'book-title'; info.append(title, el('p', 'book-author', (book.author || '作者未提供') + ' · ' + chapters.length + ' 章'));
    const source = el('div', 'book-source'); source.append(icon('grid'), el('span', '', book.sourceName || '未知书源')); const origin = safeUrl(book.url); if (origin) { const original = link('前往原站', origin, 'inline-link'); original.target = '_blank'; original.rel = 'noopener noreferrer'; original.append(icon('external')); source.append(original); } info.append(source, el('p', '', book.intro || '书源暂未提供简介。'));
    const actions = el('div', 'book-detail-actions'); const index = rememberedIndex(book); const chapter = chapters.find((item) => item.index === index) || chapters[0];
    if (chapter && !chapter.locked) { const read = link(index > 0 ? '继续阅读 · 第 ' + (chapter.index + 1) + ' 章' : '开始阅读', readRoute(book.id, chapter.index), 'button primary'); read.prepend(icon('book')); read.dataset.testid = 'start-reading'; actions.append(read); }
    const download = button('下载 TXT', () => openDownload(book, index), 'button secondary', 'book-download'); download.prepend(icon('download')); download.disabled = !chapters.length; actions.append(download); info.append(actions); hero.append(info);
    const panel = el('section', 'toc-panel'); const header = el('div', 'toc-panel-header'); header.append(el('h2', '', '章节目录'));
    const controls = el('div', 'toc-controls'); const label = el('label', 'sr-only', '筛选章节目录'); label.htmlFor = 'book-chapter-filter'; const filter = el('input'); filter.type = 'search'; filter.id = 'book-chapter-filter'; filter.placeholder = '输入章节名称或序号'; filter.dataset.testid = 'chapter-filter';
    const refresh = button('', () => openBook(book.id, true), 'icon-button', 'refresh-toc'); refresh.append(icon('refresh')); refresh.setAttribute('aria-label', '重新获取目录'); controls.append(label, filter, refresh); header.append(controls);
    const grid = el('div', 'toc-grid'); grid.dataset.testid = 'chapter-list'; grid.append(chapterList(chapters, book.id)); filter.addEventListener('input', () => grid.replaceChildren(chapterList(chapters, book.id, filter.value)));
    panel.append(header, grid, el('p', 'toc-note', data.complete === false ? '当前目录尚不完整，刷新后可继续获取。' : '共 ' + chapters.length + ' 章 · 正文按需加载，阅读进度自动保存。'));
    container.replaceChildren(hero, panel);
  }
  async function openBook(id, force = false) {
    const version = state.routeVersion; const container = $('book-detail'); state.currentBookId = id; loading(container, '正在翻开书籍，获取目录…');
    try { const data = await getToc(id, state.routeController?.signal, force); if (state.route !== 'book' || version !== state.routeVersion) return; document.title = (data.book.title || '书籍详情') + ' · 墨阅'; renderBookDetail(data); loadLibrary(true); }
    catch (error) { if (!isAbort(error) && state.route === 'book' && version === state.routeVersion) renderError(container, errorMessage(error), () => openBook(id, force)); }
  }
  function updateReaderNav(data, index) {
    const position = data.chapters.findIndex((chapter) => chapter.index === index); const previous = data.chapters[position - 1]; const next = data.chapters[position + 1];
    $('prev-chapter').disabled = !previous || Boolean(previous.locked); $('next-chapter').disabled = !next || Boolean(next.locked);
    $('prev-chapter').onclick = () => { if (previous && !previous.locked) location.assign(readRoute(data.book.id, previous.index)); };
    $('next-chapter').onclick = () => { if (next && !next.locked) location.assign(readRoute(data.book.id, next.index)); };
    $('prev-chapter').title = previous?.locked ? '上一章节已锁定' : previous?.title || '已经是第一章'; $('next-chapter').title = next?.locked ? '下一章节已锁定' : next?.title || '已经是最后一章';
  }
  function renderReaderToc() {
    const data = state.toc.get(state.currentBookId); if (!data) return;
    $('reader-toc-list').replaceChildren(chapterList(data.chapters, data.book.id, $('reader-chapter-filter').value, true));
  }
  function toggleReaderToc(open) { const visible = open ?? $('reader-toc').classList.contains('hidden'); show($('reader-toc'), visible); $('reader-toc-toggle').setAttribute('aria-expanded', String(visible)); if (visible) { renderReaderToc(); $('reader-chapter-filter').focus(); } else $('reader-toc-toggle').focus(); }
  async function saveProgress(id, index, routeVersion) {
    state.progress[id] = { index, time: Date.now() }; const entries = Object.entries(state.progress).sort((a, b) => Number(b[1]?.time || 0) - Number(a[1]?.time || 0)).slice(0, 200); state.progress = Object.fromEntries(entries); storage.set('progress', state.progress);
    const cached = state.books.get(id); if (cached) { cached.progress = index; cached.updatedAt = new Date().toISOString(); }
    state.library = state.library.map((book) => book.id === id ? { ...book, progress: index, updatedAt: new Date().toISOString() } : book);
    text('progress-status', '正在保存阅读进度…'); $('progress-status').classList.remove('error');
    try { await api('/api/books/' + encodeURIComponent(id) + '/progress', { method: 'POST', body: { index } }); if (state.route === 'read' && state.routeVersion === routeVersion) text('progress-status', '阅读进度已保存 · 第 ' + (index + 1) + ' 章'); }
    catch (error) { if (state.route !== 'read' || state.routeVersion !== routeVersion) return; const status = $('progress-status'); status.classList.add('error'); status.replaceChildren(el('span', '', '已在本机记住进度，服务端保存失败：' + errorMessage(error) + ' '), button('重试保存', () => saveProgress(id, index, routeVersion), 'text-button', 'retry-progress')); }
  }
  async function openReader(id, index) {
    const version = state.routeVersion; state.currentBookId = id; state.currentIndex = index;
    text('reader-title', '正在打开这一页…'); text('reader-book-name', state.books.get(id)?.title || '返回书籍详情'); $('reader-back').href = bookRoute(id); text('reader-source', ''); text('reader-progress', ''); text('progress-status', ''); $('chapter-content').replaceChildren(); $('prev-chapter').disabled = true; $('next-chapter').disabled = true; loading($('reader-state'), '正在获取目录与章节正文…');
    try {
      const data = await getToc(id, state.routeController.signal); if (version !== state.routeVersion) return;
      const chapter = data.chapters.find((item) => item.index === index); if (!chapter) throw new Error('章节不存在，当前目录共 ' + data.chapters.length + ' 章，请从目录重新选择');
      text('reader-book-name', data.book.title || '返回书籍详情'); text('reader-source', data.book.sourceName || '未知书源'); text('reader-progress', '第 ' + (data.chapters.indexOf(chapter) + 1) + ' / ' + data.chapters.length + ' 章'); text('reader-title', chapter.title || '第 ' + (index + 1) + ' 章'); updateReaderNav(data, index); renderReaderToc();
      if (chapter.locked) throw new Error('本章已锁定，请前往原站阅读');
      const payload = await api('/api/books/' + encodeURIComponent(id) + '/chapters/' + index, { signal: state.routeController.signal }); if (version !== state.routeVersion) return;
      if (typeof payload.content !== 'string' || !payload.content.trim()) throw new Error('书源返回了空白正文，请重试或前往原站查看');
      text('reader-title', payload.title || chapter.title || '第 ' + (index + 1) + ' 章'); document.title = (payload.title || chapter.title) + ' · ' + data.book.title + ' · 墨阅';
      const fragment = document.createDocumentFragment(); payload.content.replace(/\r\n?/g, '\n').split(/\n/).filter((line) => line.trim()).forEach((line) => fragment.append(el('p', '', line.trim()))); $('chapter-content').replaceChildren(fragment); $('reader-state').replaceChildren();
      saveProgress(id, index, version);
    } catch (error) { if (isAbort(error) || version !== state.routeVersion) return; $('chapter-content').replaceChildren(); renderError($('reader-state'), errorMessage(error), () => openReader(id, index)); text('progress-status', '本章未加载，阅读进度尚未更新'); }
  }

  function openDownload(book, index = 0) {
    const data = state.toc.get(book.id); if (!data?.chapters.length) { toast('请先打开书籍并取得目录', 'error'); return; }
    state.downloadBook = { book, index: Math.max(0, Math.min(index, data.chapters.length - 1)), total: data.chapters.length };
    text('download-book-title', '《' + (book.title || '未命名书籍') + '》'); text('download-current-caption', '第 ' + (state.downloadBook.index + 1) + ' 章 · ' + (data.chapters[state.downloadBook.index]?.title || ''));
    text('download-total-caption', '共 ' + data.chapters.length + ' 章'); $('range-start').value = '1'; $('range-end').value = String(data.chapters.length); $('range-start').max = String(data.chapters.length); $('range-end').max = String(data.chapters.length);
    const mode = state.route === 'read' ? 'current' : 'all'; const radio = [...document.querySelectorAll('input[name="download-mode"]')].find((node) => node.value === mode); radio.checked = true;
    updateDownloadMode(); show($('download-status'), false); $('download-submit').disabled = false; $('download-dialog').showModal();
  }
  function updateDownloadMode() { const range = document.querySelector('input[name="download-mode"]:checked')?.value === 'range'; show($('download-range'), range); $('range-start').required = range; $('range-end').required = range; }
  async function submitDownload(event) {
    event.preventDefault(); const target = state.downloadBook; if (!target) return; const submit = $('download-submit'); if (submit.disabled) return;
    try {
      const mode = document.querySelector('input[name="download-mode"]:checked')?.value; const body = { bookId: target.book.id, start: 0 };
      if (mode === 'current') { body.start = target.index; body.end = target.index; }
      else if (mode === 'range') { const start = Number($('range-start').value); const end = Number($('range-end').value); if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > target.total) throw new Error('请输入 1 至 ' + target.total + ' 之间的章节范围，结束章节不能早于开始章节'); body.start = start - 1; body.end = end - 1; }
      submit.disabled = true; formStatus('download-status', '正在创建 TXT 下载任务…'); const result = await api('/api/downloads', { method: 'POST', body }); registerJob({ bookTitle: target.book.title, ...result }, 'download'); $('download-dialog').close(); toast('已创建下载任务，可在任务列表查看进度或取消'); location.hash = '#downloads';
    } catch (error) { formStatus('download-status', errorMessage(error), true); }
    finally { submit.disabled = false; }
  }

  function parseRoute() {
    let parts; try { parts = location.hash.slice(1).replace(/^[/]/, '').split('/').map(decodeURIComponent); } catch { return { name: 'home' }; }
    const name = parts[0] || 'home';
    if (['home', 'sources', 'library', 'downloads'].includes(name)) return { name };
    if (name === 'book' && parts[1]) return { name, id: parts[1] };
    if (name === 'read' && parts[1] && /^[0-9]+$/.test(parts[2] || '0') && Number.isSafeInteger(Number(parts[2] || 0))) return { name, id: parts[1], index: Number(parts[2] || 0) };
    return { name: 'home' };
  }
  async function renderRoute() {
    const route = parseRoute(); state.routeController?.abort(); state.routeController = new AbortController(); state.routeVersion++; state.route = route.name;
    document.body.classList.toggle('reader-mode', route.name === 'read');
    if (route.name !== 'read') {
      show($('reader-toc'), false); $('reader-toc-toggle').setAttribute('aria-expanded', 'false');
      show($('reader-color-panel'), false); $('reader-color-toggle').setAttribute('aria-expanded', 'false');
    }
    document.querySelectorAll('.view').forEach((node) => show(node, node.id === 'view-' + route.name));
    document.querySelectorAll('[data-route]').forEach((node) => { const active = node.dataset.route === route.name || ['book', 'read'].includes(route.name) && node.dataset.route === 'library'; node.classList.toggle('active', active); if (active) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current'); });
    const names = { home: '发现好书', sources: '书源管理', library: '我的书架', downloads: '下载任务', book: '书籍详情', read: '沉浸阅读' }; text('page-location', names[route.name]); document.title = names[route.name] + ' · 墨阅'; window.scrollTo({ top: 0, behavior: 'instant' });
    if (route.name === 'home') { renderLibrary(); loadLibrary(); if (state.searchId && state.jobs.has(state.searchId)) renderSearchJob(state.jobs.get(state.searchId)); }
    if (route.name === 'sources') { renderStats(); renderSources(); renderSourceOperations(); loadSources({ quiet: state.sourceLoaded }); }
    if (route.name === 'library') { renderLibrary(); loadLibrary(true); }
    if (route.name === 'downloads') { renderJobs(); loadJobs(); }
    if (route.name === 'book') openBook(route.id);
    if (route.name === 'read') openReader(route.id, route.index);
    schedulePoll();
  }

  function setupEvents() {
    $('search-form').addEventListener('submit', startSearch); $('search-scope').addEventListener('change', renderStats);
    $('search-cancel').addEventListener('click', () => { if (state.searchId) { $('search-cancel').disabled = true; cancelJob(state.searchId); } });
    let filterTimer; $('sources-filter').addEventListener('input', () => { clearTimeout(filterTimer); state.sourcePage = 0; filterTimer = setTimeout(() => loadSources(), 260); });
    $('sources-status').addEventListener('change', () => { clearTimeout(filterTimer); state.sourcePage = 0; loadSources(); });
    $('select-all-sources').addEventListener('change', (event) => { const checked = event.target.checked; state.sources.slice(state.sourcePage * 50, (state.sourcePage + 1) * 50).forEach((source) => checked ? state.selected.add(source.id) : state.selected.delete(source.id)); renderSources(); });
    $('jobs-filter').addEventListener('change', renderJobs);
    $('collection-select').addEventListener('change', () => { show($('import-status'), false); collectionDescription(); });
    $('import-form').addEventListener('submit', submitImport); $('download-form').addEventListener('submit', submitDownload);
    document.querySelectorAll('input[name="download-mode"]').forEach((node) => node.addEventListener('change', updateDownloadMode));
    document.querySelectorAll('[data-import-tab]').forEach((node) => { node.addEventListener('click', () => setImportTab(node.dataset.importTab)); node.addEventListener('keydown', (event) => { const tabs = ['collection', 'website', 'url', 'json']; const current = tabs.indexOf(state.importTab); let next = current; if (event.key === 'ArrowRight') next = (current + 1) % tabs.length; else if (event.key === 'ArrowLeft') next = (current + tabs.length - 1) % tabs.length; else if (event.key === 'Home') next = 0; else if (event.key === 'End') next = tabs.length - 1; else return; event.preventDefault(); setImportTab(tabs[next], true); }); });
    $('reader-toc-toggle').addEventListener('click', () => toggleReaderToc()); $('reader-chapter-filter').addEventListener('input', renderReaderToc); $('font-minus').addEventListener('click', () => changeFont(-2)); $('font-plus').addEventListener('click', () => changeFont(2)); $('connection-state').addEventListener('click', checkHealth);
    $('reader-color-toggle').addEventListener('click', () => toggleReaderColorPanel());
    document.querySelectorAll('[data-reader-palette]').forEach((node) => node.addEventListener('click', () => {
      const palette = READER_PALETTES[node.dataset.readerPalette];
      if (palette) saveReaderPalette(palette.background, palette.text);
    }));
    $('reader-background-color').addEventListener('input', () => saveReaderPalette($('reader-background-color').value, $('reader-text-color').value, false));
    $('reader-text-color').addEventListener('input', () => saveReaderPalette($('reader-background-color').value, $('reader-text-color').value, false));
    $('reader-color-reset').addEventListener('click', resetReaderPalette);
    const repositionReaderColorPanel = () => { if (!$('reader-color-panel').classList.contains('hidden')) positionReaderColorPanel(); };
    window.addEventListener('resize', repositionReaderColorPanel);
    window.addEventListener('scroll', repositionReaderColorPanel, true);
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.reader-color-wrap') && !$('reader-color-panel').classList.contains('hidden')) toggleReaderColorPanel(false, false);
    });
    document.addEventListener('click', (event) => {
      const close = event.target.closest('[data-close-dialog]'); if (close) { $(close.dataset.closeDialog).close(); return; }
      const node = event.target.closest('[data-action]'); if (!node) return;
      const action = node.dataset.action;
      if (action === 'theme') { state.theme = state.theme === 'dark' ? 'light' : 'dark'; storage.set('theme', state.theme); applyTheme(); }
      else if (action === 'reader-color-reset') resetReaderPalette();
      else if (action === 'open-import') openImport();
      else if (action === 'refresh-sources') loadSources();
      else if (action === 'check-selected') startCheck([...state.selected]);
      else if (action === 'check-all') startCheck([]);
      else if (action === 'refresh-library') loadLibrary(true);
      else if (action === 'refresh-jobs') loadJobs();
      else if (action === 'close-reader-toc') toggleReaderToc(false);
      else if (action === 'reader-top') window.scrollTo({ top: 0, behavior: 'smooth' });
      else if (action === 'reader-download') { const book = state.books.get(state.currentBookId); if (book) openDownload(book, state.currentIndex); else toast('请等待书籍加载完成', 'error'); }
      else if (action === 'retry-app') { checkHealth(); loadSources(); loadLibrary(true); }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !$('reader-toc').classList.contains('hidden')) toggleReaderToc(false);
      if (event.key === 'Escape' && !$('reader-color-panel').classList.contains('hidden')) toggleReaderColorPanel(false);
      if (state.route !== 'read' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || document.querySelector('dialog[open]') || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(event.target.tagName) || event.target.isContentEditable) return;
      if (event.key === 'ArrowLeft' && !$('prev-chapter').disabled) { event.preventDefault(); $('prev-chapter').click(); }
      if (event.key === 'ArrowRight' && !$('next-chapter').disabled) { event.preventDefault(); $('next-chapter').click(); }
    });
    window.addEventListener('hashchange', renderRoute);
    document.addEventListener('visibilitychange', () => { if (document.hidden) { if (state.pollTimer !== null) clearTimeout(state.pollTimer); state.pollTimer = null; state.pollVersion++; state.pollController?.abort(); } else schedulePoll(true); });
    window.addEventListener('pagehide', () => { if (state.pollTimer !== null) clearTimeout(state.pollTimer); state.pollTimer = null; state.pollVersion++; state.pollController?.abort(); state.routeController?.abort(); });
    window.addEventListener('pageshow', () => schedulePoll());
  }

  applyTheme(); applyFont(); setupEvents(); renderStats(); renderLibrary(); renderRoute(); checkHealth(); loadSources(); loadLibrary(); restoreSearch();
})();
