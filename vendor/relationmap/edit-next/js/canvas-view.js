/**
 * canvas-view.js — 画布:把 scene 画到屏幕上,管平移、缩放和"打开第一眼看到哪"
 *
 * 分工:
 *   scene.js   算出要画什么(纯计算)
 *   paint.js   把一个人、一条线画成 SVG 元素
 *   这里       把元素摆进页面,store 变了只重画变了的那几个,手指和滚轮怎么动视图
 *
 * 给一个容器就往里画,不用全局 id(任务书 4.5 第 4 条)。
 *
 * 画出来的元素一律不接事件(pointer-events: none),监听只挂在最外层的 svg 上,
 * 点中了谁由 scene.js 的 hitTest 算。原因:手感文档要求"按下、亮起、松手"三处用同一个距离函数;
 * 靠浏览器的命中(event.target)三处就不是一个标准。
 *
 * 视图 = { k, x, y }:屏幕坐标 = 画布坐标 × k + (x, y)。改视图只改最外层 <g> 的 transform,一帧最多写一次。
 *
 * 平台支持度(MDN browser-compat-data,2026-11-28 查):
 *   Pointer Events、setPointerCapture   Chrome 55 / Firefox 59 / Safari 13
 *     https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events
 *   touch-action: none                  Chrome 36 / Firefox 52 / Safari 13(iOS 13)
 *     https://developer.mozilla.org/en-US/docs/Web/CSS/touch-action
 *   触控板捏合:Chrome、Firefox 报成带 ctrlKey 的 wheel 事件;Safari 桌面版另有一套非标准的 gesture 事件
 *     https://developer.mozilla.org/en-US/docs/Web/API/Element/wheel_event
 *     https://developer.mozilla.org/en-US/docs/Web/API/GestureEvent
 *     (兼容数据里 GestureEvent 接口写 Safari 9 起有,gesturestart 事件那一条却写桌面版没有,两条对不上;
 *      本机没有触控板可以真捏,这一支只用合成事件验过逻辑,没在真机上验。)
 *
 * 手指按下时先问 options.onPress({ event, point, world }):返回 null 就平移;返回一个对象就把这根手指交给它:
 *   { move(press), up(press), cancel(), pans }
 *   pans 为真时画布照常跟着这根手指平移,同时把 move / up 也报给它(按在空白处:挪了是平移,按住不动是加人);
 *   它可以中途把 pans 改成假,画布就不再跟。第二根手指落下、系统打断时调 cancel()。
 *
 * Usage:
 *   const canvas = mountCanvas(container, store, { measure, padding: () => ({ top, right, bottom, left }), onPress });
 *   canvas.fit();                       // 整张图放进屏幕
 *   canvas.worldFromClient(x, y);       // 屏幕上的一点 → 画布坐标
 *   canvas.reveal(bounds, { area });    // 让画布上的一块落进屏幕上的一块(先平移,放不下才缩小)
 *   canvas.centerOn(bounds);            // 把画布上的一块摆到正中(跳到一个人)
 *   canvas.on('view', view => { ... }); // 视图变了(给浮窗跟着挪用)
 *   canvas.pausePainting();             // 画布看不见了:图照样跟着 store 算(canvas.scene 一直是新的),先不往 DOM 上画
 *   if (canvas.resumePainting()) { ... } // 又看得见了:欠的补画一次;返回 true = 元素都换了新的,挂在元素上的东西要重挂
 */

import { createScene, syncScene, moveNodes, relabelUnder, nodeBoundsOf, hitTest } from './scene.js';
import {
  paintStyle, svgElement, paintNode, placeNode, paintEdge, paintLabel, paintHull, paintHullName, paintScene, createLayers, LAYER_ORDER, SURFACE,
} from './paint.js';

