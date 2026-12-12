# 慢读 · Cloudflare Worker 小说阅读站

一个可直接部署到 Cloudflare Workers 的中文阅读网站。首页保留演示小说；新增 `/sources` 书源书房，用于管理书源、搜索和阅读真实作品、检测章节正文。阅读记录、书架、显示设置与书源配置保存在当前浏览器。

## 本地预览

需要安装 Node.js 与 Wrangler：

```sh
npm install
npx wrangler dev
```

打开 Wrangler 显示的本地地址即可预览。

## 部署

先登录 Cloudflare：

```sh
npx wrangler login
npx wrangler deploy
```

也可以使用 `npm run dev` 和 `npm run deploy`。

项目名在 `wrangler.toml` 的 `name` 字段中设置。也可通过进程环境中的 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID` 部署。凭据不要提交到仓库。

## 已实现

- 首页推荐、最近更新、编辑精选、分类与人气排行
- 关键词搜索，支持按类别、完结状态和排行方式筛选
- 作品详情、章节目录、阅读页和上一章/下一章导航
- 书架收藏、最近阅读记录、本地主题与字体大小设置
- 桌面与手机响应式布局
- 书源管理：HTTPS 链接、粘贴 JSON、本地 JSON 文件导入；启用、停用、删除、导出、恢复内置书源
- 真实作品搜索、详情、章节目录、阅读和第 1/100/200 章质量检测

## 已接入的 GitHub 开源书源

新增书源会随书源书房加载自动添加；已手动删除的书源可点击“恢复内置书源”恢复。卡片上的“打开示例作品”可直接进入真实目录，无需复制链接。来源链接与许可显示在卡片中。

| 书源 | GitHub 项目 | 当前收录或范围 |
| --- | --- | --- |
| 古典小说 · 历史演义 | [luoxuhai/chinese-novel](https://github.com/luoxuhai/chinese-novel) | 《三国演义》120 个目录条目 |
| 古典小说 · 神魔故事 | 同上 | 《济公全传》240 个目录条目 |
| 古典小说 · 公案侠义 | 同上 | 《彭公案》341 个、《施公案》526 个目录条目 |
| 话本 · 公开免费小说 | [tickmao/Novel](https://github.com/tickmao/Novel) 的话本书源配置 | 搜索公开作品，仅读取目录明确标为 `FREE` 的章节 |

古典小说库使用 MIT 许可，当前固定到 `aecdc1a1b8153011f3446ebc5a0d89c3a24fc122`，只读取所列四本作品，避免仓库变动影响目录。仓库已归档；此处接入的是可公开读取的静态版本。按上游目录条目顺序编号，不按回目标题中的数字重排或补章。《三国演义》未满 200 章，检测会将第 200 章标为“未覆盖”。

话本适配依据 MIT 许可的开源书源配置，访问其官方公开站点与 CDN；每次读取章节都先核对真实目录中的 `FREE` 状态和章节标识。付费、受限或状态不明的章节保留目录位置并拒绝读取。开源许可适用于书源配置和适配代码，不改变话本作品本身的版权。

以上均为专用只读适配，不执行第三方 Legado 脚本。新源与原来的自定义 JSON 源共用相同的 1/100/200 章质量标准。许可归属见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

2026 年 12 月 12 日 Cloudflare 线上实测：《济公全传》目录和正文读取成功，第 1、100、200 章分别为 3085、2740、2912 个非空白 Unicode 字符，三章检测全部通过，浏览器阅读与检测流程也已验证。话本搜索返回真实结果、目录返回 2199 项；北京时间 15:47 的一次完整检测中，同一示例作品三章分别为 1041、1083、1016 字，全部通过。此前首章曾间歇超时，当次错误保留为 `TIMEOUT`，不计为通过。上游网络情况会变化，不能将单次结果视为整个书源永久可用。

## Linpx 页面与独立书源

用户指定的 [Linpx 说明页](https://pixivsource.pages.dev/Linpx) 对应独立的 [linpx.json](https://raw.githubusercontent.com/DowneyRem/PixivSource/main/linpx.json)，与上述 `pixiv.json` 不同，内含“🦊 Linpx”和“🐯 兽人小说站”两条。两条已补录为内置配置；“添加书源”中也有快捷入口。直接填写 Linpx 说明页链接时，导入接口会使用其对应的原始 JSON 地址。

这两条当前明确标为“暂不兼容”并停用：原规则依赖 Legado JavaScript/Java、`eval` 与 WebView，尚无本应用的可用适配器。2026 年 12 月 12 日，本机公开接口探测和已部署 Worker 的普通 HTTPS 请求均收到上游 HTTP 403 访问验证页。导入配置成功不代表小说可搜索、可读或已通过检测。应用不执行远程脚本，不保存导入文件的登录或 Cookie 规则。

当前共 9 条内置书源配置：4 条新增专用适配、2 条原 Pixiv 小说适配、2 条未适配的 Linpx 配置及 1 条漫画配置。兼容性表示应用已实现相应规则；实际阅读仍取决于上游本次访问结果。

## 内置 Pixiv 书源

来源：[DowneyRem/PixivSource](https://github.com/DowneyRem/PixivSource)，[原始 JSON](https://raw.githubusercontent.com/DowneyRem/PixivSource/main/pixiv.json)。初次进入书源书房时添加“🅿️ Pixiv 小说”“🅿️ Pixiv 小说备用”“🅿️ Pixiv 漫画”三个条目。

原文件属于 Legado 阅读 App 书源，包含 `@js`、Java、登录与 WebView 规则。网站保留书源信息和兼容状态，使用专用 Pixiv 适配器读取公开、全年龄小说与系列，不执行导入文件中的脚本。漫画源保留为不兼容条目，不参与文字阅读或检测。Pixiv 登录、收藏、评论、订阅、漫画及年龄限制内容未移植。Pixiv 访问限制、接口变化或登录要求会作为实际错误展示。

2026 年 12 月 12 日部署验收：原始 JSON 链接导入成功，页面与静态资源正常；当前 Cloudflare Worker 直连 Pixiv 作品与正文接口返回 HTTP 403。页面会显示 `ACCESS_RESTRICTED`，检测不通过。此部署尚未实现 Pixiv 正文在线可读；本机公开接口读取成功不代表 Cloudflare 出口也能访问。

可在“搜索作品”中搜索关键词，或直接粘贴 `https://www.pixiv.net/novel/show.php?id=作品ID`、`https://www.pixiv.net/novel/series/系列ID`。单篇小说只有一章；检测第 100/200 章需要有相应章节的系列目录。

