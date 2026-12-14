/**
 * scene.js — 图 → "要画什么"(每个人的尺寸和名牌、每条线的路径和箭头、关系名落在哪、分组色块)
 *
 * 画布、导出、命中判定都读同一份 scene,所以三处长得一样、点得一样(任务书 4.2)。
 * 这里只算不画:不碰 DOM,文字宽度由调用方给的 measure(text, font) 量(浏览器里是 canvas measureText,
 * node 里跑测试时给一个估算的)。画在 paint.js。
 *
 * scene 是可变的:拖一个人时只重算跟着动的那几条线和色块(moveNodes),
 * store 里的图变了按"改了什么"局部更新(syncScene),只有全局设置变了才整份重建。
 *
 * 颜色规则走老编辑器的 config.js(线自己的 color > 自定规则 > 七类关键词),老图不变色。
 *
 * Usage:
 *   const scene = createScene(chart, measure);
 *   const touched = moveNodes(scene, [{ id, x, y }]);   // → { nodes, edges, hulls } 要重画的 id
 *   const hit = hitTest(scene, worldX, worldY, slack);  // → { kind: 'node' | 'edge', id } | null
 */

import { edgeColor, setCustomKeywordRules, NODE_COLORS } from '../../edit/js/config.js';
import { resolveNodeAvatar } from '../../edit/js/avatar-style.js';
import { safeColor } from '../../edit/js/utils.js';
import { FALLBACK_NAME } from './chart-schema.js';
import {
  assignSlots, edgeCurve, labelStagger, visibleSpan, edgeStroke, strokePath, trianglesPath,
  curvePoint, curveSegment, curveBounds, distanceToCurve,
  boxesOverlapArea, boxContains, convexHull, polygonPath, ARROW_LENGTH,
  isRoundFace, roundedSquareDistance,
} from './geometry.js';

// ─────────────────────────── 尺寸 ───────────────────────────
// 一个人 = 头像(圆,或者设置里选的圆角方)+ 下面的白底名牌(首页首屏演示的样子)。
// 缺省半径 30 时,连名字副标题一共高 60 + 3 + 1 + 15 + 13 + 2 = 94 px(老编辑器约 90)。

export const NAME_FONT = { size: 13, weight: 600, lineHeight: 15 };
export const SUBTITLE_FONT = { size: 11, weight: 400, lineHeight: 13 };
export const LABEL_FONT = { size: 12, weight: 600, lineHeight: 14 };
export const GROUP_FONT = { size: 12, weight: 600, lineHeight: 14 };

export const MINIMUM_RADIUS = 12;               // data-format.md:单个人 12–60
export const MAXIMUM_RADIUS = 60;
export const SQUARE_CORNER_RATIO = 0.4;         // 方头像(settings.nodeShape = 'square')的圆角 = 半径 × 0.4,也就是边长的两成;半径 30 时是 12
export const AVATAR_RING_WIDTH = 1.5;           // 头像外的一圈角色色
export const AVATAR_RING_GAP = 1.5;             // 色圈和头像之间的白缝;色圈外沿 = 半径,占地不涨
export const PLATE_GAP = 3;                     // 头像底到名牌顶
export const PLATE_PADDING_X = 7;
export const PLATE_PADDING_TOP = 1;
export const PLATE_PADDING_BOTTOM = 2;
export const PLATE_CORNER = 6;
export const PLATE_TEXT_WIDTH = 148;            // 名字超过这么宽就折成两行,再长截断;副标题一行截断
export const NAME_MAXIMUM_LINES = 2;
export const TAG_DOT = 6;
export const TAG_DOT_GAP = 3;
export const TAG_ROW_HEIGHT = 9;
export const TAG_MAXIMUM_DOTS = 8;
export const LABEL_TEXT_WIDTH = 150;            // 关系名超过这么宽就折行,最多三行
export const LABEL_MAXIMUM_LINES = 3;
export const LABEL_PADDING_X = 3;
export const LABEL_PADDING_Y = 1;
export const HULL_PADDING = 14;                 // 分组色块比成员外沿胖出来这么多
export const HULL_OPACITY = 0.1;
const HULL_NAME_GAP = 5;                        // 组名离色块的边

// 关系名沿线找落点的顺序:先正中,再往两边挪(首页 hero-attract.js 的 LABEL_STOPS)
const LABEL_STOPS = [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73];
const SIBLING_OVERLAP_WEIGHT = 1000;            // 压到同一对人的另一条关系名:几乎不许
const OVERLAP_WEIGHT = 10;                      // 压到人或别的关系名:尽量躲
const GRID_CELL = 160;
export const FALLBACK_TAG_COLOR = '#9AA0A6';      // 标签、分组自己的颜色不合规矩时用;图例(legend-model.js)取同一个
export const FALLBACK_GROUP_COLOR = '#8C8577';

// ─────────────────────────── 文字 ───────────────────────────

