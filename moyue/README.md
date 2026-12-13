# 墨阅 Cloudflare Workers 版

这个目录把用户提供的墨阅界面适配到 Cloudflare Workers，复用本仓库已有的公开书源适配器。网页使用 Workers Static Assets，书源、书架、进度、任务与正文使用 SQLite Durable Objects 持久保存。它不再运行附件的 Fastify 服务、本地 SQLite 文件、`worker_threads` 或 `node:vm`，也没有把附件完整的 Legado JavaScript 规则引擎移植到 Workers。

线上地址：[墨阅阅读站](https://moyue-reader.summer-f86.workers.dev/)。2026 年 12 月 13 日发布版本 `6adee559-09d1-4276-8afa-271387e6fb90`。验收记录见 [DEPLOYMENT.md](./DEPLOYMENT.md)。

## 开发与发布

在仓库根目录安装锁定依赖并检查：

```powershell
npm ci --ignore-scripts
node --test test/*.test.js test/moyue-*.test.mjs
npx wrangler --config moyue/wrangler.toml deploy --dry-run
```

本机开发：

```powershell
npx wrangler --config moyue/wrangler.toml dev
```

使用 Cloudflare 已登录账号，或在进程环境中设置 `CLOUDFLARE_API_TOKEN` 后发布：

```powershell
npx wrangler --config moyue/wrangler.toml deploy
```

项目名称是 `moyue-reader`，配置使用独立的 Durable Object 命名空间，不覆盖原 `suduguu-reader`。初次部署通过 `new_sqlite_classes` 迁移创建 SQLite 存储后端。配置没有启用收费套餐、购买产品、R2、Queues 或 Containers。Durable Objects 的使用仍受账号现有套餐、额度和计费规则约束；应在账号控制台检查实际用量。

## 使用方式与数据归属

首次打开网页时，前端先请求 `/api/session`，服务器设置随机 256 位的 `HttpOnly; Secure; SameSite=Lax` Cookie，再请求私人书库。静态文件和健康检查不创建书库。不同 Cookie 对应不同 Durable Object，访问者之间不会共用书源、书架或任务；网站没有跨设备登录账号。

Cookie 是访问书库的凭据，客户端脚本不能读取它。清除网站 Cookie、改用另一个浏览器或设备后，将获得新的空书库，旧书库不能通过界面找回。不要在 URL 中传递会话标识；接口也不返回这个标识。字号和日夜主题仍保存在当前浏览器。

支持导入兼容书源 JSON、输入公开 HTTPS 网站地址自动识别书源、启停书源、聚合搜索、书籍详情、阅读进度和 TXT 下载。书籍详情与继续阅读链接在新标签页打开，并能直接刷新。自动识别依赖实际网页结构，源站改版、网络限制、登录、验证码或反爬验证都可能使识别与阅读失败。

任务由 Durable Object alarm 分步推进；关闭网页后任务仍可继续，重新打开任务页可查看结果。源站失败、平台额度或任务取消会如实反映在状态中。只有指定范围的全部章节均成功后才提供 TXT 文件；不会把不完整任务标成整本下载成功。具体容量、保留期限及章节数量限制见后端常量和错误提示。

每个书房最多保存 60 个书源、100 本书，最多同时执行 3 个任务。正文缓存最多 2 MB / 200 章；单次 TXT 最多 2000 章 / 20 MB，最多保留 2 个文件。TXT 超过 7 天后不能再下载，文件存储在后续任务或访问触发清理时回收。搜索结果最多保存 100 条，超过响应存储上限时会明确显示截断提示。

## 兼容性与检测标准

Workers 版支持本仓库已适配的专用书源和受限制的声明式 JSON/HTML 规则。不执行导入书源中的 JavaScript/Java、Cookie 脚本或任意请求头，复杂 Legado 规则会显示不支持，不能保证附件中的所有源都能直接运行。

检测严格抽验返回目录的第 **1、100、200 项**，保留目录顺序，每项必须有 **超过 1000 个有效字符**并通过文字、异常字符及错误页面检查。缺少任意样本不能获得“已验证”状态。这里的字符检查是启发式检查，不是实际字体渲染测试，也不能证明全书每章完整可读。

原站仍可用于此前的浏览器助手流程：

<https://suduguu-reader.summer-f86.workers.dev/>

本 Workers 版的后台任务不自动安装或调用浏览器助手，不绕过源站验证。书源配置许可不等于小说正文许可，正文按需从上游读取。

## 保留的出处

`public/` 三个界面文件来自用户提供的 `moyue-site-deep-20261213.zip`，本目录修改了 API 对接、检测文案和链接行为。附件原始 NOTICE 与引擎许可证保存在 `licenses/` 便于核对来源；引擎构建产物没有包含在此 Worker 中。本仓库复用适配器的第三方说明见 `../THIRD_PARTY_NOTICES.md`。
