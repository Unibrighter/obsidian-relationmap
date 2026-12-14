/**
 * vault-reader.ts — 库里的人物笔记 → RelationMap 图(data_json v1.2),纯函数,node 测试直接跑
 *
 * 规则不要求用户改笔记:
 *
 * 认人物(代码块的 from / where 优先;都没写就按缺省,满足任意一条就算):
 *   - type 是 character / npc / person / pc(不分大小写,列表也认)
 *   - 在 Characters/、NPCs/、People/ 文件夹下(路径里任意一层)
 *   - 带 #character / #npc / #person 标签
 *   - 有任何一个 Relations 的缺省关系属性(ally、enemy、family …)
 *
 * 认关系(一篇人物笔记 P 的每个属性 key):
 *   1. 值里有 wikilink 指向圈内的人 Q → 一条线。
 *   2. 值是纯文字,正好等于圈内某人的名字、文件名或 aliases → 一条线(StoryLine 写法:allies: [Bob, Alice])。
 *   3. 分组属性(faction、house …)里的东西不是人 → P 进这个分组,不画线。
 *   4. 对象列表 { target, relation } → 一条线,关系名取 relation,没有就取 key。
 *
 * 线的方向(见 README 的说明):属性读作"我的 <key> 是 <值>"。
 *   P 的笔记里写 parent: [[Q]] = Q 是 P 的 parent → 线 Q → P,关系名 parent。
 *   RelationMap 的线读作"source 是 target 的 label"(data-format.md),这样两边读出来是同一句话。
 *   Relations 的 parent 也是这么用的(README:"say who someone's parents are on the child's note: parent: [[Amalayin]]")。
 *   对称的关系(ally、enemy、friend …)两边写了只画一条双箭头;只写了一边也画双箭头(Relations 的 Sym 规则)。
 *
 * [[Arthur|Father]] 里的 Father 按 Relations 的规矩当昵称,这一版不显示、不当关系名。
 */

import { firstText, mentionsInValue, textValuesLowercase } from './frontmatter-values.ts';
import type { Position } from '../block/block-source.ts';

export interface NoteRecord {
	/** 库里的路径,带扩展名:Characters/Kai.md */
	path: string;
	/** 文件名去掉扩展名:Kai */
	basename: string;
	frontmatter: Record<string, unknown> | null;
	/** 笔记的所有标签(正文和 frontmatter),带不带 # 都行 */
	tags: string[];
	/** 正文里第一张嵌入图片的链接文字(![[x.png]] 里的 x.png),没有就 null */
	firstImageEmbed: string | null;
}

export interface ReaderHost {
	/** 和 Obsidian 点链接时去的是同一篇:metadataCache.getFirstLinkpathDest。返回库里的路径(带扩展名),找不到返回 null */
	resolveLink(linkText: string, sourcePath: string): string | null;
}

export interface ReaderSettings {
	characterTypes: string[];
	characterFolders: string[];
	characterTags: string[];
	relationKeys: string[];
	groupKeys: string[];
	avatarKeys: string[];
	subtitleKeys: string[];
	symmetricLabels: string[];
	ignoredKeys: string[];
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
	characterTypes: ['character', 'npc', 'person', 'pc'],
	characterFolders: ['characters', 'npcs', 'people'],
	characterTags: ['character', 'npc', 'person'],
	// Relations 缺省的 9 个关系属性(README "Defaults shipped")
	relationKeys: ['ally', 'enemy', 'family', 'friend', 'rival', 'spouse', 'lover', 'mentor', 'parent'],
	groupKeys: ['faction', 'affiliation', 'group', 'house', 'organization'],
	avatarKeys: ['npcimage', 'image', 'portrait', 'avatar', 'profileImagePath', 'cover', 'banner'],
	subtitleKeys: ['role', 'occupation', 'title'],
	// Relations 标了 Sym 的 7 个,另加 sibling
	symmetricLabels: ['ally', 'enemy', 'family', 'friend', 'rival', 'spouse', 'lover', 'sibling'],
	// 明显不是关系的属性:不画线,也不拿纯文字去对人名
	ignoredKeys: ['name', 'title', 'aliases', 'alias', 'tags', 'tag', 'type', 'role', 'occupation', 'cssclasses', 'cssclass',
		'publish', 'permalink', 'color', 'colour', 'created', 'updated', 'modified', 'date', 'status', 'location', 'description',
		'summary', 'age', 'gender', 'race', 'species', 'class', 'level', 'pronouns'],
};

export interface AvatarReference {
	kind: 'vault' | 'url';
	/** vault:库里的路径;url:http(s) 地址 */
	value: string;
}

