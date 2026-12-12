'use strict';
importScripts('bridge-core.js');
const core = globalThis.SlowReaderHelperCore;
const active = new Map();
const keyFor = tabId => 'reader-pair:' + tabId;
const info = (connected, sourceUrl) => ({ installed: true, version: chrome.runtime.getManifest().version, connected, origin: core.SOURCE_ORIGIN, ...(sourceUrl ? { sourceUrl } : {}) });
async function pairFor(tabId) {
  const key = keyFor(tabId);
  const pair = (await chrome.storage.session.get(key))[key];
  if (!pair || !Number.isInteger(pair.sourceTabId) || !core.ID.test(pair.owner || '')) return null;
  try {
    const tab = await chrome.tabs.get(pair.sourceTabId);
    core.publicUrl(tab.url);
    return { ...pair, url: tab.url };
  } catch { await chrome.storage.session.remove(key); return null; }
}
async function cancelOwned(readerTabId) {
  const pending = [...active.values()].filter(item => item.readerTabId === readerTabId);
  for (const item of pending) {
    item.cancelled = true;
    chrome.tabs.sendMessage(item.sourceTabId, { channel: core.CHANNEL, action: 'cancel', id: crypto.randomUUID(), targetId: item.id, owner: item.owner }, { frameId: 0 }).catch(() => {});
  }
}
async function handle(data, sender) {
  if (!core.validRequest(data) || sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
      !Number.isInteger(sender.tab?.id) || !core.readerUrl(sender.url) || !core.readerUrl(sender.tab.url)) {
    throw core.error('INVALID_REQUEST', '浏览器助手拒绝了来自其他页面或框架的请求。');
  }
  const readerTabId = sender.tab.id;
  if (data.action === 'status') {
    const pair = await pairFor(readerTabId);
    return info(Boolean(pair), pair?.url);
  }
  if (data.action === 'disconnect') {
    await cancelOwned(readerTabId);
    await chrome.storage.session.remove(keyFor(readerTabId));
    return info(false);
  }
  if (data.action === 'connect') {
    const requested = core.publicUrl(data.url || core.SOURCE_ORIGIN + '/');
    await cancelOwned(readerTabId);
    const existing = await chrome.tabs.query({ url: core.SOURCE_ORIGIN + '/*' });
    const tab = existing.find(tab => { try { core.publicUrl(tab.url); return true; } catch { return false; } }) ||
      await chrome.tabs.create({ url: requested.href, active: true });
    await chrome.tabs.update(tab.id, { active: true });
    const pair = { sourceTabId: tab.id, owner: crypto.randomUUID() };
    await chrome.storage.session.set({ [keyFor(readerTabId)]: pair });
    return info(true, tab.url || requested.href);
  }
  if (data.action === 'cancel') {
    const item = active.get(readerTabId + ':' + data.targetId);
    if (item) {
      item.cancelled = true;
      await chrome.tabs.sendMessage(item.sourceTabId, { channel: core.CHANNEL, action: 'cancel', id: data.id, targetId: data.targetId, owner: item.owner }, { frameId: 0 }).catch(() => {});
    }
    return { cancelled: Boolean(item) };
  }
  const url = core.publicUrl(data.url);
  const pair = await pairFor(readerTabId);
  if (!pair) throw core.error('BROWSER_DISCONNECTED', '请先点击“连接69书吧”，并保留原站标签页。');
  const requestKey = readerTabId + ':' + data.id;
  if (active.has(requestKey) || active.size >= 8 || [...active.values()].filter(item => item.readerTabId === readerTabId).length >= 2) {
    throw core.error('BROWSER_BUSY', '浏览器助手正在读取，请稍后重试。');
  }
  const item = { readerTabId, sourceTabId: pair.sourceTabId, owner: pair.owner, id: data.id, cancelled: false };
  active.set(requestKey, item);
  let timer;
  try {
    let response;
    try {
      response = await Promise.race([
        chrome.tabs.sendMessage(pair.sourceTabId, { channel: core.CHANNEL, action: 'read', id: data.id, owner: pair.owner, url: url.href }, { frameId: 0 }),
        new Promise((resolve, reject) => { timer = setTimeout(() => {
          chrome.tabs.sendMessage(item.sourceTabId, { channel: core.CHANNEL, action: 'cancel', id: crypto.randomUUID(), targetId: item.id, owner: item.owner }, { frameId: 0 }).catch(() => {});
          reject(core.error('BROWSER_TIMEOUT', '浏览器助手读取超时，请检查原站后重试。'));
        }, 27_000); }),
      ]);
    } catch (error) {
      if (error?.code === 'BROWSER_TIMEOUT') throw error;
      throw core.error('BROWSER_NOT_READY', '原站标签页尚未就绪。请刷新69书吧和阅读器，再点击连接。');
    }
    if (item.cancelled) throw core.error('ABORTED', '读取已取消。');
    // A disconnected/replaced session cannot complete an older read.
    const current = await pairFor(readerTabId);
    if (!current || current.owner !== item.owner) throw core.error('BROWSER_DISCONNECTED', '浏览器连接已更改，请重试读取。');
    if (response?.error) throw response.error;
    const result = response?.result;
    if (!result || result.url !== url.href || typeof result.text !== 'string' || result.status !== 200 ||
        result.contentType !== 'text/html; charset=utf-8' || new TextEncoder().encode(result.text).byteLength > core.MAX_BYTES) {
      throw core.error('UPSTREAM_FORMAT', '浏览器助手返回了无效网页，未交给阅读器。');
    }
    return result;
  } finally { clearTimeout(timer); active.delete(requestKey); }
}
chrome.runtime.onMessage.addListener((data, sender, sendResponse) => {
  handle(data, sender).then(result => sendResponse({ result })).catch(error => sendResponse({ error: core.serializedError(error) }));
  return true;
});
chrome.tabs.onRemoved.addListener(tabId => {
  cancelOwned(tabId).catch(() => {});
  chrome.storage.session.remove(keyFor(tabId)).catch(() => {});
  // Source-tab pairs are invalidated lazily by pairFor(), without storing history.
});