export function collapseWhitespace(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

const CJK = /[⺀-鿿豈-﫿＀-￯぀-ヿ가-힯]/;

/** 拆成能断行的小段:西文按词,中日韩文字一个字一段。每段记着前面要不要空格。 */
function breakableTokens(text) {
  const tokens = [];
  let word = '';
  let spaceBefore = false;
  const flush = () => {
    if (word) { tokens.push({ text: word, spaceBefore }); word = ''; spaceBefore = false; }
  };
  for (const character of text) {
    if (character === ' ') { flush(); spaceBefore = true; continue; }
    if (CJK.test(character)) {
      flush();
      tokens.push({ text: character, spaceBefore });
      spaceBefore = false;
      continue;
    }
    word += character;
  }
  flush();
  return tokens;
}

/** 一行放不下就从尾巴截,补上省略号。 */
export function fitLine(text, font, maximumWidth, measure) {
  const width = measure(text, font);
  if (width <= maximumWidth) return { text, width };
  const characters = Array.from(text);
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(characters.slice(0, middle).join('').trimEnd() + '…', font) <= maximumWidth) low = middle; else high = middle - 1;
  }
  const fitted = characters.slice(0, low).join('').trimEnd() + '…';
  return { text: fitted, width: measure(fitted, font) };
}

/** 折行:最多 maximumLines 行,最后一行放不下就截断。返回 { lines: [{ text, width }], width }。 */
export function wrapText(text, font, maximumWidth, maximumLines, measure) {
  const whole = measure(text, font);
  if (whole <= maximumWidth) return { lines: [{ text, width: whole }], width: whole };
  const lines = [];
  let current = '';
  const tokens = breakableTokens(text);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const candidate = current ? current + (token.spaceBefore ? ' ' : '') + token.text : token.text;
    if (!current || measure(candidate, font) <= maximumWidth) { current = candidate; continue; }
    if (lines.length === maximumLines - 1) {
      // 最后一行:把剩下的全接上,交给 fitLine 截断
      current += tokens.slice(index).map(item => (item.spaceBefore ? ' ' : '') + item.text).join('');
      break;
    }
    lines.push(current);
    current = token.text;
  }
  lines.push(current);
  const fitted = lines.map(line => fitLine(line, font, maximumWidth, measure));
  return { lines: fitted, width: Math.max(...fitted.map(line => line.width)) };
}

/** 没有头像时圆里写的首字母:最多两个词的头一个字。 */
export function initialsOf(name) {
  return collapseWhitespace(name).split(' ').filter(Boolean).slice(0, 2)
    .map(word => Array.from(word)[0].toUpperCase()).join('');
}

// ─────────────────────────── 取值:缺省值只在这里用,不写回图里 ───────────────────────────

export function nodeRadiusOf(node, settings) {
  const radius = typeof node.radius === 'number' ? node.radius : settings.nodeRadius;
  return Math.max(MINIMUM_RADIUS, Math.min(MAXIMUM_RADIUS, radius));
}

/**
 * 这么大的头像,圆角是多少:圆的图是 null(geometry.js 里 null = 圆),方的图是 半径 × SQUARE_CORNER_RATIO。
 * 方头像和圆头像占一样大的方框(半边长 = 半径),所以名牌、包围盒、自动布局都不用跟着形状变。
 */
export function nodeCornerOf(radius, settings) {
  return settings.nodeShape === 'square' ? radius * SQUARE_CORNER_RATIO : null;
}