export interface ReadPerson {
	id: string;
	path: string;
	name: string;
	avatar: AvatarReference | null;
}

export interface ChartJson {
	meta: { title: string; subtitle: string; version: string; settings: { nodeRadius: number; showGroups: boolean } };
	nodes: Array<Record<string, unknown>>;
	edges: Array<{ id: string; source: string; target: string; label: string; bidirectional: boolean }>;
	groups: Array<{ id: string; name: string; color: string }>;
	tags: Array<{ id: string; name: string; color: string }>;
}

export interface ReadResult {
	chart: ChartJson;
	people: ReadPerson[];
}

export interface ReadOptions {
	title: string;
	from: string[];
	where: { key: string; value: string } | null;
	layout: Map<string, Position>;
	settings?: ReaderSettings;
}

/** 和网站编辑器同一套人物色(public/edit/js/config.js 的 NODE_COLORS) */
export const PALETTE = [
	'#345B65', '#00B894', '#E17055', '#0984E3',
	'#D63031', '#E84393', '#00CEC9', '#FDCB6E',
	'#636E72', '#6db3c0', '#55EFC4', '#FAB1A0',
	'#74B9FF', '#FF7675', '#FD79A8', '#81ECEC',
];
const SUBTITLE_LIMIT = 30;
const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
// 复数的属性名当关系名时去掉复数(StoryLine:allies、enemies、mentors、parents …)
const SINGULAR_FORMS: Record<string, string> = {
	allies: 'ally', enemies: 'enemy', friends: 'friend', rivals: 'rival', lovers: 'lover', mentors: 'mentor',
	parents: 'parent', children: 'child', siblings: 'sibling', spouses: 'spouse', students: 'student',
	apprentices: 'apprentice', masters: 'master', families: 'family', cousins: 'cousin', partners: 'partner',
};

export function noteIdOf(path: string): string {
	return path.replace(/\.md$/i, '');
}

function hashText(text: string): number {
	let hash = 2166136261;
	for (let index = 0; index < text.length; index += 1) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

export function paletteColorFor(text: string): string {
	return PALETTE[hashText(text) % PALETTE.length] ?? '#345B65';
}

/** sworn_enemy → sworn enemy;allies → ally */
export function relationLabelOf(key: string): string {
	const spaced = key.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
	return SINGULAR_FORMS[spaced.toLowerCase()] ?? spaced;
}

function normalizeTag(tag: string): string {
	return tag.replace(/^#/, '').toLowerCase();
}

function lowercaseKeyLookup(frontmatter: Record<string, unknown> | null, key: string): unknown {
	if (!frontmatter) return undefined;
	const wanted = key.toLowerCase();
	for (const [actualKey, value] of Object.entries(frontmatter)) {
		if (actualKey.toLowerCase() === wanted) return value;
	}
	return undefined;
}

function folderSegmentsOf(path: string): string[] {
	return path.split('/').slice(0, -1).map(segment => segment.toLowerCase());
}

function hasValue(value: unknown): boolean {
	if (value === null || value === undefined) return false;
	if (typeof value === 'string') return value.trim().length > 0;
	if (Array.isArray(value)) return value.some(hasValue);
	return true;
}

/** 代码块的 from 里的一项:#标签 或者文件夹路径 */
function matchesFrom(note: NoteRecord, from: string): boolean {
	const trimmed = from.trim();
	if (trimmed.startsWith('#')) {
		const wanted = normalizeTag(trimmed);
		// 标签有层级:#npc 也圈 #npc/villain(和 Obsidian 搜索 tag:#npc 的规矩一样)
		return note.tags.some(tag => {
			const normalized = normalizeTag(tag);
			return normalized === wanted || normalized.startsWith(`${wanted}/`);
		});
	}
	const folder = trimmed.replace(/^\/+|\/+$/g, '').toLowerCase();
	if (!folder) return true;
	return note.path.toLowerCase().startsWith(`${folder}/`);
}

function matchesWhere(note: NoteRecord, where: { key: string; value: string }): boolean {
	const values = textValuesLowercase(lowercaseKeyLookup(note.frontmatter, where.key));
	return values.includes(where.value.trim().toLowerCase());
}

export function isCharacterByDefault(note: NoteRecord, settings: ReaderSettings): boolean {
	const types = textValuesLowercase(lowercaseKeyLookup(note.frontmatter, 'type'));
	if (types.some(type => settings.characterTypes.includes(type))) return true;
	if (folderSegmentsOf(note.path).some(segment => settings.characterFolders.includes(segment))) return true;
	if (note.tags.map(normalizeTag).some(tag => settings.characterTags.includes(tag))) return true;
	return settings.relationKeys.some(key => hasValue(lowercaseKeyLookup(note.frontmatter, key)));
}

function displayNameOf(note: NoteRecord): string {
	return firstText(lowercaseKeyLookup(note.frontmatter, 'name')) ?? note.basename;
}

function aliasesOf(note: NoteRecord): string[] {
	const raw = lowercaseKeyLookup(note.frontmatter, 'aliases') ?? lowercaseKeyLookup(note.frontmatter, 'alias');
	if (typeof raw === 'string') return raw.split(',').map(alias => alias.trim()).filter(Boolean);
	if (Array.isArray(raw)) return raw.filter((alias): alias is string => typeof alias === 'string').map(alias => alias.trim()).filter(Boolean);
	return [];
}

function subtitleOf(note: NoteRecord, settings: ReaderSettings): string {
	for (const key of settings.subtitleKeys) {
		const text = firstText(lowercaseKeyLookup(note.frontmatter, key));
		if (!text) continue;
		const plain = text.replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2');
		return plain.length > SUBTITLE_LIMIT ? `${plain.slice(0, SUBTITLE_LIMIT - 1).trimEnd()}…` : plain;
	}
	return '';
}

/** 头像值的几种写法:"[[x.png]]"、"![[x.png|100]]"、"Assets/x.png"、"https://…"、"![](https://…)" */
function avatarOf(note: NoteRecord, settings: ReaderSettings, host: ReaderHost): AvatarReference | null {
	const candidates: string[] = [];
	for (const key of settings.avatarKeys) {
		const text = firstText(lowercaseKeyLookup(note.frontmatter, key));
		if (text) candidates.push(text);
	}
	if (note.firstImageEmbed) candidates.push(note.firstImageEmbed);
	for (const candidate of candidates) {
		const markdownImage = /^!?\[[^\]]*\]\(([^)\s]+)[^)]*\)$/.exec(candidate);
		const wikilink = /^!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/.exec(candidate);
		const target = (markdownImage?.[1] ?? wikilink?.[1] ?? candidate).trim();
		if (/^https?:\/\//i.test(target)) return { kind: 'url', value: target };
		if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;      // 别的协议(file:、app:、javascript:)一律不要
		const resolved = host.resolveLink(decodeURI(target), note.path);
		if (resolved && IMAGE_EXTENSIONS.test(resolved)) return { kind: 'vault', value: resolved };
	}
	return null;
}

