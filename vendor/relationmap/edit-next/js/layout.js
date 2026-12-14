/**
 * layout.js — 给没有坐标的人找位置
 *
 * 规矩(任务书 4.1、手感文档):
 *   - 有坐标的人一个像素不动;只摆没坐标的。
 *   - 同步算完直接摆好,不做开场动画,不留一直在跑的力学。
 *   - 结果是确定的:同一张图、同一个屏幕比例,每次算出来一样(没有随机数)。
 *   - 按"头像 + 名牌"的整块排,不按圆心排,名字不互相压。
 *
 * 2026-11-28 量过:24 个内置模板全部没有坐标(7 到 20 人),所以整张图的自动排版就是模板的第一印象。
 * 老编辑器的排法在手机上要缩到 0.28 倍才看得全 9 个人;这里按屏幕的宽高比排(竖屏排成竖的),
 * 人和人之间只留一条关系名的空,尽量让小图在手机上不缩小就能看全。
 * 有线的两个人离多远,看这条线朝哪边:横着的要放下整条关系名,竖着的只要放下一行字的高。
 * 不相干的人挡在别人的线上会被推开。
 *
 * 两种情况:
 *   - 一个有坐标的人都没有:整张图排一遍(同组的人靠在一起,有线的人靠近)。
 *   - 只有几个人没坐标:挨着和他有线的人、同组的人找空位(placement.js 的螺旋找位)。
 *
 * Usage:
 *   const placed = arrangeUnplaced(chart, measureNodes(chart, measure), { aspect: width / height, labels: measureLabels(chart, measure) });
 *   // 没坐标的人得到 x、y,并标上 autoPlaced(这些坐标先不写回存盘,见 chart-schema.js)
 */

import { createOccupancy, findFreeSpot, gridSlots } from '../../edit/js/placement.js';

const TICKS = 320;
const VELOCITY_DECAY = 0.6;
const REPULSION = -900;
const LABEL_CLEARANCE = 10;           // 关系名离两头的人各留这么宽
const LINK_MINIMUM = 44;              // 两个有线的人之间,线至少露出这么长(放得下箭头)
const EDGE_CLEARANCE = 16;            // 不相干的人离别人的线至少这么远
const EDGE_PUSH = 0.5;
const GROUP_PULL = 0.09;              // 同组的人往组的中心靠
const GROUP_SPREAD = 62;              // 估一个组占多大:半径 ≈ 这个数 × √人数
const GRAVITY = 0.035;
const BOX_MARGIN_X = 14;              // 两个人的名牌之间至少留这么宽
const BOX_MARGIN_Y = 12;
const FORCE_LIMIT = 320;              // 超过这么多人不跑力学(n² 太慢),直接排网格
const SETTLE_ROUNDS = 40;
// 力学排版的结果看起点。换几个起点各排一遍,按"线穿过别人几次、线和线交叉几次、关系名放不放得下、占多大屏"打分,取最好的。
// 人多了每一遍都贵,少排几遍。
const VARIANTS_SMALL = 8;             // 60 人以内
const VARIANTS_MEDIUM = 3;            // 150 人以内,再多只排一遍
// 挑出最好的一遍之后再挨个人试着挪一挪、两两对调,打分变好就留下(爬山,没有随机数)。人多了太慢,只给小图做。
const REFINE_SWEEPS_SMALL = 10;       // 24 人以内
const REFINE_SWEEPS_MEDIUM = 5;       // 40 人以内,再多不做
const REFINE_MOVES = [
  [60, 0], [-60, 0], [0, 60], [0, -60], [45, 45], [-45, 45], [45, -45], [-45, -45],
  [130, 0], [-130, 0], [0, 110], [0, -110],
];

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

/** 一个人占的矩形(相对圆心):上到头像顶,下到名牌底,左右取头像和名牌里宽的那个。 */
function footprintRect(box) {
  const halfWidth = Math.max(box.radius, box.plateWidth / 2) + BOX_MARGIN_X / 2;
  const top = -box.radius - BOX_MARGIN_Y / 2;
  const bottom = box.plateTop + box.plateHeight + BOX_MARGIN_Y / 2;
  return { halfWidth, halfHeight: (bottom - top) / 2, centerOffsetY: (top + bottom) / 2 };
}