/** 头像地址只放行图片的 data URI、http(s) 和本站路径。图是外来数据,别的协议一律不要。 */
export function safeImageHref(value) {
  const href = String(value ?? '').trim();
  if (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(href)) return href;
  if (/^https?:\/\//i.test(href)) return href;
  if (/^\/(?!\/)/.test(href)) return href;
  return '';
}

// ─────────────────────────── 格子索引(粗筛附近有谁) ───────────────────────────

function createGrid() {
  const cells = new Map();
  const boxes = new Map();
  const eachCell = (box, visit) => {
    const fromX = Math.floor(box.left / GRID_CELL);
    const toX = Math.floor(box.right / GRID_CELL);
    const fromY = Math.floor(box.top / GRID_CELL);
    const toY = Math.floor(box.bottom / GRID_CELL);
    for (let cellX = fromX; cellX <= toX; cellX += 1) {
      for (let cellY = fromY; cellY <= toY; cellY += 1) visit(`${cellX},${cellY}`);
    }
  };
  return {
    set(id, box) {
      this.delete(id);
      boxes.set(id, box);
      eachCell(box, (key) => {
        if (!cells.has(key)) cells.set(key, new Set());
        cells.get(key).add(id);
      });
    },
    delete(id) {
      const box = boxes.get(id);
      if (!box) return;
      eachCell(box, (key) => {
        const cell = cells.get(key);
        if (!cell) return;
        cell.delete(id);
        if (!cell.size) cells.delete(key);
      });
      boxes.delete(id);
    },
    /** 和 box 可能相交的 id(粗筛,调用方再算准确的相交面积) */
    near(box) {
      const found = new Set();
      eachCell(box, (key) => {
        const cell = cells.get(key);
        if (cell) for (const id of cell) found.add(id);
      });
      return found;
    },
    get(id) { return boxes.get(id); },
  };
}

// ─────────────────────────── 人 ───────────────────────────

function buildNodeBox(scene, node, index) {
  const { chart, measure } = scene;
  const radius = nodeRadiusOf(node, chart.settings);
  const displayName = collapseWhitespace(node.name) || FALLBACK_NAME;
  const name = wrapText(displayName, NAME_FONT, PLATE_TEXT_WIDTH, NAME_MAXIMUM_LINES, measure);
  const subtitleText = collapseWhitespace(node.subtitle);
  const subtitle = subtitleText ? fitLine(subtitleText, SUBTITLE_FONT, PLATE_TEXT_WIDTH, measure) : null;
  const tagColors = [];
  for (const tagId of node.tags || []) {
    if (!scene.tagColors.has(tagId) || tagColors.length >= TAG_MAXIMUM_DOTS) continue;
    tagColors.push(safeColor(scene.tagColors.get(tagId)) || FALLBACK_TAG_COLOR);
  }
  const tagsWidth = tagColors.length ? tagColors.length * TAG_DOT + (tagColors.length - 1) * TAG_DOT_GAP : 0;
  const contentWidth = Math.max(name.width, subtitle ? subtitle.width : 0, tagsWidth);
  const avatar = safeImageHref(resolveNodeAvatar(node));
  return {
    id: node.id,
    x: node.x ?? 0,
    y: node.y ?? 0,
    radius,
    corner: nodeCornerOf(radius, chart.settings),      // null = 圆
    color: safeColor(node.color) || NODE_COLORS[index % NODE_COLORS.length],
    avatar,
    initials: avatar ? '' : initialsOf(displayName) || '?',
    fullName: displayName,
    nameLines: name.lines.map(line => line.text),
    subtitle: subtitle ? subtitle.text : '',
    tagColors,
    plateWidth: Math.ceil(contentWidth) + PLATE_PADDING_X * 2,
    plateHeight: PLATE_PADDING_TOP + name.lines.length * NAME_FONT.lineHeight
      + (subtitle ? SUBTITLE_FONT.lineHeight : 0) + (tagColors.length ? TAG_ROW_HEIGHT : 0) + PLATE_PADDING_BOTTOM,
    plateTop: radius + PLATE_GAP,               // 相对圆心
    groups: [...(node.groups || [])],
  };
}

/**
 * 只量尺寸,不建整份 scene:每个人的头像半径和名牌大小。自动布局要先知道每个人占多大地方。
 * 返回 Map(id → 和 scene.nodes 里一样形状的 box,坐标还没有的记 0)。
 */
export function measureNodes(chart, measure) {
  const context = { chart, measure, tagColors: new Map(chart.tags.map(tag => [tag.id, tag.color])) };
  return new Map(chart.nodes.map((node, index) => [node.id, buildNodeBox(context, node, index)]));
}

/** 只量每条线的关系名占多大(没有名字的是 0 × 0)。自动布局用它算两个人之间该留多宽。返回 Map(线 id → { width, height })。 */
export function measureLabels(chart, measure) {
  const context = { measure };
  return new Map(chart.edges.map((edge) => {
    const shape = buildEdgeShape(context, edge);
    return [edge.id, { width: shape.labelWidth, height: shape.labelHeight }];
  }));
}

/** 名牌在画布上的矩形 */
export function plateBoxOf(box) {
  return {
    left: box.x - box.plateWidth / 2, top: box.y + box.plateTop,
    right: box.x + box.plateWidth / 2, bottom: box.y + box.plateTop + box.plateHeight,
  };
}

export function avatarBoxOf(box) {
  return { left: box.x - box.radius, top: box.y - box.radius, right: box.x + box.radius, bottom: box.y + box.radius };
}

/** 一个人整块的包围盒(头像 + 名牌) */
export function nodeBoundsOf(box) {
  const half = Math.max(box.radius, box.plateWidth / 2);
  return { left: box.x - half, top: box.y - box.radius, right: box.x + half, bottom: box.y + box.plateTop + box.plateHeight };
}

function footprintOf(box) {
  return { x: box.x, y: box.y, radius: box.radius, corner: box.corner, plate: plateBoxOf(box) };
}

// ─────────────────────────── 线 ───────────────────────────

function buildEdgeShape(scene, edge) {
  const labelText = collapseWhitespace(edge.label);
  const label = labelText ? wrapText(labelText, LABEL_FONT, LABEL_TEXT_WIDTH, LABEL_MAXIMUM_LINES, scene.measure) : null;
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    bidirectional: Boolean(edge.bidirectional),
    color: edgeColor(edge),
    fullLabel: labelText,
    labelLines: label ? label.lines.map(line => line.text) : [],
    labelWidth: label ? Math.ceil(label.width) + LABEL_PADDING_X * 2 : 0,
    labelHeight: label ? label.lines.length * LABEL_FONT.lineHeight + LABEL_PADDING_Y * 2 : 0,
    slot: 0, count: 1, pairKey: '',
    visible: false, curve: null, span: null, path: '', arrowPath: '', straight: true,
    labelFrom: 0, labelTo: 1, labelShift: 0, labelBox: null, bounds: null,
  };
}

