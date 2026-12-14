/**
 * paint.js — 把 scene 画成 SVG。全编辑器只有这一套画法:画布和导出图片都调这里(任务书 4.2、不变量 3)。
 *
 * 只管"长什么样",不管交互:选中、拿起、亮起来这些状态是画布自己加的 class(css/editor.css),不进导出。
 * 画出来的样子全靠这里的属性和 PAINT_STYLE 这一段样式,不依赖页面上别的 CSS:
 * 导出时把同一段样式塞进导出的 svg 里,所以两边长得一样(外部样式表不会跟着序列化的 svg 走)。
 *
 * 安全:文字一律走 textContent,不拼 HTML;颜色在 scene.js 里已经过了 safeColor,头像地址过了 safeImageHref。
 *
 * Usage:
 *   const layers = createLayers();                   // 五层,按先后:分组色块、线、组名、关系名、人
 *   const elements = paintScene(scene, defs, layers);   // 整张画一遍;elements.nodes.get(id) 是这个人的元素
 *   const element = paintNode(box, defs);            // 新建
 *   paintNode(box, defs, element);                   // 原地更新
 *   placeNode(element, box);                         // 只挪位置(拖动时每帧调,不重建子元素)
 */

import {
  NAME_FONT, SUBTITLE_FONT, LABEL_FONT, GROUP_FONT,
  AVATAR_RING_WIDTH, AVATAR_RING_GAP, PLATE_PADDING_TOP, PLATE_CORNER,
  TAG_DOT, TAG_DOT_GAP, TAG_ROW_HEIGHT, LABEL_PADDING_Y, HULL_PADDING, HULL_OPACITY,
} from './scene.js';
import { round, isRoundFace } from './geometry.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

// 不引网络字体(不走 CDN):用系统自带的无衬线字。量字宽(measure.js)用的是同一串,两边才对得上。
export const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif';

export const INK = '#1F1B16';
export const INK_MUTED = '#6F685D';
export const SURFACE = '#FFFFFF';
const LABEL_INK_MIX = 0.32;           // 关系名的字比线深一档:浅色线上的小字在白底上读不清

/**
 * 画法用到的全部样式。background 是画布底色:关系名和组名靠同色描边把压在下面的线断开。
 * 关系名的描边 7px,和首页演示一样:要盖住词和词之间的空格,不然线从空格里透出来,两个词读成一个。
 * 选择器都挂在 .rm-chart 下面,不污染页面别处。
 */
export function paintStyle(background = SURFACE) {
  return `
.rm-chart { font-family: ${FONT_FAMILY}; }
.rm-chart text { -webkit-user-select: none; user-select: none; }
.rm-edge-line { fill: none; stroke-width: 2; stroke-linecap: round; }
.rm-label { font-size: ${LABEL_FONT.size}px; font-weight: ${LABEL_FONT.weight}; text-anchor: middle; paint-order: stroke; stroke: ${background}; stroke-width: 7px; stroke-linejoin: round; }
.rm-plate { fill: ${SURFACE}; }
.rm-name { font-size: ${NAME_FONT.size}px; font-weight: ${NAME_FONT.weight}; fill: ${INK}; text-anchor: middle; }
.rm-subtitle { font-size: ${SUBTITLE_FONT.size}px; font-weight: ${SUBTITLE_FONT.weight}; fill: ${INK_MUTED}; text-anchor: middle; }
.rm-initials { font-weight: 700; fill: #FFFFFF; text-anchor: middle; }
.rm-node-backing { fill: ${SURFACE}; }
.rm-node-veil { fill: ${SURFACE}; display: none; }
.rm-node-ring { fill: none; stroke-width: ${AVATAR_RING_WIDTH}; }
.rm-hull-shape { stroke-linejoin: round; stroke-linecap: round; stroke-width: ${HULL_PADDING * 2}; opacity: ${HULL_OPACITY}; }
.rm-hull-name { font-size: ${GROUP_FONT.size}px; font-weight: ${GROUP_FONT.weight}; text-anchor: middle; letter-spacing: 0.02em; paint-order: stroke; stroke: ${background}; stroke-width: 4px; stroke-linejoin: round; }
`;
}