/** 从矩形中心沿 (ux, uy) 方向走到矩形边上有多远。 */
function extentAlong(halfWidth, halfHeight, ux, uy) {
  const alongX = Math.abs(ux) > 1e-6 ? halfWidth / Math.abs(ux) : Infinity;
  const alongY = Math.abs(uy) > 1e-6 ? halfHeight / Math.abs(uy) : Infinity;
  return Math.min(alongX, alongY);
}

/** 把互相压着的矩形推开(沿压得浅的那个方向,一人让一半)。返回这一轮还有没有压着的。 */
function separateBoxes(points, rects) {
  let moved = false;
  for (let first = 0; first < points.length; first += 1) {
    for (let second = first + 1; second < points.length; second += 1) {
      const a = points[first];
      const b = points[second];
      const ra = rects[first];
      const rb = rects[second];
      const dx = b.x - a.x;
      const dy = (b.y + rb.centerOffsetY) - (a.y + ra.centerOffsetY);
      const overlapX = ra.halfWidth + rb.halfWidth - Math.abs(dx);
      const overlapY = ra.halfHeight + rb.halfHeight - Math.abs(dy);
      if (overlapX <= 0 || overlapY <= 0) continue;
      moved = true;
      if (overlapX < overlapY) {
        const push = (overlapX / 2 + 0.01) * (dx < 0 ? -1 : 1);     // 正好重合时按下标定个方向,结果才确定
        a.x -= push;
        b.x += push;
      } else {
        const push = (overlapY / 2 + 0.01) * (dy < 0 ? -1 : 1);
        a.y -= push;
        b.y += push;
      }
    }
  }
  return moved;
}

/**
 * 不相干的人离一条线太近:算出要把他往哪边推、推多远。
 * 返回 null(够远,或者他在线的两头之外)或 { ux, uy, depth, along }:
 * (ux, uy) 是离开线的方向,depth 是还差多少,along 是他在线上的投影位置(0 = 起点,1 = 终点)。
 */
function intrusion(points, rects, sourceIndex, targetIndex, bystanderIndex) {
  const ax = points[sourceIndex].x;
  const ay = points[sourceIndex].y + rects[sourceIndex].centerOffsetY;
  const bx = points[targetIndex].x;
  const by = points[targetIndex].y + rects[targetIndex].centerOffsetY;
  const cx = points[bystanderIndex].x;
  const cy = points[bystanderIndex].y + rects[bystanderIndex].centerOffsetY;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 1) return null;
  const along = ((cx - ax) * dx + (cy - ay) * dy) / lengthSquared;
  if (along <= 0.04 || along >= 0.96) return null;
  let nx = cx - (ax + dx * along);
  let ny = cy - (ay + dy * along);
  let distance = Math.hypot(nx, ny);
  if (distance < 1e-6) {
    // 正好压在线上:按下标定一边,不用随机数
    const side = (bystanderIndex + sourceIndex + targetIndex) % 2 ? 1 : -1;
    nx = -dy * side;
    ny = dx * side;
    distance = Math.hypot(nx, ny);
    const ux = nx / distance;
    const uy = ny / distance;
    return { ux, uy, depth: extentAlong(rects[bystanderIndex].halfWidth, rects[bystanderIndex].halfHeight, ux, uy) + EDGE_CLEARANCE, along };
  }
  const ux = nx / distance;
  const uy = ny / distance;
  const needed = extentAlong(rects[bystanderIndex].halfWidth, rects[bystanderIndex].halfHeight, ux, uy) + EDGE_CLEARANCE;
  return distance >= needed ? null : { ux, uy, depth: needed - distance, along };
}

/** 两条线段是不是真的交叉(共用一个端点的不算)。 */
function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const orient = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const first = orient(ax, ay, bx, by, cx, cy);
  const second = orient(ax, ay, bx, by, dx, dy);
  const third = orient(cx, cy, dx, dy, ax, ay);
  const fourth = orient(cx, cy, dx, dy, bx, by);
  return ((first > 0 && second < 0) || (first < 0 && second > 0)) && ((third > 0 && fourth < 0) || (third < 0 && fourth > 0));
}

