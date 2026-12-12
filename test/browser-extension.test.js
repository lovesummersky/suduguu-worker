import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { parseHTML } from 'linkedom';
import { execFileSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const files = Object.fromEntries(await Promise.all(['bridge-core.js', 'reader.js', 'source.js', 'background.js'].map(async name =>
  [name, await readFile(new URL('browser-extension/' + name, root), 'utf8')])));
const READER = 'https://suduguu-reader.summer-f86.workers.dev';
const SOURCE = 'https://www.69shuba.com';
const CHANNEL = 'slow-reader-browser-v1';
const chapter = SOURCE + '/txt/88724/39943182';
const request = (action, values = {}) => ({ channel: CHANNEL, direction: 'request', id: randomUUID(), action, ...values });
function context(extra = {}) {
  const context = vm.createContext({ URL, TextDecoder, TextEncoder, Uint8Array, AbortController, setTimeout, clearTimeout,
    console, crypto: { randomUUID }, ...extra });
  vm.runInContext(files['bridge-core.js'], context);
  return context;
}
function listenerApi() {
  let fn;
  return { addListener(value) { fn = value; }, get listener() { return fn; } };
}
function invoke(listener, data, sender) {
  return new Promise((resolve, reject) => {
    try {
      const keep = listener(data, sender, resolve);
      if (keep === false) resolve(undefined);
    } catch (error) { reject(error); }
  });
}
function background() {
  const onMessage = listenerApi(), onRemoved = listenerApi();
  const values = {}, tabs = new Map([[5, { id: 5, url: SOURCE + '/book/88724/' }]]);
  const calls = [], storageCalls = [];
  const chrome = {
    runtime: { id: 'test-extension', onMessage, getManifest: () => ({ version: '1.0.0' }) },
    storage: { session: {
      async get(key) { return { [key]: values[key] }; },
      async set(data) { storageCalls.push(data); Object.assign(values, data); },
      async remove(key) { delete values[key]; },
    } },
    tabs: { onRemoved,
      async get(id) { if (!tabs.has(id)) throw Error('closed'); return tabs.get(id); },
      async query() { return [...tabs.values()]; },
      async create(data) { const tab = { id: 6, url: data.url }; tabs.set(tab.id, tab); return tab; },
      async update(id, data) { calls.push({ update: id, data }); return tabs.get(id); },
      async sendMessage(tabId, data, options) {
        calls.push({ tabId, data, options });
        return data.action === 'cancel' ? { result: { cancelled: true } }
          : { result: { url: data.url, text: '<html><h1>公开章节</h1></html>', status: 200, contentType: 'text/html; charset=utf-8' } };
      },
    },
  };
  const env = context({ chrome, importScripts() {} });
  vm.runInContext(files['background.js'], env);
  const sender = { id: 'test-extension', frameId: 0, url: READER + '/sources', tab: { id: 1, url: READER + '/sources' } };
  return { env, chrome, sender, tabs, values, calls, storageCalls, send: (data, override = {}) => invoke(onMessage.listener, data, { ...sender, ...override }) };
}
function source({ html = '<!doctype html><html><head><title>公开章节</title></head><body><div class="txtnav"><h1>第一章</h1>正文</div></body></html>', url = chapter, fetcher } = {}) {
  const { document } = parseHTML(html);
  const onMessage = listenerApi();
  const window = {};
  window.top = window;
  const env = context({ window, document, location: new URL(url), chrome: { runtime: { id: 'test-extension', onMessage } },
    fetch: fetcher || (() => { throw Error('unexpected fetch'); }),
    DOMParser: class { parseFromString(value) { return parseHTML(value).document; } } });
  vm.runInContext(files['source.js'], env);
  return { env, send: data => invoke(onMessage.listener, { channel: CHANNEL, owner: randomUUID(), ...data }, { id: 'test-extension' }), listener: onMessage.listener };
}

test('extension manifest limits hosts and has no cookie, scripting or broad tabs permission', async () => {
  const manifest = JSON.parse(await readFile(new URL('browser-extension/manifest.json', root), 'utf8'));
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.deepEqual(manifest.host_permissions, [SOURCE + '/*', READER + '/*']);
  assert.equal(manifest.manifest_version, 3);
  for (const text of Object.values(files)) {
    assert.doesNotMatch(text, /document\.cookie|chrome\.cookies|localStorage|sessionStorage|eval\s*\(|new Function\s*\(/);
    new vm.Script(text);
  }
});

test('core rejects other hosts, credentials, login, account, query, hash and private paths', () => {
  const core = context().SlowReaderHelperCore;
  for (const url of [SOURCE + '/', SOURCE + '/book/88724.htm', SOURCE + '/book/88724/', chapter]) assert.equal(core.publicUrl(url).href, url);
  for (const url of ['http://www.69shuba.com/', 'https://69shuba.com/', 'https://evil.test/', SOURCE + '/login.php', SOURCE + '/modules/article/bookcase.php',
    SOURCE + '/book/88724/?token=value', SOURCE + '/book/88724/#x', 'https://' + 'name' + ':' + 'dummy' + '@www.69shuba.com/', SOURCE + ':444/', SOURCE + '/txt/1/2/../3']) {
    assert.throws(() => core.publicUrl(url), { code: 'UNSAFE_URL' }, url);
  }
  const leaked = core.serializedError({ code: 'ACCESS_RESTRICTED', message: 'blocked', details: { accessUrl: 'https://evil.test/', cookie: 'secret' } });
  assert.equal(leaked.details, undefined);
});

test('core accepts only the explicit bridge envelope and UUID identifiers', () => {
  const core = context().SlowReaderHelperCore;
  assert.equal(core.validRequest(request('status')), true);
  assert.equal(core.validRequest(request('read', { url: chapter })), true);
  for (const value of [request('read'), request('status', { url: chapter }), request('status', { cookie: 'secret' }), request('cookie'),
    request('cancel', { targetId: 'bad' }), { ...request('status'), id: '__proto__' }, { ...request('status'), direction: 'response' }]) {
    assert.equal(core.validRequest(value), false);
  }
});

test('core decodes GBK/header/meta correctly and rejects invalid encoding', () => {
  const core = context().SlowReaderHelperCore;
  const bytes = new Uint8Array([...Buffer.from('<html><meta charset="gbk"><h1>'), 0xd6, 0xd0, 0xce, 0xc4, ...Buffer.from('</h1></html>')]);
  assert.match(core.decodeHtml(bytes, 'text/html'), /中文/);
  assert.match(core.decodeHtml(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]), 'text/html; charset=GB2312'), /中文/);
  assert.equal(core.decodeHtml(new TextEncoder().encode('中文'), 'text/html; charset=utf-8'), '中文');
  assert.throws(() => core.decodeHtml(new Uint8Array([0xff]), 'text/html; charset=utf-8'), { code: 'UNSUPPORTED_ENCODING' });
  assert.throws(() => core.decodeHtml(bytes, 'text/html; charset=windows-1251'), { code: 'UNSUPPORTED_ENCODING' });
});

test('reader bridge ignores other origins, windows, iframes and invalid envelopes', async () => {
  let listener;
  const outputs = [], sends = [];
  const window = { addEventListener(type, fn) { listener = fn; }, postMessage(data, origin) { outputs.push({ data, origin }); } };
  window.top = window;
  const env = context({ window, location: new URL(READER), chrome: { runtime: { async sendMessage(data) { sends.push(data); return { result: { installed: true } }; } } } });
  vm.runInContext(files['reader.js'], env);
  const data = request('status');
  await listener({ source: {}, origin: READER, data });
  await listener({ source: window, origin: 'https://evil.test', data });
  await listener({ source: window, origin: READER, data: { ...data, id: 'bad' } });
  assert.equal(sends.length, 0);
  await listener({ source: window, origin: READER, data });
  assert.equal(sends.length, 1);
  assert.equal(outputs[0].origin, READER);
  assert.equal(outputs[0].data.direction, 'response');
  assert.equal(outputs[0].data.id, data.id);
  await listener({ source: window, origin: READER, data: request('read', { url: SOURCE + '/login.php' }) });
  assert.equal(sends.length, 1);
  assert.equal(outputs.at(-1).data.error.code, 'UNSAFE_URL');
});

test('background binds sender origin/frame and preserves only connection pairing', async () => {
  const h = background();
  for (const sender of [{ frameId: 2 }, { id: 'other-extension' }, { url: 'https://evil.test/' }, { tab: { id: 1, url: 'https://evil.test/' } }]) {
    assert.equal((await h.send(request('connect'), sender)).error.code, 'INVALID_REQUEST');
  }
  assert.equal(h.calls.length, 0);
  assert.equal((await h.send(request('status'))).result.connected, false);
  const connected = await h.send(request('connect'));
  assert.equal(connected.result.connected, true);
  assert.equal(connected.result.sourceUrl, SOURCE + '/book/88724/');
  const pair = h.values['reader-pair:1'];
  assert.deepEqual(Object.keys(pair).sort(), ['owner', 'sourceTabId']);
  assert.equal((await h.send(request('read', { url: chapter }))).result.url, chapter);
  const other = await h.send(request('read', { url: chapter }), { tab: { id: 2, url: READER + '/book' } });
  assert.equal(other.error.code, 'BROWSER_DISCONNECTED');
  assert.equal(h.storageCalls.length, 1);
  const disconnected = await h.send(request('disconnect'));
  assert.equal(disconnected.result.connected, false);
  assert.equal((await h.send(request('read', { url: chapter }))).error.code, 'BROWSER_DISCONNECTED');
});

test('background invalidates a source tab navigated away and refuses unsafe reads', async () => {
  const h = background();
  await h.send(request('connect'));
  const before = h.calls.length;
  assert.equal((await h.send(request('read', { url: SOURCE + '/login.php' }))).error.code, 'UNSAFE_URL');
  assert.equal(h.calls.length, before);
  h.tabs.set(5, { id: 5, url: 'https://evil.test/' });
  assert.equal((await h.send(request('read', { url: chapter }))).error.code, 'BROWSER_DISCONNECTED');
});

test('background cancellation is reader scoped and stale read does not return content', async () => {
  const h = background();
  await h.send(request('connect'));
  let resolveRead;
  h.chrome.tabs.sendMessage = async (tabId, data) => {
    h.calls.push({ tabId, data });
    if (data.action === 'cancel') return { result: { cancelled: true } };
    return new Promise(resolve => { resolveRead = resolve; });
  };
  const read = request('read', { url: chapter });
  const pending = h.send(read);
  while (!resolveRead) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.send(request('cancel', { targetId: read.id }), { tab: { id: 2, url: READER + '/book' } })).result.cancelled, false);
  assert.equal((await h.send(request('cancel', { targetId: read.id }))).result.cancelled, true);
  resolveRead({ result: { url: chapter, text: '<html>public</html>', status: 200, contentType: 'text/html; charset=utf-8' } });
  assert.equal((await pending).error.code, 'ABORTED');
});

