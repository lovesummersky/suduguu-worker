# 慢读 · Cloudflare Worker 小说阅读站

一个可直接部署到 Cloudflare Workers 的中文阅读网站。首页直接进入真实玄幻／修仙找书，支持作品目录、正文阅读和质量检测；`/sources` 用于管理内置与自定义书源。原阅读界面保留在明确标注的 `/demo` 功能演示页。显示设置与书源配置保存在当前浏览器，演示页的书架和阅读记录也只保存在本机。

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

## 玄幻与修仙阅读

首页默认读取九霄中文网的真实仙侠分类。“玄幻”快捷入口读取玄幻分类，“修仙”和“仙侠”读取仙侠分类；普通书名、作者或关键词走搜索接口。也可使用 `/?genre=玄幻`、`/?genre=修仙`、`/?genre=仙侠` 直接进入。用户停用或删除该书源后不会被自动重新启用，页面会提示到管理页恢复。

点击搜索结果的书名、“查看作品”或书源卡片的“打开示例作品”，会在新标签页打开独立的作品目录和阅读页面，原列表保留。直接填写作品链接也会新开页面。独立地址使用 `/book?source=书源ID&url=编码后的作品URL`，刷新可重新加载目录；自定义书源需已导入当前浏览器。作品页可以阅读章节、返回目录及运行质量检测。