/**
 * 一条有线的边,两个人的中心该离多远。看方向:横着的要放下整条关系名,竖着的只要放下一行字的高,斜着的介于两者之间。
 * 算法:关系名的框(半宽 w、半高 h)放在线上某一点,不压到一头的人,
 * 等于这一点在"那个人的占地往外胖出 w、h"的矩形之外;两头各算一次,加起来就是中心距的下限。
 * 没有关系名的线只要露出 LINK_MINIMUM 长(放得下箭头)。
 */
function wantedLength(setup, spring, ux, uy) {
  const source = setup.rects[spring.source];
  const target = setup.rects[spring.target];
  if (spring.labelWidth <= 0) {
    return extentAlong(source.halfWidth, source.halfHeight, ux, uy) + extentAlong(target.halfWidth, target.halfHeight, ux, uy) + LINK_MINIMUM;
  }
  const extraX = spring.labelWidth + LABEL_CLEARANCE;
  const extraY = spring.labelHeight + LABEL_CLEARANCE;
  return extentAlong(source.halfWidth + extraX, source.halfHeight + extraY, ux, uy)
    + extentAlong(target.halfWidth + extraX, target.halfHeight + extraY, ux, uy);
}

/** 排版好不好:数越小越好。只看几何,不用真的去摆关系名。 */
function layoutCost(setup, points) {
  const { rects, springs, ratio, liveGroups, memberOf } = setup;
  const count = points.length;
  let through = 0;
  let crossings = 0;
  let cramped = 0;
  // 外人站进了一个组的地盘(按组员中心的包围盒算):色块会把他一起罩进去,看着像一伙的
  let strangers = 0;
  for (let position = 0; position < liveGroups.length; position += 1) {
    const { list } = liveGroups[position];
    if (list.length < 2) continue;
    let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity;
    for (const nodeIndex of list) {
      left = Math.min(left, points[nodeIndex].x);
      right = Math.max(right, points[nodeIndex].x);
      top = Math.min(top, points[nodeIndex].y);
      bottom = Math.max(bottom, points[nodeIndex].y);
    }
    for (let nodeIndex = 0; nodeIndex < count; nodeIndex += 1) {
      if (memberOf[position].has(nodeIndex)) continue;
      if (points[nodeIndex].x > left && points[nodeIndex].x < right && points[nodeIndex].y > top && points[nodeIndex].y < bottom) strangers += 1;
    }
  }
  for (let index = 0; index < springs.length; index += 1) {
    const spring = springs[index];
    for (let bystander = 0; bystander < count; bystander += 1) {
      if (bystander === spring.source || bystander === spring.target) continue;
      const hit = intrusion(points, rects, spring.source, spring.target, bystander);
      if (hit && hit.depth > EDGE_CLEARANCE) through += 1;        // 真穿过去了(不只是离得近)
      else if (hit) through += 0.15;
    }
    const ax = points[spring.source].x;
    const ay = points[spring.source].y + rects[spring.source].centerOffsetY;
    const bx = points[spring.target].x;
    const by = points[spring.target].y + rects[spring.target].centerOffsetY;
    const distance = Math.hypot(bx - ax, by - ay) || 1;
    const wanted = wantedLength(setup, spring, (bx - ax) / distance, (by - ay) / distance);
    if (distance < wanted) cramped += ((wanted - distance) / wanted) * (spring.labelWidth > 0 ? 2 : 1);   // 关系名把自己的线整条盖住,比线短一点难看得多
    for (let other = index + 1; other < springs.length; other += 1) {
      const second = springs[other];
      if (second.source === spring.source || second.source === spring.target || second.target === spring.source || second.target === spring.target) continue;
      if (segmentsCross(ax, ay, bx, by,
        points[second.source].x, points[second.source].y + rects[second.source].centerOffsetY,
        points[second.target].x, points[second.target].y + rects[second.target].centerOffsetY)) crossings += 1;
    }
  }
  let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity;
  points.forEach((point, index) => {
    left = Math.min(left, point.x - rects[index].halfWidth);
    right = Math.max(right, point.x + rects[index].halfWidth);
    top = Math.min(top, point.y + rects[index].centerOffsetY - rects[index].halfHeight);
    bottom = Math.max(bottom, point.y + rects[index].centerOffsetY + rects[index].halfHeight);
  });
  // 这张图要多高的屏才放得下(屏的宽高比 = ratio):数越大,打开时要缩得越小
  const screenHeight = Math.max((right - left) / ratio, bottom - top);
  return through * 100 + crossings * 14 + cramped * 60 + strangers * 45 + screenHeight / 12;
}

