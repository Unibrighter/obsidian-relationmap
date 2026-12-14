/**
 * actions.js — 改图的动作。全是纯函数:图 → 新图(没改就原样返回),不碰 DOM,node 里能直接测。
 *
 * 交给 store.apply 用:store.apply(chart => addEdges(chart, [edge]))。
 * 图不可变:改哪里就换哪里的对象,别处原样引用;chart.origin 跟着 { ...chart } 走(见 chart-schema.js)。
 *
 * 新建的人、线长什么样,照线上真图(2026-11-28 数过):
 *   - id 是 node_<13 位毫秒时间戳>_<4 位 0-9a-z>,线是 edge_…;
 *   - 每个人都写了明确的 color(没有一个是 null)。新人也写明确的颜色:取调色板里"按人数轮到的那一个",
 *     这样以后删掉前面的人,后面的人不会跟着变色(缺省色是按数组下标取的)。
 *
 * Usage:
 *   const taken = idsOf(chart.nodes);
 *   const node = newNode({ id: createId('node', taken), name: 'Mira', x: 0, y: 0, color: nextNodeColor(chart) });
 *   store.apply(chart => addNodes(chart, [node]));
 */

import { NODE_COLORS } from '../../edit/js/config.js';

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
export const DROPPED_NAME_LIMIT = 60;       // 拖进来的一行超过这么长就截断(add-many-characters.md)
const SUGGESTION_LIMIT = 6;
const SUGGESTION_FROM_CHART = 4;            // 建议词里最多几个取自这张图自己用过的
const SUGGESTION_MAXIMUM_LENGTH = 16;       // 太长的关系名不当建议词(一排放不下几个,小卡会被撑高)

// 这张图还没有关系名可学时给的建议词:七类关系色各一个,点一下就看得出"颜色跟着关系名走"
const DEFAULT_SUGGESTIONS = ['friend', 'family', 'loves', 'rival', 'ally', 'mentor', 'enemy'];

// ─────────────────────────── id、颜色 ───────────────────────────

export function idsOf(items) {
  return new Set(items.map(item => item.id));
}

/** 新 id。taken 是已经用掉的 id(Set),新的会顺手记进去,连着建几个不会撞。 */
export function createId(prefix, taken, now = Date.now(), random = Math.random) {
  for (;;) {
    let suffix = '';
    for (let index = 0; index < 4; index += 1) suffix += ID_ALPHABET[Math.floor(random() * ID_ALPHABET.length)];
    const id = `${prefix}_${now}_${suffix}`;
    if (!taken.has(id)) { taken.add(id); return id; }
  }
}

/**
 * 存进图里的坐标留一位小数。手指给的是一长串小数(123.45678901234),十分之一个像素以下看不出来,
 * 原样存只会让文件变大、两次存盘之间的差异难读。
 */
export function roundPosition(point) {
  return { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 };
}

/** 新人的颜色:调色板里按人数轮到的那一个。offset = 这一批里的第几个。 */
export function nextNodeColor(chart, offset = 0) {
  return NODE_COLORS[(chart.nodes.length + offset) % NODE_COLORS.length];
}

// ─────────────────────────── 人 ───────────────────────────

export function newNode({ id, name, x, y, color, subtitle = '' }) {
  return {
    id, name, subtitle, description: '', groups: [], tags: [],
    color, avatar: '', radius: null, x, y, autoPlaced: false,
  };
}

export function addNodes(chart, nodes) {
  if (!nodes.length) return chart;
  return { ...chart, nodes: [...chart.nodes, ...nodes] };
}

function patchItem(list, id, patch) {
  let changed = false;
  const next = list.map((item) => {
    if (item.id !== id) return item;
    const fields = Object.keys(patch).filter(key => item[key] !== patch[key]);
    if (!fields.length) return item;
    changed = true;
    return { ...item, ...patch };
  });
  return changed ? next : list;
}

