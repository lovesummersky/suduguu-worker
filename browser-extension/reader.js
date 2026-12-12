(() => {
  'use strict';
  const core = globalThis.SlowReaderHelperCore;
  if (window !== window.top || location.origin !== core.READER_ORIGIN) return;
  const pending = new Set();
  window.addEventListener('message', async event => {
    if (event.source !== window || event.origin !== core.READER_ORIGIN || !core.validRequest(event.data)) return;
    const data = event.data;
    if (pending.has(data.id) || pending.size >= 16) return;
    pending.add(data.id);
    let response;
    try {
      if (data.action === 'read' || (data.action === 'connect' && data.url !== undefined)) core.publicUrl(data.url);
      response = await chrome.runtime.sendMessage(data);
      if (!response || typeof response !== 'object') throw core.error('BROWSER_NOT_READY', '浏览器助手没有响应，请重新连接。');
    } catch (error) { response = { error: core.serializedError(error) }; }
    finally { pending.delete(data.id); }
    window.postMessage({ channel: core.CHANNEL, direction: 'response', id: data.id, ...response }, core.READER_ORIGIN);
  });
})();