function overlapsAnyone(points, rects, index) {
  const a = points[index];
  const ra = rects[index];
  for (let other = 0; other < points.length; other += 1) {
    if (other === index) continue;
    const b = points[other];
    const rb = rects[other];
    if (Math.abs(b.x - a.x) < ra.halfWidth + rb.halfWidth
      && Math.abs((b.y + rb.centerOffsetY) - (a.y + ra.centerOffsetY)) < ra.halfHeight + rb.halfHeight) return true;
  }
  return false;
}

/** 爬山:挨个人试几个方向的小挪动、试和别人对调,整张图的打分变好就留下。原地改 points。 */
function refine(setup, points, sweeps) {
  const { rects } = setup;
  const count = points.length;
  let cost = layoutCost(setup, points);
  for (let sweep = 0; sweep < sweeps; sweep += 1) {
    let improved = false;
    for (let index = 0; index < count; index += 1) {
      const homeX = points[index].x;
      const homeY = points[index].y;
      let bestCost = cost - 0.5;        // 好不到半分的不算好,免得来回抖
      let bestMove = null;
      let bestSwap = -1;
      for (const [dx, dy] of REFINE_MOVES) {
        points[index].x = homeX + dx;
        points[index].y = homeY + dy;
        if (overlapsAnyone(points, rects, index)) continue;
        const candidate = layoutCost(setup, points);
        if (candidate < bestCost) { bestCost = candidate; bestMove = [dx, dy]; bestSwap = -1; }
      }
      points[index].x = homeX;
      points[index].y = homeY;
      for (let other = index + 1; other < count; other += 1) {
        const otherX = points[other].x;
        const otherY = points[other].y;
        points[index].x = otherX; points[index].y = otherY;
        points[other].x = homeX; points[other].y = homeY;
        if (!overlapsAnyone(points, rects, index) && !overlapsAnyone(points, rects, other)) {
          const candidate = layoutCost(setup, points);
          if (candidate < bestCost) { bestCost = candidate; bestSwap = other; bestMove = null; }
        }
        points[index].x = homeX; points[index].y = homeY;
        points[other].x = otherX; points[other].y = otherY;
      }
      if (bestMove) {
        points[index].x = homeX + bestMove[0];
        points[index].y = homeY + bestMove[1];
      } else if (bestSwap >= 0) {
        points[index].x = points[bestSwap].x;
        points[index].y = points[bestSwap].y;
        points[bestSwap].x = homeX;
        points[bestSwap].y = homeY;
      } else {
        continue;
      }
      cost = bestCost + 0.5;
      improved = true;
    }
    if (!improved) break;
  }
}