/** 重算一条线的路径和箭头(两头的人挪了、槽位变了都走这里)。关系名的落点另算。 */
function shapeEdge(scene, shape) {
  const source = scene.nodes.get(shape.source);
  const target = scene.nodes.get(shape.target);
  shape.visible = false;
  shape.curve = null;
  shape.span = null;
  shape.path = '';
  shape.arrowPath = '';
  shape.bounds = null;
  // 自己连自己、两头有人不在:不画,也不报错(库里 0 条,外来数据可能有)
  if (!source || !target || shape.source === shape.target) return;
  const curve = edgeCurve(source, target, shape.source < shape.target, shape.slot, shape.count);
  if (!curve) return;
  const span = visibleSpan(curve, footprintOf(source), footprintOf(target));
  if (!span) return;
  const stroke = edgeStroke(curve, span, shape.bidirectional);
  shape.visible = true;
  shape.curve = curve;
  shape.span = span;
  shape.straight = shape.slot === 0;
  shape.path = strokePath(stroke.stroke, shape.straight);
  shape.arrowPath = trianglesPath(stroke.arrows);
  shape.labelFrom = stroke.labelFrom;
  shape.labelTo = stroke.labelTo;
  shape.labelShift = labelStagger(source, target, shape.source < shape.target, shape.slot);
  const bounds = curveBounds(curveSegment(curve, span.from, span.to));
  shape.bounds = {
    left: bounds.minX - ARROW_LENGTH, top: bounds.minY - ARROW_LENGTH,
    right: bounds.maxX + ARROW_LENGTH, bottom: bounds.maxY + ARROW_LENGTH,
  };
}

function labelBoxAt(shape, centerX, centerY) {
  return {
    left: centerX - shape.labelWidth / 2, top: centerY - shape.labelHeight / 2,
    right: centerX + shape.labelWidth / 2, bottom: centerY + shape.labelHeight / 2,
  };
}

/** 一个候选落点压到多少东西。人(头像、名牌分开算)和别的关系名各算面积,同一对人的另一条权重最高。 */
function overlapScore(scene, shape, box) {
  let score = 0;
  for (const nodeId of scene.nodeGrid.near(box)) {
    const node = scene.nodes.get(nodeId);
    if (!node) continue;
    score += (boxesOverlapArea(box, avatarBoxOf(node)) + boxesOverlapArea(box, plateBoxOf(node))) * OVERLAP_WEIGHT;
  }
  for (const edgeId of scene.labelGrid.near(box)) {
    if (edgeId === shape.id) continue;
    const other = scene.edges.get(edgeId);
    if (!other || !other.labelBox) continue;
    const area = boxesOverlapArea(box, other.labelBox);
    if (area) score += area * (other.pairKey === shape.pairKey ? SIBLING_OVERLAP_WEIGHT : OVERLAP_WEIGHT);
  }
  return score;
}

/**
 * 给一条线的关系名找落点:沿线试几个位置,挑压得最少的;一样少的取靠前的。结果是确定的。
 * 第一个位置和老编辑器一样:露出来那一段的正中,多条线再按槽位沿线错开(labelShift)。
 * 没东西挡着就落在那里,所以同一张图在老编辑器、分享页、这里,关系名在同一处;挡着了才往两边挪。
 */
function placeLabel(scene, shape) {
  scene.labelGrid.delete(shape.id);
  shape.labelBox = null;
  if (!shape.visible || !shape.labelLines.length) return;
  const range = shape.labelTo - shape.labelFrom;
  let best = null;
  LABEL_STOPS.forEach((stop, order) => {
    const parameter = Math.max(shape.labelFrom, Math.min(shape.labelTo, shape.labelFrom + range * stop + shape.labelShift));
    const point = curvePoint(shape.curve, parameter);
    const box = labelBoxAt(shape, point.x, point.y);
    const score = overlapScore(scene, shape, box) + order;
    if (!best || score < best.score) best = { score, box };
  });
  shape.labelBox = best.box;
  scene.labelGrid.set(shape.id, best.box);
}

/**
 * 兜底:同一对人的几条关系名沿线找完落点还是互相压着(两人很近、关系名很长、一对十几条线),
 * 就在各自那条线的中点附近竖着排开,一个挨一个。保证"一对之内关系名相压 0"。
 */