export function svgElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NAMESPACE, name);
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== null && value !== undefined && value !== false) element.setAttribute(key, String(value));
  }
  return element;
}

/** 字的基线:一行高 lineHeight 的格子里,字大约坐在这个位置(各引擎的 dominant-baseline 不一致,自己算)。 */
export function baseline(lineTop, font) {
  return round(lineTop + (font.lineHeight + font.size * 0.72) / 2);
}

/** #RRGGBB 往墨色靠一点;别的写法(颜色名、rgb())原样返回。 */
export function inkTone(color, amount = LABEL_INK_MIX) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) return color;
  const ink = [0x1f, 0x1b, 0x16];
  const mixed = [1, 2, 3].map((position, index) => Math.round(parseInt(match[position], 16) * (1 - amount) + ink[index] * amount));
  return `#${mixed.map(value => value.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * 头像的裁剪。圆(corner 是 null):同一个半径共用一个 clipPath,id 和加形状之前一样;
 * 方:同一个半边长、同一个圆角共用一个,id 后面多一段圆角。颜色、文字都不进 id,只有数字。
 */
function clipIdFor(defs, radius, corner = null) {
  const digits = value => String(round(value)).replace('.', '_');
  const id = corner === null ? `rm-clip-${digits(radius)}` : `rm-clip-${digits(radius)}-${digits(corner)}`;
  if (!defs.querySelector(`#${id}`)) {
    const clip = svgElement('clipPath', { id });
    clip.appendChild(corner === null
      ? svgElement('circle', { r: round(radius) })
      : svgElement('rect', { x: round(-radius), y: round(-radius), width: round(radius * 2), height: round(radius * 2), rx: round(corner) }));
    defs.appendChild(clip);
  }
  return id;
}

// ─────────────────────────── 人 ───────────────────────────

export function placeNode(element, box) {
  element.setAttribute('transform', `translate(${round(box.x)} ${round(box.y)})`);
}