test('source snapshot strips executable, form and personalized bookcase nodes', async () => {
  const h = source({ html: '<html><head><title>公开章节</title><meta charset="GBK"></head><body><div class="register">用户</div><a id="bookcase">书签</a><form><input value="secret"></form><script>secret()</script><div class="txtnav" onclick="secret()"><h1>第1章</h1>中文正文</div></body></html>' });
  const response = await h.send({ action: 'read', id: randomUUID(), url: chapter });
  assert.equal(response.result.contentType, 'text/html; charset=utf-8');
  assert.match(response.result.text, /中文正文/);
  assert.doesNotMatch(response.result.text, /secret|onclick|GBK|书签|用户/);
});

test('chapter snapshot sends only minimal prose and never sends page or attribute secrets', async () => {
  const h = source({ html: '<html data-user-token="root-secret"><head><title>account-title-secret</title><meta name="csrf-token" content="meta-secret"></head>' +
    '<body><aside>outside-secret</aside><a href="/logout?token=outer-query-secret">logout-label-secret</a>' +
    '<div class="txtnav" data-user-token="region-secret" nonce="nonce-secret"><h1 title="heading-secret">第1章 正文</h1>' +
    '<div class="txtinfo">private-author-secret</div><div id="txtright">advert-secret</div>' +
    '<p data-token="paragraph-secret">第一段<br>换行<strong id="data-secret">加粗文字</strong></p>' +
    '<a href="/logout?token=inner-query-secret">inner-account-secret</a><span hidden>hidden-secret</span>' +
    '<meta name="csrf-token" content="nested-meta-secret"><a href="/txt/88724/39943183" data-user-token="link-secret">下一章</a>' +
    '</div></body></html>' });
  const response = await h.send({ action: 'read', id: randomUUID(), url: chapter });
  assert.equal(response.error, undefined);
  assert.doesNotMatch(response.result.text, /secret|csrf|data-|nonce|logout|account/);
  const document = parseHTML(response.result.text).document;
  assert.equal(document.querySelector('title').textContent, '第1章 正文');
  assert.equal(document.querySelector('.txtnav h1').textContent, '第1章 正文');
  assert.equal(document.querySelectorAll('p br').length, 1);
  assert.equal(document.querySelector('p strong').textContent, '加粗文字');
  assert.equal(document.querySelector('a').getAttribute('href'), SOURCE + '/txt/88724/39943183');
  assert.deepEqual([...document.querySelectorAll('*')].flatMap(node => [...node.attributes].map(attribute => attribute.name)).sort(), ['charset', 'class', 'href']);
});

