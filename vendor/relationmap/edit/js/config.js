/**
 * config.js — Application constants and auto-coloring engine
 *
 * Centralizes all tunable parameters (node sizes, force strengths,
 * export settings) and the keyword-based color inference system
 * that automatically colors edges based on their label text.
 *
 * The COLOR_RULES array maps regex patterns (supporting both Chinese
 * and English keywords) to colors. Rules are checked top-to-bottom;
 * the first match wins. If no rule matches, DEFAULT_EDGE_COLOR is used.
 *
 * Usage:
 *   import { CONFIG, inferEdgeColor, NODE_COLORS } from './config.js';
 *   const color = inferEdgeColor('Best friend'); // → '#42A5F5' (Friendship)
 */

import { escAttr, escHTML, safeColor } from './utils.js';
import { resolveNodeAvatar } from './avatar-style.js';

export const CONFIG = {
  // ── 节点外观 ──
  nodeRadius: 30,            // 节点圆形半径 (px), 同时影响碰撞检测
  nodeFontSize: 11,          // 节点下方名字标签字号 (px)
  initialsSize: 14,          // 无头像时显示的首字母字号 (px)

  // ── 边/关系外观 ──
  edgeFontSize: 10,          // 关系标签字号 (px)
  // 同一对人多条线(2026-11-28):相邻两条在中点相距 clamp(距离×gapRatio, gapMin, gapMax) px;
  // 长线相邻两条至少隔 距离×longLineRatio(不然对方的线穿进箭头);整把扇子超过 max(距离×maxFanRatio, minFanWidth) 就等比收窄;
  // 标签沿线前后错 labelStagger px。
  // 画法在 graph-render.js 末尾的 multi-edge geometry 段;viewer-lite.js 的 MULTI_EDGE_SETTINGS 是同值的一份(单测比对)
  multiEdge: { gapRatio: 0.12, gapMin: 22, gapMax: 48, maxFanRatio: 0.9, minFanWidth: 120, labelStagger: 18, longLineRatio: 0.045 },

  // ── 画布选项 ──
  showGroups: true,           // 是否渲染分组的凸包背景色

  // ── 导出图片 (PNG/JPG) ──
  watermark: 'Made with RelationMap.io',
  watermarkVersion: 'v1.0',
  exportWatermarkEnabled: false, // 导出图片是否叠加平铺水印 (free用户); 暂时关闭,后续配合激励广告再开
  exportScale: 2,             // 导出图片的倍率 (2=Retina清晰度)
  exportPadding: 80,          // 导出图片四周留白 (px)
  exportWatermarkHeight: 50,  // 底部水印+图例区域高度 (px)

  // ── 力导向模拟参数 ──
  forceStrength: -1200,       // 节点间斥力 (负数=互相推开, 绝对值越大越分散)
  linkDistance: 260,           // 边的理想长度 (px)
  collideRadius: 50,          // 节点间最小间距 (px)
};

export const COLOR_RULES = [
  { pattern: /爱|恋|喜欢|暗恋|夫妻|情人|嫁|娶|CP|love|crush|marry|wife|husband|deep love/i,
    color: '#E91E63', category: 'Romance',
    examples: ['love', 'crush', 'lover', 'wife / husband', 'married'] },
  { pattern: /恨|仇|敌|害|杀|背叛|嫉妒|陷害|hate|enemy|betray|kill|jealous|sworn|nemesis|eliminate/i,
    color: '#EF5350', category: 'Hostility',
    examples: ['enemy', 'hate', 'betray', 'sworn enemy', 'nemesis'] },
  { pattern: /父|母|兄|弟|姐|妹|子|女|祖|孙|叔|姑|亲|family|father|mother|brother|sister|son|daughter|parent|sibling|half-brother/i,
    color: '#66BB6A', category: 'Family',
    examples: ['father', 'mother', 'brother / sister', 'parent', 'sibling'] },
  { pattern: /友|闺蜜|知己|伙伴|战友|朋友|同窗|同学|friend|buddy|comrade|pal|bond/i,
    color: '#42A5F5', category: 'Friendship',
    examples: ['friend', 'buddy', 'comrade', 'close bond'] },
  { pattern: /主|仆|侍|下属|上司|师|徒|臣|master|servant|mentor|student|subordinate|follower|admire/i,
    color: '#FF9800', category: 'Hierarchy',
    examples: ['master', 'servant', 'mentor', 'subordinate'] },
  { pattern: /盟|党|搭档|合作|同盟|结义|ally|partner|alliance/i,
    color: '#26C6DA', category: 'Alliance',
    examples: ['ally', 'partner', 'alliance'] },
  { pattern: /rival|竞争|对手|宿敌/i,
    color: '#FFA726', category: 'Rivalry',
    examples: ['rival', 'competitor'] },
];

export const DEFAULT_EDGE_COLOR = '#78909C';

// 用户自定义关键词颜色规则（项目级）。由 state.js 通过 setCustomKeywordRules 灌入，
// config.js 自身不 import state（避免循环依赖）。每条 { keyword(小写), color(hex) }。
let customKeywordRules = [];

export function setCustomKeywordRules(rules) {
  customKeywordRules = Array.isArray(rules) ? rules : [];
}

