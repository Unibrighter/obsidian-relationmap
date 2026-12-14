/**
 * placing.js — 人该落在哪:拖完推开、新人找空位、一批新人排网格
 *
 * 都是纯计算,读 scene(scene.js)里每个人的头像和名牌,不碰 DOM,node 里能直接测。
 *
 * 推开(settleDrop)照首页演示(src/scripts/home/hero-attract.js 的 settleOverlap):
 *   两个头像的边相距不到 14 px 算"放到别人身上了",沿"他 → 我"的方向推到相距 22 px。
 * 首页的人一样大、名牌很小,只看头像就够。编辑器里名牌有副标题、比头像宽得多,只看头像的话
 * 推开之后两块名牌还叠着(2026-11-28 手机档实测:Pebble Cove 里把一个人拖到另一个人身上,名牌叠了一千多平方像素)。
 * 所以这里一个人算"头像 + 名牌"一整块,四样都不许新压上:脸挨脸、我的脸压他的名牌、他的脸压我的名牌、名牌压名牌。
 * 压上了就挪到落点附近哪样都不压的空位:先沿"他 → 我"的方向找(只碰到一个人、名牌又不碍事时,落点和首页一模一样);
 * 那个方向要挪很远才偏着找,每偏 1° 当成多挪 0.8 px(人从哪边放上去就从哪边滑出来,不会莫名其妙跳到对面)。
 *
 * 只管"新压上的":拖之前就压着的那一对、那一样(密图里并排的长名字本来就挨着)不算,不然在密图里挪一下就被甩出去。
 * 2026-11-28 数过线上的图:头像相距不到 14 px 的人,不少图里有。
 * 周围 SETTLE_REACH 以内找不到空位就留在落点(太挤了,硬找会把人甩得很远)。
 * 裁判或站长嫌推得太勤,改 SETTLE_TRIGGER_GAP 一个数;嫌名牌也推多余,把 TRIGGER.plates 调成负无穷。
 *
 * 头像是方的(settings.nodeShape = 'square')时"两张脸相距多少"按圆角方的边量(geometry.js 的 facesGap):
 * 并排时和圆一样,对角时方脸的角伸得更远,所以同样的位置圆脸不用推、方脸要推。规矩和数都不变(14 触发、推到 22)。
 *
 * Usage:
 *   const standing = standingClashes(scene, nodeId);     // 开始拖之前:他本来就和谁压着
 *   const settled = settleDrop(scene, nodeId, { standing });   // → { x, y, bumpedId }
 *   const spot = spotForNewNode(scene, anchor, isInView);
 *   const slots = gridForNewNodes({ sizes, center, aspect, obstacles });
 */

import { createOccupancy, findFreeSpot } from '../../edit/js/placement.js';
import { plateBoxOf, nodeBoundsOf } from './scene.js';
import { boxesOverlapArea, facesGap, faceToBoxGap, centersApartFor } from './geometry.js';

export const SETTLE_TRIGGER_GAP = 14;
export const SETTLE_REST_GAP = 22;
export const PLATE_CLEARANCE = 4;         // 推开之后头像和名牌、名牌和名牌之间留的缝
const SETTLE_STEP = 4;
const SETTLE_REACH = 240;                 // 最多挪这么远找空位
const SETTLE_TURN_STEP = 15;              // 找空位时方向一次偏 15°
const SETTLE_TURN_COST = 0.8;             // 偏 1° 当成多挪这么多 px:偏 90° 要能少挪 72 px 才值得
const EPSILON = 1e-6;

/** 找空位时挨个试的位置(相对落点:挪多远、方向偏多少),按"挪得少、偏得少"排好。算一次,一直用。 */
const SETTLE_CANDIDATES = (() => {
  const candidates = [];
  for (let travel = SETTLE_STEP; travel <= SETTLE_REACH; travel += SETTLE_STEP) {
    for (let degrees = -180 + SETTLE_TURN_STEP; degrees <= 180; degrees += SETTLE_TURN_STEP) {
      const turn = degrees * Math.PI / 180;
      candidates.push({ travel, cosine: Math.cos(turn), sine: Math.sin(turn), cost: travel + Math.abs(degrees) * SETTLE_TURN_COST });
    }
  }
  // 代价一样的先取挪得少的;sort 是稳定的,所以结果是确定的
  return candidates.sort((first, second) => first.cost - second.cost || first.travel - second.travel);
})();

// 一对人之间可能压着的四样
const CLASH_FACES = 1;                    // 两张脸挨得太近
const CLASH_FACE_ON_PLATE = 2;            // 我的脸压着他的名牌
const CLASH_PLATE_UNDER_FACE = 4;         // 他的脸压着我的名牌
const CLASH_PLATES = 8;                   // 名牌压名牌
// 多近算压上(TRIGGER),推开之后至少留多少(REST)。名牌碰上不到半个像素不算
const TRIGGER = { faces: SETTLE_TRIGGER_GAP, plate: 0, plates: -0.5 };
const REST = { faces: SETTLE_REST_GAP, plate: PLATE_CLEARANCE, plates: PLATE_CLEARANCE };