test('catalog snapshot preserves public chapter order and drops unrelated private navigation', async () => {
  const bookUrl = SOURCE + '/book/88724/';
  const h = source({ url: bookUrl, html: '<html><head><meta name="csrf-token" content="meta-secret"></head><body><div>outside-secret</div>' +
    '<nav><a href="/logout?token=query-secret">account-secret</a><a href="https://evil.test/txt/1/2">external-secret</a></nav>' +
    '<div id="catalog" data-user-token="catalog-secret"><h1><a href="/book/88724.htm" title="heading-secret">公开目录最新章节</a></h1>' +
    '<ul><li data-id="private-secret"><a href="/txt/88724/39943182" onclick="event-secret">第1章</a></li>' +
    '<li><a href="/txt/88724/39943183" data-token="link-secret">第2章</a></li>' +
    '</ul><div>catalog-extra-secret</div></div></body></html>' });
  const response = await h.send({ action: 'read', id: randomUUID(), url: bookUrl });
  assert.equal(response.error, undefined);
  assert.doesNotMatch(response.result.text, /secret|csrf|data-|onclick|logout|evil/);
  const document = parseHTML(response.result.text).document;
  assert.equal(document.querySelector('#catalog h1 a').getAttribute('href'), SOURCE + '/book/88724.htm');
  assert.deepEqual([...document.querySelectorAll('#catalog li a')].map(node => [node.textContent, node.getAttribute('href')]),
    [['第1章', chapter], ['第2章', SOURCE + '/txt/88724/39943183']]);
  assert.deepEqual([...document.querySelectorAll('*')].flatMap(node => [...node.attributes].map(attribute => attribute.name)).sort(), ['charset', 'href', 'href', 'href', 'id']);
});

