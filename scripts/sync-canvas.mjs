#!/usr/bin/env node
/**
 * sync-canvas.mjs — 把 relationmap.io 新编辑器的画布模块拷进 vendor/relationmap/
 *
 * 规矩:
 *   - 只从 relationmap 仓库的 origin/main(或 --commit 指定的提交)拷(git show,不动那边的工作区),记下来源 commit。
 *   - vendor/ 里的文件不许手改。要改就在插件侧包一层,或在 esbuild.config.mjs 里用别名换掉整个文件。
 *   - 挡 Obsidian 审核、非改不可的几处,和公开前要从注释里删掉的线上用量数字,写成下面的 PATCHES:
 *     每次拷完自动打上,SOURCE.json 的 patches 逐条记下改了什么。
 *     原文对不上(网站改过那一段)就报错停下,重写这条补丁;网站已经照样改了就提示删掉这条补丁。
 *     网站那边照着改了以后,补丁自然就空了,vendor 又和网站一模一样。
 *   - `node scripts/sync-canvas.mjs --check` 逐个比 SOURCE.json 里记的 sha256(打过补丁之后的),对不上就报错(构建前跑)。
 *   - 被垫片替换的文件(REPLACED_BY_SHIM)不拷进来:avatar-style.js 里有从 jsdelivr 现拉 DiceBear 的
 *     import('https://…'),插件里不许有远程代码(Developer policies:"Install or update themselves or their dependencies")。
 *
 * 用法(网站仓库的位置从环境变量给,不写死本机路径):
 *   RELATIONMAP_REPOSITORY=<网站仓库目录> node scripts/sync-canvas.mjs                 拷 origin/main
 *   RELATIONMAP_REPOSITORY=<网站仓库目录> node scripts/sync-canvas.mjs --fetch         先 git fetch origin main 再拷
 *   RELATIONMAP_REPOSITORY=<网站仓库目录> node scripts/sync-canvas.mjs --commit <sha>  拷指定的提交(重打补丁、退回某一版)
 *   node scripts/sync-canvas.mjs --check                                                只校验,不拷,用不着网站仓库
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendorRoot = path.join(pluginRoot, 'vendor', 'relationmap');
const sourceRecordPath = path.join(vendorRoot, 'SOURCE.json');
const publicPrefix = 'mvp3-integration/web/public/';

// 插件直接 import 的入口;其余文件按 import 关系自动带进来
const ENTRY_MODULES = [
  'edit-next/js/canvas-view.js',
  'edit-next/js/scene.js',
  'edit-next/js/layout.js',
  'edit-next/js/chart-schema.js',
  'edit-next/js/store.js',
  'edit-next/js/actions.js',
  'edit-next/js/placing.js',
  'edit-next/js/measure.js',
  'edit/js/config.js',
  'edit/js/utils.js',
];
// 这些文件不拷,构建时由 src/shims/ 里的同名垫片顶替(见 esbuild.config.mjs)
const REPLACED_BY_SHIM = ['edit/js/avatar-style.js'];

/**
 * 拷完要打的补丁。find 是字符串或正则,在原文里必须正好命中一次。reason 写进 SOURCE.json(公开仓库里给人看,用英文)。
 * 头两条是 eslint-plugin-obsidianmd 0.6.0(社区目录自动审核用的规则)报的,2026-12-14 加:
 *   1. canvas-view.js 藏点阵写了行内 background-image: none:no-static-styles-assignment,新提交的插件按 error 算,挡审核。
 *      改成和上面两行 rm-far / rm-dots 一样切类,样式表里加 .rm-grid-hidden(插件在 src/view/canvas-style.ts)。
 *   2. utils.js 颜色正则里多余的 \/:no-useless-escape,审核按 warning 算,不挡,顺手改掉。匹配结果不变。
 * 其余几条只改注释(2026-12-14 加):网站注释里记着线上用量数字,插件仓库是公开的,数字和带数字的半句删掉,别的照留。
 *   这几条的 find 用正则、数字的位置写 [\d,]+:写成字符串的话,数字又原样记进本文件和 SOURCE.json。
 *   也因为这个,SOURCE.json 不记补丁前原文件的 sha256:原文件和公开的 vendor 只差这几个数字,拿哈希一个个试就试得出来。
 *   要核对原文,拿 SOURCE.json 的 commit 去网站仓库 git show。
 */
