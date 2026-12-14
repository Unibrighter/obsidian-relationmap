/**
 * geometry.js — 画图要用的全部算术,纯函数
 *
 * 不碰 DOM、不读状态,node 里能直接跑(scripts/test-scene.mjs)。同一种算法只在这里有一份:
 * 画布、导出、命中判定都从这里取,不许各算各的(老编辑器三份画法各错一半,见
 * docs/reviews/2026-11-23-多条关系线/方案.md)。
 *
 * 内容:
 *   - 二次贝塞尔的点、切线、截取
 *   - 同一对人多条线的分槽(11-23 方案:方向归一,正向在前,按条数对称展开)
 *   - 脸的形状(圆、圆角方):两张脸隔多远、朝一个方向走多远到边、沿边画一圈
 *   - 线从"头像 + 名牌"的外沿出发(首页 hero-attract.js 的做法:线不从自己名字底下穿出去)
 *   - 箭头三角形
 *   - 矩形相交、凸包
 */

// ─────────────────────────── 画法常数 ───────────────────────────
// 分槽这几个数和老编辑器、分享页是同一套(SYNC D7:三处要画得一样)。
// 正本在分支 fix/2026-11-28-multi-edge-slots 的 public/edit/js/graph-render.js
// "multi-edge geometry ── begin / end" 两个标记之间;那边改了,这里跟着改。

export const SLOT_GAP_RATIO = 0.12;     // 相邻两条线在中点相距 = 两人距离 × 0.12
export const SLOT_GAP_MINIMUM = 22;
export const SLOT_GAP_MAXIMUM = 48;
export const SLOT_LONG_LINE_RATIO = 0.045;  // 长线保底:相邻两条至少隔 距离 × 0.045(1,067px 以内不起作用)
export const SLOT_FAN_RATIO = 0.9;      // 整把扇子不超过两人距离的 0.9 倍(至少 120)
export const SLOT_FAN_MINIMUM = 120;
export const LABEL_STAGGER = 18;        // 多条线的关系名按槽位沿线前后错开这么多

export const FOOTPRINT_AVATAR_MARGIN = 4;   // 线离头像外沿留的缝
export const FOOTPRINT_PLATE_MARGIN_X = 4;  // 线离名牌左右留的缝
export const FOOTPRINT_PLATE_MARGIN_Y = 3;
export const MINIMUM_VISIBLE_SPAN = 0.04;   // 露出来的那一段短于整条的 4% 就不画(两个人贴在一起)

export const ARROW_LENGTH = 10;
export const ARROW_HALF_WIDTH_RATIO = 0.42;
export const ARROW_STROKE_INSET = 2;        // 线收在箭头里面,离箭头尖留这么多,不从尖上戳出来

const EXIT_SAMPLES = 64;
const EXIT_BISECTIONS = 10;

// ─────────────────────────── 二次贝塞尔 ───────────────────────────
// curve = { x0, y0, cx, cy, x1, y1 };直线也用它表示(控制点在中点)。

export function curvePoint(curve, t) {
  const u = 1 - t;
  return {
    x: u * u * curve.x0 + 2 * u * t * curve.cx + t * t * curve.x1,
    y: u * u * curve.y0 + 2 * u * t * curve.cy + t * t * curve.y1,
  };
}

/** 切线方向(单位向量)。退化成一个点时返回 (1, 0),不出 NaN。 */
export function curveDirection(curve, t) {
  const u = 1 - t;
  let dx = 2 * u * (curve.cx - curve.x0) + 2 * t * (curve.x1 - curve.cx);
  let dy = 2 * u * (curve.cy - curve.y0) + 2 * t * (curve.y1 - curve.cy);
  let length = Math.hypot(dx, dy);
  if (length < 1e-9) {
    dx = curve.x1 - curve.x0;
    dy = curve.y1 - curve.y0;
    length = Math.hypot(dx, dy);
  }
  return length < 1e-9 ? { x: 1, y: 0, speed: 0 } : { x: dx / length, y: dy / length, speed: length };
}

