import { getBuiltinSources, normalizeSource } from '../../src/sources.js';
import { getLightNovelSource } from '../../src/lightnovel.js';
import { getAuwxwSource } from '../../src/auwxw.js';
import { getFantasySources } from './fantasy.js';

// Only ship reviewed readers. The external catalogues can contain thousands of
// unrelated entries, login scripts or rules intended for the Android app.
const original = getBuiltinSources();
const additions = [...getFantasySources(), getAuwxwSource(), getLightNovelSource()];
export const CATALOG = [...original, ...additions].map(raw => normalizeSource(raw));
const ji = 'https://github.com/jiwangyihao/source-j-legado';
const rawJi = 'https://raw.githubusercontent.com/jiwangyihao/source-j-legado/main/';
const pixiv = 'https://github.com/DowneyRem/PixivSource';
const tickmao = 'https://github.com/tickmao/Novel';
const rawTickmao = 'https://raw.githubusercontent.com/tickmao/Novel/master/sources/legado/';
const liufuyou = 'https://github.com/liufuyou/read';
const rawLiu = 'https://raw.githubusercontent.com/liufuyou/read/main/sources/';
const miaogongzi = 'https://yuedu.miaogongzi.net/gx.html';
const fantasy = CATALOG.filter(s => ['html', 'jiuxiao', 'auwxw'].includes(s.type));
const fishhawk = CATALOG.find(s => s.type === 'lightnovel');
const huaben = CATALOG.find(s => s.type === 'huaben');
const auwxw = CATALOG.find(s => s.type === 'auwxw');
const novels = CATALOG.filter(s => s.type === 'pixiv');
const groups = new Map();
function group(id, name, homepage, url, description, sources = []) {
  const entries = [...new Set(sources)];
  groups.set(id, entries);
  return { id, name, homepage, url, description, count: entries.length, importable: entries.length > 0 };
}

export const COLLECTIONS = [
  group('fantasy', '玄幻修仙精选', '', '', '可按书名搜索，试试「凡人修仙传」或「谁让他修仙的」。重复导入会保留已有设置。', fantasy),
  group('tickmao', '综合精选 · tickmao', tickmao, rawTickmao + 'full.json', '选取已适配的玄幻、仙侠和话本小说书源。', [...fantasy, huaben]),
  group('light-fishhawk', '吉的书源集 · 轻小说机翻机器人', ji, fishhawk.sourceUrl, '支持搜索和阅读公开网络小说，缺少机翻的段落显示日文原文。', [fishhawk]),
  group('pixiv', 'PixivSource · Pixiv 小说', pixiv, novels[0].sourceUrl, '含小说和备用接口。部分请求会受限。漫画配置标记为暂不支持，不参与小说搜索。', [...novels, CATALOG.find(s => s.id === 'pixiv-manga')]),
  group('miaogongzi', '喵公子 · 源仓库书源', miaogongzi, 'https://shuyuan.nyasama.cc/cdn/5f626361539d546e6fa3a02b24598284.json', '选取轻小说机翻机器人、哎呦文学和话本小说。', [fishhawk, auwxw, huaben]),
  group('aoaostar', 'AOAOSTAR 阅读源聚合', 'https://legado.aoaostar.com/', auwxw.sourceUrl, '仅导入已适配的哎呦文学和话本小说。', [auwxw, huaben]),
  group('yck', 'liufuyou · YCK 小说精选', liufuyou, rawLiu + 'yck-novel.json', '收录轻小说机翻、话本、速读谷与 Pixiv 小说接口。', [fishhawk, huaben, CATALOG.find(s => s.id === 'sudugu520'), ...novels]),
  group('builtin', '全部内置书源', '', '', '补齐缺少的内置配置，包括暂不支持的来源说明。保留已有书源的开关、检测记录和书架。', CATALOG),
  group('xiu2', 'XIU2 自用书源', 'https://yuedu.xiu2.xyz/', 'https://bitbucket.org/xiu2/yuedu/raw/master/shuyuan', '可在发布页查看原始规则，部分站点需要登录或浏览器验证。'),
  group('guaner', '喵公子 · 关耳女频', miaogongzi, 'https://cdn.mgz.la/shuyuan/guaner25.02.03.txt', '女频合集。原始规则暂未适配，可访问喵公子发布页。'),
  group('yiove', 'liufuyou · Yiove 小说', liufuyou, rawLiu + 'yiove-novel.json', '原始规则暂未适配，可在项目页查看单独的书源。'),
  group('tickmao-extended', '综合扩展 · tickmao', tickmao, rawTickmao + 'full-extended.json', '扩展包中的候选规则尚未适配。可先使用「综合精选」。'),
  group('normal', 'PixivSource · 通用搜索', pixiv, 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/normal.json', '外部搜索引擎不提供统一的小说目录与正文，仅供查看。'),
  ...Object.entries({ bilinovel: '哔哩轻小说', wenku: '轻小说文库', 'lk-lightnovel-us': '轻之国度', rezero: 'Re:Zero', masiro: '真白萌', esjzone: 'ESJ Zone' })
    .map(([file, name]) => group('light-' + file, '吉的书源集 · ' + name, ji, rawJi + file + '.json', '此规则暂未适配，可在原项目查看说明。已支持的公开网络小说可用「轻小说机翻机器人」搜索。')),
];

export function collectionEntries(id) { return groups.get(id); }

const labels = new Map(CATALOG.map(source => {
  const collections = COLLECTIONS.filter(c => c.id !== 'builtin' && groups.get(c.id).includes(source)).map(c => c.name);
  const tags = fantasy.includes(source) ? ['玄幻', '修仙', '仙侠'] : source.type === 'lightnovel' ? ['轻小说', '机翻']
    : source.type === 'github-catalog' ? ['古典小说'] : [];
  return [source.id, { collections, tags }];
}));

export function catalogueLabels(source) {
  const meta = labels.get(source.id);
  const collections = meta?.collections.length ? meta.collections : [source.collection];
  return { collections, groups: [...new Set([...(source.groups || []), ...(meta?.tags || [])])] };
}