export function paintNode(box, defs, existing = null) {
  const element = existing || svgElement('g', { class: 'rm-node' });
  element.dataset.id = box.id;
  placeNode(element, box);
  // 里面再套两层:body 是整个人,face 只是头像。拿起、放大这些动效加在 face 上(首页也只动头像,名牌不动),
  // 不和位置的 transform 打架。
  // 原地更新时 body 这个元素留着、只换里面的东西:新人落下的动效加在 body 上,
  // 名字一个字一个字打长、每敲一下重画一次,动效不能跟着从头再来。
  // (按 class 找,不取第一个孩子:拿起来的时候 gestures.js 会在最前面垫一层影子)
  const body = (existing && [...existing.children].find(child => child.classList.contains('rm-node-body')))
    || svgElement('g', { class: 'rm-node-body' });
  const face = svgElement('g', { class: 'rm-node-face' });
  const parts = [face];

  // 头像的每一层:圆头像是 circle(和加形状之前一个样),方头像是圆角 rect。
  // reach = 这一层的边离中心多远;方的往里收多少,圆角跟着减多少,各层的边才是平行的(同心的圆角方)。
  const isRound = isRoundFace(box);
  const cornerAt = reach => Math.max(0, box.corner - (box.radius - reach));
  const facePart = (className, reach, attributes = {}) => (isRound
    ? svgElement('circle', { class: className, r: round(reach), ...attributes })
    : svgElement('rect', {
      class: className, x: round(-reach), y: round(-reach), width: round(reach * 2), height: round(reach * 2), rx: round(cornerAt(reach)), ...attributes,
    }));

  if (box.avatar) {
    const inner = Math.max(2, box.radius - AVATAR_RING_WIDTH - AVATAR_RING_GAP);
    face.appendChild(facePart('rm-node-backing', box.radius));
    face.appendChild(facePart('rm-node-ring', box.radius - AVATAR_RING_WIDTH / 2, { stroke: box.color }));
    const image = svgElement('image', {
      class: 'rm-node-avatar',
      x: round(-inner), y: round(-inner), width: round(inner * 2), height: round(inner * 2),
      preserveAspectRatio: 'xMidYMid slice',
      'clip-path': `url(#${clipIdFor(defs, inner, isRound ? null : cornerAt(inner))})`,
    });
    image.setAttribute('href', box.avatar);
    face.appendChild(image);
    // 罩在图片上的一块(圆头像是圆,方头像是圆角方),平时不画(paintStyle 里 display: none,导出的图里也没有)。画布上两处用它(css/editor.css):
    //   - 指着一个人时,别人的头像靠它淡下去(.rm-spotlit,涂六成底色)。图片没有 fill-opacity 可调,给图片本身设 opacity 的话
    //     WebKit 要给每张图单开一层来合成,542 人考卷全图平移从 21 fps 掉到 13 fps;罩子只是多填一个圆。
    //   - 缩得很远时图片不画,换成它涂上这个人的颜色(.rm-dots;颜色经 color 属性给,样式里写 currentColor)。
    //     WebKit 每一帧要把看得见的图片全部重画,同一张考卷全图平移 22 fps,不画图片 96 fps。
    //  (都是 2026-11-29 在 Playwright 的 WebKit 上量的。)比图片大半个像素,盖住裁剪边上的那一圈。
    face.appendChild(facePart('rm-node-veil', inner + 0.5, { color: box.color }));
  } else {
    face.appendChild(facePart('rm-node-disc', box.radius, { fill: box.color }));
    const size = Math.max(9, Math.round(box.radius * 0.47));
    const initials = svgElement('text', { class: 'rm-initials', y: round(size * 0.36), 'font-size': size });
    initials.textContent = box.initials;
    face.appendChild(initials);
  }

  const plateLeft = -box.plateWidth / 2;
  parts.push(svgElement('rect', {
    class: 'rm-plate', x: round(plateLeft), y: round(box.plateTop), width: round(box.plateWidth), height: round(box.plateHeight), rx: PLATE_CORNER,
  }));
  let lineTop = box.plateTop + PLATE_PADDING_TOP;
  const name = svgElement('text', { class: 'rm-name' });
  for (const line of box.nameLines) {
    const span = svgElement('tspan', { x: 0, y: baseline(lineTop, NAME_FONT) });
    span.textContent = line;
    name.appendChild(span);
    lineTop += NAME_FONT.lineHeight;
  }
  parts.push(name);
  if (box.subtitle) {
    const subtitle = svgElement('text', { class: 'rm-subtitle', x: 0, y: baseline(lineTop, SUBTITLE_FONT) });
    subtitle.textContent = box.subtitle;
    parts.push(subtitle);
    lineTop += SUBTITLE_FONT.lineHeight;
  }
  if (box.tagColors.length) {
    const rowWidth = box.tagColors.length * TAG_DOT + (box.tagColors.length - 1) * TAG_DOT_GAP;
    box.tagColors.forEach((color, index) => {
      parts.push(svgElement('circle', {
        class: 'rm-tag', r: TAG_DOT / 2, fill: color,
        cx: round(-rowWidth / 2 + TAG_DOT / 2 + index * (TAG_DOT + TAG_DOT_GAP)),
        cy: round(lineTop + TAG_ROW_HEIGHT / 2 - 0.5),
      }));
    });
  }
  body.replaceChildren(...parts);
  if (body.parentNode !== element) element.replaceChildren(body);
  return element;
}

// ─────────────────────────── 线、关系名 ───────────────────────────

export function paintEdge(shape, existing = null) {
  const element = existing || svgElement('g', { class: 'rm-edge' });
  element.dataset.id = shape.id;
  if (!shape.visible) {
    element.setAttribute('display', 'none');
    element.replaceChildren();
    return element;
  }
  element.removeAttribute('display');
  let line = element.firstElementChild;
  let arrow = line && line.nextElementSibling;
  if (!line || !arrow) {
    line = svgElement('path', { class: 'rm-edge-line' });
    arrow = svgElement('path', { class: 'rm-edge-arrow' });
    element.replaceChildren(line, arrow);
  }
  line.setAttribute('d', shape.path);
  line.setAttribute('stroke', shape.color);
  arrow.setAttribute('d', shape.arrowPath);
  arrow.setAttribute('fill', shape.color);
  return element;
}