const COMMENT_ONLY_REASON = 'Comment wording only: internal figures removed. The code is unchanged.';
const PATCHES = [
  {
    file: 'edit-next/js/canvas-view.js',
    reason: 'Obsidian review rule obsidianmd/no-static-styles-assignment (an error for new submissions): hide the dot grid by toggling the rm-grid-hidden class, like rm-far and rm-dots above, instead of a fixed inline background-image. The stylesheet hides the grid for that class (plugin: src/view/canvas-style.ts).',
    find: [
      '    // 底纹点阵跟着视图走;缩得太小点会糊成一片灰,干脆不画',
      '    if (view.k < GRID_MINIMUM_ZOOM) {',
      "      container.style.backgroundImage = 'none';",
      '    } else {',
      '      const spacing = GRID_SPACING * view.k;',
      "      container.style.backgroundImage = '';",
      '      container.style.backgroundSize = `${spacing.toFixed(2)}px ${spacing.toFixed(2)}px`;',
    ].join('\n'),
    replace: [
      '    // 底纹点阵跟着视图走;缩得太小点会糊成一片灰,干脆不画。',
      '    // 藏点阵切类(样式表里 .rm-grid-hidden 写 background-image: none),不写死行内样式:Obsidian 插件审核 no-static-styles-assignment',
      '    const gridHidden = view.k < GRID_MINIMUM_ZOOM;',
      "    container.classList.toggle('rm-grid-hidden', gridHidden);",
      '    if (!gridHidden) {',
      '      const spacing = GRID_SPACING * view.k;',
      '      container.style.backgroundSize = `${spacing.toFixed(2)}px ${spacing.toFixed(2)}px`;',
    ].join('\n'),
  },
  {
    file: 'edit/js/utils.js',
    reason: 'ESLint no-useless-escape: "/" needs no escape inside a character class. The pattern matches exactly the same strings.',
    find: String.raw`\([0-9a-z%.,\s\/+-]*\)`,
    replace: String.raw`\([0-9a-z%.,\s/+-]*\)`,
  },
  {
    file: 'edit-next/js/actions.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* 新建的人、线长什么样,照线上真图\(2026-11-28 数过 [\d,]+ 张、[\d,]+ 个人\):$/m,
    replace: ' * 新建的人、线长什么样,照线上真图(2026-11-28 数过):',
  },
  {
    file: 'edit-next/js/actions.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* 线上 [\d,]+ 条规则的关键词全是这个写法\(2026-11-30 扫 [\d,]+ 张图\)。$/m,
    replace: ' * 线上规则的关键词全是这个写法(2026-11-30 扫过)。',
  },
  {
    file: 'edit-next/js/chart-schema.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* 2026-11-28 量过线上 [\d,]+ 张图\(只看键名和类型\):$/m,
    replace: ' * 2026-11-28 量过线上的图(只看键名和类型):',
  },
  {
    file: 'edit-next/js/chart-schema.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* {3}- [\d,]+ 个人名首尾带空格、[\d,]+ 条关系名超过 40 字符:读写都不许修剪。$/m,
    replace: ' *   - 有人名首尾带空格、有关系名超过 40 字符:读写都不许修剪。',
  },
  {
    file: 'edit-next/js/chart-schema.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* {3}- [\d,]+ 个人没有坐标\([\d,]+ 张图,都是模板形状\);24 个内置模板全部没有坐标。$/m,
    replace: ' *   - 有人没有坐标(都是模板形状);24 个内置模板全部没有坐标。',
  },
  {
    file: 'edit-next/js/chart-schema.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* {3}- 约[^条]+条线没有 bidirectional \/ color 这两个键;分组和标签上有编辑器不认识的 icon 键。$/m,
    replace: ' *   - 有的线没有 bidirectional / color 这两个键;分组和标签上有编辑器不认识的 icon 键。',
  },
  {
    file: 'edit-next/js/placing.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* 2026-11-28 数过线上 [\d,]+ 张图:头像相距不到 14 px 的人,[\d,]+ 张图里有\(占 [\d.]+%\)。$/m,
    replace: ' * 2026-11-28 数过线上的图:头像相距不到 14 px 的人,不少图里有。',
  },
  {
    file: 'edit-next/js/geometry.js',
    reason: COMMENT_ONLY_REASON,
    find: /^\/\/ \(2026-11-30 拿 24 个模板 \+ [\d,]+ 张真图在改前改后各算一遍 scene、命中、落点,摘要相同\)。$/m,
    replace: '// (2026-11-30 拿 24 个模板 + 真图在改前改后各算一遍 scene、命中、落点,摘要相同)。',
  },
  {
    file: 'edit-next/js/geometry.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* \(2026-11-28 在 [\d,]+ 张真图上量到 [\d,]+ 条\)。$/m,
    replace: ' * (2026-11-28 在真图上量到过)。',
  },
  {
    file: 'edit/js/config.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ {2}\/\/ 线上 [\d,]+ 张图 \/ [\d,]+ 人受影响,全是用户亲手给这个 label 定过、却一直没显示出来的色。$/m,
    replace: '  // 线上受影响的,全是用户亲手给这个 label 定过、却一直没显示出来的色。',
  },
  {
    file: 'edit/js/utils.js',
    reason: COMMENT_ONLY_REASON,
    find: /^ \* 线上 2026-11-15 全量核对:节点、边、分组、标签、关键词规则的颜色共 [\d,]+ 个非空值,全是 #RRGGBB。$/m,
    replace: ' * 线上 2026-11-15 全量核对:节点、边、分组、标签、关键词规则的颜色,非空值全是 #RRGGBB。',
  },
];

