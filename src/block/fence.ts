/**
 * fence.ts — 在整篇笔记里找到 ```relationmap 代码块,换掉块里的字(纯函数)
 *
 * 写回位置时用:Vault.process 拿到的是整篇的最新文字,渲染那一刻记下的行号可能已经不准了
 * (拖完到写盘之间隔 1.5 秒,用户可能在上面加了几行)。所以先按行号找,对不上再按"块里的字一样"找,
 * 都找不到就不写(宁可这次位置没存上,不把别的块盖掉)。
 *
 * 认的围栏:三个以上的 ` 或 ~;块可以在 callout 里(每行前面有 "> ")。
 */

export interface FencedBlock {
	/** 开头那一行的行号(0 起) */
	openLine: number;
	/** 结尾那一行的行号;没写结尾就是最后一行之后 */
	closeLine: number;
	/** 每行前面的 callout 前缀,例如 "> " */
	prefix: string;
	/** 块里的字,去掉了前缀 */
	body: string;
}

const OPEN_PATTERN = /^([ \t]*(?:>[ \t]?)*)(`{3,}|~{3,})[ \t]*([\w-]+)[^\n]*$/;

function stripPrefix(line: string, prefix: string): string {
	if (line.startsWith(prefix)) return line.slice(prefix.length);
	// callout 里的空行可能只有 ">",没有后面的空格
	const trimmedPrefix = prefix.trimEnd();
	if (trimmedPrefix && line.startsWith(trimmedPrefix)) return line.slice(trimmedPrefix.length);
	return line;
}

export function findFencedBlocks(text: string, language: string): FencedBlock[] {
	const lines = text.split('\n').map(line => line.replace(/\r$/, ''));
	const blocks: FencedBlock[] = [];
	for (let index = 0; index < lines.length; index += 1) {
		const match = OPEN_PATTERN.exec(lines[index] ?? '');
		if (!match) continue;
		const prefix = match[1] ?? '';
		const fence = match[2] ?? '';
		const fenceCharacter = fence[0] ?? '`';
		const isTarget = (match[3] ?? '').toLowerCase() === language;
		let closeLine = lines.length;
		for (let inner = index + 1; inner < lines.length; inner += 1) {
			const candidate = stripPrefix(lines[inner] ?? '', prefix).trim();
			if (candidate.length >= fence.length && candidate.split('').every(character => character === fenceCharacter)) {
				closeLine = inner;
				break;
			}
		}
		if (isTarget) {
			const body = lines.slice(index + 1, closeLine).map(line => stripPrefix(line, prefix)).join('\n');
			blocks.push({ openLine: index, closeLine, prefix, body });
		}
		index = closeLine;
	}
	return blocks;
}

function normalizeBody(body: string): string {
	return body.split('\n').map(line => line.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '');
}

/**
 * 把"块里的字等于 expectedBody"的那个块换成 nextBody。hintLine 是渲染时记下的开头行号,优先用。
 * 找不到返回 null。
 */
export function replaceBlockBody(text: string, language: string, expectedBody: string, nextBody: string, hintLine: number | null): string | null {
	const blocks = findFencedBlocks(text, language);
	const expected = normalizeBody(expectedBody);
	const matches = blocks.filter(block => normalizeBody(block.body) === expected);
	const chosen = matches.find(block => block.openLine === hintLine) ?? matches[0];
	if (!chosen) return null;
	const newline = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split('\n').map(line => line.replace(/\r$/, ''));
	const bodyLines = nextBody.split('\n').map(line => chosen.prefix + line);
	lines.splice(chosen.openLine + 1, chosen.closeLine - chosen.openLine - 1, ...bodyLines);
	return lines.join(newline);
}

/** 每个块的字都过一遍 transform;返回 null = 一个块都没变。 */
export function transformBlocks(text: string, language: string, transform: (body: string) => string | null): string | null {
	const blocks = findFencedBlocks(text, language);
	if (!blocks.length) return null;
	const newline = text.includes('\r\n') ? '\r\n' : '\n';
	const lines = text.split('\n').map(line => line.replace(/\r$/, ''));
	let changed = false;
	// 从后往前换,前面的行号不受影响
	for (const block of [...blocks].reverse()) {
		const next = transform(block.body);
		if (next === null) continue;
		changed = true;
		lines.splice(block.openLine + 1, block.closeLine - block.openLine - 1, ...next.split('\n').map(line => block.prefix + line));
	}
	return changed ? lines.join(newline) : null;
}
