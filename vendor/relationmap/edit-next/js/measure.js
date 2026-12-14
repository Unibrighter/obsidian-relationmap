/**
 * measure.js — 量一段字画出来多宽(浏览器里用 canvas 真量,不用"字数 × 7.5"估)
 *
 * 名牌多宽、关系名占多大地方、要不要折行,都靠这个数;估错了名牌就包不住字。
 * 字体串和 paint.js 画的时候用的是同一个,量的和画的才对得上。
 * 结果按"字号 + 粗细 + 文字"缓存:同一段字拖动时每帧都要用。
 *
 * Usage:
 *   const measure = createMeasure();
 *   measure('Kai', { size: 13, weight: 600 });   // → 像素宽
 */

import { FONT_FAMILY } from './paint.js';

export function createMeasure() {
  const context = document.createElement('canvas').getContext('2d');
  const cache = new Map();
  let activeFont = '';
  return function measure(text, font) {
    const fontKey = `${font.weight} ${font.size}px`;
    const key = `${fontKey}|${text}`;
    let width = cache.get(key);
    if (width === undefined) {
      if (activeFont !== fontKey) {
        context.font = `${fontKey} ${FONT_FAMILY}`;
        activeFont = fontKey;
      }
      width = context.measureText(text).width;
      cache.set(key, width);
    }
    return width;
  };
}