function separateSiblingLabels(scene, pairKey) {
  const siblings = (scene.pairs.get(pairKey) || [])
    .map(edgeId => scene.edges.get(edgeId))
    .filter(shape => shape && shape.labelBox);
  if (siblings.length < 2) return [];
  let overlapping = false;
  for (let first = 0; first < siblings.length && !overlapping; first += 1) {
    for (let second = first + 1; second < siblings.length; second += 1) {
      if (boxesOverlapArea(siblings[first].labelBox, siblings[second].labelBox) > 0) { overlapping = true; break; }
    }
  }
  if (!overlapping) return [];
  const anchored = siblings.map((shape) => {
    const parameter = Math.max(shape.labelFrom, Math.min(shape.labelTo, (shape.labelFrom + shape.labelTo) / 2 + shape.labelShift));
    const middle = curvePoint(shape.curve, parameter);
    return { shape, x: middle.x, y: middle.y };
  }).sort((left, right) => left.y - right.y || left.shape.slot - right.shape.slot);
  const STACK_GAP = 2;
  const totalHeight = anchored.reduce((sum, item) => sum + item.shape.labelHeight, 0) + STACK_GAP * (anchored.length - 1);
  const centerY = anchored.reduce((sum, item) => sum + item.y, 0) / anchored.length;
  let top = centerY - totalHeight / 2;
  for (const item of anchored) {
    const box = labelBoxAt(item.shape, item.x, top + item.shape.labelHeight / 2);
    item.shape.labelBox = box;
    scene.labelGrid.set(item.shape.id, box);
    top += item.shape.labelHeight + STACK_GAP;
  }
  return anchored.map(item => item.shape.id);
}

// ─────────────────────────── 分组色块 ───────────────────────────

function buildHull(scene, group) {
  const memberIds = scene.groupMembers.get(group.id) || [];
  if (!memberIds.length) return null;
  const points = [];
  let bounds = null;
  for (const nodeId of memberIds) {
    const box = scene.nodes.get(nodeId);
    if (!box) continue;
    // 头像取八个方向的点,名牌取四个角;再靠粗圆角描边把凸包"吹胖"(paint.js)
    if (isRoundFace(box)) {
      for (let step = 0; step < 8; step += 1) {
        const angle = (Math.PI / 4) * step;
        points.push({ x: box.x + Math.cos(angle) * box.radius, y: box.y + Math.sin(angle) * box.radius });
      }
    } else {
      // 方头像:每个圆角取三个点(弧的两头和弧顶),四个角十二个点。只取八个方向的话圆角会戳到色块外面
      const flat = box.radius - box.corner;
      const tip = flat + box.corner * Math.SQRT1_2;
      for (const [signX, signY] of [[1, -1], [1, 1], [-1, 1], [-1, -1]]) {
        points.push(
          { x: box.x + signX * flat, y: box.y + signY * box.radius },
          { x: box.x + signX * tip, y: box.y + signY * tip },
          { x: box.x + signX * box.radius, y: box.y + signY * flat },
        );
      }
    }
    const plate = plateBoxOf(box);
    points.push({ x: plate.left, y: plate.top }, { x: plate.right, y: plate.top }, { x: plate.left, y: plate.bottom }, { x: plate.right, y: plate.bottom });
    const nodeBounds = nodeBoundsOf(box);
    bounds = bounds
      ? { left: Math.min(bounds.left, nodeBounds.left), top: Math.min(bounds.top, nodeBounds.top), right: Math.max(bounds.right, nodeBounds.right), bottom: Math.max(bounds.bottom, nodeBounds.bottom) }
      : nodeBounds;
  }
  if (!bounds) return null;
  const name = collapseWhitespace(group.name);
  const outer = { left: bounds.left - HULL_PADDING, top: bounds.top - HULL_PADDING, right: bounds.right + HULL_PADDING, bottom: bounds.bottom + HULL_PADDING };
  const hull = {
    id: group.id,
    name,
    color: safeColor(group.color) || FALLBACK_GROUP_COLOR,
    path: polygonPath(convexHull(points)),
    labelX: (bounds.left + bounds.right) / 2,
    labelY: outer.top - HULL_NAME_GAP,
    nameBox: null,
    bounds: outer,
  };
  if (!name) return hull;
  // 组名放色块正上方;那里被人、关系名或别的组名占着,就放正下方(挑压得少的那边,一样就放上面)
  const halfWidth = scene.measure(name, GROUP_FONT) / 2 + 2;
  const centerX = hull.labelX;
  const boxAt = baseline => ({ left: centerX - halfWidth, top: baseline - GROUP_FONT.size, right: centerX + halfWidth, bottom: baseline + 3 });
  const blocked = (box) => {
    let area = 0;
    for (const nodeId of scene.nodeGrid.near(box)) {
      const node = scene.nodes.get(nodeId);
      if (node) area += boxesOverlapArea(box, avatarBoxOf(node)) + boxesOverlapArea(box, plateBoxOf(node));
    }
    for (const edgeId of scene.labelGrid.near(box)) {
      const shape = scene.edges.get(edgeId);
      if (shape && shape.labelBox) area += boxesOverlapArea(box, shape.labelBox);
    }
    for (const other of scene.hulls.values()) {
      if (other.id !== group.id && other.nameBox) area += boxesOverlapArea(box, other.nameBox);
    }
    return area;
  };
  const above = outer.top - HULL_NAME_GAP;
  const below = outer.bottom + HULL_NAME_GAP + GROUP_FONT.size - 2;
  hull.labelY = blocked(boxAt(below)) < blocked(boxAt(above)) ? below : above;
  hull.nameBox = boxAt(hull.labelY);
  hull.bounds = {
    left: Math.min(outer.left, hull.nameBox.left), top: Math.min(outer.top, hull.nameBox.top),
    right: Math.max(outer.right, hull.nameBox.right), bottom: Math.max(outer.bottom, hull.nameBox.bottom),
  };
  return hull;
}