/** 从第 variant 个起点出发跑一遍力学。返回每个人的 { x, y }。 */
function simulate(setup, variant) {
  const { count, rects, springs, liveGroups, loners, ratio } = setup;
  // 起点:各组的中心摆在一个椭圆上(只有一个组就在正中),组里的人围着组中心一圈;散人在正中一圈。
  // 不同的起点 = 椭圆转一个角度,奇数号再把组的顺序倒过来。
  const turn = (Math.PI * 2 * variant) / VARIANTS_SMALL;
  const groupOrder = variant % 2 ? [...liveGroups].reverse() : liveGroups;
  const spread = 70 * Math.sqrt(count) + 60;
  const points = Array.from({ length: count }, () => ({ x: 0, y: 0, vx: 0, vy: 0 }));
  const seeded = new Set();
  groupOrder.forEach((item, position) => {
    const angle = (Math.PI * 2 * position) / groupOrder.length - Math.PI / 2 + turn;
    const centerX = groupOrder.length > 1 ? Math.cos(angle) * spread * Math.sqrt(ratio) : 0;
    const centerY = groupOrder.length > 1 ? Math.sin(angle) * spread / Math.sqrt(ratio) : 0;
    const fresh = item.list.filter(nodeIndex => !seeded.has(nodeIndex));
    fresh.forEach((nodeIndex, order) => {
      const around = (Math.PI * 2 * order) / fresh.length + position + turn;
      const ring = fresh.length > 1 ? 34 * Math.sqrt(fresh.length) : 0;
      points[nodeIndex].x = centerX + Math.cos(around) * ring;
      points[nodeIndex].y = centerY + Math.sin(around) * ring;
      seeded.add(nodeIndex);
    });
  });
  loners.forEach((nodeIndex, order) => {
    const around = (Math.PI * 2 * order) / loners.length + 0.4 + turn;
    const ring = loners.length > 1 ? 40 * Math.sqrt(loners.length) : 0;
    points[nodeIndex].x = Math.cos(around) * ring * Math.sqrt(ratio);
    points[nodeIndex].y = Math.sin(around) * ring / Math.sqrt(ratio);
  });

  // 竖屏把图往窄里收,横屏往扁里收
  const gravityX = GRAVITY * Math.pow(clamp(1 / ratio, 0.6, 2.2), 1.5);
  const gravityY = GRAVITY * Math.pow(clamp(ratio, 0.6, 2.2), 1.5);

  let alpha = 1;
  const alphaDecay = 1 - Math.pow(0.001, 1 / TICKS);
  for (let tick = 0; tick < TICKS; tick += 1) {
    alpha += (0 - alpha) * alphaDecay;

    for (let first = 0; first < count; first += 1) {
      for (let second = first + 1; second < count; second += 1) {
        let dx = points[second].x - points[first].x;
        let dy = points[second].y - points[first].y;
        if (dx === 0 && dy === 0) { dx = (first - second) * 0.01; dy = 0.01; }    // 正好重合:按下标错开,不用随机数
        const distanceSquared = Math.max(dx * dx + dy * dy, 100);
        const push = (REPULSION * alpha) / distanceSquared;
        points[first].vx += dx * push;
        points[first].vy += dy * push;
        points[second].vx -= dx * push;
        points[second].vy -= dy * push;
      }
    }

    for (const spring of springs) {
      const source = points[spring.source];
      const target = points[spring.target];
      const dx = target.x + target.vx - source.x - source.vx || 0.01;
      const dy = (target.y + rects[spring.target].centerOffsetY + target.vy) - (source.y + rects[spring.source].centerOffsetY + source.vy) || 0.01;
      const distance = Math.hypot(dx, dy);
      const wanted = wantedLength(setup, spring, dx / distance, dy / distance);
      const pull = ((distance - wanted) / distance) * alpha * spring.strength;
      target.vx -= dx * pull * spring.bias;
      target.vy -= dy * pull * spring.bias;
      source.vx += dx * pull * (1 - spring.bias);
      source.vy += dy * pull * (1 - spring.bias);

      // 挡在这条线上的不相干的人:把他推开,线的两头往反方向让一点
      for (let bystander = 0; bystander < count; bystander += 1) {
        if (bystander === spring.source || bystander === spring.target) continue;
        const hit = intrusion(points, rects, spring.source, spring.target, bystander);
        if (!hit) continue;
        const push = hit.depth * EDGE_PUSH * Math.max(alpha, 0.15);
        points[bystander].vx += hit.ux * push;
        points[bystander].vy += hit.uy * push;
        source.vx -= hit.ux * push * (1 - hit.along) * 0.5;
        source.vy -= hit.uy * push * (1 - hit.along) * 0.5;
        target.vx -= hit.ux * push * hit.along * 0.5;
        target.vy -= hit.uy * push * hit.along * 0.5;
      }
    }

    // 同组的人往组中心靠;两个组的中心离得比它们的个头还近,就互相推开(色块不叠在一起)
    const centers = liveGroups.map((item) => {
      let sumX = 0;
      let sumY = 0;
      for (const nodeIndex of item.list) { sumX += points[nodeIndex].x; sumY += points[nodeIndex].y; }
      return { x: sumX / item.list.length, y: sumY / item.list.length, reach: GROUP_SPREAD * Math.sqrt(item.list.length) };
    });
    liveGroups.forEach((item, position) => {
      for (const nodeIndex of item.list) {
        points[nodeIndex].vx += (centers[position].x - points[nodeIndex].x) * GROUP_PULL * alpha;
        points[nodeIndex].vy += (centers[position].y - points[nodeIndex].y) * GROUP_PULL * alpha;
      }
    });
    for (let first = 0; first < centers.length; first += 1) {
      for (let second = first + 1; second < centers.length; second += 1) {
        const dx = centers[second].x - centers[first].x || 0.01;
        const dy = centers[second].y - centers[first].y || 0.01;
        const distance = Math.hypot(dx, dy);
        const overlap = centers[first].reach + centers[second].reach + 30 - distance;
        if (overlap <= 0) continue;
        const push = (overlap / distance) * 0.12 * alpha;
        for (const nodeIndex of liveGroups[first].list) { points[nodeIndex].vx -= dx * push; points[nodeIndex].vy -= dy * push; }
        for (const nodeIndex of liveGroups[second].list) { points[nodeIndex].vx += dx * push; points[nodeIndex].vy += dy * push; }
      }
    }

    for (const point of points) {
      point.vx -= point.x * gravityX * alpha;
      point.vy -= point.y * gravityY * alpha;
      point.vx *= VELOCITY_DECAY;
      point.vy *= VELOCITY_DECAY;
      point.x += point.vx;
      point.y += point.vy;
    }
    separateBoxes(points, rects);
  }
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    if (!separateBoxes(points, rects)) break;
  }
  return points;
}