/** 截取 [from, to] 这一段,还是一条二次贝塞尔(控制点用极形式算)。 */
export function curveSegment(curve, from, to) {
  const blossom = (u, v) => ({
    x: (1 - u) * (1 - v) * curve.x0 + ((1 - u) * v + u * (1 - v)) * curve.cx + u * v * curve.x1,
    y: (1 - u) * (1 - v) * curve.y0 + ((1 - u) * v + u * (1 - v)) * curve.cy + u * v * curve.y1,
  });
  const start = blossom(from, from);
  const control = blossom(from, to);
  const end = blossom(to, to);
  return { x0: start.x, y0: start.y, cx: control.x, cy: control.y, x1: end.x, y1: end.y };
}

export function curveBounds(curve) {
  // 二次贝塞尔在控制点围成的三角形里,取三个点的包围盒就够(偏大一点没关系,只用来粗筛)
  return {
    minX: Math.min(curve.x0, curve.cx, curve.x1),
    minY: Math.min(curve.y0, curve.cy, curve.y1),
    maxX: Math.max(curve.x0, curve.cx, curve.x1),
    maxY: Math.max(curve.y0, curve.cy, curve.y1),
  };
}

/** 点到曲线的最近距离(取样 + 局部细分)。命中判定用。返回 { distance, t }。 */
export function distanceToCurve(curve, x, y, from = 0, to = 1) {
  const SAMPLES = 20;
  let bestT = from;
  let bestDistance = Infinity;
  for (let index = 0; index <= SAMPLES; index += 1) {
    const t = from + ((to - from) * index) / SAMPLES;
    const point = curvePoint(curve, t);
    const distance = Math.hypot(point.x - x, point.y - y);
    if (distance < bestDistance) { bestDistance = distance; bestT = t; }
  }
  let step = (to - from) / SAMPLES;
  for (let round = 0; round < 6; round += 1) {
    step /= 2;
    for (const candidate of [bestT - step, bestT + step]) {
      if (candidate < from || candidate > to) continue;
      const point = curvePoint(curve, candidate);
      const distance = Math.hypot(point.x - x, point.y - y);
      if (distance < bestDistance) { bestDistance = distance; bestT = candidate; }
    }
  }
  return { distance: bestDistance, t: bestT };
}

// ─────────────────────────── 多条线分槽 ───────────────────────────

const PAIR_SEPARATOR = '\u0000';

/** 一对人的键:两个 id 排序后拼起来,A→B 和 B→A 是同一对。 */
export function pairKeyOf(sourceId, targetId) {
  return sourceId < targetId ? sourceId + PAIR_SEPARATOR + targetId : targetId + PAIR_SEPARATOR + sourceId;
}

/**
 * 给每条线排槽位。edges 按数组顺序,每项 { id, source, target }。
 * 一对人的 n 条线排成 -(n-1)/2 … +(n-1)/2:先排"小 id → 大 id"的,再排反向的,同向的按数组里的先后。
 * 这样一来一回的两条各在各的一侧,和老编辑器现在的左右一致。
 * 返回 Map(线 id → { slot, count, pairKey })。
 */
export function assignSlots(edges) {
  const byPair = new Map();
  edges.forEach((edge, index) => {
    const pairKey = pairKeyOf(edge.source, edge.target);
    if (!byPair.has(pairKey)) byPair.set(pairKey, []);
    byPair.get(pairKey).push({ edge, index, backward: edge.source < edge.target ? 0 : 1 });
  });
  const slots = new Map();
  for (const [pairKey, members] of byPair) {
    members.sort((left, right) => left.backward - right.backward || left.index - right.index);
    members.forEach((member, position) => {
      slots.set(member.edge.id, { slot: position - (members.length - 1) / 2, count: members.length, pairKey });
    });
  }
  return slots;
}

/**
 * 一条线从圆心到圆心的整条曲线。
 * 法线只按规范方向(小 id → 大 id)算:A→B 和 B→A 用同一根法线,不会反两次抵消。
 * slot = 0 时是直线(控制点在中点)。两个人重合(距离 < 1)返回 null,调用方不画。
 */