// ─────────────────────────── 整份建、局部改 ───────────────────────────

function indexChart(scene, chart) {
  scene.chart = chart;
  scene.tagColors = new Map(chart.tags.map(tag => [tag.id, tag.color]));
  scene.groupById = new Map(chart.groups.map(group => [group.id, group]));
  scene.groupMembers = new Map();
  for (const node of chart.nodes) {
    for (const groupId of node.groups || []) {
      if (!scene.groupById.has(groupId)) continue;
      if (!scene.groupMembers.has(groupId)) scene.groupMembers.set(groupId, []);
      scene.groupMembers.get(groupId).push(node.id);
    }
  }
  scene.nodeOrder = chart.nodes.map(node => node.id);
  scene.edgeOrder = chart.edges.map(edge => edge.id);
  scene.hullOrder = chart.groups.map(group => group.id);
  // 配色规则是 config.js 里的模块级状态:读图、改规则之后都要灌一次
  setCustomKeywordRules(chart.customColorRules.map(rule => ({ keyword: rule.keyword, color: rule.color })));
}

function indexEdges(scene, chart) {
  const slots = assignSlots(chart.edges);
  scene.pairs = new Map();
  scene.incident = new Map();
  for (const edge of chart.edges) {
    const { pairKey } = slots.get(edge.id);
    if (!scene.pairs.has(pairKey)) scene.pairs.set(pairKey, []);
    scene.pairs.get(pairKey).push(edge.id);
    for (const nodeId of [edge.source, edge.target]) {
      if (!scene.incident.has(nodeId)) scene.incident.set(nodeId, new Set());
      scene.incident.get(nodeId).add(edge.id);
    }
  }
  return slots;
}

function rebuildHulls(scene, groupIds) {
  const touched = [];
  for (const groupId of groupIds) {
    const group = scene.groupById.get(groupId);
    const hull = group && scene.chart.settings.showGroups ? buildHull(scene, group) : null;
    if (hull) scene.hulls.set(groupId, hull); else scene.hulls.delete(groupId);
    touched.push(groupId);
  }
  return touched;
}

/** 按顺序重排一批线的关系名(先把它们的旧落点全撤掉,免得互相躲着旧位置),再给涉及的每一对兜底。 */
function relabel(scene, edgeIds) {
  const wanted = new Set(edgeIds);
  const ordered = scene.edgeOrder.filter(edgeId => wanted.has(edgeId));
  for (const edgeId of ordered) scene.labelGrid.delete(edgeId);
  const pairKeys = new Set();
  for (const edgeId of ordered) {
    const shape = scene.edges.get(edgeId);
    placeLabel(scene, shape);
    if (shape.count > 1) pairKeys.add(shape.pairKey);
  }
  const alsoMoved = [];
  for (const pairKey of pairKeys) alsoMoved.push(...separateSiblingLabels(scene, pairKey));
  return alsoMoved;
}

/** 整份建。measure(text, font) 返回这段字用这个字号画出来多宽。 */
export function createScene(chart, measure) {
  const scene = {
    chart: null, measure,
    nodes: new Map(), edges: new Map(), hulls: new Map(),
    nodeOrder: [], edgeOrder: [], hullOrder: [],
    pairs: new Map(), incident: new Map(),
    tagColors: new Map(), groupById: new Map(), groupMembers: new Map(),
    nodeGrid: createGrid(), labelGrid: createGrid(),
  };
  indexChart(scene, chart);
  chart.nodes.forEach((node, index) => {
    const box = buildNodeBox(scene, node, index);
    scene.nodes.set(node.id, box);
    scene.nodeGrid.set(node.id, nodeBoundsOf(box));
  });
  const slots = indexEdges(scene, chart);
  for (const edge of chart.edges) {
    const shape = buildEdgeShape(scene, edge);
    Object.assign(shape, slots.get(edge.id));
    shapeEdge(scene, shape);
    scene.edges.set(edge.id, shape);
  }
  relabel(scene, scene.edgeOrder);
  rebuildHulls(scene, scene.hullOrder);
  return scene;
}

/**
 * 拖动时用:只挪位置,不经过 store。重算跟着动的线、它们的关系名、所在分组的色块。
 * 返回要重画的 id:{ nodes: [...], edges: [...], hulls: [...] }。
 */