新增 `jiuxiao-public` 专用只读适配器，基于 [tickmao/Novel 的固定版本书源配置](https://github.com/tickmao/Novel/blob/0bed91e06818597258271229ff9748e44b1df695/sources/legado/full.json) 独立实现公开 HTTPS GET JSON 请求，不执行下载的 JavaScript。目录分页须全部取齐，保留原目录次序；章节身份必须与该作品真实目录一致。

九霄示例为《苟在两界修仙》；话本的示例替换为《穿书后恶毒女配只想修仙》，仅读取公开免费章节。作品信息与正文按需从上游获取，不把整部小说打包在代码库里。九霄上游正文可能夹带站点提示或个别错字，应用保留返回文本和来源说明；通过字符及可读性检测不代表无错字或全文完整。

2026 年 12 月 12 日部署到 Cloudflare 后，8 项线上检查全部通过；86 项自动测试及 Worker 打包检查通过。本次部署版本为 `18e7cac6-1a63-4f62-acf4-8b56f61e00de`。浏览器已实际验证玄幻分类切换、修仙作品搜索、九霄 755 项真实目录、首章中文正文及三章检测流程，并完成从速读谷首页自动识别书源、搜索作品、新标签页打开、正文阅读与三章检测。

| 线上检测作品 | 原目录第 1 项 | 原目录第 100 项 | 原目录第 200 项 | 结果 |
| --- | ---: | ---: | ---: | --- |
| 九霄《苟在两界修仙》 | 3582 | 3352 | 3134 | 三章通过 |
| 话本《穿书后恶毒女配只想修仙》 | 2130 | 1322 | 1025 | 三章通过 |
| 速读谷《苟在两界修仙》 | 3460 | 3302 | 3035 | 三章通过 |

表中为本次线上检查的非空白 Unicode 字符数。九霄返回文本中的站点提示会变化，因此另一次浏览器检测的计数可能略有不同。检测的“第 100／200 章”固定指原目录的第 100／200 项，保留上架感言等原始条目，所以作品标题中的章号可能不同；不跳项重排，也不据此保证全文完整。

## 已实现

- 首页真实玄幻／仙侠分类、书名和作者搜索，作品详情、完整目录、正文与上一章/下一章导航
- 正文字体大小与夜间模式
- `/demo` 演示页保留原推荐、排行、分类筛选、示例阅读、书架收藏与阅读记录
- 桌面与手机响应式布局
- 书源管理：网站网址自动识别、HTTPS JSON 链接、粘贴 JSON、本地 JSON 文件导入；启用、停用、删除、导出、恢复内置书源
- 真实作品搜索、详情、章节目录、阅读和第 1/100/200 章质量检测

## 已接入的 GitHub 开源书源

新增书源会随书源书房加载自动添加；已手动删除的书源可点击“恢复内置书源”恢复。卡片上的“打开示例作品”可直接进入真实目录，无需复制链接。来源链接与许可显示在卡片中。

| 书源 | GitHub 项目 | 当前收录或范围 |
| --- | --- | --- |
| 九霄中文网 · 玄幻修仙 | [tickmao/Novel](https://github.com/tickmao/Novel) 的九霄书源配置 | 真实玄幻／仙侠分类、作品搜索、完整目录与公开正文 |
| 古典小说 · 历史演义 | [luoxuhai/chinese-novel](https://github.com/luoxuhai/chinese-novel) | 《三国演义》120 个目录条目 |
| 古典小说 · 神魔故事 | 同上 | 《济公全传》240 个目录条目 |
| 古典小说 · 公案侠义 | 同上 | 《彭公案》341 个、《施公案》526 个目录条目 |
| 话本 · 公开免费小说 | [tickmao/Novel](https://github.com/tickmao/Novel) 的话本书源配置 | 搜索公开作品，仅读取目录明确标为 `FREE` 的章节 |

古典小说库使用 MIT 许可，当前固定到 `aecdc1a1b8153011f3446ebc5a0d89c3a24fc122`，只读取所列四本作品，避免仓库变动影响目录。仓库已归档；此处接入的是可公开读取的静态版本。按上游目录条目顺序编号，不按回目标题中的数字重排或补章。《三国演义》未满 200 章，检测会将第 200 章标为“未覆盖”。

话本适配依据 MIT 许可的开源书源配置，访问其官方公开站点与 CDN；每次读取章节都先核对真实目录中的 `FREE` 状态和章节标识。付费、受限或状态不明的章节保留目录位置并拒绝读取。开源许可适用于书源配置和适配代码，不改变话本作品本身的版权。

以上均为专用只读适配，不执行第三方 Legado 脚本。新源与原来的自定义 JSON 源共用相同的 1/100/200 章质量标准。许可归属见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

2026 年 12 月 12 日 Cloudflare 线上实测：《济公全传》目录和正文读取成功，第 1、100、200 章分别为 3085、2740、2912 个非空白 Unicode 字符，三章检测全部通过，浏览器阅读与检测流程也已验证。话本当前修仙示例共 404 个目录条目，指定三章全部通过，计数见上表。此前其他样本首章曾间歇超时，当次错误保留为 `TIMEOUT`，不计为通过。上游网络情况会变化，不能将单次结果视为整个书源永久可用。

## Linpx 页面与独立书源

用户指定的 [Linpx 说明页](https://pixivsource.pages.dev/Linpx) 对应独立的 [linpx.json](https://raw.githubusercontent.com/DowneyRem/PixivSource/main/linpx.json)，与上述 `pixiv.json` 不同，内含“🦊 Linpx”和“🐯 兽人小说站”两条。两条已补录为内置配置；“添加书源”中也有快捷入口。直接填写 Linpx 说明页链接时，导入接口会使用其对应的原始 JSON 地址。

这两条当前明确标为“暂不兼容”并停用：原规则依赖 Legado JavaScript/Java、`eval` 与 WebView，尚无本应用的可用适配器。2026 年 12 月 12 日，本机公开接口探测和已部署 Worker 的普通 HTTPS 请求均收到上游 HTTP 403 访问验证页。导入配置成功不代表小说可搜索、可读或已通过检测。应用不执行远程脚本，不保存导入文件的登录或 Cookie 规则。

当前共 11 条内置书源配置：5 条专用适配（九霄、话本及 3 个古典分类）、1 条速读谷 HTML 网页配置、2 条原 Pixiv 小说适配、2 条未适配的 Linpx 配置及 1 条漫画配置。其中 8 条已实现读取规则。兼容性表示应用已实现相应规则；实际阅读仍取决于上游本次访问结果。

## 输入网站自动生成书源

打开 `/sources`，点击“添加书源”→“网站识别”，粘贴小说网站首页或具体作品页的 HTTPS 网址，点击“识别并添加书源”。接口会读取公开 HTML，查找作品目录与独立正文区域，取齐样例首章分页并验证有效字符和可读性；通过后，网页把规范化配置保存到当前浏览器，可以直接搜索或打开作品。也可导出配置，再到其他浏览器导入。

接口为 `POST /api/sources/discover`，只接受 `url` 字段，例如：

```sh
curl https://suduguu-reader.summer-f86.workers.dev/api/sources/discover \
  -H 'Content-Type: application/json' \
  --data '{"url":"https://www.sudugu520.com/"}'
```

返回的 `sources[0]` 是可传给 `search/book/chapter/check` 接口、也可通过 JSON 导入的书源配置。`discovery` 包含样例书名、作品网址、目录项数、首章有效字符数、首章分页数、搜索验证结果和提示。`status: "ready"` 表示真实 GET 搜索、目录与首章都通过验证；`status: "partial"` 表示目录和首章通过，但未找到或未验证搜索，这时只能直接输入作品链接。识别失败返回明确错误，网页不会把失败结果保存成可用书源。

当前识别范围是公开的 UTF-8 静态 HTML、常见小说目录／正文容器和同源 GET 搜索表单。仅有脚本渲染内容、登录、验证码、其他编码或分页目录的网站可能需要专用适配；首页无法识别时可尝试具体作品详情页。接口不会执行网站脚本或接收 Cookie、自定义请求头。每次识别最多读取 16 个页面，最长 32 秒；目录最多 10000 项。单章可合并最多 12 页，要求链接同源、文件身份一致、页码连续且标题相同，缺页或无法确认时直接失败。

速读谷已作为内置网页书源提供，规则来自对其公开页面的直接分析。2026 年 12 月 12 日线上实测，示例《苟在两界修仙》读取到 756 个目录条目，首章四页合并后计数，第 1、100、200 项均通过检测，字符数见上表。浏览器也已实际验证从首页识别新书源、搜索该作品、新标签页打开、阅读与三章检测。它与 GitHub 开源书源的来源不同，站点作品按需从原网站读取。网页规则会受上游改版、访问限制和作品目录结构影响。

网站识别只验证一个样例的目录和首章，**不等于第 1、100、200 项或全书已通过检测**；需要在作品页单独运行原有三章检测。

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

`bookUrl` 与 `chapterUrl` 可以是同站点的绝对或相对 URL。JSON 书源字段路径支持 `data.books`、`data.chapters[0].title`，不支持任意脚本、CSS/XPath 或 Cookie/登录规则。自动生成的 `type: "html"` 网页书源使用受限的简单 CSS 选择器，不能执行脚本。两类通用书源都要求一次取得完整目录，不自动拼接分页目录。原始 Legado 脚本不作为可执行配置保存或导出。

远程请求会限制超时、响应大小、重定向与目标域名，拒绝本机、私网 IP 和跨站点取数。一次最多导入 50 个书源，请求 JSON（含封装字段）限制为 650,000 字节。服务器不保存书源或阅读数据，换设备前可导出规范化配置。

## API 与检查

`GET /api/sources/builtin` 返回内置书源。以下接口使用 `POST`、`Content-Type: application/json`：

| 接口 | 请求字段 | 用途 |
| --- | --- | --- |
| `/api/sources/import` | `url` 或 `json` | 导入并校验书源 |
| `/api/sources/discover` | 仅 `url` | 识别网站、验证样例并生成 HTML 书源配置 |
| `/api/sources/search` | `source`, `query`, `page` | 搜索真实作品 |
| `/api/sources/book` | `source`, `bookUrl` | 获取作品与目录 |
| `/api/sources/chapter` | `source`, `chapterUrl` | 获取正文及质量判定 |
| `/api/sources/check` | `source`, `bookUrl` | 检测第 1/100/200 章 |

`source` 可传内置源 ID 或导入后的书源配置。网页逐章请求并展示进度；`check` 接口供一次性获取检测汇总。

```sh
node --test
npx wrangler deploy --dry-run
```

部署后可运行只读线上检查，覆盖页面、网站自动识别与速读谷同章分页、玄幻／仙侠真实分类、九霄及话本三章检测、古典小说检测、短目录未覆盖结果以及 Pixiv/Linpx 远程配置导入：

```sh
node scripts/smoke.mjs https://你的Worker域名
```

线上检查使用公开作品作为测试样本；作品被删除、访问受限或接口变化时会明确失败，需要核对上游实际情况。可添加 `--pixiv` 运行 Pixiv 正文与系列检测；这两个检查在上次 Cloudflare 实测中因 HTTP 403 失败，失败不会被计为通过。
