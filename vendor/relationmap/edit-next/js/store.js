/**
 * store.js — 编辑器的全部状态:这张图、选中了谁、撤销重做
 *
 * 任务书 4.5:
 *   - 状态全在这里(标题、副标题、设置也是),输入框不当存储。
 *   - 每次改动的事件带着"改了什么"(哪一类、哪些 id、哪些字段),监听的人按需重画,不许一改就整张重画。
 *   - 存到哪里不归这里管(宿主接口另接)。
 *
 * 改图只有一条路:apply(图 => 新图)。图是不可变的:改哪里就换哪里的对象,别处原样引用,
 * chart.origin(读进来时的原件,见 chart-schema.js)跟着 { ...chart } 一起走。
 * "改了什么"不靠调用方申报,由新旧两张图比出来(没动的对象引用相同,一眼跳过),所以不会漏报。
 *
 * 'change' 事件带的东西:{ chart, previous, delta, source, origin, continued }。
 *   source = 'apply' | 'undo' | 'redo' | 'load';origin = 调用方自己标的来处(名单打的字标 'list');
 *   continued = 这次改动并进了上一步撤销(同一个 coalesce 键连着改:打字、拖滑块)。这时 previous 那张图已经没人拿得回来了
 *   (撤销只会回到这一步开始之前),所以按图的对象记账的监听(名单那一栏)可以跳过中间这些图,等这一步结束再算一次。
 *
 * Usage:
 *   const store = createStore(readChart(json));
 *   store.on('change', ({ chart, delta, source }) => { ... });
 *   store.apply(chart => ({ ...chart, title: 'New title' }));
 *   store.checkpoint({ origin: 'list' });      // 图没变,只压一步撤销(名单里只动了排版)
 *   store.undo();
 */

const HISTORY_LIMIT = 50;           // 首页写的是"最近 15 步",这里留得更多
const COALESCE_WINDOW = 1200;       // 同一处连着改(打字、拖滑块),这么多毫秒之内并成一步撤销

const NODE_FIELDS = ['name', 'subtitle', 'description', 'groups', 'tags', 'color', 'avatar', 'radius', 'x', 'y', 'autoPlaced'];
const EDGE_FIELDS = ['source', 'target', 'label', 'bidirectional', 'color'];
const LABEL_ITEM_FIELDS = ['name', 'color', 'note'];
const RULE_FIELDS = ['keyword', 'color'];
const META_FIELDS = ['title', 'subtitle', 'lore'];
const SETTING_FIELDS = ['nodeRadius', 'showGroups', 'avatarStyle', 'nodeShape'];

