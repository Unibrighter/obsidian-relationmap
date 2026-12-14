/**
 * block-source.ts — ```relationmap 代码块里的字:读选项、读位置、把新位置写回去(纯函数)
 *
 * 块里的写法:
 *   from: "#npc"                 只圈这个标签 / 文件夹里的人;几个用逗号隔开
 *   where: type = npc            只圈这个属性等于这个值的人
 *   title: The Bennet circle     图的标题,缺省用这篇笔记的名字
 *   height: 520                  画布高度(px)
 *   layout:                      每人一行:"笔记路径去掉 .md: x y"
 *     Characters/Kai: 120 40
 *
 * 不当 YAML 解析:路径里可以有冒号、空格、引号,按"最后一个冒号后面是两个数"认。
 * 写回时只换 layout 段,其余每一行原样保留(用户自己写的注释、空行、不认识的键都不动)。
 */

export interface Position {
	x: number;
	y: number;
}

export interface BlockOptions {
	/** 文件夹或 #标签;空 = 用缺省规则圈人 */
	from: string[];
	/** where: key = value */
	where: { key: string; value: string } | null;
	title: string | null;
	height: number | null;
	layout: Map<string, Position>;
}

export const MINIMUM_HEIGHT = 240;
export const MAXIMUM_HEIGHT = 2000;
const LAYOUT_LINE_PATTERN = /^\s+(.+?):\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*$/;
const OPTION_LINE_PATTERN = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/;

function unquote(text: string): string {
	const trimmed = text.trim();
	if (trimmed.length >= 2 && (trimmed[0] === '"' || trimmed[0] === "'") && trimmed.endsWith(trimmed[0])) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

function splitList(text: string): string[] {
	return text
		.split(',')
		.map(part => unquote(part))
		.filter(part => part.length > 0);
}

/** 块里的一行属于 layout 段吗(layout: 本身,以及它下面缩进的行) */
function layoutSectionRanges(lines: string[]): { start: number; end: number } | null {
	const start = lines.findIndex(line => /^layout\s*:\s*$/.test(line));
	if (start < 0) return null;
	let end = start + 1;
	while (end < lines.length && (/^\s+\S/.test(lines[end] ?? '') || (lines[end] ?? '').trim() === '' && /^\s+\S/.test(lines[end + 1] ?? ''))) end += 1;
	return { start, end };
}

export function parseBlockSource(source: string): BlockOptions {
	const lines = source.split(/\r?\n/);
	const options: BlockOptions = { from: [], where: null, title: null, height: null, layout: new Map() };
	const layoutRange = layoutSectionRanges(lines);
	lines.forEach((line, index) => {
		if (layoutRange && index > layoutRange.start && index < layoutRange.end) {
			const match = LAYOUT_LINE_PATTERN.exec(line);
			if (match) options.layout.set(unquote(match[1] ?? ''), { x: Number(match[2]), y: Number(match[3]) });
			return;
		}
		const match = OPTION_LINE_PATTERN.exec(line);
		if (!match) return;
		const key = (match[1] ?? '').toLowerCase();
		const value = match[2] ?? '';
		if (key === 'from') options.from = splitList(value);
		else if (key === 'title') options.title = unquote(value) || null;
		else if (key === 'height') {
			const height = Number.parseInt(unquote(value), 10);
			if (Number.isFinite(height)) options.height = Math.min(MAXIMUM_HEIGHT, Math.max(MINIMUM_HEIGHT, height));
		} else if (key === 'where') {
			const condition = /^\s*([^=]+?)\s*=\s*(.+?)\s*$/.exec(unquote(value));
			if (condition) options.where = { key: (condition[1] ?? '').trim(), value: unquote(condition[2] ?? '') };
		}
	});
	return options;
}

function formatNumber(value: number): string {
	return String(Math.round(value));
}

/** 路径里有开头结尾空格、或以引号开头时加引号,别的原样写(好读,diff 干净) */
function formatLayoutKey(id: string): string {
	if (id !== id.trim() || /^["']/.test(id)) return JSON.stringify(id);
	return id;
}

/**
 * 把 layout 段换成 positions(按传入的先后),其余行不动。没有 layout 段就加在末尾。
 * 返回新的块内文字(不含围栏)。
 */
export function writeLayout(source: string, positions: Array<[string, Position]>): string {
	const lines = source.split(/\r?\n/);
	while (lines.length && (lines[lines.length - 1] ?? '').trim() === '') lines.pop();
	const layoutLines = ['layout:', ...positions.map(([id, position]) => `  ${formatLayoutKey(id)}: ${formatNumber(position.x)} ${formatNumber(position.y)}`)];
	const range = layoutSectionRanges(lines);
	if (range) lines.splice(range.start, range.end - range.start, ...layoutLines);
	else lines.push(...layoutLines);
	return lines.join('\n');
}

/** layout 段里一个 id 换成另一个(笔记改名、移动)。没有这个 id 返回 null(不用写盘)。 */
export function renameLayoutKey(source: string, rename: (id: string) => string | null): string | null {
	const options = parseBlockSource(source);
	let changed = false;
	const positions: Array<[string, Position]> = [];
	for (const [id, position] of options.layout) {
		const next = rename(id);
		if (next !== null && next !== id) changed = true;
		positions.push([next ?? id, position]);
	}
	return changed ? writeLayout(source, positions) : null;
}
