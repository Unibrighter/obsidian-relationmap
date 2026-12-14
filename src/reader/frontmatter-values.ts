/**
 * frontmatter-values.ts — 从一个 frontmatter 值里拆出"指向谁"(纯函数,node 测试直接跑)
 *
 * 为什么不用 Obsidian 的 CachedMetadata.frontmatterLinks:
 *   2026-12-07 在 Obsidian 1.15.1 实测,`rival: "[[Gus]], [[Hal]]"`(逗号分隔,Relations 认的四种写法之一,
 *   https://github.com/obsidian-ttrpg-community/Relations README "Frontmatter formats accepted")
 *   在 frontmatterLinks 里被解析成一条 link = "Gus]], [[Hal"。所以这里直接读 frontmatter 的原值自己拆。
 *   列表项的 key 是 "enemy.0"、嵌套对象是 "relations.0.target"(同一次实测)。
 */

/** 一个被提到的对象:wikilink 或者纯文字的人名。 */
export interface Mention {
	/** wikilink 的目标(去掉 #标题 和 |昵称),或纯文字 */
	target: string;
	isLink: boolean;
	/** [[Arthur|Father]] 里的 Father。Relations 的规矩:这是昵称,不是关系名 */
	nickname: string | null;
}

/** 对象列表里的一项:{ target: "[[Ivy]]", relation: sister } */
export interface ObjectMention extends Mention {
	relation: string | null;
}

const WIKILINK_PATTERN = /!?\[\[([^\]]+?)\]\]/g;
const OBJECT_TARGET_KEYS = ['target', 'character', 'person', 'name', 'link', 'to'];
const OBJECT_RELATION_KEYS = ['relation', 'relationship', 'type', 'label', 'kind', 'role'];

/** [[Eve#Past|Evie]] → { target: 'Eve', nickname: 'Evie' } */
export function parseWikilinkInner(inner: string): { target: string; nickname: string | null } {
	const pipeIndex = inner.indexOf('|');
	const linkPart = pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner;
	const nickname = pipeIndex >= 0 ? inner.slice(pipeIndex + 1).trim() || null : null;
	const hashIndex = linkPart.indexOf('#');
	const target = (hashIndex >= 0 ? linkPart.slice(0, hashIndex) : linkPart).trim();
	return { target, nickname };
}

/** 一段文字里的人:有 wikilink 就只认 wikilink;没有就按逗号拆成人名。 */
export function mentionsInText(text: string): Mention[] {
	const links: Mention[] = [];
	for (const match of text.matchAll(WIKILINK_PATTERN)) {
		const { target, nickname } = parseWikilinkInner(match[1] ?? '');
		if (target) links.push({ target, isLink: true, nickname });
	}
	if (links.length) return links;
	return text
		.split(',')
		.map(part => part.trim())
		.filter(part => part.length > 0)
		.map(part => ({ target: part, isLink: false, nickname: null }));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function firstTextField(object: Record<string, unknown>, keys: string[]): string | null {
	for (const key of keys) {
		for (const [actualKey, value] of Object.entries(object)) {
			if (actualKey.toLowerCase() === key && typeof value === 'string' && value.trim()) return value.trim();
		}
	}
	return null;
}

/**
 * 一个属性值里的所有人。认:单值、行内列表、块列表、逗号分隔(Relations 的四种),
 * 列表里套列表,以及对象列表 { target, relation, note }(Loreweaver / Storyteller Suite / StoryLine 的写法)。
 * 数字、布尔、null 不算人。
 */
export function mentionsInValue(value: unknown, depth = 0): ObjectMention[] {
	if (depth > 4 || value === null || value === undefined) return [];
	if (typeof value === 'string') return mentionsInText(value).map(mention => ({ ...mention, relation: null }));
	if (Array.isArray(value)) return value.flatMap(item => mentionsInValue(item, depth + 1));
	if (isPlainObject(value)) {
		const targetText = firstTextField(value, OBJECT_TARGET_KEYS);
		if (!targetText) return [];
		const relation = firstTextField(value, OBJECT_RELATION_KEYS);
		return mentionsInText(targetText).map(mention => ({ ...mention, relation }));
	}
	return [];
}

/** 一个值里的纯文字(头像、副标题、颜色这些单值字段用):列表取第一个有字的。 */
export function firstText(value: unknown): string | null {
	if (typeof value === 'string') return value.trim() || null;
	if (typeof value === 'number') return String(value);
	if (Array.isArray(value)) {
		for (const item of value) {
			const text = firstText(item);
			if (text) return text;
		}
	}
	return null;
}

/** 值里所有的字(type: [NPC, Villain] 这种列表也认),小写。 */
export function textValuesLowercase(value: unknown): string[] {
	if (typeof value === 'string') return value.split(',').map(part => part.trim().toLowerCase()).filter(Boolean);
	if (Array.isArray(value)) return value.flatMap(item => textValuesLowercase(item));
	if (typeof value === 'number' || typeof value === 'boolean') return [String(value).toLowerCase()];
	return [];
}