export const NEW_NODE_SPACING = 124;      // 新人离别人圆心至少这么远:头像 60 + 名牌 32,再留一点
const GRID_GAP_X = 18;
const GRID_GAP_Y = 22;
const GRID_MINIMUM_CELL_WIDTH = 96;
const GRID_SEARCH_LIMIT = 900;

// 脸到脸、脸到名牌的缝在 geometry.js(facesGap、faceToBoxGap):圆和圆角方各有各的算法,圆的那一支是原来这里的算式。

/** 两个矩形的缝:横向或纵向隔开了多少取大的那个(负数 = 叠着) */
function boxToBoxGap(first, second) {
  return Math.max(
    Math.max(first.left - second.right, second.left - first.right),
    Math.max(first.top - second.bottom, second.top - first.bottom),
  );
}

function hasPlate(box) {
  return box.plateWidth > 0 && box.plateHeight > 0;
}

/** 我(box,放在 x, y)和他(other)哪几样压着,按 limits 的尺子量。返回 CLASH_* 拼起来的数,0 = 都没压。 */
function clashKinds(box, x, y, other, limits) {
  let kinds = 0;
  if (facesGap(box, other, x, y) < limits.faces - EPSILON) kinds |= CLASH_FACES;
  const mine = hasPlate(box) ? plateBoxOf({ ...box, x, y }) : null;
  const theirs = hasPlate(other) ? plateBoxOf(other) : null;
  if (theirs && faceToBoxGap(box, theirs, x, y) < limits.plate - EPSILON) kinds |= CLASH_FACE_ON_PLATE;
  if (mine && faceToBoxGap(other, mine) < limits.plate - EPSILON) kinds |= CLASH_PLATE_UNDER_FACE;
  if (mine && theirs && boxToBoxGap(mine, theirs) < limits.plates - EPSILON) kinds |= CLASH_PLATES;
  return kinds;
}

/** 这个人(放在 x, y)周围 reach 以内的别人。 */
function neighboursOf(scene, box, x, y, reach) {
  const bounds = nodeBoundsOf({ ...box, x, y });
  const margin = reach + SETTLE_REST_GAP + 8;
  const search = { left: bounds.left - margin, top: bounds.top - margin, right: bounds.right + margin, bottom: bounds.bottom + margin };
  const found = [];
  for (const otherId of scene.nodeGrid.near(search)) {
    if (otherId === box.id) continue;
    const other = scene.nodes.get(otherId);
    if (other) found.push(other);
  }
  return found;
}

/**
 * 开始拖之前量一遍:这个人现在就和谁压着、压的是哪几样。交给 settleDrop,这些旧账它不管。
 * 返回 Map(别人的 id → CLASH_* 拼起来的数)。
 */
export function standingClashes(scene, nodeId) {
  const standing = new Map();
  const box = scene.nodes.get(nodeId);
  if (!box) return standing;
  for (const other of neighboursOf(scene, box, box.x, box.y, 0)) {
    const kinds = clashKinds(box, box.x, box.y, other, TRIGGER);
    if (kinds) standing.set(other.id, kinds);
  }
  return standing;
}

/**
 * 普通拖放下之后:新压到了别人就挪到最近的空位,不叠在一起。
 * 读的是 scene 里这个人现在的位置(拖动途中画布已经把它挪过去了)。
 * standing:拖之前就压着的(standingClashes 的结果),不算新压上的。
 * 返回 { x, y, bumpedId }:bumpedId 是碰到的那个人(没碰到谁是 null,x、y 原样)。
 */
export function settleDrop(scene, nodeId, { standing = new Map() } = {}) {
  const box = scene.nodes.get(nodeId);
  if (!box) return null;
  const origin = { x: box.x, y: box.y };
  const neighbours = neighboursOf(scene, box, origin.x, origin.y, SETTLE_REACH);
  const freshKinds = (x, y, other, limits) => clashKinds(box, x, y, other, limits) & ~(standing.get(other.id) || 0);

  // 落点上新压到了谁?挑圆心最近的那个当"碰到的人",推开的方向从他指向我
  let nearest = null;
  for (const other of neighbours) {
    const kinds = freshKinds(origin.x, origin.y, other, TRIGGER);
    if (!kinds) continue;
    const distance = Math.hypot(origin.x - other.x, origin.y - other.y);
    if (!nearest || distance < nearest.distance) nearest = { other, distance, kinds };
  }
  if (!nearest) return { ...origin, bumpedId: null };

  const { other, distance } = nearest;
  const isFree = (x, y) => neighbours.every(neighbour => !freshKinds(x, y, neighbour, REST));
  // 两个圆心几乎重合就往右推(和首页一样)
  const directionX = distance > 1 ? (origin.x - other.x) / distance : 1;
  const directionY = distance > 1 ? (origin.y - other.y) / distance : 0;

  // 首页的落点:沿"他 → 我"推到两张脸相距 22 px。名牌不碍事、旁边没别人时就是它
  // (圆脸:两个半径加 22;方脸朝着角的方向要多走一段,centersApartFor 算的是正好隔 22 的那个距离)
  if (nearest.kinds & CLASH_FACES) {
    const reach = centersApartFor(box, other, SETTLE_REST_GAP, directionX, directionY);
    const x = other.x + directionX * reach;
    const y = other.y + directionY * reach;
    if (isFree(x, y)) return { x, y, bumpedId: other.id };
  }
  // 不然从落点往外找空位:先顺着"他 → 我",挪得太远才偏着找(SETTLE_CANDIDATES 的顺序)
  for (const { travel, cosine, sine } of SETTLE_CANDIDATES) {
    const x = origin.x + (directionX * cosine - directionY * sine) * travel;
    const y = origin.y + (directionX * sine + directionY * cosine) * travel;
    if (isFree(x, y)) return { x, y, bumpedId: other.id };
  }
  return { ...origin, bumpedId: other.id };
}