export function moveNodes(scene, moves) {
  const edgeIds = new Set();
  const groupIds = new Set();
  const nodeIds = [];
  for (const move of moves) {
    const box = scene.nodes.get(move.id);
    if (!box) continue;
    box.x = move.x;
    box.y = move.y;
    scene.nodeGrid.set(box.id, nodeBoundsOf(box));
    nodeIds.push(box.id);
    for (const edgeId of scene.incident.get(box.id) || []) edgeIds.add(edgeId);
    for (const groupId of box.groups) groupIds.add(groupId);
  }
  for (const edgeId of edgeIds) shapeEdge(scene, scene.edges.get(edgeId));
  for (const edgeId of relabel(scene, edgeIds)) edgeIds.add(edgeId);
  return { nodes: nodeIds, edges: [...edgeIds], hulls: rebuildHulls(scene, groupIds) };
}

/**
 * 放下之后用:别的线的关系名如果被刚放下的人压住了,给它们重新找落点。
 * 拖动途中不做这件事(不相干的关系名跟着跳,看着乱)。返回挪了位置的线 id。
 */
export function relabelUnder(scene, nodeIds) {
  const covered = new Set();
  for (const nodeId of nodeIds) {
    const box = scene.nodes.get(nodeId);
    if (!box) continue;
    const bounds = nodeBoundsOf(box);
    for (const edgeId of scene.labelGrid.near(bounds)) {
      const shape = scene.edges.get(edgeId);
      if (!shape || !shape.labelBox || shape.source === nodeId || shape.target === nodeId) continue;
      if (boxesOverlapArea(shape.labelBox, avatarBoxOf(box)) + boxesOverlapArea(shape.labelBox, plateBoxOf(box)) > 0) covered.add(edgeId);
    }
  }
  if (!covered.size) return [];
  for (const edgeId of relabel(scene, covered)) covered.add(edgeId);
  return [...covered];
}

const NODE_FIELDS_THAT_RESHAPE = ['x', 'y', 'radius', 'name', 'subtitle', 'tags', 'groups'];

/**
 * store 里的图变了:按 delta 局部更新。
 * 返回 { all: true }(整份重建了,调用方整张重画)或
 * { nodes, edges, hulls, removedNodes, removedEdges }(只有这些要动)。
 * 全局的变化(设置、配色规则、标签、分组增删、整张换图)整份重建,它们本来就影响全图。
 */
export function syncScene(scene, chart, delta) {
  const global = delta.whole || delta.settings.size > 0 || delta.rules
    || delta.tags.added.length || delta.tags.removed.length || delta.tags.changed.size
    || delta.groups.added.length || delta.groups.removed.length;
  if (global) {
    const fresh = createScene(chart, scene.measure);
    Object.assign(scene, fresh);
    return { all: true };
  }
  indexChart(scene, chart);
  const touchedNodes = new Set();
  const touchedEdges = new Set();
  const touchedGroups = new Set([...delta.groups.changed.keys()]);
  const nodeById = new Map(chart.nodes.map((node, index) => [node.id, { node, index }]));
  const edgeById = new Map(chart.edges.map(edge => [edge.id, edge]));

  for (const nodeId of delta.nodes.removed) {
    const box = scene.nodes.get(nodeId);
    if (box) for (const groupId of box.groups) touchedGroups.add(groupId);
    scene.nodes.delete(nodeId);
    scene.nodeGrid.delete(nodeId);
  }
  for (const edgeId of delta.edges.removed) {
    scene.edges.delete(edgeId);
    scene.labelGrid.delete(edgeId);
  }
  const reshapedNodes = new Set();
  const refreshNode = (nodeId, reshapes) => {
    const entry = nodeById.get(nodeId);
    if (!entry) return;
    const previous = scene.nodes.get(nodeId);
    const box = buildNodeBox(scene, entry.node, entry.index);
    scene.nodes.set(nodeId, box);
    scene.nodeGrid.set(nodeId, nodeBoundsOf(box));
    touchedNodes.add(nodeId);
    if (reshapes) {
      reshapedNodes.add(nodeId);
      for (const groupId of box.groups) touchedGroups.add(groupId);
      if (previous) for (const groupId of previous.groups) touchedGroups.add(groupId);
    }
  };
  for (const nodeId of delta.nodes.added) refreshNode(nodeId, true);
  for (const [nodeId, fields] of delta.nodes.changed) {
    // 只有 autoPlaced 变了(自动摆的位置被认下来)不用重画
    if (fields.size === 1 && fields.has('autoPlaced')) continue;
    refreshNode(nodeId, NODE_FIELDS_THAT_RESHAPE.some(field => fields.has(field)));
  }

  // 槽位整份重排(几百条线不到一毫秒),只重算槽位变了的、两头的人变了形的、自己改过的线
  const slots = indexEdges(scene, chart);
  for (const edge of chart.edges) {
    const slot = slots.get(edge.id);
    let shape = scene.edges.get(edge.id);
    const changedFields = delta.edges.changed.get(edge.id);
    const isNew = !shape || delta.edges.added.includes(edge.id);
    if (isNew || changedFields) {
      shape = buildEdgeShape(scene, edgeById.get(edge.id));
      scene.edges.set(edge.id, shape);
      touchedEdges.add(edge.id);
    } else if (shape.slot !== slot.slot || shape.count !== slot.count || reshapedNodes.has(edge.source) || reshapedNodes.has(edge.target)) {
      touchedEdges.add(edge.id);
    }
    Object.assign(shape, slot);
  }
  for (const edgeId of touchedEdges) shapeEdge(scene, scene.edges.get(edgeId));
  for (const edgeId of relabel(scene, touchedEdges)) touchedEdges.add(edgeId);
  for (const edgeId of relabelUnder(scene, reshapedNodes)) touchedEdges.add(edgeId);

  return {
    all: false,
    nodes: [...touchedNodes],
    edges: [...touchedEdges],
    hulls: rebuildHulls(scene, touchedGroups),
    removedNodes: [...delta.nodes.removed],
    removedEdges: [...delta.edges.removed],
  };
}