export function edgeCurve(source, target, sourceIsFirst, slot, count) {
  const first = sourceIsFirst ? source : target;
  const second = sourceIsFirst ? target : source;
  const distance = Math.hypot(second.x - first.x, second.y - first.y);
  if (distance < 1) return null;
  const unitX = (second.x - first.x) / distance;
  const unitY = (second.y - first.y) / distance;
  let gap = Math.max(SLOT_GAP_MINIMUM, Math.min(SLOT_GAP_MAXIMUM, distance * SLOT_GAP_RATIO));
  // 长线保底:48 封顶之后,线越长两条在头像边上的夹角越小,对方的线会穿进自己的箭头
  gap = Math.max(gap, distance * SLOT_LONG_LINE_RATIO);
  if (count > 1) gap = Math.min(gap, Math.max(distance * SLOT_FAN_RATIO, SLOT_FAN_MINIMUM) / (count - 1));
  const offset = slot * gap;                      // 曲线中点离直线多远
  const middleX = (source.x + target.x) / 2;
  const middleY = (source.y + target.y) / 2;
  return {
    x0: source.x, y0: source.y,
    cx: middleX - unitY * 2 * offset, cy: middleY + unitX * 2 * offset,   // 控制点偏移 = 中点偏移的两倍
    x1: target.x, y1: target.y,
  };
}

/**
 * 多条线的关系名沿线错开多少。返回曲线参数的差(起点 → 终点为正),单条线是 0。
 * 规矩和老编辑器一样:按槽位错 LABEL_STAGGER;往哪边错,取"和法线偏移在竖直方向同号"的那边,
 * 所以不管线朝哪个角度,相邻两个关系名上下至少差 min(相邻线距, LABEL_STAGGER),一行字的关系名不会相压。
 * (这类曲线沿两端连线方向走过的距离正好是 参数 × 两端距离,所以像素除以距离就是参数。)
 */
export function labelStagger(source, target, sourceIsFirst, slot) {
  if (!slot) return 0;
  const first = sourceIsFirst ? source : target;
  const second = sourceIsFirst ? target : source;
  const distance = Math.hypot(second.x - first.x, second.y - first.y);
  if (distance < 1) return 0;
  const unitX = (second.x - first.x) / distance;
  const unitY = (second.y - first.y) / distance;
  const along = (unitX * unitY >= 0 ? 1 : -1) * slot * LABEL_STAGGER;
  return (sourceIsFirst ? along : -along) / distance;
}

// ─────────────────────────── 脸的形状:圆,或者圆角方 ───────────────────────────
// face = { x, y, radius, corner }。corner 是 null(或者没有这个键)= 圆;是数 = 圆角方,
// 半边长就是 radius(和圆占同样大的方框),四个角是半径 corner 的圆弧(scene.js 的 nodeCornerOf 定它多大)。
//
// 全部算术出自一句话:圆角方 = 半边长 (radius − corner) 的小方块,往外胖一圈 corner。
// 圆是它的特例(小方块缩成一个点、corner = radius),所以圆和方、方和方之间的距离是同一条公式。
// 下面每个函数里圆的那一支都是原来的算式,一个字没动:圆的图画出来、推出来要和加形状之前逐位相同
// (2026-11-30 拿 24 个模板 + 真图在改前改后各算一遍 scene、命中、落点,摘要相同)。

export const isRoundFace = face => face.corner === null || face.corner === undefined;

/** 点 (dx, dy)(相对中心)到圆角方的边有多远:外面为正,里面为负,正好在边上是 0。 */
export function roundedSquareDistance(dx, dy, half, corner) {
  const outX = Math.abs(dx) - (half - corner);
  const outY = Math.abs(dy) - (half - corner);
  return Math.hypot(Math.max(outX, 0), Math.max(outY, 0)) + Math.min(Math.max(outX, outY), 0) - corner;
}

