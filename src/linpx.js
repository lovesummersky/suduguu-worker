// Reviewed metadata only. The upstream Legado rules are not copied or run.
const SOURCE_URL = 'https://raw.githubusercontent.com/DowneyRem/PixivSource/main/linpx.json';
const DOCUMENTATION_URL = 'https://pixivsource.pages.dev/Linpx';
const DEFINITIONS = [
  { id: 'linpx-novel', name: '🦊 Linpx', baseUrl: 'https://furrynovel.ink' },
  { id: 'furrynovel-novel', name: '🐯 兽人小说站', baseUrl: 'https://furrynovel.com' },
];

function sourceDefinition(definition) {
  return {
    schemaVersion: 1, ...definition, type: 'unsupported', originalFormat: 'Legado',
    sourceUrl: SOURCE_URL, documentationUrl: DOCUMENTATION_URL,
    compatibility: {
      supported: false, mode: 'unsupported',
      issues: [
        '原书源依赖 Legado JavaScript/Java、eval 和 WebView 规则，当前尚未适配，不能搜索或阅读。',
        '2026-12-12 无登录公开接口实测返回 HTTP 403 访问验证页，未验证可用的正文响应。',
      ],
      limitations: [
        '本次仅保存书源名称、固定来源与兼容性说明，不保存或执行远程脚本。',
        '文档网页不是书源 JSON；导入不代表已通过第 1、100、200 章检测。',
        '站点访问验证、登录与权限限制不会被绕过。',
      ],
    },
  };
}

export function getLinpxSources() {
  return DEFINITIONS.map(sourceDefinition);
}

function definitionForRoot(value) {
  if (typeof value !== 'string') return null;
  // Compare the original string as well: URL parsing would normalize dot paths,
  // ports and credentials before a later root check could notice them.
  return DEFINITIONS.find(item => value === item.baseUrl || value === item.baseUrl + '/') || null;
}

export function normalizeLinpxSource(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const byId = DEFINITIONS.find(item => item.id === raw.id);
  if (raw.id !== undefined && !byId) return null;

  const isLegado = raw.bookSourceUrl !== undefined;
  if (!isLegado && (!byId || raw.type !== 'unsupported')) return null;
  const definition = definitionForRoot(isLegado ? raw.bookSourceUrl : raw.baseUrl);
  if (!definition || (byId && byId.id !== definition.id)) return null;
  if (raw.baseUrl !== undefined && definitionForRoot(raw.baseUrl)?.id !== definition.id) return null;
  return sourceDefinition(definition);
}