/** 关系名。没有名字(或线画不出来)返回 null,调用方把旧的元素拿掉。 */
export function paintLabel(shape, existing = null) {
  if (!shape.visible || !shape.labelBox) return null;
  const element = existing || svgElement('text', { class: 'rm-label' });
  element.dataset.id = shape.id;
  element.setAttribute('fill', inkTone(shape.color));
  const centerX = round((shape.labelBox.left + shape.labelBox.right) / 2);
  const spans = shape.labelLines.map((line, index) => {
    const span = svgElement('tspan', { x: centerX, y: baseline(shape.labelBox.top + LABEL_PADDING_Y + index * LABEL_FONT.lineHeight, LABEL_FONT) });
    span.textContent = line;
    return span;
  });
  element.replaceChildren(...spans);
  return element;
}

// ─────────────────────────── 分组色块 ───────────────────────────

/** 色块本身,画在最底下一层。 */
export function paintHull(hull, existing = null) {
  const element = existing || svgElement('g', { class: 'rm-hull' });
  element.dataset.id = hull.id;
  // 透明度放在整个形状上:填充和粗描边同色,叠在一起的地方不会变深
  element.replaceChildren(svgElement('path', { class: 'rm-hull-shape', d: hull.path, fill: hull.color, stroke: hull.color }));
  return element;
}

/**
 * 组名,单独画在线的上面一层(带纸色描边):线从组名底下过,不从字上划过去。
 * 2026-11-28 量过:组名和色块画在同一层时,5 张原创模板在手机上有 2 张的组名被线划过。
 * 没有名字的组返回 null。
 */
export function paintHullName(hull, existing = null) {
  if (!hull.name) return null;
  const element = existing || svgElement('text', { class: 'rm-hull-name' });
  element.dataset.id = hull.id;
  element.setAttribute('x', round(hull.labelX));
  element.setAttribute('y', round(hull.labelY));
  element.setAttribute('fill', inkTone(hull.color, 0.25));
  element.textContent = hull.name;
  return element;
}

// ─────────────────────────── 整张图 ───────────────────────────

/** 一层压一层的先后:分组色块 → 线 → 组名 → 关系名 → 人(组名在线的上面、关系名的下面)。 */
export const LAYER_ORDER = ['hulls', 'edges', 'hullNames', 'labels', 'nodes'];
const LAYER_CLASSES = {
  hulls: 'rm-layer-hulls', edges: 'rm-layer-edges', hullNames: 'rm-layer-hull-names', labels: 'rm-layer-labels', nodes: 'rm-layer-nodes',
};

/** 五个空的层(<g>),键是 LAYER_ORDER 里的名字。调用方按 LAYER_ORDER 的先后摆进自己的 svg。 */
export function createLayers() {
  return Object.fromEntries(LAYER_ORDER.map(layer => [layer, svgElement('g', { class: LAYER_CLASSES[layer] })]));
}

/**
 * 把整份 scene 画进这五层(层里原来的东西换掉)。
 * 画布(canvas-view.js)和导出图片(export-image.js)调的是这同一个函数:两边的元素、先后、每条线的路径一定一样
 * (任务书第 7 节硬门 4)。头像的裁剪框建在给的 defs 里。
 * 返回每一层"id → 元素"的表(键同 LAYER_ORDER),画布拿它做局部重画。
 */
export function paintScene(scene, defs, layers) {
  const elements = Object.fromEntries(LAYER_ORDER.map(layer => [layer, new Map()]));
  const fragments = Object.fromEntries(LAYER_ORDER.map(layer => [layer, document.createDocumentFragment()]));
  const keep = (layer, id, element) => {
    if (!element) return;
    elements[layer].set(id, element);
    fragments[layer].appendChild(element);
  };
  for (const id of scene.hullOrder) {
    const hull = scene.hulls.get(id);
    if (!hull) continue;
    keep('hulls', id, paintHull(hull));
    keep('hullNames', id, paintHullName(hull));
  }
  for (const id of scene.edgeOrder) {
    const shape = scene.edges.get(id);
    if (!shape) continue;
    keep('edges', id, paintEdge(shape));
    keep('labels', id, paintLabel(shape));
  }
  for (const id of scene.nodeOrder) {
    const box = scene.nodes.get(id);
    if (box) keep('nodes', id, paintNode(box, defs));
  }
  for (const layer of LAYER_ORDER) layers[layer].replaceChildren(fragments[layer]);
  return elements;
}