/** 改一个人的字段(名字、副标题…)。patch 里和现在一样的字段不算改动。 */
export function updateNode(chart, id, patch) {
  const nodes = patchItem(chart.nodes, id, patch);
  return nodes === chart.nodes ? chart : { ...chart, nodes };
}

/** 挪位置。moves: [{ id, x, y }]。 */
export function moveNodes(chart, moves) {
  const byId = new Map(moves.map(move => [move.id, move]));
  let changed = false;
  const nodes = chart.nodes.map((node) => {
    const move = byId.get(node.id);
    if (!move || (node.x === move.x && node.y === move.y && !node.autoPlaced)) return node;
    changed = true;
    return { ...node, x: move.x, y: move.y, autoPlaced: false };
  });
  return changed ? { ...chart, nodes } : chart;
}

/** 删一个人,连同他身上的线。分组和标签不动(成员关系记在人身上)。 */
export function removeNode(chart, id) {
  if (!chart.nodes.some(node => node.id === id)) return chart;
  return {
    ...chart,
    nodes: chart.nodes.filter(node => node.id !== id),
    edges: chart.edges.filter(edge => edge.source !== id && edge.target !== id),
  };
}

/** 一次删几个人,连同他们身上的线(人物页的多选删除:一步撤销)。 */
export function removeNodes(chart, ids) {
  const gone = new Set(ids);
  if (!chart.nodes.some(node => gone.has(node.id))) return chart;
  return {
    ...chart,
    nodes: chart.nodes.filter(node => !gone.has(node.id)),
    edges: chart.edges.filter(edge => !gone.has(edge.source) && !gone.has(edge.target)),
  };
}

// ─────────────────────────── 分组、标签 ───────────────────────────
// kind 是 'groups' 或 'tags':图里的两个数组同名,人身上记成员关系的两个数组也同名(node.groups / node.tags)。

/**
 * 新分组、新标签的颜色:和名单那边新建时同一条规则(public/edit/js/text-format.js 的 paletteColorForLabel),
 * 在名单里写 "## Crew" 和在人物页点 New group,轮到的是同一个颜色。调色板第一个颜色留给人,标签从第四个起轮。
 */
export function nextLabelColor(chart, kind, offset = 0) {
  const index = chart[kind].length + offset + (kind === 'tags' ? 3 : 0);
  return NODE_COLORS[1 + (index % (NODE_COLORS.length - 1))];
}

export function newLabel({ id, name, color, note = '' }) {
  return { id, name, color, note };
}

export function addLabels(chart, kind, labels) {
  if (!labels.length) return chart;
  return { ...chart, [kind]: [...chart[kind], ...labels] };
}

/** 改一个分组或标签的名字、颜色、备注。 */
export function updateLabel(chart, kind, id, patch) {
  const list = patchItem(chart[kind], id, patch);
  return list === chart[kind] ? chart : { ...chart, [kind]: list };
}

/** 删一个分组或标签:人留下,只是不再属于它(和名单那边删一个 "## 分组" 标题同一个结果)。 */
export function removeLabel(chart, kind, id) {
  if (!chart[kind].some(label => label.id === id)) return chart;
  return {
    ...chart,
    nodes: chart.nodes.map(node => (node[kind].includes(id) ? { ...node, [kind]: node[kind].filter(labelId => labelId !== id) } : node)),
    [kind]: chart[kind].filter(label => label.id !== id),
  };
}

/**
 * 让这几个人进(member = true)或出(false)一个分组、标签。已经在里面的不重复加,别的成员关系和先后不动。
 * 这个分组、标签不在图里:什么都不做(不往人身上写一个没人认的 id)。
 */
export function setMembership(chart, kind, labelId, nodeIds, member) {
  if (!chart[kind].some(label => label.id === labelId)) return chart;
  const wanted = new Set(nodeIds);
  let changed = false;
  const nodes = chart.nodes.map((node) => {
    if (!wanted.has(node.id) || node[kind].includes(labelId) === member) return node;
    changed = true;
    return { ...node, [kind]: member ? [...node[kind], labelId] : node[kind].filter(id => id !== labelId) };
  });
  return changed ? { ...chart, nodes } : chart;
}