test('catalog fails closed for hidden, empty, private or different-book entries without reindexing', async () => {
  const bookUrl = SOURCE + '/book/88724/';
  for (const badItem of [
    '<li hidden><a href="/txt/88724/39943184">隐藏项</a></li>',
    '<li style="display:none"><a href="/txt/88724/39943184">隐藏项</a></li>',
    '<li><a href="/txt/88724/39943184" aria-hidden="true">隐藏项</a></li>',
    '<li><a href="/txt/88724/39943184"> </a></li>',
    '<li><a href="/logout?token=query-secret">账户</a></li>',
    '<li><a href="https://evil.test/txt/88724/39943184">外站</a></li>',
    '<li><a href="/txt/123/39943184">别的作品</a></li>',
    '<li><a href="/book/88724/">目录导航</a></li>',
  ]) {
    const h = source({ url: bookUrl, html: '<html><body><div id="catalog"><h1><a href="/book/88724.htm">本书</a></h1><ul>' +
      '<li><a href="/txt/88724/39943182">第1章</a></li>' + badItem + '<li><a href="/txt/88724/39943183">第2章</a></li></ul></div></body></html>' });
    const response = await h.send({ action: 'read', id: randomUUID(), url: bookUrl });
    assert.equal(response.error.code, 'UPSTREAM_FORMAT');
    assert.equal(response.result, undefined);
    assert.match(response.error.message, /未跳过条目/);
  }
});

test('catalog minimal document retains all 1543 original ordered public entries', async () => {
  const bookUrl = SOURCE + '/book/88724/';
  const entries = Array.from({ length: 1543 }, (_, index) => '<li data-num="' + index + '"><a href="/txt/88724/' + (39943182 + index) + '">第' + (index + 1) + '项</a></li>').join('');
  const h = source({ url: bookUrl, html: '<html><body><div id="catalog"><h1><a href="/book/88724.htm">本书</a></h1><ul>' + entries + '</ul></div></body></html>' });
  const response = await h.send({ action: 'read', id: randomUUID(), url: bookUrl });
  assert.equal(response.error, undefined);
  const links = [...parseHTML(response.result.text).document.querySelectorAll('#catalog li a')];
  assert.equal(links.length, 1543);
  assert.deepEqual([0, 99, 199, 1542].map(index => links[index].textContent), ['第1项', '第100项', '第200项', '第1543项']);
});