/** 从脸的中心朝 (unitX, unitY)(单位向量)走,走多远到脸的边。圆是半径;方朝着角的方向更远。 */
export function faceReachAlong(face, unitX, unitY) {
  if (isRoundFace(face)) return face.radius;
  const half = face.radius;
  const inner = half - face.corner;
  const acrossX = Math.abs(unitX);
  const acrossY = Math.abs(unitY);
  if (acrossX < 1e-12 && acrossY < 1e-12) return half;
  if (acrossX > 0 && (half / acrossX) * acrossY <= inner) return half / acrossX;     // 从左右那条直边出去
  if (acrossY > 0 && (half / acrossY) * acrossX <= inner) return half / acrossY;     // 从上下那条直边出去
  // 从圆角出去:那段弧的圆心在 (inner, inner)。射线和这个圆有两个交点,远的那个在边上
  const along = inner * (acrossX + acrossY);
  return along + Math.sqrt(Math.max(0, along * along - 2 * inner * inner + face.corner * face.corner));
}

/** 胖一圈的那个半径:方是它的圆角,圆是整个半径。 */
const swellOf = face => (isRoundFace(face) ? face.radius : face.corner);

/**
 * 两张脸的边之间隔多远(压在一起是负数)。first 可以另给一个位置(拖着、还没落下的那个人)。
 * 两张脸合起来还是一个圆角方:半边长相加、圆角相加,量第二张脸的中心到它的边就是答案。
 */
export function facesGap(first, second, firstX = first.x, firstY = first.y) {
  if (isRoundFace(first) && isRoundFace(second)) return Math.hypot(firstX - second.x, firstY - second.y) - first.radius - second.radius;
  return roundedSquareDistance(firstX - second.x, firstY - second.y, first.radius + second.radius, swellOf(first) + swellOf(second));
}

/** 两张脸要隔开 gap 这么远,沿 (unitX, unitY) 这个方向两个中心得相距多少。 */
export function centersApartFor(first, second, gap, unitX, unitY) {
  if (isRoundFace(first) && isRoundFace(second)) return first.radius + second.radius + gap;
  return faceReachAlong({ radius: first.radius + second.radius + gap, corner: swellOf(first) + swellOf(second) + gap }, unitX, unitY);
}

/** 一张脸的边到一个矩形(名牌)隔多远。脸可以另给一个位置。 */
export function faceToBoxGap(face, box, faceX = face.x, faceY = face.y) {
  if (isRoundFace(face)) {
    const nearestX = Math.max(box.left, Math.min(box.right, faceX));
    const nearestY = Math.max(box.top, Math.min(box.bottom, faceY));
    return Math.hypot(faceX - nearestX, faceY - nearestY) - face.radius;
  }
  const inner = face.radius - face.corner;
  const gapX = Math.max(box.left - (faceX + inner), (faceX - inner) - box.right);
  const gapY = Math.max(box.top - (faceY + inner), (faceY - inner) - box.bottom);
  return Math.hypot(Math.max(gapX, 0), Math.max(gapY, 0)) - face.corner;
}

/**
 * 圆角方的一圈,写成 path(画布坐标):从正上方中点起,顺时针一圈。
 * 一圈长 8 × (half − corner) + 2π × corner;按住时沿着它走一圈的进度圈要用这个数(overlay.js)。
 */
export function roundedSquarePath(x, y, half, corner) {
  const flat = half - corner;
  const arc = `A${round(corner)} ${round(corner)} 0 0 1 `;
  return `M${round(x)} ${round(y - half)}H${round(x + flat)}${arc}${round(x + half)} ${round(y - flat)}`
    + `V${round(y + flat)}${arc}${round(x + flat)} ${round(y + half)}`
    + `H${round(x - flat)}${arc}${round(x - half)} ${round(y + flat)}`
    + `V${round(y - flat)}${arc}${round(x - flat)} ${round(y - half)}Z`;
}

// ─────────────────────────── 占地:头像 + 名牌 ───────────────────────────
// footprint = { x, y, radius, corner, plate: { left, top, right, bottom } | null },都是画布坐标。
// corner 的意思同上(没有 = 圆)。

