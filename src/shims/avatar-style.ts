/**
 * avatar-style.js 的垫片(写成 .ts 好让 eslint 的类型检查也管到它):构建时顶替 relationmap 仓库的 public/edit/js/avatar-style.js(见 esbuild.config.mjs)。
 *
 * 原文件按需从 cdn.jsdelivr.net 现拉 DiceBear 画风库(动态 import 远程地址)。
 * 插件里不许有远程代码(Developer policies:"Install or update themselves or their dependencies"),
 * 所以这里只保留"首字母"一种画风:有自己的图就用图,没有就返回 null,让 scene.js 画首字母。
 * 导出的名字和原文件一一对应,画布模块那边不用改。
 */

export const DEFAULT_AVATAR_STYLE = 'initials';
export const AVATAR_STYLES = [{ key: 'initials', label: 'Initials' }];

export function getAvatarStyle(): string {
  return DEFAULT_AVATAR_STYLE;
}

export function preloadAvatarStyle(): Promise<boolean> {
  return Promise.resolve(false);
}

export function setAvatarStyle(): Promise<string> {
  return Promise.resolve(DEFAULT_AVATAR_STYLE);
}

export function generatedAvatar(): null {
  return null;
}

export function resolveNodeAvatar(node: { avatar?: string | null }): string | null {
  return node.avatar || null;
}