// ─────────────────────────── 线 ───────────────────────────

/** 没有名字的线是合法的(任务书 4.2):label 留空就是一条没名字的线。 */
export function newEdge({ id, source, target, label = '', bidirectional = false }) {
  return { id, source, target, label, bidirectional, color: '' };
}

export function addEdges(chart, edges) {
  if (!edges.length) return chart;
  return { ...chart, edges: [...chart.edges, ...edges] };
}

export function updateEdge(chart, id, patch) {
  const edges = patchItem(chart.edges, id, patch);
  return edges === chart.edges ? chart : { ...chart, edges };
}

export function removeEdge(chart, id) {
  if (!chart.edges.some(edge => edge.id === id)) return chart;
  return { ...chart, edges: chart.edges.filter(edge => edge.id !== id) };
}

// ─────────────────────────── 标题、世界观、设置 ───────────────────────────

function patchFields(target, patch) {
  const fields = Object.keys(patch).filter(key => target[key] !== patch[key]);
  return fields.length ? { ...target, ...Object.fromEntries(fields.map(key => [key, patch[key]])) } : target;
}

/** 改标题、副标题、世界观:patch 是 { title?, subtitle?, lore? }。和现在一样的不算改动。 */
export function updateMeta(chart, patch) {
  return patchFields(chart, patch);
}

/** 改这张图的设置(meta.settings):patch 是 { nodeRadius?, showGroups?, avatarStyle?, nodeShape? }。 */
export function updateSettings(chart, patch) {
  const settings = patchFields(chart.settings, patch);
  return settings === chart.settings ? chart : { ...chart, settings };
}

// ─────────────────────────── 关系的颜色 ───────────────────────────
// 一条线的颜色:线上手选的(edge.color)> 配色规则(整条关系名相等的 > 关系名里含这个词的)> 内置七类 > 灰。
// 判色在 public/edit/js/config.js 的 edgeColor / inferEdgeColor(老编辑器同一个函数),这里只管改数据。

/**
 * 关系名 → 它当规则关键词时的写法:小写、去首尾空格。inferEdgeColor 就是拿这个写法比"整条相等"的;
 * 线上规则的关键词全是这个写法(2026-11-30 扫过)。
 */
export function ruleKeywordOf(label) {
  return String(label ?? '').toLowerCase().trim();
}

/**
 * 给一个词定色:这个词已经有规则就改那条的颜色,没有就在末尾加一条(id 只在内存里用,不写进文件)。
 * 同一个词有几条规则时改第一条:判色时生效的就是它。
 */
export function setColorRule(chart, { id, keyword, color }) {
  const word = ruleKeywordOf(keyword);
  if (!word || !color) return chart;
  const existing = chart.customColorRules.find(rule => rule.keyword === word);
  if (!existing) return { ...chart, customColorRules: [...chart.customColorRules, { id, keyword: word, color }] };
  if (existing.color === color) return chart;
  return { ...chart, customColorRules: chart.customColorRules.map(rule => (rule === existing ? { ...rule, color } : rule)) };
}

/** 删一条规则(按内存里的 id)。 */
export function removeColorRule(chart, ruleId) {
  if (!chart.customColorRules.some(rule => rule.id === ruleId)) return chart;
  return { ...chart, customColorRules: chart.customColorRules.filter(rule => rule.id !== ruleId) };
}

/** 删掉"整条等于这个词"的规则(设置页的 Remove my color)。同一个词有几条就都删,不然删了一条颜色还在。 */
export function removeColorRulesFor(chart, keyword) {
  const word = ruleKeywordOf(keyword);
  if (!chart.customColorRules.some(rule => rule.keyword === word)) return chart;
  return { ...chart, customColorRules: chart.customColorRules.filter(rule => rule.keyword !== word) };
}