/**
 * 给一个新人找空位:从 anchor 起往外绕(老编辑器的 findFreeSpot,黄金角螺旋),离别人圆心至少 NEW_NODE_SPACING。
 * 先找屏内的(isInView),屏内没有才放到外面。includeAnchor:anchor 本身空着就用它。
 */
export function spotForNewNode(scene, anchor, isInView = () => true, { includeAnchor = true } = {}) {
  const occupancy = createOccupancy(NEW_NODE_SPACING);
  for (const box of scene.nodes.values()) occupancy.occupy(box.x, box.y);
  return findFreeSpot({ anchor, occupancy, spacing: NEW_NODE_SPACING, isInView, includeAnchor })
    || { x: anchor.x + NEW_NODE_SPACING, y: anchor.y };
}

/**
 * 一批新人(拖进来的多行文字)排成网格,按行排:第 0 个在左上,读起来和名单的顺序一样。
 *   sizes      每个新人占多大:[{ width, height, radius }](头像加名牌的外框;radius 是头像半径)
 *   center     想放在哪(拖放时手指的位置,画布坐标)
 *   aspect     屏幕能放图的那一块的宽高比,网格尽量排成这个形状,整批才放得进一屏
 *   obstacles  已有的人各占的框(画布坐标),整块网格不许压到
 * 返回 { slots: [{ x, y }], bounds }:slots 是每个人圆心的位置,和 sizes 一一对应。
 * 格子按这一批里最宽、最高的人定,所以互不重叠。center 那里放不下,就近往外找一块空地。
 */
export function gridForNewNodes({ sizes, center, aspect = 1, obstacles = [] }) {
  const count = sizes.length;
  if (!count) return { slots: [], bounds: null };
  const cellWidth = Math.max(GRID_MINIMUM_CELL_WIDTH, ...sizes.map(size => size.width)) + GRID_GAP_X;
  const cellHeight = Math.max(...sizes.map(size => size.height)) + GRID_GAP_Y;
  const wantedColumns = Math.sqrt(count * Math.max(0.2, aspect) * (cellHeight / cellWidth));
  const columns = Math.max(1, Math.min(count, Math.round(wantedColumns)));
  const rows = Math.ceil(count / columns);
  const blockWidth = columns * cellWidth;
  const blockHeight = rows * cellHeight;

  const blockAt = (centerX, centerY) => ({
    left: centerX - blockWidth / 2, top: centerY - blockHeight / 2,
    right: centerX + blockWidth / 2, bottom: centerY + blockHeight / 2,
  });
  const isFree = block => obstacles.every(obstacle => boxesOverlapArea(block, obstacle) === 0);

  // 从 center 往外绕着找(黄金角螺旋,步子半个格子);实在没有就放到所有人的右边
  let block = blockAt(center.x, center.y);
  if (!isFree(block)) {
    let found = null;
    const stride = Math.min(cellWidth, cellHeight) / 2;
    for (let step = 1; step < GRID_SEARCH_LIMIT && !found; step += 1) {
      const angle = step * 2.39996;
      const distance = stride * Math.sqrt(step) * 1.4;
      const candidate = blockAt(center.x + Math.cos(angle) * distance, center.y + Math.sin(angle) * distance);
      if (isFree(candidate)) found = candidate;
    }
    if (!found) {
      const right = Math.max(...obstacles.map(obstacle => obstacle.right));
      found = blockAt(right + GRID_GAP_X * 2 + blockWidth / 2, center.y);
    }
    block = found;
  }

  const slots = sizes.map((size, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    return {
      x: block.left + (column + 0.5) * cellWidth,
      // 头像的顶贴着格子顶(留半个行距),名牌往下长
      y: block.top + row * cellHeight + GRID_GAP_Y / 2 + size.radius,
    };
  });
  return { slots, bounds: block };
}

/** 一个人整块占多大(给 gridForNewNodes 的 sizes 用)。box 是 scene / measureNodes 里的那种。 */
export function footprintSizeOf(box) {
  const bounds = nodeBoundsOf({ ...box, x: 0, y: 0 });
  return { width: bounds.right - bounds.left, height: bounds.bottom - bounds.top, radius: box.radius };
}