export function insideFootprint(footprint, x, y) {
  const dx = x - footprint.x;
  const dy = y - footprint.y;
  if (isRoundFace(footprint)) {
    const reach = footprint.radius + FOOTPRINT_AVATAR_MARGIN;
    if (dx * dx + dy * dy <= reach * reach) return true;
  } else if (roundedSquareDistance(dx, dy, footprint.radius, footprint.corner) <= FOOTPRINT_AVATAR_MARGIN) {
    return true;
  }
  const plate = footprint.plate;
  return Boolean(plate)
    && x >= plate.left - FOOTPRINT_PLATE_MARGIN_X && x <= plate.right + FOOTPRINT_PLATE_MARGIN_X
    && y >= plate.top - FOOTPRINT_PLATE_MARGIN_Y && y <= plate.bottom + FOOTPRINT_PLATE_MARGIN_Y;
}

/** 占地从圆心最远伸到哪:头像圈(方的是它圆角的顶点),或者名牌最远的那个角。 */
function footprintReach(footprint) {
  let reach = isRoundFace(footprint)
    ? footprint.radius + FOOTPRINT_AVATAR_MARGIN
    : (footprint.radius - footprint.corner) * Math.SQRT2 + footprint.corner + FOOTPRINT_AVATAR_MARGIN;
  const plate = footprint.plate;
  if (plate) {
    const farX = Math.max(Math.abs(plate.left - footprint.x), Math.abs(plate.right - footprint.x)) + FOOTPRINT_PLATE_MARGIN_X;
    const farY = Math.max(Math.abs(plate.top - footprint.y), Math.abs(plate.bottom - footprint.y)) + FOOTPRINT_PLATE_MARGIN_Y;
    reach = Math.max(reach, Math.hypot(farX, farY));
  }
  return reach;
}

/**
 * 线从起点那个人的占地里出来的位置(曲线参数)。曲线的起点必须是这个人的圆心。
 * 头像圈和名牌之间有缝,线可能出去又进来,所以找的是"最后一个还在占地里的取样点",再二分逼近边界。
 *
 * 只在占地够得着的那一小段里取样:这类曲线沿两端连线方向走过的距离正好是 t × 两端距离
 * (控制点只往法线方向偏),所以 t 超过 reach / 两端距离 之后一定在占地外面。
 * 整条线上均匀取 64 个点的话,几千像素长的线每 50 px 才一个点,名牌的角会被跨过去
 * (2026-11-28 在真图上量到过)。
 */
export function exitParameter(curve, footprint) {
  const chord = Math.hypot(curve.x1 - curve.x0, curve.y1 - curve.y0);
  if (chord < 1e-6) return 1;
  const limit = Math.min(1, (footprintReach(footprint) + 1) / chord);
  let lastInside = -1;
  for (let index = 0; index <= EXIT_SAMPLES; index += 1) {
    const point = curvePoint(curve, (limit * index) / EXIT_SAMPLES);
    if (insideFootprint(footprint, point.x, point.y)) lastInside = index;
  }
  if (lastInside < 0) return 0;
  if (lastInside >= EXIT_SAMPLES) return limit;
  let inside = (limit * lastInside) / EXIT_SAMPLES;
  let outside = (limit * (lastInside + 1)) / EXIT_SAMPLES;
  for (let round = 0; round < EXIT_BISECTIONS; round += 1) {
    const middle = (inside + outside) / 2;
    const point = curvePoint(curve, middle);
    if (insideFootprint(footprint, point.x, point.y)) inside = middle; else outside = middle;
  }
  return outside;
}

function reversedCurve(curve) {
  return { x0: curve.x1, y0: curve.y1, cx: curve.cx, cy: curve.cy, x1: curve.x0, y1: curve.y0 };
}

/** 整条曲线里露在两个人占地之外的那一段:{ from, to };两个人贴在一起、露不出来时返回 null。 */
export function visibleSpan(curve, sourceFootprint, targetFootprint) {
  const from = exitParameter(curve, sourceFootprint);
  const to = 1 - exitParameter(reversedCurve(curve), targetFootprint);
  return to - from < MINIMUM_VISIBLE_SPAN ? null : { from, to };
}

// ─────────────────────────── 线和箭头的最终形状 ───────────────────────────