export function inferEdgeColor(label) {
  const lower = (label || '').toLowerCase();
  // 自定义关键词规则优先于内置规则（substring 大小写不敏感）。
  // 和整条 label 一字不差的规则最先(2026-11-01;public/view/viewer-lite.js 同步改):
  // World settings 按 label 一行一行定色,"Dislikes" 定的色不能被更早的 "likes" 抢走。
  // 线上受影响的,全是用户亲手给这个 label 定过、却一直没显示出来的色。
  const exactRule = customKeywordRules.find(rule => rule.keyword && rule.keyword === lower.trim());
  if (exactRule) return exactRule.color;
  for (const rule of customKeywordRules) {
    if (rule.keyword && lower.includes(rule.keyword)) return rule.color;
  }
  for (const rule of COLOR_RULES) {
    if (rule.pattern.test(label)) return rule.color;
  }
  return DEFAULT_EDGE_COLOR;
}

/**
 * 一条边最终显示的颜色：手动覆盖优先，否则按 label 关键词推断。
 * 全站唯一入口，渲染/侧栏/导出/图例都走这里。
 */
export function edgeColor(edge) {
  // 出口统一过 safeColor:这个颜色会进 SVG 的 stroke/fill,Chromium 遇到 url(外站) 真会去请求(2026-11-15 实测)
  const manualColor = safeColor(edge && edge.color);
  if (manualColor) return manualColor;
  return safeColor(inferEdgeColor(edge ? edge.label : '')) || DEFAULT_EDGE_COLOR;
}

/**
 * 关系图例的行:一种颜色一行。画布图例(graph-legend.js)和导出图例(export-image.js)共用这一个,
 * 以前两边各写一套,导出那套不认自定义规则,用了自定义配色的图导出来是一排 "Other"。
 * 名字按这个顺序取(B6 方案 E0a-6):
 *   内置类别名(Romance…)→ 图里自定义配色规则的关键词(最多两个,' / ' 连)
 *   → 默认灰(什么词都没匹配上的线)叫 "Other",和改前一样
 *   → 这个颜色的线里出现次数最多的关系名(最多两个,次数一样按先出现的;在关系浮窗里亲手挑的颜色走这条)
 *   → 一条有名字的线都没有:这个颜色不出图例行(色块旁边没字,读不出意思)。
 * 返回 [{ color, name }],按颜色第一次出现的顺序。纯函数:只读传进来的 edges / customRules,以后 viewer-lite 要画图例直接照搬。
 */
export function legendRows(edges, customRules = []) {
  const byColor = new Map();
  for (const edge of edges || []) {
    const color = edgeColor(edge);
    const key = color.toLowerCase();
    if (!byColor.has(key)) byColor.set(key, { color, labelCounts: new Map() });
    const label = (edge.label || '').trim();
    if (label) {
      const labelCounts = byColor.get(key).labelCounts;
      labelCounts.set(label, (labelCounts.get(label) || 0) + 1);
    }
  }
  const rows = [];
  for (const [key, { color, labelCounts }] of byColor) {
    const builtInRule = COLOR_RULES.find(rule => rule.color.toLowerCase() === key);
    const customKeywords = (customRules || [])
      .filter(rule => rule && rule.color && rule.color.toLowerCase() === key)
      .map(rule => rule.keyword);
    const topLabels = [...labelCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([label]) => label);
    const name = builtInRule ? builtInRule.category
      : customKeywords.length ? customKeywords.slice(0, 2).join(' / ')
      : key === DEFAULT_EDGE_COLOR.toLowerCase() ? 'Other'
      : topLabels.length ? topLabels.join(' / ')
      : null;
    if (name) rows.push({ color, name });
  }
  return rows;
}

/**
 * 计算姓名首字母缩写，最多两个字符。
 * 供 graph.js (SVG) 和 popover.js (HTML) 共同使用。
 */
export function computeInitials(name) {
  return (name || '').trim()
    .split(/\s+/)
    .map(w => w[0]?.toUpperCase() || '')
    .filter(Boolean)
    .slice(0, 2)
    .join('');
}

/**
 * 生成 mini avatar HTML（img 或 initials 圆）。
 * 三处复用: sidebar list、popover details、All Characters popup。
 */
export function renderMiniAvatarHTML(node, size = 28) {
  const fontSize = Math.round(size * 0.38);
  const avatar = resolveNodeAvatar(node);
  if (avatar) {
    return `<img class="mini-avatar" src="${escAttr(avatar)}"
      style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0;" />`;
  }
  const initials = computeInitials(node.name) || '?';
  return `<span class="mini-avatar" style="
    width:${size}px;height:${size}px;border-radius:50%;
    background:${safeColor(node.color)};display:inline-flex;
    align-items:center;justify-content:center;flex-shrink:0;
    font-size:${fontSize}px;font-weight:700;color:#fff;
    font-family:system-ui,sans-serif;letter-spacing:0.5px;
    user-select:none;
  ">${escHTML(initials)}</span>`;
}

export const NODE_COLORS = [
  '#345B65', '#00B894', '#E17055', '#0984E3',
  '#D63031', '#E84393', '#00CEC9', '#FDCB6E',
  '#636E72', '#6db3c0', '#55EFC4', '#FAB1A0',
  '#74B9FF', '#FF7675', '#FD79A8', '#81ECEC',
];

export const BRAND = {
  primary: '#345B65',
  primaryDark: '#264650',
  primaryText: '#6db3c0',
  accent: '#D4A017',
};