export const MAXIMUM_ZOOM = 4;
const MINIMUM_ZOOM_CEILING = 0.2;         // 最小能缩到 0.2 倍;图太大时再放宽到"整张图的 0.8 倍"
// 打开第一眼的两条线(手机 / 电脑):
//   整张图缩到 WHOLE 倍以内放得下,就整张给(手机 0.66 倍时人名 8.6 px,还读得出);
//   放不下就不硬缩,停在 CROP 倍,只给人最多的那一块(手机 0.8 倍,人名 10.4 px)。
// 两个数不一样是有意的:差一点就放得下的图(9 个人的模板在 360 宽的手机上要 0.75 倍),切掉一个人比字小一号更糟。
const FIRST_GLANCE_WHOLE_HANDHELD = 0.66;
const FIRST_GLANCE_WHOLE_DESKTOP = 0.5;
const FIRST_GLANCE_CROP_HANDHELD = 0.8;
const FIRST_GLANCE_CROP_DESKTOP = 0.6;
const FAR_ZOOM = 0.4;                     // 低于这个倍率,关系名、副标题、标签点不画(字不到 5 px,只剩噪点)
const DOT_ZOOM = 0.22;                    // 低于这个倍率,名牌也不画,只剩头像和线
const GRID_SPACING = 22;                  // 底纹点阵的间距,和首页演示画布一样
const GRID_MINIMUM_ZOOM = 0.45;
const BUTTON_ZOOM_STEP = 1.4;
const VIEW_ANIMATION_MILLISECONDS = 220;
const HANDHELD_WIDTH = 600;

function unionBounds(first, second) {
  if (!first) return { ...second };
  return {
    left: Math.min(first.left, second.left), top: Math.min(first.top, second.top),
    right: Math.max(first.right, second.right), bottom: Math.max(first.bottom, second.bottom),
  };
}

/** 新元素插到它该在的先后位置(数组靠后的画在上面)。撤销一次删除时,人要回到原来那一层,不是盖到最上面。 */
function insertInOrder(layer, elements, order, id, element) {
  for (let index = order.indexOf(id) + 1; index > 0 && index < order.length; index += 1) {
    const next = elements.get(order[index]);
    if (next && next !== element && next.parentNode === layer) {
      layer.insertBefore(element, next);
      return;
    }
  }
  layer.appendChild(element);
}