function arrowTriangle(curve, t, pointsForward) {
  const tip = curvePoint(curve, t);
  const direction = curveDirection(curve, t);
  const sign = pointsForward ? 1 : -1;
  const baseX = tip.x - sign * direction.x * ARROW_LENGTH;
  const baseY = tip.y - sign * direction.y * ARROW_LENGTH;
  const half = ARROW_LENGTH * ARROW_HALF_WIDTH_RATIO;
  return [
    { x: tip.x, y: tip.y },
    { x: baseX - direction.y * half, y: baseY + direction.x * half },
    { x: baseX + direction.y * half, y: baseY - direction.x * half },
  ];
}

/**
 * 一条线露出来的那一段怎么画。
 * 返回 { stroke(截好的曲线), arrows(三角形数组), labelFrom, labelTo(关系名可以落的参数范围) }。
 * 箭头尖顶在对方占地的外沿;线收进箭头里 ARROW_LENGTH - ARROW_STROKE_INSET,不从箭头尖戳出来。
 */
export function edgeStroke(curve, span, bidirectional) {
  const inset = ARROW_LENGTH - ARROW_STROKE_INSET;
  const endSpeed = curveDirection(curve, span.to).speed || 1;
  const startSpeed = curveDirection(curve, span.from).speed || 1;
  let to = span.to - inset / endSpeed;
  let from = bidirectional ? span.from + inset / startSpeed : span.from;
  if (to <= from) {                               // 露出来的一段比箭头还短:线不画了,箭头照画
    from = (span.from + span.to) / 2;
    to = from;
  }
  const arrows = [arrowTriangle(curve, span.to, true)];
  if (bidirectional) arrows.push(arrowTriangle(curve, span.from, false));
  return { stroke: curveSegment(curve, from, to), arrows, labelFrom: from, labelTo: to };
}

/** 数字写进 path 之前统一取一位小数:DOM 小一半,画布和导出逐字相同。 */
export function round(value) {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** 直线(控制点在两端连线上)写成 L,弯的写成 Q。 */
export function strokePath(curve, straight) {
  const start = `M${round(curve.x0)} ${round(curve.y0)}`;
  if (straight) return `${start}L${round(curve.x1)} ${round(curve.y1)}`;
  return `${start}Q${round(curve.cx)} ${round(curve.cy)} ${round(curve.x1)} ${round(curve.y1)}`;
}

export function trianglesPath(triangles) {
  return triangles
    .map(points => `M${round(points[0].x)} ${round(points[0].y)}L${round(points[1].x)} ${round(points[1].y)}L${round(points[2].x)} ${round(points[2].y)}Z`)
    .join('');
}

// ─────────────────────────── 矩形 ───────────────────────────
// box = { left, top, right, bottom }

export function boxesOverlapArea(first, second) {
  const width = Math.min(first.right, second.right) - Math.max(first.left, second.left);
  const height = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
  return width > 0 && height > 0 ? width * height : 0;
}

export function boxContains(box, x, y, slack = 0) {
  return x >= box.left - slack && x <= box.right + slack && y >= box.top - slack && y <= box.bottom + slack;
}

export function unionBox(first, second) {
  if (!first) return second ? { ...second } : null;
  if (!second) return { ...first };
  return {
    left: Math.min(first.left, second.left), top: Math.min(first.top, second.top),
    right: Math.max(first.right, second.right), bottom: Math.max(first.bottom, second.bottom),
  };
}

// ─────────────────────────── 凸包(分组色块) ───────────────────────────

/** Andrew 单调链。返回逆时针的凸包顶点;点少于 3 个时原样返回(去重后)。 */
export function convexHull(points) {
  const sorted = [...points].sort((left, right) => left.x - right.x || left.y - right.y);
  const unique = sorted.filter((point, index) => index === 0 || point.x !== sorted[index - 1].x || point.y !== sorted[index - 1].y);
  if (unique.length < 3) return unique;
  const cross = (origin, first, second) => (first.x - origin.x) * (second.y - origin.y) - (first.y - origin.y) * (second.x - origin.x);
  const lower = [];
  for (const point of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper = [];
  for (let index = unique.length - 1; index >= 0; index -= 1) {
    const point = unique[index];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export function polygonPath(points) {
  if (!points.length) return '';
  return `M${points.map(point => `${round(point.x)} ${round(point.y)}`).join('L')}Z`;
}
