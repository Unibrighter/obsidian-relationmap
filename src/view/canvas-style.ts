/**
 * canvas-style.ts — 画布那一块的样式,装在 shadow root 里
 *
 * 为什么画布要放进 shadow root:画布模块给头像裁圆用的 clipPath 的 id 是固定的(paint.js 的 clipIdFor:rm-clip-27),
 * 引用写成 url(#rm-clip-27),按整个文档找第一个同名 id。Obsidian 的一篇笔记在阅读视图里时,
 * 藏着的实时预览编辑器里也会渲染一份同样的块(2026-12-07 在 Obsidian 1.15.1 实测:一个块两份实例,一份 display: none),
 * 文档里第一个 rm-clip-27 落在看不见的那一份里,看得见的头像就不裁圆了(截图里是方的)。
 * 一篇笔记里放两张图也会撞。shadow root 里 id 只在自己里面找,互不相干;画布模块一个字不用改。
 *
 * 外面 styles.css 的规则进不了 shadow root,所以画布的样式写在这里。颜色仍然全走 Obsidian 的 CSS 变量
 * (CSS 变量会穿过 shadow 边界继承进来),主题和 CSS 片段改变量照样生效。
 * 暗色主题由宿主元素上的 is-dark 类切换(:host-context 在 Safari 里不支持,iOS 上用不了)。
 *
 * 头像裁圆用 CSS 的 circle(50%),不靠画布模块写在头像上的 clip-path="url(#rm-clip-27)"(作者样式盖过 SVG 的表现属性)。
 * 2026-12-14 在 Obsidian 1.15.1 实测:shadow root 里的这个引用时灵时不灵,同一会话里再画一张图(重开笔记、另一篇笔记),
 * 4 次里 3 次头像不裁、显示成方的,一直到这个元素被挪动或属性重设才变圆;换成 circle(50%) 以后各条路上都是圆的。
 * 插件画的都是圆头像:画布模块只在 settings.nodeShape 为 'square' 时画方头像,插件从库里读出来的图没有这一项。
 *
 * rm-grid-hidden:缩得太远时画布模块给容器加这个类,不画点阵(vendor 补丁,见 scripts/sync-canvas.mjs 的 PATCHES)。
 * 说明都写在这里,不写进下面的样式字符串:字符串原样打进 main.js。
 */
export const CANVAS_STYLE = `
:host { display: block; }
.relationmap-surface {
	position: absolute;
	inset: 0;
	background-image: radial-gradient(circle at 1px 1px, var(--background-modifier-border) 1px, transparent 1.4px);
	touch-action: none;
}
.relationmap-surface.rm-grid-hidden { background-image: none; }
.rm-canvas { display: block; cursor: grab; outline: none; }
.rm-canvas.rm-panning { cursor: grabbing; }
.rm-canvas .rm-viewport { pointer-events: none; }
.rm-canvas.rm-far .rm-label,
.rm-canvas.rm-far .rm-subtitle,
.rm-canvas.rm-far .rm-tag { display: none; }
.rm-canvas.rm-dots .rm-plate,
.rm-canvas.rm-dots .rm-name,
.rm-canvas.rm-dots .rm-hull-name { display: none; }
.rm-canvas.rm-dots .rm-node-avatar { display: none; }
.rm-canvas.rm-dots .rm-node-veil { display: inline; fill: currentColor; }
.rm-canvas .rm-chart .rm-plate,
.rm-canvas .rm-node-backing,
.rm-canvas .rm-node-veil { fill: var(--background-primary); }
.rm-canvas .rm-name { fill: var(--text-normal); }
.rm-canvas .rm-subtitle { fill: var(--text-muted); }
.rm-canvas .rm-label,
.rm-canvas .rm-hull-name { stroke: var(--background-primary); }
.rm-canvas .rm-plate { fill: var(--background-primary); }
.rm-canvas .rm-node-avatar { clip-path: circle(50%); }
:host(.is-dark) .rm-canvas .rm-label { fill: var(--text-normal); }
:host(.is-dark) .rm-canvas .rm-hull-name { fill: var(--text-muted); }
`;