export function mountCanvas(container, store, options = {}) {
  const measure = options.measure;
  const paddingOf = options.padding || (() => ({ top: 24, right: 24, bottom: 24, left: 24 }));
  const listeners = { view: new Set() };
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const coarsePointer = window.matchMedia('(pointer: coarse)');

  // ─────────────────────────── 元素 ───────────────────────────
  // 能拿键盘焦点:方向键在人之间走,Enter 拿起、再 Enter 连上(对账 A8)。role=application 让读屏把按键交给页面
  const svg = svgElement('svg', {
    class: 'rm-chart rm-canvas', width: '100%', height: '100%', tabindex: '0', role: 'application',
    'aria-label': 'Relationship map. Arrow keys move between characters. Enter picks one up, Enter on another ties them.',
  });
  const style = svgElement('style');
  style.textContent = paintStyle(SURFACE);
  const defs = svgElement('defs');
  const viewport = svgElement('g', { class: 'rm-viewport' });
  // 画的那五层和导出图片是同一套(paint.js 的 createLayers / paintScene);最上面另加一层不进导出的:
  // 连线时的橡皮筋、进度圈、选中圈画在那里
  const layers = { ...createLayers(), overlay: svgElement('g', { class: 'rm-layer-overlay' }) };
  viewport.append(...LAYER_ORDER.map(layer => layers[layer]), layers.overlay);
  svg.append(style, defs, viewport);
  container.appendChild(svg);

  let scene = createScene(store.chart, measure);
  let nodeElements = new Map();
  let edgeElements = new Map();
  let labelElements = new Map();
  let hullElements = new Map();
  let hullNameElements = new Map();

  // ─────────────────────────── 画 ───────────────────────────

  function paintAll() {
    defs.replaceChildren();
    ({
      nodes: nodeElements, edges: edgeElements, labels: labelElements, hulls: hullElements, hullNames: hullNameElements,
    } = paintScene(scene, defs, layers));
  }

  function dropElement(elements, id) {
    const element = elements.get(id);
    if (!element) return;
    element.remove();
    elements.delete(id);
  }

  function repaintEdge(id) {
    const shape = scene.edges.get(id);
    if (!shape) return;
    const existing = edgeElements.get(id);
    const element = paintEdge(shape, existing);
    if (!existing) {
      edgeElements.set(id, element);
      insertInOrder(layers.edges, edgeElements, scene.edgeOrder, id, element);
    }
    const existingLabel = labelElements.get(id);
    const label = paintLabel(shape, existingLabel);
    if (!label) {
      dropElement(labelElements, id);
    } else if (!existingLabel) {
      labelElements.set(id, label);
      insertInOrder(layers.labels, labelElements, scene.edgeOrder, id, label);
    }
  }

  function repaintHull(id) {
    const hull = scene.hulls.get(id);
    if (!hull) { dropElement(hullElements, id); dropElement(hullNameElements, id); return; }
    const existing = hullElements.get(id);
    const element = paintHull(hull, existing);
    if (!existing) {
      hullElements.set(id, element);
      insertInOrder(layers.hulls, hullElements, scene.hullOrder, id, element);
    }
    const existingName = hullNameElements.get(id);
    const name = paintHullName(hull, existingName);
    if (!name) {
      dropElement(hullNameElements, id);
    } else if (!existingName) {
      hullNameElements.set(id, name);
      insertInOrder(layers.hullNames, hullNameElements, scene.hullOrder, id, name);
    }
  }

  /** 只重画变了的。touched 是 syncScene / moveNodes 的返回值;onlyMoved = 人只是挪了位置,不用重建里面的字。 */
  function paintTouched(touched, onlyMoved = false) {
    for (const id of touched.removedNodes || []) dropElement(nodeElements, id);
    for (const id of touched.removedEdges || []) { dropElement(edgeElements, id); dropElement(labelElements, id); }
    for (const id of touched.hulls || []) repaintHull(id);
    for (const id of touched.edges || []) repaintEdge(id);
    for (const id of touched.nodes || []) {
      const box = scene.nodes.get(id);
      if (!box) continue;
      const existing = nodeElements.get(id);
      if (existing && onlyMoved) { placeNode(existing, box); continue; }
      const element = paintNode(box, defs, existing);
      if (!existing) {
        nodeElements.set(id, element);
        insertInOrder(layers.nodes, nodeElements, scene.nodeOrder, id, element);
      }
    }
    boundsCache = null;
  }

  // ─────────────────────────── 视图 ───────────────────────────

  let size = { width: container.clientWidth, height: container.clientHeight };
  let origin = { left: 0, top: 0 };       // svg 左上角在屏幕上的位置;按下和改尺寸时刷新,不每帧问浏览器
  let view = { k: 1, x: size.width / 2, y: size.height / 2 };
  let viewFrame = 0;
  let animation = 0;
  let userMovedView = false;              // 用户自己动过视图之后,改窗口大小不再重新取景
  let boundsCache = null;

  function refreshOrigin() {
    const rect = svg.getBoundingClientRect();
    origin = { left: rect.left, top: rect.top };
  }

  /** 所有人占多大(头像和名牌),不算分组色块。没人时返回 null。 */
  function peopleBounds() {
    if (!boundsCache) {
      let people = null;
      for (const box of scene.nodes.values()) people = unionBounds(people, nodeBoundsOf(box));
      let everything = people;
      for (const hull of scene.hulls.values()) everything = unionBounds(everything, hull.bounds);
      boundsCache = { people, everything };
    }
    return boundsCache.people;
  }

  /** 全图占多大(人,加上分组色块和组名)。没人时返回 null。 */
  function contentBounds() {
    peopleBounds();
    return boundsCache.everything;
  }

  /** 画布上没被界面挡住、能用来放图的那一块(屏幕坐标)。 */
  function usableArea() {
    const padding = paddingOf();
    return {
      left: padding.left,
      top: padding.top,
      width: Math.max(80, size.width - padding.left - padding.right),
      height: Math.max(80, size.height - padding.top - padding.bottom),
    };
  }

  function fitScaleOf(bounds, area) {
    return Math.min(area.width / Math.max(1, bounds.right - bounds.left), area.height / Math.max(1, bounds.bottom - bounds.top));
  }

  function minimumZoom() {
    const bounds = contentBounds();
    if (!bounds) return MINIMUM_ZOOM_CEILING;
    return Math.max(0.02, Math.min(MINIMUM_ZOOM_CEILING, fitScaleOf(bounds, usableArea()) * 0.8));
  }

  function clampZoom(k) {
    return Math.max(minimumZoom(), Math.min(MAXIMUM_ZOOM, k));
  }

  /** 把 bounds 的正中放到可用区域的正中,倍率 k。 */
  function centeredView(bounds, k) {
    const area = usableArea();
    return {
      k,
      x: area.left + area.width / 2 - ((bounds.left + bounds.right) / 2) * k,
      y: area.top + area.height / 2 - ((bounds.top + bounds.bottom) / 2) * k,
    };
  }

  function flushView() {
    viewFrame = 0;
    viewport.setAttribute('transform', `translate(${view.x.toFixed(2)} ${view.y.toFixed(2)}) scale(${view.k.toFixed(4)})`);
    svg.classList.toggle('rm-far', view.k < FAR_ZOOM);
    svg.classList.toggle('rm-dots', view.k < DOT_ZOOM);
    // 底纹点阵跟着视图走;缩得太小点会糊成一片灰,干脆不画。
    // 藏点阵切类(样式表里 .rm-grid-hidden 写 background-image: none),不写死行内样式:Obsidian 插件审核 no-static-styles-assignment
    const gridHidden = view.k < GRID_MINIMUM_ZOOM;
    container.classList.toggle('rm-grid-hidden', gridHidden);
    if (!gridHidden) {
      const spacing = GRID_SPACING * view.k;
      container.style.backgroundSize = `${spacing.toFixed(2)}px ${spacing.toFixed(2)}px`;
      container.style.backgroundPosition = `${(view.x % spacing).toFixed(2)}px ${(view.y % spacing).toFixed(2)}px`;
    }
    for (const listener of [...listeners.view]) listener({ ...view });
  }

  function requestView() {
    if (!viewFrame) viewFrame = requestAnimationFrame(flushView);
  }

  function cancelAnimation() {
    if (animation) cancelAnimationFrame(animation);
    animation = 0;
  }

  /** 换视图。animate = 滑过去(220 ms,任何操作都能打断;系统设了"减少动效"就直接到)。 */
  function setView(next, { animate = false } = {}) {
    cancelAnimation();
    const target = { k: clampZoom(next.k), x: next.x, y: next.y };
    if (!animate || reducedMotion.matches) {
      view = target;
      requestView();
      return;
    }
    const from = { ...view };
    const startedAt = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - startedAt) / VIEW_ANIMATION_MILLISECONDS);
      const eased = 1 - Math.pow(1 - progress, 3);
      view = {
        k: from.k + (target.k - from.k) * eased,
        x: from.x + (target.x - from.x) * eased,
        y: from.y + (target.y - from.y) * eased,
      };
      requestView();
      animation = progress < 1 ? requestAnimationFrame(step) : 0;
    };
    animation = requestAnimationFrame(step);
  }

  /** 以屏幕上的一点为中心缩放(这一点底下的东西不动)。point 是相对 svg 左上角的坐标。 */
  function zoomAround(point, nextK, optionsForView) {
    const k = clampZoom(nextK);
    const worldX = (point.x - view.x) / view.k;
    const worldY = (point.y - view.y) / view.k;
    setView({ k, x: point.x - worldX * k, y: point.y - worldY * k }, optionsForView);
  }

  function isHandheld() {
    return coarsePointer.matches || size.width < HANDHELD_WIDTH;
  }

  /** 整张图放进屏幕(不放大超过 1 倍)。Fit 按钮用。 */
  function fitView() {
    const bounds = contentBounds();
    if (!bounds) return { k: 1, x: size.width / 2, y: size.height / 2 };
    return centeredView(bounds, clampZoom(Math.min(1, fitScaleOf(bounds, usableArea()))));
  }

  /**
   * 打开一张图第一眼看到什么。
   * 整张放得下(倍率不低于"整张"那条线)就整张居中。放不下就不硬缩:老编辑器在手机上把 9 个人缩到 0.28 倍,人名只剩 3 px。
   * 这里停在"局部"那个倍率,取"一屏里人最多"的那一块,其余的靠拖和 Fit 按钮去看。
   */
  function firstGlanceView() {
    const bounds = contentBounds();
    if (!bounds) return { k: 1, x: size.width / 2, y: size.height / 2 };
    const area = usableArea();
    const handheld = isHandheld();
    const wholeFloor = handheld ? FIRST_GLANCE_WHOLE_HANDHELD : FIRST_GLANCE_WHOLE_DESKTOP;
    const fit = fitScaleOf(bounds, area);
    if (fit >= wholeFloor) return centeredView(bounds, Math.min(1, fit));
    // 只差色块的边和组名放不下:人都放得下就整张给,色块的边切掉一点不要紧,切掉一个人才要紧
    const people = peopleBounds();
    const fitPeople = fitScaleOf(people, area);
    if (fitPeople >= wholeFloor) return centeredView(people, Math.min(1, fitPeople));
    const zoom = handheld ? FIRST_GLANCE_CROP_HANDHELD : FIRST_GLANCE_CROP_DESKTOP;
    const halfWidth = area.width / zoom / 2;
    const halfHeight = area.height / zoom / 2;
    const boxes = [...scene.nodes.values()];
    // 以每个人为中心试一遍:窗口里人最多的赢;一样多,取这个人线多的;再一样,取数组靠前的(结果是确定的)
    let best = null;
    for (const candidate of boxes) {
      let count = 0;
      let crowd = null;
      for (const other of boxes) {
        if (Math.abs(other.x - candidate.x) > halfWidth || Math.abs(other.y - candidate.y) > halfHeight) continue;
        count += 1;
        crowd = unionBounds(crowd, nodeBoundsOf(other));
      }
      const degree = scene.incident.get(candidate.id)?.size || 0;
      if (!best || count > best.count || (count === best.count && degree > best.degree)) best = { count, degree, crowd };
    }
    return centeredView(best.crowd, zoom);
  }

  function showFirstGlance() {
    userMovedView = false;
    setView(firstGlanceView());
  }

  // ─────────────────────────── 手指、鼠标、滚轮 ───────────────────────────
  // 一根手指(或鼠标左键)在空白处拖 = 平移;两根手指 = 捏合缩放,同时跟着两指的中点平移;滚轮 = 缩放。
  // 按下时先问 options.onPress 要不要接管这根手指(M1 的拖人、按住连线走这里),不接管才平移。

  const pointers = new Map();             // pointerId → { x, y }(相对 svg 左上角)
  let gesture = null;

  function localPoint(event) {
    return { x: event.clientX - origin.left, y: event.clientY - origin.top };
  }

  function worldOf(point) {
    return { x: (point.x - view.x) / view.k, y: (point.y - view.y) / view.k };
  }

  function startPan(pointerId) {
    const point = pointers.get(pointerId);
    gesture = { type: 'pan', pointerId, startX: point.x, startY: point.y, viewX: view.x, viewY: view.y };
    svg.classList.add('rm-panning');
  }

  function startPinch() {
    const [first, second] = [...pointers.values()];
    const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    gesture = {
      type: 'pinch',
      startDistance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
      startK: view.k,
      anchor: worldOf(middle),            // 两指中点底下的那一点,捏的过程中一直跟着中点走
    };
    svg.classList.remove('rm-panning');
  }

  function onPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0 && event.button !== 1) return;
    if (pointers.size >= 2) return;       // 第三根手指不管
    cancelAnimation();
    refreshOrigin();
    try { svg.setPointerCapture(event.pointerId); } catch (error) { /* 手指已经抬起来了,不要紧 */ }
    // 焦点在按下的那一刻就给画布(键盘快捷键跟着走),不等浏览器的 mousedown:见下面 mousedown 那一行
    if (document.activeElement !== svg) svg.focus({ preventScroll: true });
    const point = localPoint(event);
    pointers.set(event.pointerId, point);
    if (pointers.size === 2) {
      // 第二根手指落下:手上的动作(拖人、按住连线)作废,改成捏合
      const interrupted = gesture && gesture.type === 'custom' ? gesture.handler : null;
      startPinch();
      if (interrupted && interrupted.cancel) interrupted.cancel();
      return;
    }
    const handler = options.onPress ? options.onPress({ event, point, world: worldOf(point) }) : null;
    if (!handler) { startPan(event.pointerId); return; }
    gesture = { type: 'custom', pointerId: event.pointerId, handler, startX: point.x, startY: point.y, viewX: view.x, viewY: view.y };
    if (handler.pans) svg.classList.add('rm-panning');
  }

  function onPointerMove(event) {
    if (!pointers.has(event.pointerId)) return;
    const point = localPoint(event);
    pointers.set(event.pointerId, point);
    if (!gesture) return;
    if (gesture.type === 'custom') {
      if (gesture.pointerId !== event.pointerId) return;
      if (gesture.handler.pans) {
        const next = { k: view.k, x: gesture.viewX + point.x - gesture.startX, y: gesture.viewY + point.y - gesture.startY };
        if (next.x !== view.x || next.y !== view.y) {
          userMovedView = true;
          view = next;
          requestView();
        }
      }
      if (gesture.handler.move) gesture.handler.move({ event, point, world: worldOf(point) });
      return;
    }
    userMovedView = true;
    if (gesture.type === 'pan') {
      if (gesture.pointerId !== event.pointerId) return;
      view = { k: view.k, x: gesture.viewX + point.x - gesture.startX, y: gesture.viewY + point.y - gesture.startY };
      requestView();
      return;
    }
    if (pointers.size < 2) return;
    const [first, second] = [...pointers.values()];
    const k = clampZoom(gesture.startK * (Math.hypot(second.x - first.x, second.y - first.y) / gesture.startDistance));
    const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    view = { k, x: middle.x - gesture.anchor.x * k, y: middle.y - gesture.anchor.y * k };
    requestView();
  }

  function onPointerEnd(event) {
    if (!pointers.has(event.pointerId)) return;
    const point = localPoint(event);
    pointers.delete(event.pointerId);
    try { svg.releasePointerCapture(event.pointerId); } catch (error) { /* 已经放掉了 */ }
    if (gesture && gesture.type === 'custom') {
      if (gesture.pointerId === event.pointerId) {
        const { handler } = gesture;
        gesture = null;
        svg.classList.remove('rm-panning');
        if (event.type === 'pointercancel') { if (handler.cancel) handler.cancel(); }
        else if (handler.up) handler.up({ event, point, world: worldOf(point) });
      }
      return;
    }
    svg.classList.remove('rm-panning');
    // 捏合时抬起一根手指:剩下那根接着平移,画面不跳
    if (pointers.size === 1) startPan([...pointers.keys()][0]);
    else gesture = null;
  }

  function onWheel(event) {
    event.preventDefault();               // 不让页面滚动,也不让 ctrl + 滚轮缩放整个网页
    userMovedView = true;
    // 步子和 d3-zoom 的缺省一样(老编辑器的手感):一格约 1.07 倍;触控板捏合(ctrlKey)灵敏十倍
    const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode ? 1 : 0.002;
    const factor = Math.pow(2, -event.deltaY * unit * (event.ctrlKey ? 10 : 1));
    zoomAround(localPoint(event), view.k * factor);
  }

  // Safari 桌面版的触控板捏合(非标准事件)。手机上两指捏合时这组事件也会来,那时已经由上面的 pointer 事件在管,这里不重复处理
  let gestureStartZoom = 1;
  function onGestureStart(event) {
    if (pointers.size) return;
    event.preventDefault();
    gestureStartZoom = view.k;
  }
  function onGestureChange(event) {
    if (pointers.size) return;
    event.preventDefault();
    userMovedView = true;
    zoomAround(localPoint(event), gestureStartZoom * event.scale);
  }

  svg.addEventListener('pointerdown', onPointerDown);
  svg.addEventListener('pointermove', onPointerMove);
  svg.addEventListener('pointerup', onPointerEnd);
  svg.addEventListener('pointercancel', onPointerEnd);
  svg.addEventListener('wheel', onWheel, { passive: false });
  svg.addEventListener('gesturestart', onGestureStart);
  svg.addEventListener('gesturechange', onGestureChange);
  svg.addEventListener('contextmenu', event => event.preventDefault());   // 安卓上长按会弹菜单,长按留给"拿起来连线"
  // 手指抬起之后浏览器还会补发一组鼠标事件(mousedown、mouseup、click),mousedown 的缺省动作是把焦点挪到画布。
  // 按住空白松手时小卡已经开了、输入框已经拿到焦点,这一下会把焦点抢回来,键盘就不弹了
  //(2026-11-28 Chromium 手机档实测:pointerup 后 17 ms 来 mousedown,输入框失焦)。
  // 所以焦点在 pointerdown 里自己给,这里把缺省动作拦掉(顺带不会拖选页面上的字)。
  //   https://w3c.github.io/pointerevents/#compatibility-mapping-with-mouse-events
  svg.addEventListener('mousedown', event => event.preventDefault());

  // ─────────────────────────── 跟着 store 和窗口变 ───────────────────────────

  // 画布看不见的时候(在别的页上、只看名单)不往 DOM 上画,只记一笔,回来时整份补画一次(pausePainting / resumePainting)。
  // scene 照样每一步都跟着算:别的页上的脸、导出预览、搜索都在用它。
  // 2026-11-30 量(542 人考卷,在设置页拖大小滑杆):一格 24 毫秒里 19 毫秒花在重画这张看不见的图上。
  let paintingPaused = false;
  let paintOwed = false;

  const unsubscribe = store.on('change', ({ chart, delta, source }) => {
    const touched = syncScene(scene, chart, delta);
    if (paintingPaused) paintOwed = true;
    else if (touched.all) paintAll(); else paintTouched(touched);
    boundsCache = null;
    if (source === 'load') showFirstGlance();
  });

  const resizeObserver = new ResizeObserver(() => {
    const next = { width: container.clientWidth, height: container.clientHeight };
    // 画布被收起来了(只看名单):什么都不动,等它回来。照 0 × 0 重新取景的话,回来时图就不在原地了
    if (!next.width || !next.height) return;
    if (next.width === size.width && next.height === size.height) return;
    const previous = size;
    size = next;
    refreshOrigin();
    if (!userMovedView) { setView(firstGlanceView()); return; }
    // 用户动过视图:保持屏幕正中那一点不动
    view = { k: view.k, x: view.x + (next.width - previous.width) / 2, y: view.y + (next.height - previous.height) / 2 };
    requestView();
  });
  resizeObserver.observe(container);

  paintAll();
  refreshOrigin();
  view = firstGlanceView();
  flushView();

  return {
    element: svg,
    overlay: layers.overlay,
    get scene() { return scene; },
    get view() { return { ...view }; },
    get size() { return { ...size }; },

    on(type, listener) {
      listeners[type].add(listener);
      return () => listeners[type].delete(listener);
    },

    setView,
    zoomBy(factor) {
      userMovedView = true;
      zoomAround({ x: size.width / 2, y: size.height / 2 }, view.k * factor, { animate: true });
    },
    zoomIn() { this.zoomBy(BUTTON_ZOOM_STEP); },
    zoomOut() { this.zoomBy(1 / BUTTON_ZOOM_STEP); },
    fit() {
      userMovedView = true;
      setView(fitView(), { animate: true });
    },
    showFirstGlance,
    /** 四周留的地方变了(图例开了、关了):用户没动过视图就重新取景;动过就不碰,图留在他摆的地方。 */
    paddingChanged() {
      if (!userMovedView && size.width && size.height) setView(firstGlanceView(), { animate: true });
    },

    /** 屏幕上的一点(clientX / clientY)→ 画布坐标 */
    worldFromClient(clientX, clientY) {
      refreshOrigin();
      return worldOf({ x: clientX - origin.left, y: clientY - origin.top });
    },
    /** 画布坐标 → 屏幕上的一点 */
    clientFromWorld(x, y) {
      refreshOrigin();
      return { x: x * view.k + view.x + origin.left, y: y * view.k + view.y + origin.top };
    },
    /**
     * 屏幕上这一点底下是谁。slack 是屏幕像素(手指比鼠标粗),换算成画布坐标再比;
     * 给一个数,或者 { node, line, label } 分开给。
     */
    hitAtClient(clientX, clientY, slack = 0) {
      const world = this.worldFromClient(clientX, clientY);
      return this.hitAtWorld(world, slack);
    },
    hitAtWorld(world, slack = 0) {
      const parts = typeof slack === 'number' ? { node: slack, line: slack, label: Math.min(slack, 4) } : slack;
      return hitTest(scene, world.x, world.y, {
        node: (parts.node || 0) / view.k,
        line: (parts.line || 0) / view.k,
        // 远景时关系名不画(.rm-far),它的框也就不该点得中
        label: view.k < FAR_ZOOM ? null : (parts.label || 0) / view.k,
      });
    },

    /** 画布上没被界面挡住、能用来放图的那一块(相对画布左上角的屏幕坐标)。 */
    usableArea,
    /** 屏幕上的一块(相对画布左上角;缺省是能放图的那一块)现在对着画布上的哪一块。 */
    worldRectOf(area = usableArea()) {
      return {
        left: (area.left - view.x) / view.k, top: (area.top - view.y) / view.k,
        right: (area.left + area.width - view.x) / view.k, bottom: (area.top + area.height - view.y) / view.k,
      };
    },
    /**
     * 让画布上的一块(bounds,画布坐标)落进屏幕上的一块(area,相对画布左上角;缺省是能放图的那一块)。
     * 已经在里面就什么都不做;否则先平移,平移放不下才缩小(从不放大)。返回视图动了没有。
     * 起名小卡要让开两个人、新加的一批人要全在屏内,都走这里。
     */
    reveal(bounds, { area = usableArea(), animate = true } = {}) {
      const width = Math.max(1, bounds.right - bounds.left);
      const height = Math.max(1, bounds.bottom - bounds.top);
      const k = Math.min(view.k, clampZoom(Math.min(area.width / width, area.height / height)));
      // 缩的时候以这一块的正中为中心,再挪最少的距离让它整个进去
      const centerX = (bounds.left + bounds.right) / 2;
      const centerY = (bounds.top + bounds.bottom) / 2;
      let x = k === view.k ? view.x : centerX * view.k + view.x - centerX * k;
      let y = k === view.k ? view.y : centerY * view.k + view.y - centerY * k;
      const left = bounds.left * k + x;
      const right = bounds.right * k + x;
      const top = bounds.top * k + y;
      const bottom = bounds.bottom * k + y;
      if (left < area.left) x += area.left - left;
      else if (right > area.left + area.width) x -= right - (area.left + area.width);
      if (top < area.top) y += area.top - top;
      else if (bottom > area.top + area.height) y -= bottom - (area.top + area.height);
      if (Math.abs(k - view.k) < 1e-6 && Math.abs(x - view.x) < 0.5 && Math.abs(y - view.y) < 0.5) return false;
      userMovedView = true;
      setView({ k, x, y }, { animate });
      return true;
    },

    /**
     * 把画布上的一块(bounds,画布坐标)摆到能放图的那一块的正中:人物页的"在图上找到他"、图上的搜索用。
     * 倍率尽量不动;缩得太远看不清字(低于 readable)时拉到 zoomTo;这一块在这个倍率下放不下就缩到放得下。
     */
    centerOn(bounds, { readable = 0.6, zoomTo = 1, animate = false } = {}) {
      const wanted = view.k < readable ? zoomTo : view.k;
      const k = clampZoom(Math.min(wanted, fitScaleOf(bounds, usableArea())));
      userMovedView = true;
      setView(centeredView(bounds, k), { animate });
    },

    /** 拖动途中:只挪位置,不经过 store。只重写跟着动的那几个元素。 */
    moveNodes(moves) {
      paintTouched(moveNodes(scene, moves), true);
    },
    /** 放下之后:被压住的别人的关系名重新找位置。 */
    settleNodes(nodeIds) {
      paintTouched({ edges: relabelUnder(scene, nodeIds) });
    },
    /** 画法之外的东西变了(缺省头像画风加载完了):整份重算重画。 */
    refresh() {
      scene = createScene(store.chart, measure);
      boundsCache = null;
      if (paintingPaused) paintOwed = true; else paintAll();
    },
    /** 画布看不见了(换到别的页、只看名单):图照样跟着算,先不画。 */
    pausePainting() { paintingPaused = true; },
    /**
     * 画布又看得见了:藏着那会儿欠的画一次补上。返回是不是真的重画了:
     * 重画过的话元素都是新的,挂在元素上的东西(选中圈、指着的人亮着的线、名单里挂着等确认的那几样)调用方要各自重挂。
     */
    resumePainting() {
      paintingPaused = false;
      if (!paintOwed) return false;
      paintOwed = false;
      paintAll();
      return true;
    },
    /** 拖动时把这个人画到最上面(看得见自己在拖谁);放下后调 restoreNodeOrder 回到原来那一层,和存盘、导出的先后一致。 */
    raiseNode(id) {
      const element = nodeElements.get(id);
      if (element) layers.nodes.appendChild(element);
    },
    restoreNodeOrder(id) {
      const element = nodeElements.get(id);
      if (element) insertInOrder(layers.nodes, nodeElements, scene.nodeOrder, id, element);
    },
    elementOfNode(id) { return nodeElements.get(id) || null; },
    elementOfEdge(id) { return edgeElements.get(id) || null; },
    elementOfLabel(id) { return labelElements.get(id) || null; },
    /** 分组色块和组名(id 是分组的 id;组里没人的分组不画,返回 null)。 */
    elementOfHull(id) { return hullElements.get(id) || null; },
    elementOfHullName(id) { return hullNameElements.get(id) || null; },

    destroy() {
      unsubscribe();
      resizeObserver.disconnect();
      cancelAnimation();
      if (viewFrame) cancelAnimationFrame(viewFrame);
      svg.remove();
    },
  };
}
