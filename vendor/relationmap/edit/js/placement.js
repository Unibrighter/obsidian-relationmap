/**
 * placement.js — 新人物摆在哪
 *
 * 纯函数:不碰 DOM、不读 state,node 里能直接测(scripts/test-placement.mjs)。
 * 全编辑器找空位只此一套,别再另写:
 *   - findFreeSpot:一个人,从锚点往外绕黄金角螺旋找空位。
 *       画布 "+"(sidebar.js)、Edit as text 往已有的图里加人(text-editor.js)。
 *   - gridSlots:一批人,以某点为中心排网格。
 *       Edit as text 往空图里贴名单(text-editor.js);E0b-8 多行文字拖入也用它。
 * 两段算法 2026-11-14 从 text-editor.js 原样搬出来,算术顺序一个没动:贴名单的坐标改前改后逐个相同(E0a-2 回归)。
 *
 * Usage:
 *   const occupancy = createOccupancy(spacing);
 *   nodes.forEach(node => occupancy.occupy(node.x, node.y));
 *   const spot = findFreeSpot({ anchor, occupancy, spacing, isInView });
 */

/**
 * 已占的位置,用格子哈希存(格子边长 = spacing),查"附近有没有人"只看周围 3×3 个格子。
 * 两点圆心距小于 spacing 就算不空。
 */
export function createOccupancy(spacing) {
  const cells = new Map();
  const cellKey = (x, y) => `${Math.floor(x / spacing)},${Math.floor(y / spacing)}`;
  return {
    occupy(x, y) {
      const key = cellKey(x, y);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push({ x, y });
    },
    isFree(x, y) {
      const cellX = Math.floor(x / spacing);
      const cellY = Math.floor(y / spacing);
      for (let offsetX = -1; offsetX <= 1; offsetX++) {
        for (let offsetY = -1; offsetY <= 1; offsetY++) {
          for (const point of cells.get(`${cellX + offsetX},${cellY + offsetY}`) || []) {
            if (Math.hypot(point.x - x, point.y - y) < spacing) return false;
          }
        }
      }
      return true;
    },
  };
}

/**
 * 当前屏幕在画布坐标里的范围,返回 (x, y) => 在不在屏内。
 * 上下让开菜单(top)和加人按钮(bottom),四边再各留 margin(一般是半径 + 余量,圆圈不贴边)。
 */
export function visibleAreaTest({ width, height, transform, margin, top = 72, bottom = 96 }) {
  return (x, y) => x > (-transform.x) / transform.k + margin
    && x < (width - transform.x) / transform.k - margin
    && y > (top - transform.y) / transform.k + margin
    && y < (height - bottom - transform.y) / transform.k - margin;
}

/**
 * 一个人的空位:从锚点往外绕螺旋(黄金角,间距随圈数增长)。先收一批空位,挑屏幕里离锚点最近的;
 * 屏幕里实在没有才放到外面(放到外面镜头就得缩小去够它)。一个空位都没有返回 null,调用方自己兜底。
 * includeAnchor:锚点本身空着就直接用锚点("+" 在空图上照旧落在屏幕正中);Edit as text 从第一圈开始,不含锚点。
 */
export function findFreeSpot({ anchor, occupancy, spacing, isInView = () => true, includeAnchor = false }) {
  if (includeAnchor && occupancy.isFree(anchor.x, anchor.y) && isInView(anchor.x, anchor.y)) {
    return { x: anchor.x, y: anchor.y };
  }
  let bestOutside = null;
  let candidatesSeen = 0;
  for (let step = 1; step < 4000 && candidatesSeen < 48; step++) {
    const angle = step * 2.39996;
    const radius = spacing * 0.75 * Math.sqrt(step);
    const x = anchor.x + Math.cos(angle) * radius;
    const y = anchor.y + Math.sin(angle) * radius;
    if (!occupancy.isFree(x, y)) continue;
    candidatesSeen += 1;
    if (isInView(x, y)) return { x, y };
    if (!bestOutside) bestOutside = { x, y };
  }
  return bestOutside;
}

/**
 * 一批人的网格:以 center 为中心,列数取 √人数 向上取整,但不超过 maxColumns(屏幕宽放得下几列)。
 * 返回和人数一样多的坐标,按行排(第 0 个在左上)。
 */
export function gridSlots({ count, center, spacing, maxColumns }) {
  const columns = Math.max(1, Math.min(Math.ceil(Math.sqrt(count)), maxColumns));
  const rows = Math.ceil(count / columns);
  const slots = [];
  for (let index = 0; index < count; index++) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    slots.push({
      x: center.x + (column - (columns - 1) / 2) * spacing,
      y: center.y + (row - (rows - 1) / 2) * spacing,
    });
  }
  return slots;
}
