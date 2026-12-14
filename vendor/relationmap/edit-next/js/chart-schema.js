/**
 * chart-schema.js — data_json v1.2 的唯一出入口
 *
 * 新编辑器只在这里读写存盘格式,别处不许碰 JSON 的形状(任务书 4.1、4.5 第 1 条)。
 * 两个纯函数,不碰 DOM,node 里能直接 import(硬门:scripts/chart-roundtrip.mjs)。
 *
 *   readChart(json)   → 编辑器内部用的图(干净的字段、统一的类型)
 *   writeChart(chart) → 存盘用的 JSON
 *
 * 三条规矩,老编辑器在这里丢过五次数据:
 *   1. 读进来没动过,写出去逐字段相同。不多一个键、不少一个键、不改一个值。
 *   2. 不认识的键原样带着,每一层都是(顶层、meta、settings、人、线、分组、标签、配色规则)。
 *   3. 缺省值只活在内存里,不写回去。用户真改了哪个字段,才写哪个字段。
 *
 * 做法:读的时候把原件(raw)和"读出来是什么"(baseline)一起记在 chart.origin 里,按内部 id 存。
 * 写的时候每一项从原件出发,只把和 baseline 不一样的字段写上去。
 * 所以内存里的人、线可以随便重建(展开、map、文本引擎返回的新对象都行),只要 id 还在,
 * 不认识的键就丢不了;chart.origin 由 store 原样带着走(改图永远是 { ...chart, 改的那部分 })。
 *
 * 2026-11-28 量过线上的图(只看键名和类型):
 *   - id 全是字符串、图内不重复;线全部按 id 指人,没有指向不存在的人的线,没有自己连自己的线。
 *   - 有人名首尾带空格、有关系名超过 40 字符:读写都不许修剪。
 *   - 有人没有坐标(都是模板形状);24 个内置模板全部没有坐标。
 *   - 有的线没有 bidirectional / color 这两个键;分组和标签上有编辑器不认识的 icon 键。
 * 外来文件(拖进来的 .json、AI 写的)可能更脏:数字 id、缺 id、重 id、数组里混进别的东西。
 * 这些能读的读,读不了的原样带着(opaque),写的时候放回原处。
 *
 * Usage:
 *   const chart = readChart(JSON.parse(text));
 *   const next = { ...chart, title: 'New title' };
 *   const json = writeChart(next);   // 只有 meta.title 变了
 */

export const FORMAT_VERSION = '1.2';
export const DEFAULT_NODE_RADIUS = 30;
export const DEFAULT_AVATAR_STYLE = 'initials';
// 头像的形状(meta.settings.nodeShape):新编辑器加的键(SYNC 2026-11-30 12:50,Q19),老编辑器没有。
// 取值 "circle" / "square";没有这个键 = 圆。选了方才写进文件;认不出的值按圆画、原样带着。
export const DEFAULT_NODE_SHAPE = 'circle';
export const FALLBACK_NAME = 'Untitled';

/** 新建一张空图时的原件。键的取舍照老编辑器存出来的空图,云端才有的键(cover、license、visibility)不写。 */
const EMPTY_CHART_JSON = {
  meta: {
    title: '',
    subtitle: '',
    version: FORMAT_VERSION,
    settings: { nodeRadius: DEFAULT_NODE_RADIUS, showGroups: true },
  },
  nodes: [],
  edges: [],
  groups: [],
  tags: [],
};

// ─────────────────────────── 小工具 ───────────────────────────

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** JSON 值的深拷贝。键叫 __proto__ 时不能用赋值(会改原型),单独处理。 */
function cloneJson(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneJson);
  const copy = {};
  for (const key of Object.keys(value)) {
    if (key === '__proto__') {
      Object.defineProperty(copy, key, { value: cloneJson(value[key]), writable: true, enumerable: true, configurable: true });
    } else {
      copy[key] = cloneJson(value[key]);
    }
  }
  return copy;
}