// ─────────────────────────── 范围、命中 ───────────────────────────

/** 全图的包围盒(所有人的头像 + 名牌);一个人都没有返回 null。 */
export function sceneBounds(scene) {
  let bounds = null;
  for (const box of scene.nodes.values()) {
    const nodeBounds = nodeBoundsOf(box);
    bounds = bounds
      ? { left: Math.min(bounds.left, nodeBounds.left), top: Math.min(bounds.top, nodeBounds.top), right: Math.max(bounds.right, nodeBounds.right), bottom: Math.max(bounds.bottom, nodeBounds.bottom) }
      : nodeBounds;
  }
  return bounds;
}

/**
 * 这一点离这个人有多远(画布坐标):在头像或名牌里是 0,否则是到头像的边的距离(圆头像到圆边,方头像到圆角方的边)。
 * 按下、拖到别人身上亮起来、松手连线,三处都用这一个函数、每个人自己的半径(手感文档:三处必须同一个值)。
 */
export function distanceToNode(box, x, y) {
  if (boxContains(plateBoxOf(box), x, y)) return 0;
  if (isRoundFace(box)) return Math.max(0, Math.hypot(x - box.x, y - box.y) - box.radius);
  return Math.max(0, roundedSquareDistance(x - box.x, y - box.y, box.radius, box.corner));
}

/** 离 (x, y) 最近、且在 slack 以内的人;没有返回 null。画在上面的(数组靠后的)优先。 */
export function nodeAt(scene, x, y, slack = 0, excludeId = null) {
  let best = null;
  for (let index = scene.nodeOrder.length - 1; index >= 0; index -= 1) {
    const box = scene.nodes.get(scene.nodeOrder[index]);
    if (!box || box.id === excludeId) continue;
    const distance = distanceToNode(box, x, y);
    if (distance <= slack && (!best || distance < best.distance)) best = { id: box.id, distance };
  }
  return best;
}

function distanceToBox(box, x, y) {
  return Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));
}

/**
 * 离 (x, y) 最近、且够近的线(关系名的框算线的一部分);没有返回 null。
 * slack 给一个数,或者分开给 { line, label }:关系名只有十几像素高,手指要点得中,它的容差单独放宽。
 * label 给 null = 不认关系名的框(远景时关系名没画出来,看不见的东西不该点得中)。
 * 点正落在关系名的框里:画在上面的那条直接赢。否则谁近听谁的,一样近关系名优先。
 */
export function edgeAt(scene, x, y, slack = 0) {
  const lineSlack = typeof slack === 'number' ? slack : slack.line ?? 0;
  const ignoreLabels = typeof slack !== 'number' && slack.label === null;
  const labelSlack = typeof slack === 'number' ? Math.min(slack, 4) : slack.label ?? 0;
  let best = null;
  for (let index = scene.edgeOrder.length - 1; index >= 0; index -= 1) {
    const shape = scene.edges.get(scene.edgeOrder[index]);
    if (!shape || !shape.visible) continue;
    if (shape.labelBox && !ignoreLabels) {
      const distance = distanceToBox(shape.labelBox, x, y);
      if (distance === 0) return { id: shape.id, distance: 0, part: 'label' };
      if (distance <= labelSlack && (!best || distance < best.distance)) best = { id: shape.id, distance, part: 'label' };
    }
    if (!boxContains(shape.bounds, x, y, lineSlack)) continue;
    const { distance } = distanceToCurve(shape.curve, x, y, shape.span.from, shape.span.to);
    if (distance <= lineSlack && (!best || distance < best.distance)) best = { id: shape.id, distance, part: 'line' };
  }
  return best;
}

/** 这一点上是什么:人优先,其次线。slack 给一个数,或者 { node, line, label } 分开给。 */
export function hitTest(scene, x, y, slack = 0) {
  const nodeSlack = typeof slack === 'number' ? slack : slack.node ?? 0;
  const node = nodeAt(scene, x, y, nodeSlack);
  if (node) return { kind: 'node', id: node.id };
  const edge = edgeAt(scene, x, y, slack);
  return edge ? { kind: 'edge', id: edge.id, part: edge.part } : null;
}