/** 同一个关系名(不分大小写、不看首尾空格)的线上的手选色都清掉,回到跟着规则走。 */
export function clearEdgeColorsFor(chart, label) {
  const word = ruleKeywordOf(label);
  let changed = false;
  const edges = chart.edges.map((edge) => {
    if (!edge.color || ruleKeywordOf(edge.label) !== word) return edge;
    changed = true;
    return { ...edge, color: '' };
  });
  return changed ? { ...chart, edges } : chart;
}

/**
 * 小卡上的 Apply to all "…" relationships:这个关系名定成这个颜色(写一条规则),同名的线上的手选色全清掉。
 * 是一步:撤销一次全回去。
 */
export function applyColorToLabel(chart, { id, label, color }) {
  return clearEdgeColorsFor(setColorRule(chart, { id, keyword: label, color }), label);
}

// ─────────────────────────── 拖进来的多行文字 ───────────────────────────

/**
 * 多行文字 → 人名。和老编辑器、文档(add-many-characters.md)一样:
 * 一行一个人,整行当名字;空行跳过;超过 60 个字截断,末尾加 "…"。
 */
export function namesFromText(text) {
  const names = [];
  for (const line of String(text ?? '').split(/\r\n|\r|\n/)) {
    const name = line.replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const characters = Array.from(name);
    names.push(characters.length > DROPPED_NAME_LIMIT ? `${characters.slice(0, DROPPED_NAME_LIMIT).join('').trimEnd()}…` : name);
  }
  return names;
}

// ─────────────────────────── 关系名的建议词 ───────────────────────────

/**
 * 起名小卡上的建议词:这张图里用得最多的几个关系名在前,不够再补缺省词。
 * 大小写不同算同一个词,显示用得最多的那种写法。exclude:不要出现的词(正在改的那条线现在的名字)。
 */
export function suggestLabels(chart, { exclude = '' } = {}) {
  const counts = new Map();
  chart.edges.forEach((edge, order) => {
    const label = String(edge.label || '').replace(/\s+/g, ' ').trim();
    if (!label || Array.from(label).length > SUGGESTION_MAXIMUM_LENGTH) return;
    const key = label.toLowerCase();
    if (!counts.has(key)) counts.set(key, { total: 0, order, spellings: new Map() });
    const entry = counts.get(key);
    entry.total += 1;
    entry.spellings.set(label, (entry.spellings.get(label) || 0) + 1);
  });
  const excluded = String(exclude || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const suggestions = [];
  const seen = new Set(excluded ? [excluded] : []);
  const ranked = [...counts.entries()].sort((left, right) => right[1].total - left[1].total || left[1].order - right[1].order);
  for (const [key, entry] of ranked) {
    if (suggestions.length >= SUGGESTION_FROM_CHART) break;
    if (seen.has(key)) continue;
    seen.add(key);
    const spelling = [...entry.spellings.entries()].sort((left, right) => right[1] - left[1])[0][0];
    suggestions.push(spelling);
  }
  for (const word of DEFAULT_SUGGESTIONS) {
    if (suggestions.length >= SUGGESTION_LIMIT) break;
    if (seen.has(word)) continue;
    seen.add(word);
    suggestions.push(word);
  }
  return suggestions;
}

/** 太长的字截短,末尾加 "…"(关系名、规则的词放进一句话里时用;人名用下面的 shortNameOf)。 */
export function clipText(text, limit = 24) {
  const characters = Array.from(String(text ?? ''));
  return characters.length > limit ? `${characters.slice(0, limit - 1).join('')}…` : characters.join('');
}

/** 提示行里叫一个人用的短名:名字不长就用全名,长了取第一个词,再长截断。 */
export function shortNameOf(name, limit = 16) {
  const whole = String(name ?? '').replace(/\s+/g, ' ').trim() || 'this character';
  if (Array.from(whole).length <= limit) return whole;
  const first = whole.split(' ')[0];
  const characters = Array.from(first);
  return characters.length <= limit ? first : `${characters.slice(0, limit - 1).join('')}…`;
}