function textOr(value, fallback) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return fallback;
  return String(value);
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 外来 JSON 里 id 可能是数字;空串、对象、缺失都算没有。 */
function usableId(value) {
  if (typeof value === 'string' && value !== '') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function idList(value) {
  if (!Array.isArray(value)) return [];
  const ids = [];
  for (const item of value) {
    const id = usableId(item);
    if (id !== null) ids.push(id);
  }
  return ids;
}

function sameList(left, right) {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

// ─────────────────────────── 读:原件 → 内部字段 ───────────────────────────
// 每个 normalize 函数返回"读出来是什么"。同一个函数既出内存里的对象,也出 baseline。

function normalizeNode(raw, id) {
  const position = isPlainObject(raw.position) ? raw.position : null;
  const x = position ? finiteOrNull(position.x) : null;
  const y = position ? finiteOrNull(position.y) : null;
  const hasPosition = x !== null && y !== null;
  // 旧字段 bio:没有 subtitle 时当 subtitle 读(data-format.md)
  const subtitle = typeof raw.subtitle === 'string' ? raw.subtitle : typeof raw.bio === 'string' ? raw.bio : '';
  return {
    id,
    name: textOr(raw.name, FALLBACK_NAME),
    subtitle,
    description: textOr(raw.description, ''),
    groups: idList(raw.groups),
    tags: idList(raw.tags),
    color: textOr(raw.color, ''),
    avatar: textOr(raw.avatar, ''),
    radius: finiteOrNull(raw.radius),          // null = 跟着 settings.nodeRadius
    x: hasPosition ? x : null,                 // null = 没有坐标,由自动布局在画的时候摆
    y: hasPosition ? y : null,
    autoPlaced: false,                         // true = 坐标是自动布局给的,还没被用户认下,不写回去
  };
}

function normalizeEdge(raw, id, source, target) {
  return {
    id,
    source,
    target,
    label: textOr(raw.label, ''),
    bidirectional: Boolean(raw.bidirectional),
    color: textOr(raw.color, ''),              // '' = 没有手动选色,按关系名推
  };
}

function normalizeLabelItem(raw, id) {
  return {
    id,
    name: textOr(raw.name, ''),
    color: textOr(raw.color, ''),
    note: textOr(raw.note, ''),
  };
}

function normalizeRule(raw, id) {
  return {
    id,                                        // 规则在存盘格式里没有 id,这个只在内存里用,不写出去
    keyword: textOr(raw.keyword, ''),
    color: textOr(raw.color, ''),
  };
}

function normalizeMeta(rawMeta) {
  const meta = isPlainObject(rawMeta) ? rawMeta : {};
  const settings = isPlainObject(meta.settings) ? meta.settings : {};
  return {
    title: textOr(meta.title, ''),
    subtitle: textOr(meta.subtitle, ''),
    lore: textOr(meta.lore, ''),
    settings: {
      nodeRadius: finiteOrNull(settings.nodeRadius) ?? DEFAULT_NODE_RADIUS,
      showGroups: typeof settings.showGroups === 'boolean' ? settings.showGroups : true,
      avatarStyle: typeof settings.avatarStyle === 'string' ? settings.avatarStyle : DEFAULT_AVATAR_STYLE,
      nodeShape: settings.nodeShape === 'square' ? 'square' : DEFAULT_NODE_SHAPE,
    },
  };
}

/**
 * 读一个数组(人、线、分组、标签、规则)。
 * 返回内存里的列表,和这个数组的来历:
 *   wasArray  原件里这个键是不是数组(不是的话,列表还空着就原样不动)
 *   byId      内部 id → { raw, baseline }
 *   order     读进来时的内部 id 顺序(判断"顺序动过没有"用)
 *   opaque    读不了的项:{ raw, after },after 是它前面那一项的内部 id(开头的是 null),写的时候放回原处
 */
function readList(rawList, readItem) {
  const entities = [];
  const origin = { wasArray: Array.isArray(rawList), byId: new Map(), order: [], opaque: [] };
  if (!origin.wasArray) return { entities, origin };
  let previousId = null;
  rawList.forEach((raw, index) => {
    const entity = isPlainObject(raw) ? readItem(raw, index, origin.byId) : null;
    if (!entity) {
      origin.opaque.push({ raw, after: previousId });
      return;
    }
    origin.byId.set(entity.id, { raw, baseline: cloneBaseline(entity) });
    origin.order.push(entity.id);
    entities.push(entity);
    previousId = entity.id;
  });
  return { entities, origin };
}

function cloneBaseline(entity) {
  const baseline = { ...entity };
  if (Array.isArray(baseline.groups)) baseline.groups = [...baseline.groups];
  if (Array.isArray(baseline.tags)) baseline.tags = [...baseline.tags];
  return baseline;
}

/**
 * 存盘 JSON → 内部的图。不改传进来的对象(先整份拷一遍,之后原件只读)。
 * 返回的 chart:
 *   { title, subtitle, lore, settings: { nodeRadius, showGroups, avatarStyle, nodeShape },
 *     nodes, edges, groups, tags, customColorRules, origin }
 * origin 只给 writeChart 用,别处不读不改。
 */
export function readChart(json) {
  const top = isPlainObject(json) ? cloneJson(json) : {};
  const meta = normalizeMeta(top.meta);

  // 人:缺 id 的按位置给 "n0"、"n1"…;重 id 的只认第一个(和老编辑器一样),后面的原样带着不显示
  const nodes = readList(top.nodes, (raw, index, seen) => {
    const id = usableId(raw.id) ?? `n${index}`;
    if (seen.has(id)) return null;
    return normalizeNode(raw, id);
  });
  const nodeIds = nodes.origin.byId;

  // 线:两头都要指得到人,指不到的原样带着不画。线的 id 没有别处引用,缺了或重了就在内存里另起一个。
  const edges = readList(top.edges, (raw, index, seen) => {
    const source = usableId(raw.source);
    const target = usableId(raw.target);
    if (source === null || target === null || !nodeIds.has(source) || !nodeIds.has(target)) return null;
    let id = usableId(raw.id) ?? `e${index}`;
    for (let attempt = 2; seen.has(id); attempt += 1) id = `${usableId(raw.id) ?? `e${index}`}~${attempt}`;
    return normalizeEdge(raw, id, source, target);
  });

  const readLabelList = (rawList, prefix) => readList(rawList, (raw, index, seen) => {
    const id = usableId(raw.id) ?? `${prefix}${index}`;
    if (seen.has(id)) return null;
    return normalizeLabelItem(raw, id);
  });
  const groups = readLabelList(top.groups, 'g');
  const tags = readLabelList(top.tags, 't');
  const rules = readList(top.customColorRules, (raw, index) => normalizeRule(raw, `rule${index}`));

  return {
    title: meta.title,
    subtitle: meta.subtitle,
    lore: meta.lore,
    settings: { ...meta.settings },
    nodes: nodes.entities,
    edges: edges.entities,
    groups: groups.entities,
    tags: tags.entities,
    customColorRules: rules.entities,
    origin: {
      top,
      meta,
      nodes: nodes.origin,
      edges: edges.origin,
      groups: groups.origin,
      tags: tags.origin,
      customColorRules: rules.origin,
    },
  };
}

/** 一张新的空图。和 readChart 走同一条路,所以不动就存 = 那份空图原件。 */
export function createChart() {
  return readChart(EMPTY_CHART_JSON);
}

/** 拖进来的文件、外来数据是不是一张图:顶层是对象,而且有 nodes 数组。别的不查,能读多少读多少。 */
export function looksLikeChart(json) {
  return isPlainObject(json) && Array.isArray(json.nodes);
}

// ─────────────────────────── 写:只写改过的字段 ───────────────────────────

/** 可空的字段清空了怎么写:写 null(老编辑器存出来就是这样) */
function orNull(value) {
  return value === '' || value === null || value === undefined ? null : value;
}

/**
 * 这个字段改过没有。字段整个缺了(undefined)算没改:内存里的对象万一被草率重建、少带了字段,
 * 写出去的是原值,不是把这个键写丢。
 */
function changed(value, baselineValue) {
  return value !== undefined && value !== baselineValue;
}

function changedList(value, baselineValue) {
  return value !== undefined && !sameList(value, baselineValue);
}

function writeNode(node, entry, context) {
  if (!entry) {
    // 新建的人:写全字段,形状照老编辑器存出来的
    const created = {
      id: node.id,
      name: node.name,
      subtitle: orNull(node.subtitle),
      description: orNull(node.description),
      avatar: orNull(node.avatar),
      color: orNull(node.color),
      radius: finiteOrNull(node.radius),
      groups: [...(node.groups || [])],
      tags: [...(node.tags || [])],
    };
    if (hasWritablePosition(node)) created.position = { x: node.x, y: node.y };
    return created;
  }
  const { raw, baseline } = entry;
  const output = cloneJson(raw);
  // 缺 id 的人靠位置得到 "n3" 这样的 id。人的先后一变,下次打开位置就对不上了,线会连错人,
  // 所以顺序动过就把 id 写实;顺序没动就不写(不动就存 = 原样)。
  if (context.orderChanged && usableId(raw.id) !== node.id) output.id = node.id;
  if (changed(node.name, baseline.name)) output.name = node.name;
  if (changed(node.subtitle, baseline.subtitle)) {
    output.subtitle = orNull(node.subtitle);
    delete output.bio;                         // 旧字段:subtitle 写了它就不该再顶上来
  }
  if (changed(node.description, baseline.description)) output.description = orNull(node.description);
  if (changedList(node.groups, baseline.groups)) output.groups = [...node.groups];
  if (changedList(node.tags, baseline.tags)) output.tags = [...node.tags];
  if (changed(node.color, baseline.color)) output.color = orNull(node.color);
  if (changed(node.avatar, baseline.avatar)) output.avatar = orNull(node.avatar);
  if (changed(node.radius, baseline.radius)) output.radius = finiteOrNull(node.radius);
  if (hasWritablePosition(node) && (node.x !== baseline.x || node.y !== baseline.y)) {
    output.position = { ...(isPlainObject(output.position) ? output.position : {}), x: node.x, y: node.y };
  }
  return output;
}

/** 自动布局给的坐标(autoPlaced)不写:那是画的时候的缺省值,用户动过图之后 store 才把它认下来。 */
function hasWritablePosition(node) {
  return !node.autoPlaced && finiteOrNull(node.x) !== null && finiteOrNull(node.y) !== null;
}

function writeEdge(edge, entry) {
  if (!entry) {
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      label: edge.label,
      bidirectional: Boolean(edge.bidirectional),
      color: orNull(edge.color),
    };
  }
  const { raw, baseline } = entry;
  const output = cloneJson(raw);
  if (changed(edge.source, baseline.source)) output.source = edge.source;
  if (changed(edge.target, baseline.target)) output.target = edge.target;
  if (changed(edge.label, baseline.label)) output.label = edge.label;
  if (edge.bidirectional !== undefined && Boolean(edge.bidirectional) !== baseline.bidirectional) output.bidirectional = Boolean(edge.bidirectional);
  if (changed(edge.color, baseline.color)) output.color = orNull(edge.color);
  return output;
}

function writeLabelItem(item, entry) {
  if (!entry) {
    return { id: item.id, name: item.name, color: orNull(item.color), note: orNull(item.note) };
  }
  const { raw, baseline } = entry;
  const output = cloneJson(raw);
  if (changed(item.name, baseline.name)) output.name = item.name;
  if (changed(item.color, baseline.color)) output.color = orNull(item.color);
  if (changed(item.note, baseline.note)) output.note = orNull(item.note);
  return output;
}

function writeRule(rule, entry) {
  if (!entry) return { keyword: rule.keyword, color: rule.color };
  const { raw, baseline } = entry;
  const output = cloneJson(raw);
  if (changed(rule.keyword, baseline.keyword)) output.keyword = rule.keyword;
  if (changed(rule.color, baseline.color)) output.color = rule.color;
  return output;
}

/**
 * 写一个数组。返回 undefined 表示"这个键原样不动"(原件里不是数组,列表也还空着)。
 * 读不了的项(opaque)放回它原来跟着的那一项后面;那一项被删了就接到末尾,不丢。
 */
function writeList(entities, origin, writeItem) {
  if (!origin.wasArray && entities.length === 0) return undefined;
  const orderChanged = !sameList(entities.map(entity => entity.id), origin.order);
  const context = { orderChanged };
  const opaqueAfter = new Map();
  for (const item of origin.opaque) {
    if (!opaqueAfter.has(item.after)) opaqueAfter.set(item.after, []);
    opaqueAfter.get(item.after).push(item.raw);
  }
  const output = [];
  const emitOpaque = (anchor) => {
    for (const raw of opaqueAfter.get(anchor) || []) output.push(cloneJson(raw));
    opaqueAfter.delete(anchor);
  };
  emitOpaque(null);
  for (const entity of entities) {
    output.push(writeItem(entity, origin.byId.get(entity.id), context));
    emitOpaque(entity.id);
  }
  for (const anchor of [...opaqueAfter.keys()]) emitOpaque(anchor);
  return output;
}

function writeMeta(chart, origin) {
  const baseline = origin.meta;
  const settings = chart.settings || {};
  const changedSettings = ['nodeRadius', 'showGroups', 'avatarStyle', 'nodeShape']
    .filter(key => settings[key] !== undefined && settings[key] !== baseline.settings[key]);
  const titleChanged = changed(chart.title, baseline.title);
  const subtitleChanged = changed(chart.subtitle, baseline.subtitle);
  const loreChanged = changed(chart.lore, baseline.lore);
  const rawMeta = origin.top.meta;
  if (!titleChanged && !subtitleChanged && !loreChanged && changedSettings.length === 0) {
    return { keep: true };
  }
  // 原件里没有 meta(或者不是对象)而用户改了标题之类:新造一个,带上版本号
  const meta = isPlainObject(rawMeta) ? cloneJson(rawMeta) : { version: FORMAT_VERSION };
  if (titleChanged) meta.title = chart.title;
  if (subtitleChanged) meta.subtitle = chart.subtitle;
  if (loreChanged) {
    // 空的背景设定不留键(老编辑器存出来也是有才写)
    if (chart.lore) meta.lore = chart.lore; else delete meta.lore;
  }
  if (changedSettings.length) {
    const nextSettings = isPlainObject(meta.settings) ? meta.settings : {};
    for (const key of changedSettings) nextSettings[key] = settings[key];
    meta.settings = nextSettings;
  }
  return { keep: false, meta };
}

/**
 * 内部的图 → 存盘 JSON。返回的是全新的对象,调用方随便改,不会碰到内存里的图。
 * chart 必须出自 readChart / createChart(带着 origin);不是的话直接报错,不悄悄丢键。
 */
export function writeChart(chart) {
  const origin = chart && chart.origin;
  if (!origin) throw new Error('writeChart needs a chart that came from readChart or createChart.');

  const lists = {
    nodes: writeList(chart.nodes || [], origin.nodes, writeNode),
    edges: writeList(chart.edges || [], origin.edges, writeEdge),
    groups: writeList(chart.groups || [], origin.groups, writeLabelItem),
    tags: writeList(chart.tags || [], origin.tags, writeLabelItem),
    customColorRules: writeList(chart.customColorRules || [], origin.customColorRules, writeRule),
  };
  const metaResult = writeMeta(chart, origin);

  // 先按原件的键顺序走一遍(不认识的键原样拷),再补上原件里没有、现在有了的键
  // 判断"是不是认识的键"一律用 Object.hasOwn:外来 JSON 的键可以叫 __proto__、constructor,用 in 会查到原型上去
  const output = {};
  const place = (key) => {
    if (key === 'meta') {
      if (!metaResult.keep) output.meta = metaResult.meta;
      else if (Object.hasOwn(origin.top, key)) output.meta = cloneJson(origin.top.meta);
      return;
    }
    if (lists[key] !== undefined) output[key] = lists[key];
    else if (Object.hasOwn(origin.top, key)) output[key] = cloneJson(origin.top[key]);
  };
  for (const key of Object.keys(origin.top)) {
    if (key === 'meta' || Object.hasOwn(lists, key)) place(key);
    else if (key === '__proto__') Object.defineProperty(output, key, { value: cloneJson(origin.top[key]), writable: true, enumerable: true, configurable: true });
    else output[key] = cloneJson(origin.top[key]);
  }
  for (const key of ['meta', 'nodes', 'edges', 'groups', 'tags', 'customColorRules']) {
    if (!Object.hasOwn(output, key)) place(key);
  }
  return output;
}