const sha256 = text => createHash('sha256').update(text).digest('hex');

/** find 记进 SOURCE.json 的样子:正则记成 /…/flags,字符串原样 */
const describeFind = find => (find instanceof RegExp ? String(find) : find);

/** find 在 source 里命中几次(正则按全局数) */
function countMatches(source, find) {
  if (!(find instanceof RegExp)) return source.split(find).length - 1;
  const everywhere = new RegExp(find.source, find.flags.includes('g') ? find.flags : `${find.flags}g`);
  return [...source.matchAll(everywhere)].length;
}

function check() {
  const record = JSON.parse(fs.readFileSync(sourceRecordPath, 'utf8'));
  const problems = [];
  for (const [relativePath, expected] of Object.entries(record.files)) {
    const filePath = path.join(vendorRoot, relativePath);
    if (!fs.existsSync(filePath)) { problems.push(`missing ${relativePath}`); continue; }
    if (sha256(fs.readFileSync(filePath)) !== expected) problems.push(`modified ${relativePath}`);
  }
  const recordedPatches = (record.patches ?? []).map(patch => `${patch.file}\u0000${patch.find}`).sort().join('\n');
  const definedPatches = PATCHES.map(patch => `${patch.file}\u0000${describeFind(patch.find)}`).sort().join('\n');
  if (recordedPatches !== definedPatches) problems.push('PATCHES in scripts/sync-canvas.mjs differ from SOURCE.json: run the sync again');
  if (problems.length) {
    console.error(`vendor/relationmap differs from ${record.commit}:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  const patched = record.patches?.length ? `, ${record.patches.length} patched` : '';
  console.log(`vendor/relationmap matches ${record.reference} ${record.commit.slice(0, 10)} (${Object.keys(record.files).length} files${patched})`);
}

function git(repository, ...args) {
  return execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function importsOf(source) {
  const found = [];
  const pattern = /(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"`]([^'"`]+)['"`]/g;
  for (const match of source.matchAll(pattern)) found.push(match[1] || match[2]);
  return found;
}

/** 打补丁。返回打完的文字和 SOURCE.json 里的记录;原文对不上就抛错 */
function applyPatches(relativePath, upstream) {
  let source = upstream;
  const applied = [];
  for (const patch of PATCHES.filter(item => item.file === relativePath)) {
    const occurrences = countMatches(source, patch.find);
    if (occurrences === 0 && source.includes(patch.replace)) {
      throw new Error(`${relativePath}: the website already has this change, delete the patch from PATCHES: ${patch.reason}`);
    }
    if (occurrences !== 1) {
      throw new Error(`${relativePath}: patch text found ${occurrences} times (need exactly 1), the website changed this part. Rewrite the patch: ${patch.reason}`);
    }
    source = source.replace(patch.find, () => patch.replace);
    applied.push({ file: relativePath, reason: patch.reason, find: describeFind(patch.find), replace: patch.replace });
  }
  return { source, applied };
}

function sync() {
  const repository = process.env.RELATIONMAP_REPOSITORY;
  if (!repository) {
    console.error('Set RELATIONMAP_REPOSITORY to the relationmap.io repository folder, for example:\n  RELATIONMAP_REPOSITORY=../relationmap.io node scripts/sync-canvas.mjs');
    process.exit(1);
  }
  const commitIndex = process.argv.indexOf('--commit');
  const reference = commitIndex > 0 ? process.argv[commitIndex + 1] : 'origin/main';
  if (!reference) { console.error('--commit needs a commit'); process.exit(1); }
  if (process.argv.includes('--fetch')) git(repository, 'fetch', 'origin', 'main');
  const commit = git(repository, 'rev-parse', `${reference}^{commit}`).trim();
  // 记成 UTC(%ct 是秒数):SOURCE.json 跟着公开仓库走,不留本机时区
  const committedAt = new Date(Number(git(repository, 'show', '-s', '--format=%ct', commit).trim()) * 1000).toISOString().replace('.000Z', 'Z');
  const files = new Map();
  const queue = [...ENTRY_MODULES];
  while (queue.length) {
    const relativePath = queue.shift();
    if (files.has(relativePath) || REPLACED_BY_SHIM.includes(relativePath)) continue;
    const source = git(repository, 'show', `${commit}:${publicPrefix}${relativePath}`);
    files.set(relativePath, source);
    for (const specifier of importsOf(source)) {
      if (!specifier.startsWith('.')) throw new Error(`${relativePath} imports ${specifier}: only relative imports can be vendored`);
      queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(relativePath), specifier)));
    }
  }
  const missingTargets = PATCHES.filter(patch => !files.has(patch.file)).map(patch => patch.file);
  if (missingTargets.length) throw new Error(`patched files are no longer vendored: ${missingTargets.join(', ')}`);
  // 补丁全部打得上再动 vendor/
  const output = [];
  const patches = [];
  for (const [relativePath, upstream] of [...files].sort(([left], [right]) => left.localeCompare(right))) {
    const { source, applied } = applyPatches(relativePath, upstream);
    output.push([relativePath, source]);
    patches.push(...applied);
  }
  fs.rmSync(vendorRoot, { recursive: true, force: true });
  const hashes = {};
  for (const [relativePath, source] of output) {
    const target = path.join(vendorRoot, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
    hashes[relativePath] = sha256(source);
  }
  const record = {
    note: 'Copied by scripts/sync-canvas.mjs, then changed only by the patches listed below (the script applies them on every sync). Do not edit these files; run the script again instead.',
    repository: 'relationmap.io (private)',
    pathInRepository: publicPrefix,
    reference,
    commit,
    committedAt,
    replacedByShim: REPLACED_BY_SHIM,
    patches,
    files: hashes,
  };
  fs.writeFileSync(sourceRecordPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`copied ${files.size} files from ${reference} ${commit.slice(0, 10)} (${committedAt}), ${patches.length} patches applied`);
}

if (process.argv.includes('--check')) check(); else sync();
