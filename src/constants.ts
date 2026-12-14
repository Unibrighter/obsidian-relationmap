/**
 * constants.ts — 名字、id、网址集中在这里
 *
 * 改名字或 id:改这里一处,再改 manifest.json 的 id / name。
 * id 一旦上架不能再改(改了下载数清零、所有人要重装,官方 FAQ:https://docs.obsidian.md/community-directory/faq)。
 */

/** 和 manifest.json 的 id 相同。代码块的语言名也用它:```relationmap */
export const PLUGIN_ID = 'relationmap';
export const PLUGIN_NAME = 'RelationMap';
export const CODE_BLOCK_LANGUAGE = PLUGIN_ID;

/**
 * "在 relationmap.io 打开"落到哪个编辑器。
 * 2026-12-07 只有老编辑器 /edit/ 认 #data= 链接(public/edit/js/external-open.js)。
 * 2026-12-11 起网站 /edit/ 就是新编辑器(老的挪去 /edit-legacy/),新编辑器也认 #data=,这里不用改。
 * 12-13 量过:示例库 Pride and Prejudice 照插件的做法生成链接,在网站线上同一份代码(c917e7b)的新编辑器里打开,
 * Chromium 电脑、WebKit 手机都是 13 人、21 条线、3 个分组、3 张头像、标题全到;meta.generator 不在编辑器的内存里,
 * 存盘、导出时原样写回(chart-schema.js 文件头第 2 条:不认识的键原样带着)。
 */
export const WEB_EDITOR_URL = 'https://relationmap.io/edit/';

/** 出站链接参数。utm_content 填插件版本号,运行时取 manifest.version。 */
export const UTM_SOURCE = 'obsidian-plugin';
export const UTM_MEDIUM = 'plugin';
export const UTM_CAMPAIGN_OPEN_IN_WEB = 'open-in-web';

/** 编辑器解压后最多收 1 MB(external-open.js 的 MAXIMUM_CHART_BYTES)。本地头像超过这个预算就不带。 */
export const WEB_LINK_AVATAR_BUDGET_BYTES = 700 * 1024;
export const WEB_LINK_MAXIMUM_BYTES = 1024 * 1024;

/** 拖完停手这么久才写回代码块 */
export const WRITE_BACK_DELAY_MILLISECONDS = 1500;