export function readVault(notes: NoteRecord[], host: ReaderHost, options: ReadOptions): ReadResult {
	const settings = options.settings ?? DEFAULT_READER_SETTINGS;
	const ignored = new Set(settings.ignoredKeys.map(key => key.toLowerCase()));
	const groupKeys = new Set(settings.groupKeys.map(key => key.toLowerCase()));
	const avatarKeys = new Set(settings.avatarKeys.map(key => key.toLowerCase()));
	const symmetric = new Set(settings.symmetricLabels.map(label => label.toLowerCase()));

	// ── 圈人 ──
	const chosen = notes
		.filter(note => /\.md$/i.test(note.path))
		.filter((note) => {
			if (options.from.length || options.where) {
				if (options.from.length && !options.from.some(from => matchesFrom(note, from))) return false;
				if (options.where && !matchesWhere(note, options.where)) return false;
				return true;
			}
			return isCharacterByDefault(note, settings);
		})
		.sort((left, right) => left.path.localeCompare(right.path));
	const byPath = new Map(chosen.map(note => [note.path, note]));

	// 纯文字对人名:名字、文件名、aliases,不分大小写;同一个字对到两个人就不认(说不清是谁)
	const byName = new Map<string, string | null>();
	const addName = (name: string, path: string) => {
		const key = name.trim().toLowerCase();
		if (!key) return;
		const existing = byName.get(key);
		byName.set(key, existing === undefined || existing === path ? path : null);
	};
	for (const note of chosen) {
		addName(displayNameOf(note), note.path);
		addName(note.basename, note.path);
		for (const alias of aliasesOf(note)) addName(alias, note.path);
	}

	// ── 线和分组 ──
	const edges: ChartJson['edges'] = [];
	const edgeKeys = new Map<string, number>();
	const groupNames = new Map<string, string>();          // 小写 → 第一次见到的写法
	const memberships = new Map<string, string[]>();       // 人的路径 → 分组 id

	const addEdge = (sourcePath: string, targetPath: string, label: string) => {
		if (sourcePath === targetPath) return;
		const isSymmetric = symmetric.has(label.toLowerCase());
		const [first, second] = isSymmetric ? [sourcePath, targetPath].sort() as [string, string] : [sourcePath, targetPath];
		const key = `${first}\u0000${second}\u0000${label.toLowerCase()}`;
		if (edgeKeys.has(key)) return;
		edgeKeys.set(key, edges.length);
		edges.push({ id: `e${edges.length + 1}`, source: noteIdOf(first), target: noteIdOf(second), label, bidirectional: isSymmetric });
	};

	const joinGroup = (personPath: string, groupName: string) => {
		const name = groupName.trim();
		if (!name) return;
		const lower = name.toLowerCase();
		if (!groupNames.has(lower)) groupNames.set(lower, name);
		const id = `group:${lower}`;
		const list = memberships.get(personPath) ?? [];
		if (!list.includes(id)) list.push(id);
		memberships.set(personPath, list);
	};

	for (const note of chosen) {
		for (const [key, value] of Object.entries(note.frontmatter ?? {})) {
			const lowerKey = key.toLowerCase();
			if (avatarKeys.has(lowerKey)) continue;
			const isGroupKey = groupKeys.has(lowerKey);
			if (ignored.has(lowerKey) && !isGroupKey) continue;
			for (const mention of mentionsInValue(value)) {
				let targetPath: string | null = null;
				if (mention.isLink) {
					// 链接到的笔记不存在时,再按名字和 aliases 对一次([[Lizzy]] → aliases 里有 Lizzy 的那篇)
					targetPath = host.resolveLink(mention.target, note.path) ?? byName.get(mention.target.toLowerCase()) ?? null;
				} else if (!isGroupKey) {
					targetPath = byName.get(mention.target.toLowerCase()) ?? null;
				}
				if (targetPath && byPath.has(targetPath)) {
					// 值里的人 → 写这条属性的人:"值 是 我 的 key"
					addEdge(targetPath, note.path, relationLabelOf(mention.relation ?? key));
				} else if (isGroupKey) {
					const groupName = targetPath ? (targetPath.split('/').pop() ?? targetPath).replace(/\.md$/i, '') : mention.target;
					joinGroup(note.path, groupName);
				}
				// 别的:指向不存在的笔记、指向圈外的笔记(不在分组属性里)、对不上人名的字 → 不画
			}
		}
	}

	// ── 分组、标签、颜色 ──
	const groupList = [...groupNames.entries()].sort(([left], [right]) => left.localeCompare(right));
	const groups = groupList.map(([lower, name], index) => ({ id: `group:${lower}`, name, color: PALETTE[(index * 5 + 1) % PALETTE.length] ?? '#345B65' }));
	const groupColor = new Map(groups.map(group => [group.id, group.color]));
	const characterTags = new Set(settings.characterTags);
	const tagNames = new Map<string, string>();
	for (const note of chosen) {
		for (const tag of note.tags) {
			const normalized = normalizeTag(tag);
			if (!normalized || characterTags.has(normalized) || tagNames.has(normalized)) continue;
			tagNames.set(normalized, tag.replace(/^#/, ''));
		}
	}
	const tags = [...tagNames.entries()].sort(([left], [right]) => left.localeCompare(right))
		.map(([lower, name]) => ({ id: `tag:${lower}`, name, color: paletteColorFor(`tag:${lower}`) }));

	const people: ReadPerson[] = [];
	const nodes = chosen.map((note) => {
		const id = noteIdOf(note.path);
		const name = displayNameOf(note);
		const avatar = avatarOf(note, settings, host);
		people.push({ id, path: note.path, name, avatar });
		const memberOf = memberships.get(note.path) ?? [];
		const ownColor = firstText(lowercaseKeyLookup(note.frontmatter, 'color'));
		const color = ownColor && HEX_COLOR.test(ownColor)
			? ownColor
			: (memberOf[0] ? groupColor.get(memberOf[0]) : undefined) ?? paletteColorFor(id);
		const node: Record<string, unknown> = {
			id,
			name,
			color,
			groups: memberOf,
			tags: note.tags.map(normalizeTag).filter(tag => tagNames.has(tag)).map(tag => `tag:${tag}`).filter((tag, index, list) => list.indexOf(tag) === index),
		};
		const subtitle = subtitleOf(note, settings);
		if (subtitle) node.subtitle = subtitle;
		const position = options.layout.get(id);
		if (position) node.position = { x: position.x, y: position.y };
		return node;
	});

	return {
		chart: {
			meta: { title: options.title, subtitle: '', version: '1.2', settings: { nodeRadius: 30, showGroups: true } },
			nodes,
			edges,
			groups,
			tags,
		},
		people,
	};
}
