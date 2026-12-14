/**
 * utils.js — Shared utility functions
 *
 * Centralizes HTML/attribute escaping used across all modules.
 * Replaces 10+ duplicate escape functions that were scattered
 * across config.js, main.js, sidebar.js, popover.js, modal.js,
 * graph.js, and avatar-search.js.
 */

// String(text ?? ''):外来 JSON 里 id、半径可能是数字(0 也算),原来的 (text || '') 遇到数字会抛错、遇到 0 变成空串
export function escHTML(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escAttr(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * 进 style 属性的颜色只放行颜色写法:#hex、颜色名、rgb()/hsl()/oklch() 这类函数(括号里不许再有引号、分号、括号)。
 * 别的(带引号、分号的字符串)一律换成空串:style 里写 "background:;" 等于没写,和以前遇到无效颜色的显示一样。
 * escAttr 只防得住跳出属性,防不住在 style 里接着写别的声明,所以颜色单独过这一道。
 * 进 SVG 的 fill/stroke 也要过:Chromium 139 遇到 url(外站) 会真去请求(2026-11-15 实测),WebKit 不会。
 * 服务端 src/lib/safe-color.ts、public/view/viewer-lite.js 各有一份同样的规则,改一处同步另外两处。
 * 线上 2026-11-15 全量核对:节点、边、分组、标签、关键词规则的颜色,非空值全是 #RRGGBB。
 */
const SAFE_COLOR_PATTERN = /^(#[0-9a-f]{3,8}|[a-z]+|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([0-9a-z%.,\s/+-]*\))$/i;

export function safeColor(value) {
  const color = String(value ?? '').trim();
  return SAFE_COLOR_PATTERN.test(color) ? color : '';
}
