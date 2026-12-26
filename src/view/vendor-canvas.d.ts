/**
 * vendor-canvas.d.ts — 告诉 tsc:vendor/relationmap/ 那几个纯 JS 模块里有哪些导出。签名在 canvas-module.ts 里写,只写那一处
 *
 * tsconfig.json 的 allowJs 关着(0.1.1 起):拷进来的 JS 没写类型,源码拉进类型检查只会得到一片 any。
 * 社区目录的扫描器给最新提交的插件多开五条 no-unsafe-* 规则,0.1.0 因此报了 3,030 条,全在 vendor/。
 * 关掉以后 vendor/ 照样被扫,只是不带类型信息:
 *   https://github.com/obsidianmd/eslint-plugin/blob/master/docs/configuration.md#community-plugin-scanner-configuration
 *
 * 导出名写错或 vendor 里没了,tsc 不报,esbuild 打包会停(No matching export)。
 */
declare module '*/vendor/relationmap/edit-next/js/canvas-view.js' { export const mountCanvas: CallableFunction; }
declare module '*/vendor/relationmap/edit-next/js/store.js' { export const createStore: CallableFunction; }
declare module '*/vendor/relationmap/edit-next/js/chart-schema.js' { export const readChart: CallableFunction, writeChart: CallableFunction; }
declare module '*/vendor/relationmap/edit-next/js/layout.js' { export const arrangeUnplaced: CallableFunction; }
declare module '*/vendor/relationmap/edit-next/js/scene.js' { export const measureNodes: CallableFunction, measureLabels: CallableFunction; }
declare module '*/vendor/relationmap/edit-next/js/measure.js' { export const createMeasure: CallableFunction; }
declare module '*/vendor/relationmap/edit-next/js/actions.js' { export const moveNodes: CallableFunction; }
declare module '*/vendor/relationmap/edit-next/js/placing.js' { export const settleDrop: CallableFunction, standingClashes: CallableFunction; }
