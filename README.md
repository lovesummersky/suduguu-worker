# 慢读 · Cloudflare Worker 小说阅读站

一个无构建步骤的 Cloudflare Worker 网页示例。页面和 mock 小说数据由 Worker 直接提供，阅读记录、书架收藏与显示设置保存在浏览器本地。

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

项目名在 `wrangler.toml` 的 `name` 字段中设置。部署后 Worker 会为所有路径返回单页应用，因此首页、书籍详情和章节链接可直接访问。

## 已实现

- 首页推荐、最近更新、编辑精选、分类与人气排行
- 关键词搜索，支持按类别、完结状态和排行方式筛选
- 作品详情、章节目录、阅读页和上一章/下一章导航
- 书架收藏、最近阅读记录、本地主题与字体大小设置
- 桌面与手机响应式布局

当前书籍与章节内容为前端演示数据；未接入外部小说 API 或持久化数据库。
