export const sourcesClient = String.raw`
(() => {
  'use strict';
  const STORE_KEY = 'slow-sources:v1';
  const PREF_KEY = 'slow-source-reader:v1';
  const INPUT_LIMIT = 650000;
  const PIXIV_SOURCE_URL = 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/pixiv.json';
  const LINPX_SOURCE_URL = 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/linpx.json';
  const DISCOVERY_SOURCE_ID = 'jiuxiao-public';
  const DISCOVERY_GENRES = ['玄幻', '修仙', '仙侠'];
  const TARGETS = [1, 100, 200];
  const $ = (id) => document.getElementById(id);
  const state = { sources: [], removedBuiltin: [], builtin: [], importMode: 'website', fileText: '', search: { query: '', page: 1, sourceId: '', books: [] }, activeBook: null, readerIndex: 0, readerChapter: null, checking: false, checkContext: null, tasks: new Map(), font: 19, night: false };
  const pageParams = new URLSearchParams(location.search);
  const isBookPage = location.pathname === '/book' || location.pathname === '/book/';
  const requestedGenre = pageParams.get('genre');
  let initialDiscovery = isBookPage ? '' : DISCOVERY_GENRES.includes(requestedGenre) ? requestedGenre : location.pathname === '/' ? '修仙' : '';
  let toastTimer;
  const accessRecoveries = new Map();
  const template = {
    schemaVersion: 1, name: '我的 JSON 书源', type: 'json', baseUrl: 'https://books.your-domain.com',
    search: { url: '/api/search?q={{query}}&page={{page}}', items: 'data.books', fields: { title: 'title', author: 'author', bookUrl: 'url', description: 'description', coverUrl: 'cover' } },
    book: { url: '{{bookUrl}}', fields: { title: 'data.title', author: 'data.author', description: 'data.description', coverUrl: 'data.cover' }, chapters: { items: 'data.chapters', fields: { title: 'title', url: 'url' } } },
    chapter: { url: '{{chapterUrl}}', fields: { title: 'data.title', content: 'data.content' } }
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function button(label, className, action) {
    const node = el('button', className, label);
    node.type = 'button';
    if (action) node.addEventListener('click', action);
    return node;
  }
  function bookPageHref(source, bookUrl) {
    if (!source || !source._key || !safeLink(bookUrl)) return '';
    const url = new URL('/book', location.origin);
    url.searchParams.set('source', source._key);
    url.searchParams.set('url', bookUrl);
    return url.pathname + url.search;
  }
  function bookLink(source, bookUrl, label, className) {
    const link = el('a', className, label);
    const href = source && source._enabled && isSupported(source) && bookPageHref(source, bookUrl);
    if (href) { link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.setAttribute('aria-label', label + '（新标签页打开）'); }
    else { link.setAttribute('aria-disabled', 'true'); link.tabIndex = -1; }
    return link;
  }
  function toast(text) {
    $('toast').textContent = text;
    $('toast').classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3600);
  }
  function notice(text) {
    $('global-notice').textContent = text;
    $('global-notice').hidden = !text;
  }
  function status(id, text, kind) {
    clearAccessRecovery(id);
    const node = $(id);
    node.textContent = text || '';
    node.className = 'request-status' + (kind ? ' ' + kind : '');
  }
  function emptyState(title, detail) {
    const node = el('div', 'empty-state');
    node.append(el('strong', '', title), el('span', '', detail));
    return node;
  }
  function keyFor(source) {
    if (source.id) return String(source.id);
    const raw = String(source.bookSourceUrl || source.baseUrl || source.url || '') + ':' + String(source.name || source.bookSourceName || '');
    let hash = 2166136261;
    for (const char of raw) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    return 'source-' + (hash >>> 0).toString(36);
  }
  function isSupported(source) { return Boolean(source && source.compatibility && source.compatibility.supported === true); }
  function canSearch(source) { return isSupported(source) && !(source.type === 'html' && (!source.search || source.compatibility.searchSupported === false)); }
  function normalizeSource(source, prior, builtin) {
    const result = Object.assign({}, source);
    result._key = keyFor(source);
    result._builtin = Boolean(builtin || (prior && prior._builtin));
    result._enabled = isSupported(result) && (prior ? prior._enabled !== false : source.enabled !== false);
    result._addedAt = prior && prior._addedAt || Date.now();
    return result;
  }
  function wireSource(source) {
    const result = {};
    Object.keys(source).forEach((key) => { if (!key.startsWith('_')) result[key] = source[key]; });
    return result;
  }
  function sourceName(source) { return String(source.name || source.bookSourceName || '未命名书源'); }
  function getSource(id) { return state.sources.find((source) => source._key === id); }
  function activeSource(selectId) {
    const source = getSource($(selectId).value);
    if (!source || !source._enabled || !isSupported(source)) throw new Error('请先启用一个支持文字阅读的书源。');
    return source;
  }
  function saveSources() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ version: 1, sources: state.sources, removedBuiltin: state.removedBuiltin })); }
    catch (_) { notice('浏览器未能保存书源。当前操作仍有效，刷新前请先导出配置，或检查浏览器存储空间。'); }
  }
  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved.version === 1 && Array.isArray(saved.sources)) {
          state.sources = saved.sources.filter((item) => item && typeof item === 'object').map((item) => normalizeSource(item, item, item._builtin));
          state.removedBuiltin = Array.isArray(saved.removedBuiltin) ? saved.removedBuiltin.filter((item) => typeof item === 'string') : [];
        } else notice('已发现其他版本的书源数据，当前版本没有覆盖它。请导入兼容的 JSON 配置。');
      }
      const prefs = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      state.font = Math.max(15, Math.min(28, Number(prefs.font) || 19));
      state.night = prefs.night === true;
    } catch (_) { notice('浏览器中的书源数据无法读取。你仍可以重新导入书源；建议先保留已有导出备份。'); }
  }
  function newTask(name) {
    const prior = state.tasks.get(name);
    if (prior) prior.abort();
    const controller = new AbortController();
    state.tasks.set(name, controller);
    return controller;
  }
  function isCurrent(name, controller) { return state.tasks.get(name) === controller && !controller.signal.aborted; }
  function abortTask(name) {
    const controller = state.tasks.get(name);
    if (controller) controller.abort();
    state.tasks.delete(name);
  }
  async function api(endpoint, data, parentSignal) {
    if (data && data.source && data.source.transport === 'browser' && ['search', 'book', 'chapter'].includes(endpoint)) {
      if (!window.SlowBrowser) { const error = new Error('浏览器助手脚本未加载，请刷新页面后重试。'); error.code = 'BROWSER_NOT_INSTALLED'; throw error; }
      return window.SlowBrowser.read(endpoint, data, parentSignal);
    }
    const requestBody = data === undefined ? undefined : JSON.stringify(data);
    if (requestBody !== undefined && new Blob([requestBody]).size > INPUT_LIMIT) {
      const sizeError = new Error('请求 JSON（含封装字段）超过 650,000 字节，请缩小或拆分配置后导入。');
      sizeError.code = 'INPUT_TOO_LARGE';
      throw sizeError;
    }
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    if (parentSignal) {
      if (parentSignal.aborted) controller.abort();
      else parentSignal.addEventListener('abort', onAbort, { once: true });
    }
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 45000);
    try {
      const response = await fetch('/api/sources/' + endpoint, {
        method: data === undefined ? 'GET' : 'POST',
        headers: data === undefined ? {} : { 'content-type': 'application/json' },
        body: requestBody, signal: controller.signal
      });
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) throw new Error('服务器没有返回可读取的 JSON，请稍后重试。');
      const result = await response.json();
      if (!response.ok || result.error) {
        const errorData = result.error || {};
        const error = new Error(errorData.message || '请求失败（HTTP ' + response.status + '）');
        error.code = errorData.code || 'HTTP_' + response.status;
        error.details = errorData.details;
        throw error;
      }
      return result;
    } catch (error) {
      if (timedOut) { const timeoutError = new Error('请求超过 45 秒，已停止等待。网站可能暂时无法访问，请稍后重试。'); timeoutError.code = 'TIMEOUT'; throw timeoutError; }
      if (error.name === 'TypeError') throw new Error('网络连接失败，请检查连接后重试。');
      throw error;
    } finally {
      clearTimeout(timeout);
      if (parentSignal) parentSignal.removeEventListener('abort', onAbort);
    }
  }
  function errorText(error) { return (error && error.message || '请求失败，请重试。') + (error && error.code ? '（' + error.code + '）' : ''); }
  function clearAccessRecovery(id) { accessRecoveries.delete(id); }
  function invalidateAccessRecovery(id) {
    const context = accessRecoveries.get(id);
    if (context) context.panel.remove();
    clearAccessRecovery(id);
  }
  function accessRecovery(id, error, fallbackUrl, retry, isValid) {
    if (error && ['BROWSER_REQUIRED', 'BROWSER_NOT_INSTALLED', 'BROWSER_DISCONNECTED', 'BROWSER_NOT_READY', 'BROWSER_TIMEOUT'].includes(error.code)) {
      const panel = el('section', 'access-recovery');
      panel.append(el('strong', '', '需要连接浏览器助手'), el('p', '', '使用本页上方的69书吧浏览器助手，在当前浏览器安装、连接后重试。每个新开的作品页面需要单独连接。'));
      panel.append(button('查看安装与连接', 'button button-secondary', showBrowserAssist), button('连接后重试', 'button button-secondary', async () => {
        if (isValid && !isValid()) return;
        try { await connectBrowserHelper(false); if (!isValid || isValid()) retry(); } catch (_) { showBrowserAssist(); }
      }));
      $(id).append(panel); return;
    }
    if (!error || error.code !== 'ACCESS_RESTRICTED') return;
    clearAccessRecovery(id);
    const panel = el('section', 'access-recovery');
    panel.setAttribute('aria-label', '访问受限处理');
    const challenge = error.details && error.details.accessKind === 'challenge';
    panel.append(el('strong', '', challenge ? '检测到网站访问验证' : '原网站限制了这次访问'));
    panel.append(el('p', '', '请先查看原站能否正常打开。浏览器能访问时，服务器仍可能受到限制；69书吧可尝试本页的浏览器辅助读取。返回重试后仍受限的，可以在原站继续阅读。'));
    const context = { panel, armed: false, left: false, retry, isValid };
    const actions = el('div', 'access-actions');
    let originalUrl = '';
    try {
      const fallback = new URL(fallbackUrl);
      const candidate = new URL(error.details && error.details.accessUrl || fallbackUrl);
      if (candidate.protocol === 'https:' && !candidate.username && !candidate.password && (!candidate.port || candidate.port === '443') && candidate.origin === fallback.origin) originalUrl = candidate.href;
    } catch (_) {}
    if (originalUrl) {
      const original = el('a', 'button button-secondary access-original', '打开原站处理 ↗');
      original.href = originalUrl; original.target = '_blank'; original.rel = 'noopener noreferrer';
      original.addEventListener('click', () => { context.armed = true; context.left = false; });
      actions.append(original);
      const label = el('label', 'access-auto-label');
      const checkbox = el('input', 'access-auto-retry'); checkbox.type = 'checkbox'; checkbox.checked = true;
      label.append(checkbox, document.createTextNode('返回本页后自动重试一次'));
      context.checkbox = checkbox;
      panel.append(label);
    }
    const retryButton = button('重新检测', 'button button-secondary access-retry', () => resumeAccess(id, context));
    try { if (new URL(fallbackUrl).origin === 'https://www.69shuba.com') actions.append(button('浏览器辅助读取', 'button button-secondary', showBrowserAssist)); } catch (_) {}
    actions.append(retryButton); panel.append(actions);
    $(id).append(panel);
    accessRecoveries.set(id, context);
  }
  function resumeAccess(id, context) {
    if (accessRecoveries.get(id) !== context || !context.panel.isConnected) return;
    clearAccessRecovery(id);
    if (context.isValid && !context.isValid()) {
      context.panel.replaceChildren(el('p', '', '操作内容已改变，请使用当前表单重新检测。'));
      return;
    }
    context.panel.querySelectorAll('button,input').forEach((node) => { node.disabled = true; });
    context.retry();
  }
  function markAccessAway() {
    accessRecoveries.forEach((context) => { if (context.armed) context.left = true; });
  }
  function resumeAccessOnReturn() {
    if (document.visibilityState === 'hidden') return;
    accessRecoveries.forEach((context, id) => {
      if (context.armed && context.left && context.checkbox && context.checkbox.checked) resumeAccess(id, context);
    });
  }
  function showBrowserAssist() {
    if ($('import-dialog').open) $('import-dialog').close();
    $('browser-assist').open = true;
    $('browser-assist').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('browser-connect').focus();
  }
  function browserConnection(result) {
    const connected = Boolean(result && result.connected);
    $('browser-connection-badge').textContent = connected ? '已连接' : '未连接';
    $('browser-disconnect').hidden = !connected;
  }
  async function connectBrowserHelper(addSource) {
    $('browser-connect').disabled = true;
    status('browser-assist-status', '正在连接当前浏览器中的69书吧标签…', 'loading');
    try {
      if (!window.SlowBrowser) { const error = new Error('浏览器助手脚本未加载，请刷新本站。'); error.code = 'BROWSER_NOT_INSTALLED'; throw error; }
      await window.SlowBrowser.status();
      const result = await window.SlowBrowser.connect();
      if (!result.connected) throw new Error('助手没有建立连接，请确认原站标签正常打开。');
      if (addSource !== false) {
        const data = await api('browser', { operation: 'source' });
        if (!data.source || data.source.transport !== 'browser' || !isSupported(data.source)) throw new Error('未取得有效的69书吧浏览器书源。');
        mergeSources([data.source], false);
        const source = getSource(keyFor(data.source));
        source._enabled = true; saveSources(); renderSources();
        $('search-source').value = source._key;
        toast('已添加69书吧浏览器书源。可打开示例或粘贴原站作品链接。');
      }
      browserConnection(result);
      status('browser-assist-status', '已连接。请保留原站标签页；在书源卡片打开示例作品，或选择此书源后粘贴69书吧作品链接。连接成功仅代表助手可用，章节是否可读需实际读取或检测。', 'success');
      return result;
    } catch (error) {
      browserConnection(null);
      $('browser-assist').open = true;
      status('browser-assist-status', errorText(error), 'error');
      throw error;
    } finally { $('browser-connect').disabled = false; }
  }
  window.addEventListener('blur', markAccessAway);
  window.addEventListener('focus', resumeAccessOnReturn);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') markAccessAway(); else resumeAccessOnReturn();
  });
  function switchTab(name, focus) {
    if (name !== 'search') { invalidateAccessRecovery('search-status'); invalidateAccessRecovery('reader-status'); }
    if (name !== 'check') invalidateAccessRecovery('check-progress');
    document.querySelectorAll('[data-tab]').forEach((node) => {
      const selected = node.dataset.tab === name;
      node.classList.toggle('active', selected);
      node.setAttribute('aria-selected', String(selected));
      node.tabIndex = selected ? 0 : -1;
      $('panel-' + node.dataset.tab).hidden = !selected;
    });
    if (focus) $('tab-' + name).focus();
  }
  function selectTab(name, focus) { initialDiscovery = ''; switchTab(name, focus); }
  function discoveryUnavailableMessage() {
    const source = getSource(DISCOVERY_SOURCE_ID);
    if (source && isSupported(source) && source._enabled) return '';
    if (source && isSupported(source)) return '九霄中文网已在此设备停用。请到“我的书源”中启用，再点击分类入口；也可以手动选择其他书源按关键词搜索。';
    if (state.removedBuiltin.includes(DISCOVERY_SOURCE_ID)) return '九霄中文网已在此设备删除。请到“我的书源”中点击“恢复内置书源”，再点击分类入口；也可以选择其他书源按关键词搜索。';
    return '九霄中文网分类书源暂未加载成功。可以在“我的书源”中重试“恢复内置书源”，或选择其他已启用书源按关键词搜索。';
  }
  function updateDiscoveryState() {
    const source = getSource($('search-source').value);
    const query = $('search-query').value.trim();
    const genre = source && source.type === 'jiuxiao' && DISCOVERY_GENRES.includes(query) ? query : '';
    document.querySelectorAll('[data-discover-genre]').forEach((node) => {
      const selected = node.dataset.discoverGenre === genre;
      node.classList.toggle('active', selected);
      node.setAttribute('aria-pressed', String(selected));
    });
    $('discovery-note').textContent = genre
      ? '当前浏览九霄中文网的“' + (genre === '玄幻' ? '玄幻' : '仙侠') + '”真实分类' + (genre === '修仙' ? '（修仙入口）' : '') + '。作品与目录实时读取；正文是否完整、可读，可以打开作品后逐章检测。'
      : source && !canSearch(source) ? '当前书源：' + sourceName(source) + '。尚未识别出可用搜索入口，可以展开下方“已经有作品链接？直接打开”，或从书源卡片打开示例作品。'
      : source ? '当前书源：' + sourceName(source) + '。输入书名、作者或关键词搜索；上方分类入口使用九霄中文网，修仙对应“仙侠”分类。'
      : '上方入口使用九霄中文网的真实分类；修仙对应“仙侠”分类。也可选择其他已启用书源按关键词搜索。';
    const message = discoveryUnavailableMessage();
    $('discovery-unavailable').hidden = !message;
    $('discovery-unavailable-message').textContent = message;
  }
  function clearSearchResults() {
    abortTask('search'); abortTask('book'); abortTask('chapter');
    state.activeBook = null;
    state.search.books = [];
    $('search-submit').disabled = false;
    $('search-results').replaceChildren();
    $('search-pagination').hidden = true;
    $('book-detail').hidden = true;
    $('reader').hidden = true;
    status('search-status', '');
  }
  function discoverGenre(genre) {
    initialDiscovery = '';
    if (!DISCOVERY_GENRES.includes(genre)) return;
    switchTab('search');
    clearSearchResults();
    $('search-query').value = genre;
    const source = getSource(DISCOVERY_SOURCE_ID);
    const url = new URL(location.href);
    url.searchParams.set('genre', genre);
    history.replaceState({}, '', url.pathname + url.search + url.hash);
    if (!source || !source._enabled || !isSupported(source)) {
      $('search-source').value = '';
      updateDiscoveryState();
      status('search-status', discoveryUnavailableMessage(), 'error');
      $('search-results').append(emptyState('先选好这次修行的入口。', '启用或恢复九霄中文网后再选分类，也可以手动选择其他书源搜索关键词。'));
      return;
    }
    $('search-source').value = source._key;
    updateDiscoveryState();
    searchBooks(1);
  }
  function tabKeys(selector, attribute, switcher) {
    const nodes = Array.from(document.querySelectorAll(selector));
    nodes.forEach((node, index) => node.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + nodes.length) % nodes.length;
      switcher(nodes[next].dataset[attribute], true);
    }));
  }
  function renderSources() {
    const supported = state.sources.filter(isSupported);
    const enabled = supported.filter((source) => source._enabled);
    $('source-count').textContent = String(state.sources.length);
    $('source-summary').textContent = '已导入 ' + state.sources.length + ' 条书源 · ' + enabled.length + ' 条已启用 · ' + (state.sources.length - supported.length) + ' 条暂不兼容';
    $('export-all').disabled = state.sources.length === 0;
    const list = $('source-list');
    list.replaceChildren();
    if (!state.sources.length) list.append(emptyState('给书房，添一处入口。', '输入小说网站自动识别，导入书源 JSON，或恢复内置书源。'));
    state.sources.forEach((source) => {
      const compatible = isSupported(source);
      const card = el('article', 'source-card' + (!source._enabled ? ' is-disabled' : ''));
      const top = el('div', 'source-card-top');
      const icon = el('div', 'source-icon' + (source.type === 'pixiv' ? ' pixiv' : source.type === 'jiuxiao' ? ' jiuxiao' : source.type === 'html' ? ' website' : ''), source.type === 'pixiv' ? 'P' : source.type === 'jiuxiao' ? '仙' : source.type === 'github-catalog' ? '古' : source.type === 'huaben' ? '话' : source.type === 'html' ? '网' : source.type === 'unsupported' ? '◇' : 'J');
      icon.setAttribute('aria-hidden', 'true');
      const titleBlock = el('div', 'source-title-block');
      const title = el('div', 'source-card-title');
      title.append(el('h3', '', sourceName(source)));
      if (source._builtin) title.append(el('span', 'badge', '内置'));
      const modeLabel = source.transport === 'browser' ? '浏览器辅助 · 需连接' : source.type === 'jiuxiao' ? '玄幻 / 仙侠分类' : source.type === 'github-catalog' ? 'GitHub 古典小说' : source.type === 'huaben' ? '公开免费章节' : source.type === 'pixiv' ? '小说适配' : source.type === 'html' ? '网页书源' : '声明式 JSON';
      title.append(el('span', 'badge ' + (compatible ? 'good' : 'warn'), compatible ? modeLabel : '暂不兼容'));
      titleBlock.append(title, el('p', 'source-url', source.baseUrl || source.bookSourceUrl || source.url || '未提供地址'));
      const toggle = el('label', 'toggle');
      const switchInput = el('input');
      switchInput.type = 'checkbox';
      switchInput.checked = source._enabled;
      switchInput.disabled = !compatible;
      switchInput.setAttribute('role', 'switch');
      switchInput.setAttribute('aria-label', (compatible ? '启用书源：' : '此书源不支持文字阅读：') + sourceName(source));
      switchInput.addEventListener('change', () => setSourceEnabled(source, switchInput.checked));
      toggle.append(el('span', '', source._enabled ? '已启用' : compatible ? '已停用' : '不支持'), switchInput, el('span', 'toggle-track'));
      top.append(icon, titleBlock, toggle);
      const issues = source.compatibility && Array.isArray(source.compatibility.issues) ? source.compatibility.issues : [];
      const limits = source.compatibility && Array.isArray(source.compatibility.limitations) ? source.compatibility.limitations : [];
      const description = issues.concat(limits).map((item) => typeof item === 'string' ? item : item.message || '').filter(Boolean).join(' ');
      card.append(top, el('p', 'source-description', description || (compatible ? '支持真实作品搜索、目录与正文读取。使用前可以先检查指定作品的章节质量。' : '配置已保存。此类型暂时无法用于文字搜索、阅读与正文检测。')));
      const foot = el('div', 'source-card-foot');
      const capabilities = el('div', 'source-capabilities');
      (compatible ? [canSearch(source) ? '✓ 作品搜索' : '作品链接直达', '✓ 目录阅读', '✓ 正文检测'] : ['配置已保存', '不支持文字检测']).forEach((text) => capabilities.append(el('span', '', text)));
      const actions = el('div', 'source-actions');
      const search = button('搜索', '', () => { initialDiscovery = ''; clearSearchResults(); $('search-source').value = source._key; switchTab('search'); updateDiscoveryState(); $('search-query').focus(); });
      const check = button('检测', '', () => prepareCheck(source, '', false));
      search.disabled = !source._enabled || !canSearch(source);
      check.disabled = !source._enabled || !compatible;
      actions.append(search, check);
      if (compatible && safeLink(source.exampleBookUrl)) {
        actions.append(bookLink(source, source.exampleBookUrl, '打开示例作品 ↗', 'text-button'));
      }
      if (safeLink(source.sourceUrl)) {
        const origin = el('a', 'text-button', '书源出处' + (source.license ? ' · ' + source.license : ''));
        origin.href = source.sourceUrl; origin.target = '_blank'; origin.rel = 'noopener noreferrer';
        actions.append(origin);
      }
      actions.append(button('导出', '', () => exportSources([source])), button('删除', 'delete-source', () => removeSource(source)));
      foot.append(capabilities, actions);
      card.append(foot);
      list.append(card);
    });
    refreshSelects();
    updateDiscoveryState();
  }
  function refreshSelects() {
    ['search-source', 'check-source'].forEach((id) => {
      const select = $(id);
      const before = select.value;
      const enabled = state.sources.filter((source) => source._enabled && isSupported(source));
      select.replaceChildren();
      if (!enabled.length) { const option = el('option', '', '暂无可用书源，请先启用或添加'); option.value = ''; select.append(option); }
      enabled.forEach((source) => { const option = el('option', '', sourceName(source)); option.value = source._key; select.append(option); });
      if (enabled.some((source) => source._key === before)) select.value = before;
      select.disabled = !enabled.length || (id === 'check-source' && state.checking);
    });
  }
  function setSourceEnabled(source, enabled) {
    if (state.checkContext && state.checkContext.sourceId === source._key) cancelCheck('检测书源的启用状态已改变，请重新选择书源后检测。');
    source._enabled = enabled;
    if (!enabled && (state.search.sourceId === source._key || state.activeBook && state.activeBook.source._key === source._key)) clearSearchResults();
    saveSources(); renderSources(); toast(source._enabled ? '书源已启用' : '书源已停用');
  }
  function removeSource(source) {
    if (state.checkContext && state.checkContext.sourceId === source._key) cancelCheck('检测书源已删除，本次未完成的章节不能算作通过。');
    if (state.search.sourceId === source._key || state.activeBook && state.activeBook.source._key === source._key) clearSearchResults();
    state.sources = state.sources.filter((item) => item._key !== source._key);
    if (source._builtin && !state.removedBuiltin.includes(source._key)) state.removedBuiltin.push(source._key);
    saveSources();
    renderSources();
    toast('已删除“' + sourceName(source) + '”；内置书源可随时恢复');
  }
  function mergeSources(sources, builtin) {
    if (state.checkContext && sources.some((source) => source && keyFor(source) === state.checkContext.sourceId)) cancelCheck('检测书源的配置已更新，请使用新配置重新检测。');
    let added = 0;
    let updated = 0;
    sources.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const key = keyFor(item);
      const prior = state.sources.find((source) => source._key === key);
      const next = normalizeSource(item, prior, builtin);
      if (prior) { state.sources[state.sources.indexOf(prior)] = next; updated++; }
      else { state.sources.push(next); added++; }
      if (!builtin) state.removedBuiltin = state.removedBuiltin.filter((value) => value !== key);
    });
    saveSources(); renderSources();
    return { added, updated };
  }
  async function loadBuiltin(restore) {
    const controller = newTask('builtin');
    if (restore) $('restore-builtin').disabled = true;
    try {
      const data = await api('builtin', undefined, controller.signal);
      if (!isCurrent('builtin', controller)) return;
      if (!Array.isArray(data.sources)) throw new Error('内置书源响应缺少 sources 列表。');
      state.builtin = data.sources;
      if (restore) state.removedBuiltin = [];
      mergeSources(data.sources.filter((item) => !state.removedBuiltin.includes(keyFor(item))), true);
      if (restore) toast('已恢复 ' + data.sources.length + ' 条内置书源');
    } catch (error) {
      if (error.name !== 'AbortError') {
        notice('内置书源暂未加载成功：' + errorText(error) + ' 已保存的书源仍可使用，可以点击“恢复内置书源”重试。');
        renderSources();
      }
    } finally { if (restore) $('restore-builtin').disabled = false; }
  }
  function exportSources(sources) {
    const data = sources.map((source) => Object.assign(wireSource(source), { enabled: source._enabled }));
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = el('a');
    anchor.href = url;
    anchor.download = '慢读书源-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.append(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出 ' + sources.length + ' 条书源');
  }
  function importTab(name, focus) {
    abortTask('import');
    state.importMode = name;
    document.querySelectorAll('[data-import-tab]').forEach((node) => {
      const active = node.dataset.importTab === name;
      node.classList.toggle('active', active);
      node.setAttribute('aria-selected', String(active));
      node.tabIndex = active ? 0 : -1;
      const panel = $('import-' + node.dataset.importTab + '-panel');
      panel.hidden = !active;
      panel.querySelectorAll('input, textarea').forEach((input) => { input.disabled = !active; });
    });
    if (focus) $('import-tab-' + name).focus();
    $('import-submit').disabled = false;
    $('import-submit').textContent = name === 'website' ? '识别并添加书源 ＋' : '导入书源 ＋';
    status('import-status', '');
  }
  function discoveredSourceMessage(data) {
    const discovery = data.discovery || {};
    const firstChapter = discovery.firstChapter || {};
    const search = discovery.search || {};
    const title = typeof discovery.sampleBookTitle === 'string' ? discovery.sampleBookTitle : '';
    const count = Number(discovery.chapterCount);
    const wordCount = Number(discovery.firstChapterWordCount || firstChapter.wordCount);
    const details = [];
    if (title) details.push('样例《' + title + '》');
    if (Number.isInteger(count) && count > 0) details.push('目录 ' + count + ' 章');
    if (Number.isInteger(wordCount) && wordCount > 0) details.push('首章 ' + wordCount + ' 个有效字符');
    const verified = discovery.searchVerified === true || search.verified === true;
    details.push(verified ? '作品搜索已验证' : '搜索尚未验证，可从卡片打开示例作品或使用作品链接');
    const warnings = Array.isArray(discovery.warnings) ? discovery.warnings.filter((item) => typeof item === 'string').slice(0, 4) : [];
    return '网页书源已保存。' + details.join('；') + '。这次验证仅覆盖样例目录与首章；请使用“检测”单独核验同一作品第 1、100、200 章，结果不代表全站或全书。' + (warnings.length ? ' ' + warnings.join(' ') : '');
  }
  async function importSources(event) {
    if (event) event.preventDefault();
    let payload;
    const websiteMode = state.importMode === 'website';
    try {
      if (websiteMode) {
        const url = $('import-website').value.trim();
        if (!url) throw new Error('请输入小说网站首页或作品网址。');
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('请输入不含账号密码的 HTTPS 网站网址。');
        payload = { url: parsed.href };
      } else if (state.importMode === 'url') {
        const url = $('import-url').value.trim();
        if (!url) throw new Error('请输入书源 JSON 链接。');
        const parsed = new URL(url);
        if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('请输入 HTTP 或 HTTPS 链接。');
        payload = { url };
      } else {
        const text = state.importMode === 'json' ? $('import-json').value.trim() : state.fileText;
        if (!text) throw new Error(state.importMode === 'file' ? '请先选择一个 JSON 文件。' : '请粘贴书源 JSON 内容。');
        if (new Blob([text]).size > INPUT_LIMIT) throw new Error('配置超过 650,000 字节，请拆分后导入。');
        try { payload = { json: JSON.parse(text) }; }
        catch (_) { throw new Error('JSON 格式有误，请检查引号、逗号和括号。'); }
      }
    } catch (error) { status('import-status', error.message || '链接格式有误。', 'error'); return; }
    const controller = newTask('import');
    $('import-submit').disabled = true;
    status('import-status', websiteMode ? '正在分析网站的搜索入口、作品目录与首章正文，通过后自动保存…' : '正在读取并检查书源兼容性…', 'loading');
    try {
      const data = await api(websiteMode ? 'discover' : 'import', payload, controller.signal);
      if (!isCurrent('import', controller)) return;
      if (!Array.isArray(data.sources) || !data.sources.length) throw new Error('没有从配置中找到可导入的书源。');
      if (websiteMode && data.sources.some((source) => !isSupported(source))) throw new Error('尚未识别出可读取目录与正文的书源，未保存。');
      const merged = mergeSources(data.sources, false);
      const unsupported = data.sources.filter((source) => !isSupported(source)).length;
      $('import-dialog').close();
      toast((websiteMode ? '已识别并添加 ' : '已导入 ') + data.sources.length + ' 条书源（新增 ' + merged.added + '，更新 ' + merged.updated + '）' + (unsupported ? '；' + unsupported + ' 条暂不兼容' : ''));
      status('import-status', '');
      if (websiteMode) notice(discoveredSourceMessage(data));
      else if (unsupported) notice('本次有 ' + unsupported + ' 条书源暂不支持文字阅读，已保留配置并停用。你可以在书源卡片中查看原因。');
    } catch (error) {
      if (isCurrent('import', controller) && error.name !== 'AbortError') {
        status('import-status', errorText(error), 'error');
        const mode = websiteMode ? 'website' : state.importMode;
        accessRecovery('import-status', error, payload.url, () => importSources(), () => isCurrent('import', controller) && $('import-dialog').open && state.importMode === mode && (mode === 'website' || mode === 'url') && safeLink($('import-' + mode).value.trim()) === safeLink(payload.url));
      }
    }
    finally { if (state.tasks.get('import') === controller) $('import-submit').disabled = false; }
  }
  async function searchBooks(page) {
    initialDiscovery = '';
    let source;
    try { source = activeSource('search-source'); } catch (error) { status('search-status', error.message, 'error'); return; }
    if (!canSearch(source)) { status('search-status', '此网页书源尚未识别出可用搜索入口。请展开“已经有作品链接？直接打开”，或到书源卡片打开示例作品。', 'error'); return; }
    const query = $('search-query').value.trim();
    if (!query) { $('search-query').focus(); return; }
    clearSearchResults();
    const controller = newTask('search');
    state.search = { sourceId: source._key, query, page: page || 1, books: [] };
    $('search-submit').disabled = true;
    $('search-prev').disabled = $('search-next').disabled = true;
    $('search-results').replaceChildren();
    $('search-pagination').hidden = true;
    $('book-detail').hidden = true;
    $('reader').hidden = true;
    updateDiscoveryState();
    const isCategory = source.type === 'jiuxiao' && DISCOVERY_GENRES.includes(query);
    status('search-status', isCategory ? '正在读取九霄中文网“' + (query === '玄幻' ? '玄幻' : '仙侠') + '”分类的真实作品…' : '正在向“' + sourceName(source) + '”搜索真实作品…', 'loading');
    try {
      const data = await api('search', { source: wireSource(source), query, page: state.search.page }, controller.signal);
      if (!isCurrent('search', controller)) return;
      const books = Array.isArray(data.books) ? data.books : [];
      state.search.books = books;
      renderSearchResults(books, source);
      const note = data.notice || data.note;
      status('search-status', '第 ' + state.search.page + ' 页 · 返回 ' + books.length + ' 部作品' + (note ? ' · ' + note : ''));
      $('search-pagination').hidden = !books.length && state.search.page === 1;
      $('search-page-label').textContent = '第 ' + state.search.page + ' 页';
      $('search-prev').disabled = state.search.page <= 1;
      $('search-next').disabled = data.hasMore === false || data.hasNext === false || books.length === 0;
    } catch (error) {
      if (isCurrent('search', controller) && error.name !== 'AbortError') {
        status('search-status', errorText(error), 'error');
        $('search-results').replaceChildren(emptyState('这一次，还没能连接上。', '网站限制、登录要求或网络波动都可能影响结果。可以稍后重试，或直接打开作品链接。'));
        const requestedPage = state.search.page;
        accessRecovery('search-status', error, source.baseUrl, () => searchBooks(requestedPage), () => isCurrent('search', controller) && !$('panel-search').hidden && $('search-source').value === source._key && $('search-query').value.trim() === query && getSource(source._key)?._enabled);
      }
    } finally { if (state.tasks.get('search') === controller) $('search-submit').disabled = false; }
  }
  function renderSearchResults(books, source) {
    const results = $('search-results'); results.replaceChildren();
    if (!books.length) { results.append(emptyState('还没有找到相关作品。', '试着缩短关键词、换个书名，或使用作品链接直接打开。')); return; }
    books.forEach((book) => {
      const card = el('article', 'result-card');
      const title = String(book.title || '未命名作品');
      const cover = el('div', 'result-cover', Array.from(title.replace(/\s/g, ''))[0] || '书');
      cover.setAttribute('aria-hidden', 'true');
      const url = book.bookUrl || book.url;
      const heading = el('h3', 'result-title');
      heading.append(bookLink(source, url, title, 'book-title-link'));
      card.append(cover, heading, el('p', 'result-author', book.author || '作者未提供'), el('p', 'result-description', book.description || '暂无作品简介。'));
      const actions = el('div', 'result-actions');
      const open = bookLink(source, url, '查看作品 ↗', 'text-button');
      const check = button('检测此作品', 'text-button', () => prepareCheck(source, url, true));
      check.disabled = !url;
      actions.append(open, check); card.append(actions); results.append(card);
    });
  }
  async function openBook(source, bookUrl) {
    initialDiscovery = '';
    if (!bookUrl) { status('search-status', '此结果未提供作品链接。', 'error'); return; }
    source = source && getSource(source._key);
    if (!source || !source._enabled || !isSupported(source)) { status('search-status', '此书源已停用或删除，请重新启用后打开作品。', 'error'); return; }
    abortTask('search');
    $('search-submit').disabled = false;
    const controller = newTask('book');
    abortTask('chapter');
    $('reader').hidden = true;
    $('book-detail').hidden = false;
    $('book-detail').replaceChildren();
    status('search-status', '正在读取作品信息与真实目录…', 'loading');
    try {
      const data = await api('book', { source: wireSource(source), bookUrl }, controller.signal);
      if (!isCurrent('book', controller)) return;
      if (!data.book || typeof data.book !== 'object') throw new Error('网站未提供有效的作品信息。');
      state.activeBook = { source, book: data.book, bookUrl: data.book.bookUrl || bookUrl };
      if (isBookPage) { document.title = (data.book.title || '作品阅读') + ' · 慢读'; $('book-page-directory').disabled = false; }
      renderBook();
      status('search-status', '已读取作品与目录。');
      $('book-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      if (isCurrent('book', controller) && error.name !== 'AbortError') {
        $('book-detail').hidden = true;
        status('search-status', errorText(error), 'error');
        accessRecovery('search-status', error, bookUrl, () => openBook(source, bookUrl), () => isCurrent('book', controller) && !$('panel-search').hidden && $('search-source').value === source._key && getSource(source._key)?._enabled);
      }
    }
  }
  function chaptersFor(book) { return Array.isArray(book.chapters) ? book.chapters : []; }
  function chapterNumber(chapter, position) { return Number(chapter.index || chapter.chapterNumber) || position + 1; }
  function renderBook() {
    const active = state.activeBook;
    if (!active) return;
    const book = active.book;
    const chapters = chaptersFor(book);
    const container = $('book-detail'); container.replaceChildren();
    const overview = el('section', 'book-overview');
    overview.append(el('p', 'eyebrow', sourceName(active.source)), el('h2', '', book.title || '未命名作品'), el('p', 'book-author', book.author || '作者未提供'), el('p', '', book.description || '暂无作品简介。'));
    if (book.notice) overview.append(el('p', 'field-help', book.notice));
    if (active.source.transport === 'browser') overview.append(el('p', 'field-help', '本次目录与正文由浏览器助手读取；服务器解析收到的页面并核验字符，不代表服务器可以直接访问原站。'));
    const actions = el('div', 'book-actions');
    const start = button('从第一章读起 ↗', 'button button-primary', () => openChapter(0)); start.disabled = !chapters.length;
    actions.append(start, button('检测此作品', 'button button-secondary', () => prepareCheck(active.source, active.bookUrl, true)));
    if (safeLink(book.seriesUrl) && book.seriesUrl !== active.bookUrl) actions.append(bookLink(active.source, book.seriesUrl, '打开所属系列 ↗', 'button button-secondary'));
    const safe = safeLink(active.bookUrl);
    if (safe) { const anchor = el('a', 'external-link', '查看原网站 ↗'); anchor.href = safe; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer'; actions.append(anchor); }
    overview.append(actions); container.append(overview);
    const directory = el('section', 'directory');
    const head = el('div', 'directory-head');
    head.append(el('h3', '', '章节目录'), el('span', '', '本次读取 ' + chapters.length + ' 章'));
    directory.append(head);
    if (!chapters.length) directory.append(emptyState('暂未读取到章节目录。', '这可能是网站限制、字段规则变动或作品没有公开章节。'));
    else {
      const chapterList = el('div', 'chapter-list');
      chapters.forEach((chapter, index) => { const item = button(chapterNumber(chapter, index) + '. ' + (chapter.title || '未命名章节') + (chapter.available === false ? '（访问受限）' : ''), 'chapter-button', () => openChapter(index)); item.title = item.textContent; chapterList.append(item); });
      directory.append(chapterList);
    }
    if (Array.isArray(book.warnings)) book.warnings.forEach((warning) => directory.append(el('p', 'field-help', typeof warning === 'string' ? warning : warning.message || '')));
    container.append(directory);
  }
  function safeLink(value) {
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : ''; } catch (_) { return ''; }
  }
  function applyReaderPrefs() {
    $('reader').classList.toggle('night', state.night);
    document.querySelector('.reader-paper').style.setProperty('--font-size', state.font + 'px');
    $('reader-theme').setAttribute('aria-pressed', String(state.night));
    $('reader-theme').setAttribute('aria-label', state.night ? '切换日间阅读' : '切换夜间阅读');
    $('font-smaller').disabled = state.font <= 15;
    $('font-larger').disabled = state.font >= 28;
    try { localStorage.setItem(PREF_KEY, JSON.stringify({ font: state.font, night: state.night })); } catch (_) {}
  }
  async function openChapter(index) {
    const active = state.activeBook;
    if (!active) return;
    const currentSource = getSource(active.source._key);
    if (!currentSource || !currentSource._enabled || !isSupported(currentSource)) { status('search-status', '此书源已停用或删除，请启用后重新打开作品。', 'error'); return; }
    const chapters = chaptersFor(active.book);
    const chapter = chapters[index];
    if (!chapter) return;
    const controller = newTask('chapter');
    state.readerIndex = index;
    state.readerChapter = null;
    $('book-detail').hidden = true;
    $('reader').hidden = false;
    $('reader-book-name').textContent = active.book.title || '正文阅读';
    $('reader-title').textContent = chapter.title || '正在读取正文';
    $('reader-position').textContent = (index + 1) + ' / ' + chapters.length;
    $('reader-content').replaceChildren();
    $('reader-meta').textContent = '';
    $('reader-prev').disabled = index <= 0;
    $('reader-next').disabled = index >= chapters.length - 1;
    applyReaderPrefs();
    status('reader-status', '正在读取原网站正文…', 'loading');
    $('reader').scrollIntoView({ behavior: 'smooth', block: 'start' });
    try {
      const chapterUrl = chapter.url || chapter.chapterUrl;
      if (!chapterUrl) throw new Error('该章节没有可访问的链接。');
      const data = await api('chapter', { source: wireSource(active.source), chapterUrl }, controller.signal);
      if (!isCurrent('chapter', controller)) return;
      if (!data.chapter || typeof data.chapter.content !== 'string') throw new Error('网站没有返回可读取的正文。');
      const result = data.chapter;
      state.readerChapter = result;
      $('reader-title').textContent = result.title || chapter.title || '未命名章节';
      const validation = result.validation || {};
      $('reader-meta').textContent = numberText(validation.wordCount ?? result.wordCount) + ' 个非空白字符 · ' + numberText(validation.readableCount ?? result.readableCount) + ' 个可读字符';
      const content = $('reader-content');
      content.replaceChildren();
      result.content.split(/\n\s*\n|\r?\n/).filter((line) => line.trim()).forEach((line) => content.append(el('p', '', line)));
      if (!result.content.trim()) status('reader-status', '此章节没有公开正文。', 'error');
      else if (validation.passed === false) {
        const messages = issueMessages(validation.issues);
        status('reader-status', '本章未达到检测标准：' + (messages.join('；') || '正文未通过质量检查。'), 'error');
      } else status('reader-status', '');
    } catch (error) {
      if (isCurrent('chapter', controller) && error.name !== 'AbortError') {
        status('reader-status', errorText(error), 'error');
        accessRecovery('reader-status', error, chapter.url || chapter.chapterUrl, () => openChapter(index), () => isCurrent('chapter', controller) && !$('reader').hidden && !$('panel-search').hidden && state.activeBook === active && state.readerIndex === index && getSource(active.source._key)?._enabled);
      }
    }
  }
  function backToDirectory() {
    abortTask('chapter');
    switchTab('search');
    $('reader').hidden = true;
    $('book-detail').hidden = false;
    $('book-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function prepareCheck(source, url, run) {
    initialDiscovery = '';
    source = source && getSource(source._key);
    if (!source || !source._enabled || !isSupported(source)) { toast('请先启用此书源后再检测。'); return; }
    cancelCheck('已切换检测入口或作品，旧检测已停止。请根据当前书源与作品链接重新检测。');
    $('check-source').value = source._key;
    $('check-book-url').value = url || '';
    switchTab('check');
    if (run) runCheck(); else $('check-book-url').focus();
  }
  function numberText(value) { return Number.isFinite(Number(value)) ? Number(value).toLocaleString('zh-CN') : '—'; }
  function issueMessages(issues) {
    return Array.isArray(issues) ? issues.map((issue) => typeof issue === 'string' ? issue : issue && issue.message || '').filter(Boolean) : [];
  }
  function renderCheckProgress(title, detail, completed, kind) {
    clearAccessRecovery('check-progress');
    const node = $('check-progress'); node.hidden = false; node.className = 'check-progress' + (kind ? ' ' + kind : '');
    const track = el('div', 'progress-track');
    const fill = el('span'); fill.style.width = Math.max(0, Math.min(100, completed / 3 * 100)) + '%';
    track.append(fill);
    node.replaceChildren(el('h3', '', title), el('p', '', detail), track);
  }
  function renderCheckRow(result) {
    const existing = $('check-row-' + result.number);
    const row = el('article', 'check-result'); row.id = 'check-row-' + result.number;
    const heading = el('div', 'check-result-heading');
    const statuses = { pending: ['等待检测', ''], loading: ['读取中', ''], passed: ['通过', 'good'], failed: ['未通过', 'bad'], uncovered: ['未覆盖 · 不通过', 'warn'], error: ['读取失败', 'bad'], cancelled: ['已停止 · 未完成', 'warn'] };
    const info = statuses[result.status] || statuses.error;
    heading.append(el('h3', '', '第 ' + result.number + ' 章'), el('span', 'badge ' + info[1], info[0])); row.append(heading);
    if (result.title) row.append(el('p', 'check-result-title', result.title));
    if (result.validation) {
      const validation = result.validation;
      const metrics = el('div', 'check-metrics');
      [[validation.wordCount, '个非空白字符'], [validation.readableCount, '个可读字符']].forEach((metric) => { const block = el('div', 'metric'); block.append(el('strong', '', numberText(metric[0])), el('span', '', metric[1])); metrics.append(block); });
      row.append(metrics);
      const messages = issueMessages(validation.issues);
      if (!messages.length && result.status === 'passed') messages.push('正文超过 1,000 个非空白字符，且通过本次可读性规则检查。');
      if (messages.length) { const issues = el('ul', 'check-issues'); messages.forEach((message) => issues.append(el('li', '', message))); row.append(issues); }
      if (validation.preview) { const preview = el('details', 'check-preview'); preview.append(el('summary', '', '查看本次正文片段'), el('p', '', validation.preview)); row.append(preview); }
      row.append(el('p', 'check-font-note', validation.fontNote || '可读性为乱码与异常字符启发式检查，无法验证你的设备字体，也不能保证全文完整。'));
    }
    if (result.message) row.append(el('p', 'check-issues', result.message));
    if (existing) existing.replaceWith(row); else $('check-results').append(row);
  }
  function cancelCheck(reason) {
    const context = state.checkContext;
    if (!state.checking || !context) return;
    abortTask('check');
    state.checking = false;
    state.checkContext = null;
    context.results.filter((result) => ['pending', 'loading'].includes(result.status)).forEach((result) => {
      result.status = 'cancelled';
      result.message = '旧检测已停止，此章节尚未取得完整校验结果。';
      renderCheckRow(result);
    });
    const passed = context.results.filter((result) => result.status === 'passed').length;
    renderCheckProgress('已停止“' + context.sourceName + '”的检测。', reason + ' 已通过 ' + passed + ' / 3 章，结果未完成。', context.results.filter((result) => result.status !== 'cancelled').length, 'failed');
    $('check-submit').disabled = false;
    $('check-cancel').hidden = true;
    $('check-book-url').disabled = false;
    refreshSelects();
  }
  async function runCheck(event) {
    if (event) event.preventDefault();
    let source;
    try { source = activeSource('check-source'); } catch (error) { renderCheckProgress('暂时无法开始检测', error.message, 0, 'failed'); return; }
    const bookUrl = $('check-book-url').value.trim();
    if (!safeLink(bookUrl)) { renderCheckProgress('请填写有效的作品链接', '需要 HTTP 或 HTTPS 作品地址；系列作品通常包含更完整的章节目录。', 0, 'failed'); return; }
    cancelCheck('已开始新的检测，旧检测已停止。');
    const controller = newTask('check');
    state.checking = true;
    $('check-submit').disabled = true;
    $('check-cancel').hidden = false;
    $('check-source').disabled = true;
    $('check-book-url').disabled = true;
    $('check-results').replaceChildren();
    const results = TARGETS.map((number) => ({ number, status: 'pending' }));
    state.checkContext = { controller, sourceId: source._key, sourceName: sourceName(source), bookUrl, results };
    results.forEach(renderCheckRow);
    renderCheckProgress('先确认，这部作品的目录。', '正在从“' + sourceName(source) + '”读取真实作品；尚未完成任何章节检测。', 0);
    try {
      const data = await api('book', { source: wireSource(source), bookUrl }, controller.signal);
      if (!isCurrent('check', controller)) throw new DOMException('Aborted', 'AbortError');
      if (!data.book) throw new Error('未读取到作品信息，无法确认检测章节。');
      const book = data.book;
      const chapters = chaptersFor(book);
      for (const result of results) {
        if (!isCurrent('check', controller)) throw new DOMException('Aborted', 'AbortError');
        const chapter = chapters.find((item, position) => chapterNumber(item, position) === result.number);
        const done = results.filter((item) => !['pending', 'loading'].includes(item.status)).length;
        if (!chapter) {
          result.status = 'uncovered';
          result.message = '本次读取的目录有 ' + chapters.length + ' 章，未找到第 ' + result.number + ' 章。缺章或目录不完整均不能通过，也不会改用其他章节代替。';
          renderCheckRow(result);
          continue;
        }
        result.title = chapter.title || '';
        result.status = 'loading'; renderCheckRow(result);
        renderCheckProgress('正在检测第 ' + result.number + ' 章', (book.title || '此作品') + ' · 已完成 ' + done + ' / 3 章。逐章读取网站正文。', done);
        try {
          const chapterUrl = chapter.url || chapter.chapterUrl;
          if (!chapterUrl) throw new Error('目录中的这一章缺少正文链接。');
          const chapterData = await api('chapter', { source: wireSource(source), chapterUrl }, controller.signal);
          if (!isCurrent('check', controller)) throw new DOMException('Aborted', 'AbortError');
          const validation = chapterData.chapter && chapterData.chapter.validation;
          if (!validation || typeof validation.passed !== 'boolean') throw new Error('服务器未提供有效的正文校验结果，因此不能判定为通过。');
          result.validation = validation;
          const content = chapterData.chapter.content;
          const hasContent = typeof content === 'string' && content.trim().length > 0;
          result.status = validation.passed && Number(validation.wordCount) > 1000 && hasContent ? 'passed' : 'failed';
          if (!hasContent) result.message = '未返回可读取的正文，不能通过。';
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          result.status = 'error'; result.message = errorText(error);
          if (error.code === 'ACCESS_RESTRICTED') { renderCheckRow(result); throw error; }
        }
        renderCheckRow(result);
      }
      const passed = results.filter((item) => item.status === 'passed').length;
      const uncovered = results.filter((item) => item.status === 'uncovered').length;
      const complete = passed === 3;
      renderCheckProgress(complete ? '三章全部通过本次检测。' : '本次检测未通过。', sourceName(source) + ' · ' + (book.title || '此作品') + ' · ' + passed + ' / 3 章通过' + (uncovered ? '，' + uncovered + ' 章未覆盖' : '') + '。' + (complete ? '结果仅代表指定三章，不保证作品全文完整。' : '需第 1、100、200 章全部存在、正文超过 1,000 个非空白字符且可读，才算合格。'), 3, complete ? 'passed' : 'failed');
      if (book.notice) $('check-progress').append(el('p', 'field-help', book.notice));
      if (safeLink(book.seriesUrl) && book.seriesUrl !== bookUrl) $('check-progress').append(button('改用所属系列链接检测 ↗', 'text-button', () => prepareCheck(source, book.seriesUrl, false)));
    } catch (error) {
      if (state.tasks.get('check') !== controller) return;
      if (error.name === 'AbortError') {
        results.filter((item) => ['pending', 'loading'].includes(item.status)).forEach((result) => { result.status = 'cancelled'; result.message = '本次检测已停止，此章节尚未取得完整校验结果。'; renderCheckRow(result); });
        const passed = results.filter((item) => item.status === 'passed').length;
        renderCheckProgress('检测已停止，结果未完成。', passed + ' / 3 章已通过；未完成的章节不能算作通过。', results.filter((item) => item.status !== 'cancelled').length, 'failed');
      } else {
        const restricted = error.code === 'ACCESS_RESTRICTED';
        results.filter((item) => ['pending', 'loading'].includes(item.status)).forEach((result) => { result.status = restricted ? 'cancelled' : 'error'; result.message = restricted ? '上游访问受限，已停止后续请求；本章尚未完成检测，不能算作通过。' : '未能确认作品目录：' + errorText(error); renderCheckRow(result); });
        const passed = results.filter((item) => item.status === 'passed').length;
        renderCheckProgress(restricted ? '访问受限，检测已停止。' : '未能读取作品目录，检测未通过。', errorText(error) + (restricted ? ' 已通过 ' + passed + ' / 3 章，未完成的章节不能算作通过。' : ''), passed, 'failed');
        accessRecovery('check-progress', error, bookUrl, () => runCheck(), () => isCurrent('check', controller) && !$('panel-check').hidden && $('check-source').value === source._key && $('check-book-url').value.trim() === bookUrl && getSource(source._key)?._enabled);
      }
    } finally {
      if (state.tasks.get('check') === controller) {
        state.checking = false;
        state.checkContext = null;
        $('check-submit').disabled = false;
        $('check-cancel').hidden = true;
        $('check-book-url').disabled = false;
        refreshSelects();
      }
    }
  }

  document.querySelectorAll('[data-tab]').forEach((node) => node.addEventListener('click', () => selectTab(node.dataset.tab)));
  tabKeys('[data-tab]', 'tab', selectTab);
  document.querySelectorAll('[data-discover-genre]').forEach((node) => node.addEventListener('click', () => discoverGenre(node.dataset.discoverGenre)));
  $('discovery-manage').addEventListener('click', () => selectTab('manage', true));
  document.querySelectorAll('[data-import-tab]').forEach((node) => node.addEventListener('click', () => importTab(node.dataset.importTab)));
  tabKeys('[data-import-tab]', 'importTab', importTab);
  $('add-source').addEventListener('click', () => { importTab('website'); $('import-dialog').showModal(); $('import-website').focus(); });
  $('import-dialog').addEventListener('close', () => { abortTask('import'); invalidateAccessRecovery('import-status'); $('import-submit').disabled = false; });
  ['import-dialog', 'template-dialog'].forEach((id) => $(id).addEventListener('click', (event) => { if (event.target === $(id)) { const rect = $(id).getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $(id).close(); } }));
  $('export-all').addEventListener('click', () => exportSources(state.sources));
  $('restore-builtin').addEventListener('click', () => loadBuiltin(true));
  $('pixiv-preset').addEventListener('click', () => { $('import-url').value = PIXIV_SOURCE_URL; $('import-url').focus(); });
  $('linpx-preset').addEventListener('click', () => { $('import-url').value = LINPX_SOURCE_URL; $('import-url').focus(); });
  $('website-preset').addEventListener('click', () => { $('import-website').value = 'https://www.sudugu520.com/'; $('import-website').focus(); });
  $('import-form').addEventListener('submit', importSources);
  $('import-file').addEventListener('change', async () => {
    const file = $('import-file').files[0]; state.fileText = '';
    if (!file) { $('import-file-name').textContent = '支持 .json，最多 650,000 字节；导入时含封装字段'; return; }
    if (file.size > INPUT_LIMIT) { status('import-status', '文件超过 650,000 字节，请拆分后导入。', 'error'); $('import-file-name').textContent = file.name + ' · 文件过大'; return; }
    try { state.fileText = await file.text(); $('import-file-name').textContent = file.name + ' · ' + Math.ceil(file.size / 1024) + ' KB'; status('import-status', '已读取文件，点击“导入书源”检查并保存。'); }
    catch (_) { status('import-status', '无法读取此文件，请重新选择。', 'error'); }
  });
  function showTemplate() { if ($('import-dialog').open) $('import-dialog').close(); $('template-dialog').showModal(); }
  $('show-template').addEventListener('click', showTemplate);
  $('import-template').addEventListener('click', showTemplate);
  $('source-template').textContent = JSON.stringify(template, null, 2);
  $('copy-template').addEventListener('click', async () => { try { await navigator.clipboard.writeText(JSON.stringify(template, null, 2)); toast('自定义 JSON 模板已复制'); } catch (_) { toast('无法自动复制，可以选中模板手动复制。'); } });
  $('search-form').addEventListener('submit', (event) => { event.preventDefault(); searchBooks(1); });
  $('direct-book-form').addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      const source = activeSource('search-source');
      const href = bookPageHref(source, $('direct-book-url').value.trim());
      if (!href) throw new Error('请填写有效的 HTTP 或 HTTPS 作品链接。');
      const link = bookLink(source, $('direct-book-url').value.trim(), '打开作品', '');
      document.body.append(link); link.click(); link.remove();
    } catch (error) { status('search-status', errorText(error), 'error'); }
  });
  $('search-prev').addEventListener('click', () => searchBooks(Math.max(1, state.search.page - 1)));
  $('search-next').addEventListener('click', () => searchBooks(state.search.page + 1));
  $('search-source').addEventListener('change', () => { initialDiscovery = ''; clearSearchResults(); status('search-status', ''); updateDiscoveryState(); });
  $('search-query').addEventListener('input', () => { initialDiscovery = ''; invalidateAccessRecovery('search-status'); updateDiscoveryState(); });
  ['import-website', 'import-url'].forEach((id) => $(id).addEventListener('input', () => invalidateAccessRecovery('import-status')));
  $('check-source').addEventListener('change', () => invalidateAccessRecovery('check-progress'));
  $('check-book-url').addEventListener('input', () => invalidateAccessRecovery('check-progress'));
  $('reader-prev').addEventListener('click', () => openChapter(state.readerIndex - 1));
  $('reader-next').addEventListener('click', () => openChapter(state.readerIndex + 1));
  $('reader-directory').addEventListener('click', backToDirectory);
  $('back-to-book').addEventListener('click', backToDirectory);
  $('book-page-directory').addEventListener('click', backToDirectory);
  $('font-smaller').addEventListener('click', () => { state.font = Math.max(15, state.font - 1); applyReaderPrefs(); });
  $('font-larger').addEventListener('click', () => { state.font = Math.min(28, state.font + 1); applyReaderPrefs(); });
  $('reader-theme').addEventListener('click', () => { state.night = !state.night; applyReaderPrefs(); });
  $('check-form').addEventListener('submit', runCheck);
  $('check-cancel').addEventListener('click', () => cancelCheck('你已停止本次检测，尚未完成的章节不能算作通过。'));
  window.addEventListener('pagehide', () => state.tasks.forEach((controller) => controller.abort()));
  $('browser-connect').addEventListener('click', () => { connectBrowserHelper(true).catch(() => {}); });
  $('browser-disconnect').addEventListener('click', async () => {
    try {
      await window.SlowBrowser.disconnect();
      state.tasks.forEach((controller) => controller.abort());
      if (state.checking) cancelCheck('浏览器助手已断开，未完成章节不能计为通过。');
      browserConnection(null);
      status('browser-assist-status', '本页已断开浏览器助手。再次读取时请重新连接。');
    } catch (error) { status('browser-assist-status', errorText(error), 'error'); }
  });
  if (window.SlowBrowser) window.SlowBrowser.status().then(browserConnection).catch(() => {});
  loadSaved();
  renderSources();
  $('search-results').append(emptyState('下一段故事，从一个关键词开始。', '选择书源，输入书名、作者或关键词。也可以直接打开作品链接。'));
  $('nav-discover').removeAttribute('aria-current');
  $('nav-manage').removeAttribute('aria-current');
  if (!isBookPage) (location.pathname === '/' ? $('nav-discover') : $('nav-manage')).setAttribute('aria-current', 'page');
  if (isBookPage) {
    switchTab('search');
    $('panel-search').removeAttribute('role');
    $('panel-search').removeAttribute('aria-labelledby');
    status('search-status', '正在打开作品目录…', 'loading');
  }
  if (initialDiscovery) {
    switchTab('search');
    $('search-query').value = initialDiscovery;
    status('search-status', '正在加载书源，随后读取真实分类…', 'loading');
  }
  loadBuiltin(false).then(() => {
    document.querySelectorAll('[data-discover-genre]').forEach((node) => { node.disabled = false; });
    if (isBookPage) {
      const source = getSource(pageParams.get('source'));
      const bookUrl = pageParams.get('url');
      if (!safeLink(bookUrl)) { status('search-status', '作品链接不完整或无效。请返回找书页面重新打开作品。', 'error'); return; }
      if (!source) { status('search-status', '此设备没有该书源。请前往书源管理导入或恢复书源，再重新打开作品。', 'error'); return; }
      if (!source._enabled || !isSupported(source)) { status('search-status', '此书源已停用或暂不兼容。请前往书源管理启用可用书源，再重新打开作品。', 'error'); return; }
      $('search-source').value = source._key;
      openBook(source, bookUrl);
      return;
    }
    if (initialDiscovery) discoverGenre(initialDiscovery);
  });
})();
`;
