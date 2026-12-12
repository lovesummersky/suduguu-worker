export const sourcesHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="theme-color" content="#f7f3ec">
  <meta name="description" content="寻找真实的玄幻、仙侠与修仙小说，管理自定义书源，逐章检查正文质量。">
  <title>玄幻修仙书房 · 慢读</title>
  <link rel="stylesheet" href="/sources.css">
</head>
<body>
  <a class="skip-link" href="#main">跳到主要内容</a>
  <header class="topbar"><div class="top-inner">
    <a class="brand" href="/" aria-label="慢读首页"><span class="brand-mark" aria-hidden="true">读</span><span>慢读</span></a>
    <nav class="site-nav" aria-label="主导航"><a id="nav-discover" href="/?genre=修仙">玄幻修仙</a><a id="nav-manage" href="/sources" aria-current="page">书源管理</a></nav>
    <span class="local-note"><span class="status-dot" aria-hidden="true"></span>书源保存在此设备</span>
    <a class="back-home" href="/?genre=修仙">去找修仙小说 <span aria-hidden="true">↗</span></a>
  </div></header>
  <main class="layout" id="main">
    <section class="page-intro" aria-labelledby="page-title">
      <div><p class="eyebrow">FIND YOUR NEXT CULTIVATION STORY</p><h1 id="page-title">山海之间，再赴一场修行<span>。</span></h1><p class="intro-copy">从玄幻与仙侠分类寻找真实作品。选一本喜欢的，打开目录，也看看正文是否读得顺畅。</p></div>
      <div class="intro-art" aria-hidden="true"><div class="art-book art-book-one"><span>故事的<br>来处</span></div><div class="art-book art-book-two"></div><span class="art-spark">✳</span></div>
    </section>
    <div class="workspace-tabs" role="tablist" aria-label="书源功能">
      <button id="tab-manage" class="workspace-tab active" role="tab" aria-selected="true" aria-controls="panel-manage" data-tab="manage"><span aria-hidden="true">▤</span> 我的书源 <span class="tab-count" id="source-count">0</span></button>
      <button id="tab-search" class="workspace-tab" role="tab" aria-selected="false" aria-controls="panel-search" tabindex="-1" data-tab="search"><span aria-hidden="true">⌕</span> 分类找书</button>
      <button id="tab-check" class="workspace-tab" role="tab" aria-selected="false" aria-controls="panel-check" tabindex="-1" data-tab="check"><span aria-hidden="true">✓</span> 质量检测</button>
    </div>
    <div class="book-page-heading" id="book-page-heading" hidden><a class="text-button" href="/?genre=修仙">← 返回找书</a><h1>作品阅读</h1><div class="book-page-actions"><button class="text-button" id="book-page-directory" type="button" disabled>返回作品目录</button><a class="text-button" href="/sources">管理书源 →</a></div></div>
    <div id="global-notice" class="notice" role="status" hidden></div>
    <details id="browser-assist" class="browser-assist">
      <summary>69书吧 · 浏览器辅助读取 <span id="browser-connection-badge">未连接</span></summary>
      <div class="browser-assist-body"><p>原站能打开，但服务器读取受限时，可通过当前电脑的浏览器读取公开目录与正文。需要在打开本站的同一个 Chrome 或 Edge 中安装助手，并保留69书吧标签页。</p>
        <ol><li><a href="/browser-helper.zip" download="slow-reader-browser-helper.zip">下载浏览器助手 ZIP</a>，解压到固定文件夹。</li><li>打开浏览器“扩展程序 → 管理扩展”，启用“开发人员模式”，点击“加载已解压的扩展程序”，选择解压后的文件夹。</li><li>刷新本站，点击下方“连接并添加69书吧”。原站打开后返回本站，再打开作品链接或运行检测。</li></ol>
        <div class="browser-assist-actions"><button id="browser-connect" class="button button-secondary" type="button">连接并添加69书吧</button><button id="browser-disconnect" class="text-button" type="button" hidden>断开连接</button><a href="https://www.69shuba.com/" target="_blank" rel="noopener noreferrer" class="text-button">去原站找书 ↗</a></div>
        <p id="browser-assist-status" class="request-status" role="status">助手仅适配69书吧的公开作品与章节；遇到访问验证会停止并提示，不会自动完成验证码。手机浏览器暂不支持此助手。</p>
      </div>
    </details>
    <section id="panel-manage" role="tabpanel" aria-labelledby="tab-manage">
      <div class="manage-layout">
        <div>
          <div class="section-toolbar"><div><h2>我的书源</h2><p id="source-summary">正在读取书源…</p></div><div class="button-group"><button class="button button-quiet" id="export-all">导出书源 <span aria-hidden="true">↓</span></button><button class="button button-primary" id="add-source"><span aria-hidden="true">＋</span> 添加书源</button></div></div>
          <div id="source-list" class="source-list" aria-live="polite"></div>
          <button id="restore-builtin" class="text-button restore-button">恢复内置书源</button>
        </div>
        <aside class="source-aside">
          <section class="guide-card"><div class="guide-icon" aria-hidden="true">✧</div><p class="eyebrow">A GOOD PLACE TO START</p><h2>书源，是故事的入口。</h2><p>添加你信任的书源，用关键词找书，再打开目录开始阅读。</p><ol class="guide-steps"><li><span>01</span><div><strong>添加书源</strong><p>输入网站识别，或导入已有 JSON</p></div></li><li><span>02</span><div><strong>找到作品</strong><p>搜索书名、作者与关键词</p></div></li><li><span>03</span><div><strong>检查再读</strong><p>逐章核验正文，不把缺章算通过</p></div></li></ol><button class="text-button" id="show-template">查看自定义书源格式 <span aria-hidden="true">↗</span></button></section>
          <p class="aside-note"><span aria-hidden="true">⌘</span> 配置只保存在当前浏览器。换设备前，可以先导出一份。</p>
        </aside>
      </div>
    </section>
    <section id="panel-search" role="tabpanel" aria-labelledby="tab-search" hidden>
      <div class="section-toolbar"><div><h2>下一段修行，从这里开始。</h2><p>分类与搜索结果实时来自所选书源，打开作品后读取真实目录。</p></div></div>
      <div class="search-panel panel">
        <div class="genre-discovery" aria-label="玄幻修仙分类快捷入口"><div class="genre-discovery-heading"><span class="eyebrow">EXPLORE REAL STORIES</span><span class="genre-source-label">九霄中文网 · 实时分类</span></div><div class="genre-shortcuts"><button class="genre-shortcut" type="button" data-discover-genre="修仙" aria-pressed="false" disabled><span>修仙</span><small>寻道 · 飞升 · 仙侠分类</small></button><button class="genre-shortcut" type="button" data-discover-genre="玄幻" aria-pressed="false" disabled><span>玄幻</span><small>异世 · 神通 · 玄幻分类</small></button><button class="genre-shortcut" type="button" data-discover-genre="仙侠" aria-pressed="false" disabled><span>仙侠</span><small>山海 · 江湖 · 仙侠分类</small></button></div><p id="discovery-note" class="discovery-note">修仙入口对应九霄的“仙侠”分类；其他书源可按关键词搜索。结果中的作品、章节与更新时间均以上游实际返回为准。</p><div id="discovery-unavailable" class="discovery-unavailable" hidden><p id="discovery-unavailable-message"></p><button id="discovery-manage" class="text-button" type="button">前往管理书源 →</button></div></div>
        <form id="search-form" class="search-form"><div class="field source-select-field"><label for="search-source">选择书源</label><select id="search-source" required></select></div><div class="field query-field"><label for="search-query">书名、作者或关键词</label><input id="search-query" type="search" placeholder="输入你想找的故事…" required maxlength="200" autocomplete="off"></div><button class="button button-primary" type="submit" id="search-submit">搜索作品 <span aria-hidden="true">↗</span></button></form>
        <details class="direct-open"><summary>已经有作品链接？直接打开</summary><form id="direct-book-form"><label class="sr-only" for="direct-book-url">作品 URL</label><input id="direct-book-url" type="url" placeholder="https://… 作品详情或系列链接" required><button class="button button-secondary" type="submit">打开作品</button></form></details>
      </div>
      <div id="search-status" class="request-status" role="status" aria-live="polite"></div>
      <div id="search-results" class="search-results"></div>
      <div id="search-pagination" class="pagination" hidden><button class="button button-secondary" id="search-prev">← 上一页</button><span id="search-page-label"></span><button class="button button-secondary" id="search-next">下一页 →</button></div>
      <div id="book-detail" class="book-detail" hidden></div>
      <section id="reader" class="reader" aria-label="正文阅读" hidden>
        <div class="reader-toolbar"><button id="back-to-book" class="text-button">← 返回目录</button><div class="reader-settings"><span id="reader-position"></span><button class="reader-tool" id="font-smaller" aria-label="缩小正文字体">A−</button><button class="reader-tool" id="font-larger" aria-label="放大正文字体">A＋</button><button class="reader-tool" id="reader-theme" aria-label="切换夜间阅读" aria-pressed="false">◐</button></div></div>
        <article class="reader-paper"><p class="reader-book-name" id="reader-book-name"></p><h2 id="reader-title"></h2><div id="reader-meta" class="reader-meta"></div><div id="reader-status" class="request-status" role="status"></div><div id="reader-content" class="reader-content"></div></article>
        <div class="reader-navigation"><button class="button button-secondary" id="reader-prev">← 上一章</button><button class="button button-secondary" id="reader-directory">目录</button><button class="button button-primary" id="reader-next">下一章 →</button></div>
      </section>
    </section>
    <section id="panel-check" role="tabpanel" aria-labelledby="tab-check" hidden>
      <div class="section-toolbar"><div><h2>好书源，逐章见真章。</h2><p>针对同一部真实作品，核验第 1、100、200 章返回的正文。</p></div><span class="subtle-badge">严格检测 · 三章全部通过</span></div>
      <div class="check-layout"><div><form id="check-form" class="panel check-form"><div class="field"><label for="check-source">检测书源</label><select id="check-source" required></select></div><div class="field"><label for="check-book-url">真实作品 URL</label><input id="check-book-url" type="url" placeholder="粘贴有完整目录的作品或系列链接" required><p class="field-help">也可以在搜索结果中，点击“检测此作品”。</p></div><div class="check-form-actions"><button class="button button-primary" id="check-submit" type="submit">开始逐章检测 <span aria-hidden="true">↗</span></button><button class="button button-quiet" id="check-cancel" type="button" hidden>停止检测</button></div></form><div id="check-progress" class="check-progress" role="status" aria-live="polite" hidden></div><div id="check-results" class="check-results"></div></div><aside class="criteria-card"><p class="eyebrow">WHAT WE CHECK</p><h3>每一章，都有明确标准。</h3><ul><li><span aria-hidden="true">✓</span><div><strong>章节真实存在</strong><p>按原目录的第 1、100、200 章核验；缺章即未通过。</p></div></li><li><span aria-hidden="true">✓</span><div><strong>正文超过 1,000 个非空白字符</strong><p>按 Unicode 码点统计，空白、控制字符（Cc）与不可见格式字符（Cf）不计；1,000 个有效字符整也不通过。</p></div></li><li><span aria-hidden="true">✓</span><div><strong>检查正文可读性</strong><p>检查可读字符、乱码、异常字符、登录页与访问限制。</p></div></li></ul><p class="criteria-foot">可读性属于启发式检查，不能验证设备字体或全文完整。结果仅代表本次作品的指定三章；网站访问限制会如实标明。</p></aside></div>
    </section>
    <footer class="footer"><span>慢读 · 把时间还给故事</span><span>书源有来处，阅读更安心。 · <a href="/demo">界面演示</a></span></footer>
  </main>
  <dialog id="import-dialog" class="modal"><form method="dialog"><button class="modal-close" aria-label="关闭添加书源窗口">×</button></form><p class="eyebrow">A NEW READING CONNECTION</p><h2>添加一处故事的来处</h2><p class="modal-description">输入小说网站，自动识别并验证目录与首章；也可以导入已有书源 JSON。</p>
    <div class="import-tabs" role="tablist" aria-label="导入方式"><button class="active" id="import-tab-website" type="button" role="tab" aria-controls="import-website-panel" aria-selected="true" data-import-tab="website">网站识别</button><button id="import-tab-url" type="button" role="tab" aria-controls="import-url-panel" aria-selected="false" tabindex="-1" data-import-tab="url">链接导入</button><button id="import-tab-json" type="button" role="tab" aria-controls="import-json-panel" aria-selected="false" tabindex="-1" data-import-tab="json">粘贴 JSON</button><button id="import-tab-file" type="button" role="tab" aria-controls="import-file-panel" aria-selected="false" tabindex="-1" data-import-tab="file">本地文件</button></div>
    <form id="import-form">
      <div id="import-website-panel" role="tabpanel" aria-labelledby="import-tab-website"><div class="field"><label for="import-website">小说网站网址</label><input id="import-website" type="url" placeholder="https://www.sudugu520.com/" autocomplete="url"><p class="field-help">填写 HTTPS 首页或作品页。识别公开搜索、目录与正文，样例首章通过检查后保存；需要登录、验证码或特殊脚本的网站可能无法识别。</p></div><button class="preset-link" id="website-preset" type="button"><span class="preset-icon website-preset-icon">网</span><span><strong>试试速读谷</strong><small>填入 sudugu520.com，再点击识别</small></span><span aria-hidden="true">↗</span></button><p class="website-sample-note">添加后可从书源卡片打开示例作品，并单独检测第 1、100、200 章。</p></div>
      <div id="import-url-panel" role="tabpanel" aria-labelledby="import-tab-url" hidden><div class="field"><label for="import-url">书源 JSON 链接</label><input id="import-url" type="url" placeholder="https://example.com/source.json"><p class="field-help">支持直接访问的 JSON 链接，也可填写 Linpx 书源说明页。配置与导入请求均不超过 650,000 字节（含封装字段）。</p></div><button class="preset-link" id="pixiv-preset" type="button"><span class="preset-icon">P</span><span><strong>Pixiv 小说书源</strong><small>DowneyRem / PixivSource · 已内置</small></span><span aria-hidden="true">↗</span></button><button class="preset-link" id="linpx-preset" type="button"><span class="preset-icon">L</span><span><strong>Linpx / 兽人小说站书源</strong><small>独立 linpx.json · 2 条，暂不兼容</small></span><span aria-hidden="true">↗</span></button></div>
      <div id="import-json-panel" role="tabpanel" aria-labelledby="import-tab-json" hidden><div class="field"><label for="import-json">书源 JSON 内容</label><textarea id="import-json" rows="10" spellcheck="false" placeholder="粘贴单个书源或书源数组；含封装字段最多 650,000 字节…"></textarea></div></div>
      <div id="import-file-panel" role="tabpanel" aria-labelledby="import-tab-file" hidden><label class="file-drop" for="import-file"><span class="file-drop-icon" aria-hidden="true">↥</span><strong>选择本地 JSON 文件</strong><span id="import-file-name">支持 .json，最多 650,000 字节；导入时含封装字段</span><input id="import-file" type="file" accept=".json,application/json"></label></div>
      <div id="import-status" class="request-status" role="status" aria-live="polite"></div><div class="modal-actions"><button class="text-button" type="button" id="import-template">自定义格式说明</button><button class="button button-primary" type="submit" id="import-submit">识别并添加书源 <span aria-hidden="true">＋</span></button></div>
    </form>
  </dialog>
  <dialog id="template-dialog" class="modal template-modal"><form method="dialog"><button class="modal-close" aria-label="关闭格式说明">×</button></form><p class="eyebrow">MAKE IT YOUR OWN</p><h2>自定义书源格式</h2><p class="modal-description">小说网站可以在“网站识别”中自动生成网页书源；生成的配置可以导出并再次导入。下方为手动填写的 JSON API 书源示例：使用字段路径与 URL 模板，仅支持同站点 GET 请求，字段路径支持 data.books 或 data.books[0].title，search、book、chapter 三块规则均为必填。</p><div class="template-note"><strong>阅读（Legado）书源兼容性</strong><p>可导入书源信息并显示兼容性；复杂 JavaScript、登录或验证码规则不会执行或移植。导出的是规范化书源配置。内置 Pixiv 使用专用适配器，公开内容仍可能受到网站访问限制。</p></div><pre id="source-template" class="source-template" tabindex="0" aria-label="自定义JSON书源示例">正在准备格式示例…</pre><div class="modal-actions"><p class="field-help">请将示例域名与字段路径替换为你有权使用的 API。</p><button id="copy-template" class="button button-secondary">复制模板</button></div></dialog>
  <div id="toast" class="toast" role="status" aria-live="polite"></div>
  <script src="/browser-client.js" defer></script>
  <script src="/sources-client.js" defer></script>
</body></html>`;

export const bookHtml = sourcesHtml
  .replace('<title>玄幻修仙书房 · 慢读</title>', '<title>作品阅读 · 慢读</title>')
  .replace('<body>', '<body class="book-page">')
  .replace('id="book-page-heading" hidden', 'id="book-page-heading"');