/**
 * 整张图排一遍。nodes 是要排的人(全部),edges 是它们之间的线,labels 是每条线的关系名占多大。
 * 返回 Map(id → { x, y }),图的中心在 (0, 0)。
 */
function arrangeAll(nodes, edges, groups, boxes, labels, aspect) {
  const count = nodes.length;
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));
  const rects = nodes.map(node => footprintRect(boxes.get(node.id)));

  // 每个人算进哪些组(只认图里真有的组);一个组都不在的,各自算一个"散人"
  const groupIndexById = new Map(groups.map((group, index) => [group.id, index]));
  const memberships = nodes.map(node => (node.groups || []).filter(groupId => groupIndexById.has(groupId)).map(groupId => groupIndexById.get(groupId)));
  const members = groups.map(() => []);
  memberships.forEach((list, nodeIndex) => { for (const groupIndex of list) members[groupIndex].push(nodeIndex); });
  const liveGroups = members.map((list, groupIndex) => ({ groupIndex, list })).filter(item => item.list.length > 0);
  const loners = memberships.map((list, nodeIndex) => (list.length ? -1 : nodeIndex)).filter(nodeIndex => nodeIndex >= 0);

  // 人数太多:不跑力学,按组排网格
  if (count > FORCE_LIMIT) {
    const ordered = [...liveGroups.flatMap(item => item.list), ...loners].filter((nodeIndex, position, list) => list.indexOf(nodeIndex) === position);
    const columns = Math.max(1, Math.round(Math.sqrt(count * clamp(aspect, 0.5, 2))));
    const slots = gridSlots({ count, center: { x: 0, y: 0 }, spacing: 170, maxColumns: columns });
    const positions = new Map();
    ordered.forEach((nodeIndex, position) => positions.set(nodes[nodeIndex].id, slots[position]));
    return positions;
  }

  // 一对人之间不管几条线,只算一根弹簧;关系名取这一对里最宽的那条,每多一条线再多留一行的高
  const springByPair = new Map();
  const degree = nodes.map(() => 0);
  for (const edge of edges) {
    const source = indexById.get(edge.source);
    const target = indexById.get(edge.target);
    if (source === undefined || target === undefined || source === target) continue;
    const key = source < target ? `${source},${target}` : `${target},${source}`;
    const label = labels.get(edge.id) || { width: 0, height: 0 };
    let spring = springByPair.get(key);
    if (!spring) {
      spring = { source, target, labelWidth: 0, labelHeight: 0 };
      springByPair.set(key, spring);
      degree[source] += 1;
      degree[target] += 1;
    }
    spring.labelWidth = Math.max(spring.labelWidth, label.width / 2);     // 存半宽、半高,和占地矩形一个口径
    spring.labelHeight += label.height / 2;
  }
  const springs = [...springByPair.values()];
  for (const spring of springs) {
    spring.strength = 1 / Math.min(degree[spring.source], degree[spring.target]);
    spring.bias = degree[spring.source] / (degree[spring.source] + degree[spring.target]);
  }

  const memberOf = liveGroups.map(item => new Set(item.list));
  const setup = { count, rects, springs, liveGroups, loners, memberOf, ratio: clamp(aspect, 0.55, 1.9) };
  const variants = count <= 60 ? VARIANTS_SMALL : count <= 150 ? VARIANTS_MEDIUM : 1;
  let best = null;
  for (let variant = 0; variant < variants; variant += 1) {
    const points = simulate(setup, variant);
    const cost = layoutCost(setup, points);
    if (!best || cost < best.cost - 1e-9) best = { cost, points };
  }
  const { points } = best;
  const sweeps = count <= 24 ? REFINE_SWEEPS_SMALL : count <= 40 ? REFINE_SWEEPS_MEDIUM : 0;
  if (sweeps) refine(setup, points, sweeps);

  // 图的中心挪到 (0, 0),坐标取整
  let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity;
  points.forEach((point, index) => {
    left = Math.min(left, point.x - rects[index].halfWidth);
    right = Math.max(right, point.x + rects[index].halfWidth);
    top = Math.min(top, point.y + rects[index].centerOffsetY - rects[index].halfHeight);
    bottom = Math.max(bottom, point.y + rects[index].centerOffsetY + rects[index].halfHeight);
  });
  const offsetX = (left + right) / 2;
  const offsetY = (top + bottom) / 2;
  const positions = new Map();
  points.forEach((point, index) => positions.set(nodes[index].id, { x: Math.round(point.x - offsetX), y: Math.round(point.y - offsetY) }));
  return positions;
}