test('source refuses pages missing the requested public parsing region', async () => {
  for (const url of [SOURCE + '/', SOURCE + '/book/88724/', chapter]) {
    const h = source({ url, html: '<html><head><title>private-title-secret</title></head><body>outside-secret</body></html>' });
    const response = await h.send({ action: 'read', id: randomUUID(), url });
    assert.equal(response.error.code, 'UPSTREAM_FORMAT');
    assert.equal(response.result, undefined);
    assert.doesNotMatch(JSON.stringify(response), /secret/);
  }
});

test('minimal snapshot refuses unverified pagination before dropping its controls', async () => {
  for (const [url, html] of [
    [chapter, '<html><body><div class="txtnav"><h1>第1章</h1>部分正文</div><nav><a href="/txt/88724/39943182?p=2">下一页</a></nav></body></html>'],
    [SOURCE + '/book/88724/', '<html><body><div id="catalog"><h1><a href="/book/88724.htm">目录</a></h1><li><a href="/txt/88724/39943182">第1章</a></li></div><div id="pages"><select><option>1</option><option>2</option></select></div></body></html>'],
  ]) {
    const h = source({ url, html });
    const response = await h.send({ action: 'read', id: randomUUID(), url });
    assert.equal(response.error.code, 'UPSTREAM_FORMAT');
    assert.match(response.error.message, /分页/);
    assert.equal(response.result, undefined);
  }
});

test('source refuses challenge DOM before sanitization and blocked upstream fetch', async () => {
  const challenged = source({ html: '<html><head><title>请稍候…</title></head><body><div id="cf-chl-widget">验证</div></body></html>' });
  const denied = await challenged.send({ action: 'read', id: randomUUID(), url: chapter });
  assert.equal(denied.error.code, 'ACCESS_RESTRICTED');
  assert.equal(denied.error.details.accessUrl, chapter);
  assert.equal(denied.error.details.provider, 'cloudflare');
  const fetched = source({ url: SOURCE + '/', fetcher: async (url, options) => {
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.redirect, 'error');
    return new Response('<html>blocked</html>', { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' } });
  } });
  assert.equal((await fetched.send({ action: 'read', id: randomUUID(), url: chapter })).error.code, 'ACCESS_RESTRICTED');
});

test('source bounds bytes and supports cancellation during streaming', async () => {
  const large = source({ url: SOURCE + '/', fetcher: async () => new Response('x', { headers: { 'content-type': 'text/html', 'content-length': String(2 * 1024 * 1024 + 1) } }) });
  assert.equal((await large.send({ action: 'read', id: randomUUID(), url: chapter })).error.code, 'PAGE_TOO_LARGE');
  let signal;
  const h = source({ url: SOURCE + '/', fetcher: (url, options) => {
    signal = options.signal;
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  } });
  const id = randomUUID(), owner = randomUUID();
  const pending = invoke(h.listener, { channel: CHANNEL, action: 'read', id, owner, url: chapter }, { id: 'test-extension' });
  const cancel = await invoke(h.listener, { channel: CHANNEL, action: 'cancel', id: randomUUID(), owner, targetId: id }, { id: 'test-extension' });
  assert.equal(cancel.result.cancelled, true);
  assert.equal(signal.aborted, true);
  assert.equal((await pending).error.code, 'ABORTED');
});

test('ZIP builder is deterministic and contains exactly the reviewed extension files', async () => {
  execFileSync(process.execPath, ['scripts/build-browser-extension.mjs'], { cwd: new URL('../', import.meta.url) });
  const first = await readFile(new URL('src/browser-extension-package.js', root), 'utf8');
  execFileSync(process.execPath, ['scripts/build-browser-extension.mjs'], { cwd: new URL('../', import.meta.url) });
  assert.equal(await readFile(new URL('src/browser-extension-package.js', root), 'utf8'), first);
  const data = Buffer.from(first.match(/browserExtensionBase64 = "([^"]+)"/)[1], 'base64');
  let offset = 0;
  const names = [];
  while (data.readUInt32LE(offset) === 0x04034b50) {
    const length = data.readUInt32LE(offset + 18), nameLength = data.readUInt16LE(offset + 26), extraLength = data.readUInt16LE(offset + 28);
    const name = data.subarray(offset + 30, offset + 30 + nameLength).toString();
    const start = offset + 30 + nameLength + extraLength;
    assert.deepEqual(data.subarray(start, start + length), await readFile(new URL('browser-extension/' + name, root)));
    names.push(name);
    offset = start + length;
  }
  assert.deepEqual(names, ['manifest.json', 'bridge-core.js', 'background.js', 'reader.js', 'source.js', 'README.md']);
  assert.equal(data.readUInt32LE(offset), 0x02014b50);
});