function sameValue(left, right) {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function diffList(previous, next, fields) {
  const result = { added: [], removed: [], changed: new Map(), reordered: false };
  if (previous === next) return result;
  const previousById = new Map(previous.map(item => [item.id, item]));
  const survivors = [];
  for (const item of next) {
    const before = previousById.get(item.id);
    if (!before) { result.added.push(item.id); continue; }
    survivors.push(item.id);
    previousById.delete(item.id);
    if (before === item) continue;
    const changedFields = new Set(fields.filter(field => !sameValue(before[field], item[field])));
    if (changedFields.size) result.changed.set(item.id, changedFields);
  }
  result.removed = [...previousById.keys()];
  // 留下来的那些,先后顺序变了没有(顺序影响缺省颜色、谁画在上面、多条线的槽位)
  const removedSet = new Set(result.removed);
  const previousOrder = previous.filter(item => !removedSet.has(item.id)).map(item => item.id);
  result.reordered = !sameValue(previousOrder, survivors);
  return result;
}

function listChanged(list) {
  return list.added.length > 0 || list.removed.length > 0 || list.changed.size > 0 || list.reordered;
}

/**
 * 两张图差在哪。
 * 返回 { whole, meta: Set, settings: Set, nodes, edges, groups, tags, rules: boolean, empty: boolean };
 * nodes / edges / groups / tags 各是 { added: [id], removed: [id], changed: Map(id → Set(字段)), reordered }。
 * whole = 这不是一次小改(整张换了,或者顺序乱了),监听的人整张重画。
 */
export function diffCharts(previous, next) {
  const delta = {
    whole: false,
    meta: new Set(META_FIELDS.filter(field => previous[field] !== next[field])),
    settings: new Set(SETTING_FIELDS.filter(field => previous.settings[field] !== next.settings[field])),
    nodes: diffList(previous.nodes, next.nodes, NODE_FIELDS),
    edges: diffList(previous.edges, next.edges, EDGE_FIELDS),
    groups: diffList(previous.groups, next.groups, LABEL_ITEM_FIELDS),
    tags: diffList(previous.tags, next.tags, LABEL_ITEM_FIELDS),
    rules: listChanged(diffList(previous.customColorRules, next.customColorRules, RULE_FIELDS)),
  };
  delta.whole = previous.origin !== next.origin
    || delta.nodes.reordered || delta.edges.reordered || delta.groups.reordered || delta.tags.reordered;
  delta.empty = !delta.whole && delta.meta.size === 0 && delta.settings.size === 0 && !delta.rules
    && !listChanged(delta.nodes) && !listChanged(delta.edges) && !listChanged(delta.groups) && !listChanged(delta.tags);
  return delta;
}

/** 自动布局摆的位置,用户一旦动过图就认下来(之后存盘会写),不然下次打开又重排一遍、位置对不上。 */
function adoptPlacement(chart) {
  if (!chart.nodes.some(node => node.autoPlaced)) return chart;
  return { ...chart, nodes: chart.nodes.map(node => (node.autoPlaced ? { ...node, autoPlaced: false } : node)) };
}

/** 这两张图除了"自动摆的位置被认下来"之外没有别的差别(delta 是 diffCharts 的结果)。 */
function onlyAdoptsPlacement(delta) {
  if (delta.whole || delta.meta.size || delta.settings.size || delta.rules) return false;
  if (listChanged(delta.edges) || listChanged(delta.groups) || listChanged(delta.tags)) return false;
  if (delta.nodes.added.length || delta.nodes.removed.length || delta.nodes.reordered) return false;
  for (const fields of delta.nodes.changed.values()) {
    if (fields.size !== 1 || !fields.has('autoPlaced')) return false;
  }
  return true;
}

export function createStore(initialChart) {
  let chart = initialChart;
  let selection = null;               // { kind: 'node' | 'edge', id } | null
  let past = [];
  let future = [];
  let lastCoalesceKey = null;
  let lastCoalesceTime = 0;
  const listeners = { change: new Set(), selection: new Set(), before: new Set() };

  const emit = (type, payload) => {
    for (const listener of [...listeners[type]]) listener(payload);
  };

  const replaceChart = (next, source, origin, continued = false) => {
    const previous = chart;
    const delta = diffCharts(previous, next);
    chart = next;
    // 选中的东西没了就取消选中
    if (selection) {
      const list = selection.kind === 'node' ? chart.nodes : chart.edges;
      if (!list.some(item => item.id === selection.id)) {
        selection = null;
        emit('selection', { selection });
      }
    }
    emit('change', { chart, previous, delta, source, origin, continued });
    return delta;
  };

  return {
    get chart() { return chart; },
    get selection() { return selection; },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },

    /**
     * 订阅。type: 'change'(图变了)| 'selection'(选中变了)| 'before'(马上要改图了,还没改;带 { origin })。
     * 'before' 是给名单那一栏用的:图要从别处改(画布、撤销重做)之前,它先把正在打的那一行定稿,
     * 后来的改动才落在一张和名单对得上的图上。监听的人可以在里面再调 apply,外面这一次接着照改完的图算。
     * 返回取消订阅的函数。
     */
    on(type, listener) {
      listeners[type].add(listener);
      return () => listeners[type].delete(listener);
    },

    /** 整张换图(打开文件、模板、存档)。清空撤销栈。 */
    load(nextChart) {
      past = [];
      future = [];
      lastCoalesceKey = null;
      selection = null;
      const previous = chart;
      chart = nextChart;
      emit('selection', { selection });
      emit('change', { chart, previous, delta: { ...diffCharts(previous, nextChart), whole: true, empty: false }, source: 'load' });
    },

    /**
     * 改图。producer 拿到现在的图,返回新图(没改就原样返回,什么都不会发生)。
     * options.coalesce:同一个键连着改,在 COALESCE_WINDOW 之内并成一步撤销(打字、拖滑块)。
     * options.coalesceWindow:换一个时限。在一张小卡里改名是"一次编辑会话一步撤销",中间停多久都算同一步,
     *   调用方给每次会话一个不重样的键,时限传 Infinity。
     * options.record = false:不进撤销栈(只用于不该单独撤销的收尾动作)。
     * options.origin:谁改的,原样带在事件里(名单打出来的改动标 'list',名单那一栏就不用再把它写回名单)。
     * 并进同一步的改动如果正好改回了这一步开始之前的样子(打了几个字又删掉),这一步就当没发生过,不留一个空的撤销。
     * 返回 delta;没改返回 null。
     */
    apply(producer, options = {}) {
      emit('before', { origin: options.origin });
      const produced = producer(chart);
      if (!produced || produced === chart) return null;
      const next = adoptPlacement(produced);
      if (diffCharts(chart, next).empty) return null;
      const now = Date.now();
      const coalesced = options.coalesce && options.coalesce === lastCoalesceKey
        && now - lastCoalesceTime < (options.coalesceWindow ?? COALESCE_WINDOW);
      if (coalesced && options.record !== false && past.length && onlyAdoptsPlacement(diffCharts(past[past.length - 1], next))) {
        lastCoalesceKey = null;
        return replaceChart(past.pop(), 'apply', options.origin, true);
      }
      if (options.record !== false && !coalesced) {
        past.push(chart);
        if (past.length > HISTORY_LIMIT) past.shift();
      }
      if (options.record !== false) future = [];
      lastCoalesceKey = options.coalesce || null;
      lastCoalesceTime = now;
      return replaceChart(next, 'apply', options.origin, Boolean(coalesced));
    },

    /**
     * 图没变,但名单那一栏有只属于它自己的改动(空行、注释、删掉了还在等确认的行):压一步撤销,
     * 不然这些字撤不回来,在名单里按撤销还会错撤掉更早的一步。
     * 图换成一个内容相同的新对象(名单那一栏按对象记着各自的原文,见 list-bridge.js),事件照发,delta 是空的。
     * 自动摆的位置不在这里认下:图一个值都没变,存盘不该多出坐标。
     */
    checkpoint(options = {}) {
      emit('before', { origin: options.origin });
      past.push(chart);
      if (past.length > HISTORY_LIMIT) past.shift();
      future = [];
      lastCoalesceKey = null;
      return replaceChart({ ...chart }, 'apply', options.origin);
    },

    undo() {
      emit('before', { origin: 'history' });
      if (!past.length) return null;
      future.push(chart);
      lastCoalesceKey = null;
      return replaceChart(past.pop(), 'undo');
    },

    redo() {
      emit('before', { origin: 'history' });
      if (!future.length) return null;
      past.push(chart);
      lastCoalesceKey = null;
      return replaceChart(future.pop(), 'redo');
    },

    select(nextSelection) {
      const same = (selection === null && nextSelection === null)
        || (selection && nextSelection && selection.kind === nextSelection.kind && selection.id === nextSelection.id);
      if (same) return;
      selection = nextSelection ? { kind: nextSelection.kind, id: nextSelection.id } : null;
      emit('selection', { selection });
    },
  };
}