/** 只有几个人没坐标:挨着和他有线的人(没有就挨着同组的人,再没有就挨着全图的中心)找空位。 */
function arrangeSome(chart, boxes) {
  const spacing = 150;
  const occupancy = createOccupancy(spacing);
  const placed = new Map();
  for (const node of chart.nodes) {
    if (node.x !== null && node.y !== null) { placed.set(node.id, { x: node.x, y: node.y }); occupancy.occupy(node.x, node.y); }
  }
  const neighbours = new Map();
  for (const edge of chart.edges) {
    for (const [from, to] of [[edge.source, edge.target], [edge.target, edge.source]]) {
      if (!neighbours.has(from)) neighbours.set(from, []);
      neighbours.get(from).push(to);
    }
  }
  const centroid = (ids) => {
    const known = ids.map(id => placed.get(id)).filter(Boolean);
    if (!known.length) return null;
    return { x: known.reduce((sum, point) => sum + point.x, 0) / known.length, y: known.reduce((sum, point) => sum + point.y, 0) / known.length };
  };
  const everyone = () => centroid([...placed.keys()]) || { x: 0, y: 0 };
  const positions = new Map();
  for (const node of chart.nodes) {
    if (placed.has(node.id)) continue;
    const sameGroup = chart.nodes.filter(other => other.id !== node.id && (other.groups || []).some(groupId => (node.groups || []).includes(groupId))).map(other => other.id);
    const anchor = centroid(neighbours.get(node.id) || []) || centroid(sameGroup) || everyone();
    const spot = findFreeSpot({ anchor, occupancy, spacing, includeAnchor: placed.size === 0 }) || anchor;
    const position = { x: Math.round(spot.x), y: Math.round(spot.y) };
    occupancy.occupy(position.x, position.y);
    placed.set(node.id, position);
    positions.set(node.id, position);
  }
  // boxes 这里没用上:螺旋找位按固定间距,够放下一个带名牌的人
  void boxes;
  return positions;
}

/**
 * 给图里没有坐标的人摆位置。boxes 是 measureNodes(chart, measure) 的结果(每个人的头像半径和名牌大小)。
 * options.aspect = 屏幕的宽 / 高;options.labels = measureLabels(chart, measure)(每条线的关系名占多大,不给就当没有名字)。
 * 没有人缺坐标时原样返回同一个 chart 对象。
 */
export function arrangeUnplaced(chart, boxes, options = {}) {
  const missing = chart.nodes.filter(node => node.x === null || node.y === null);
  if (!missing.length) return chart;
  const aspect = Number.isFinite(options.aspect) && options.aspect > 0 ? options.aspect : 1.5;
  const positions = missing.length === chart.nodes.length
    ? arrangeAll(chart.nodes, chart.edges, chart.groups, boxes, options.labels || new Map(), aspect)
    : arrangeSome(chart, boxes);
  return {
    ...chart,
    nodes: chart.nodes.map((node) => {
      const position = positions.get(node.id);
      return position ? { ...node, x: position.x, y: position.y, autoPlaced: true } : node;
    }),
  };
}