## 检测规则

- 固定检查同一部作品原目录的第 **1、100、200 章**，按目录顺序从 1 开始编号。
- 每章单独计算，去除 HTML 标记、空白和不可见格式字符后，正文必须 **严格超过 1000 个 Unicode 字符**；1000 字整不通过，不合并三章字数。
- 检查可读文字比例、替换字符、异常控制符、私用区字符及疑似登录或验证内容。结果展示正文计数、问题原因与预览。
- 缺章标记为“未覆盖”，网络、登录或访问错误标记为错误；只有三个目标章节全部通过，总体才通过。

可读性检查属于启发式判定，不能保证每台设备的字体字形正常，也不能证明整本作品完整。检测结果只代表本次检查的作品和三个章节。

## 自定义 JSON API 书源

支持公开的同站点 HTTPS GET JSON 接口、简单字段路径与网址模板。下面的域名与字段仅作格式示例，请替换为可使用的真实 API：

```json
{
  "schemaVersion": 1,
  "name": "我的 JSON 书源",
  "type": "json",
  "baseUrl": "https://books.your-domain.com",
  "search": {
    "url": "/api/search?q={{query}}&page={{page}}",
    "items": "data.books",
    "fields": {
      "title": "title", "author": "author", "bookUrl": "url",
      "description": "description", "coverUrl": "cover"
    }
  },
  "book": {
    "url": "{{bookUrl}}",
    "fields": {
      "title": "data.title", "author": "data.author",
      "description": "data.description", "coverUrl": "data.cover"
    },
    "chapters": {
      "items": "data.chapters",
      "fields": { "title": "title", "url": "url" }
    }
  },
  "chapter": {
    "url": "{{chapterUrl}}",
    "fields": { "title": "data.title", "content": "data.content" }
  }
}
```

`bookUrl` 与 `chapterUrl` 可以是同站点的绝对或相对 URL。字段路径支持 `data.books`、`data.chapters[0].title`，不支持任意脚本、CSS/XPath 或 Cookie/登录规则。目录应一次返回完整章节；自定义书源不自动拼接分页目录。原始 Legado 脚本不作为可执行配置保存或导出。

远程请求会限制超时、响应大小、重定向与目标域名，拒绝本机、私网 IP 和跨站点取数。一次最多导入 50 个书源，请求 JSON（含封装字段）限制为 650,000 字节。服务器不保存书源或阅读数据，换设备前可导出规范化配置。

## API 与检查

`GET /api/sources/builtin` 返回内置书源。以下接口使用 `POST`、`Content-Type: application/json`：

| 接口 | 请求字段 | 用途 |
| --- | --- | --- |
| `/api/sources/import` | `url` 或 `json` | 导入并校验书源 |
| `/api/sources/search` | `source`, `query`, `page` | 搜索真实作品 |
| `/api/sources/book` | `source`, `bookUrl` | 获取作品与目录 |
| `/api/sources/chapter` | `source`, `chapterUrl` | 获取正文及质量判定 |
| `/api/sources/check` | `source`, `bookUrl` | 检测第 1/100/200 章 |

`source` 可传内置源 ID 或导入后的书源配置。网页逐章请求并展示进度；`check` 接口供一次性获取检测汇总。

```sh
node --test
npx wrangler deploy --dry-run
```

部署后可运行只读线上检查，覆盖页面、新书源三章检测、Pixiv/Linpx 远程导入、Pixiv 正文和短系列缺章结果：

```sh
node scripts/smoke.mjs https://你的Worker域名
```

线上检查使用公开作品作为测试样本；作品被删除、访问受限或接口变化时会明确失败，需要核对上游实际情况。当前 Pixiv 的两个正文相关线上检查会因 HTTP 403 失败，不能把整体命令报告为全部通过。
