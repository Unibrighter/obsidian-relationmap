// 读库适配器的边角写法。跑法:npm test(node --test,Node 22.6+ 直接跑 .ts)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readVault, relationLabelOf, type NoteRecord, type ReaderHost } from '../src/reader/vault-reader.ts';
import { mentionsInValue } from '../src/reader/frontmatter-values.ts';

function note(path: string, frontmatter: Record<string, unknown> | null = null, tags: string[] = [], firstImageEmbed: string | null = null): NoteRecord {
	const basename = (path.split('/').pop() ?? path).replace(/\.md$/, '');
	return { path, basename, frontmatter, tags, firstImageEmbed };
}

/** 学 getFirstLinkpathDest:先按完整路径,再按文件名(不分大小写),再按路径结尾;extraFiles 是库里别的文件(图片、非人物笔记) */
function hostFor(notes: NoteRecord[], extraFiles: string[] = []): ReaderHost {
	const files = [...notes.map(item => item.path), ...extraFiles];
	return {
		resolveLink(linkText) {
			const wanted = linkText.toLowerCase();
			return files.find(file => file.toLowerCase() === wanted || file.toLowerCase() === `${wanted}.md`)
				?? files.find((file) => {
					const name = (file.split('/').pop() ?? '').toLowerCase();
					return name === wanted || name === `${wanted}.md`;
				})
				?? files.find(file => file.toLowerCase().endsWith(`/${wanted}`))
				?? null;
		},
	};
}

function read(notes: NoteRecord[], extra: Partial<Parameters<typeof readVault>[2]> = {}, extraFiles: string[] = []) {
	return readVault(notes, hostFor(notes, extraFiles), { title: 'Test', from: [], where: null, layout: new Map(), ...extra });
}

function edgeSet(result: ReturnType<typeof read>) {
	return result.chart.edges.map(edge => `${edge.source} -${edge.label}${edge.bidirectional ? '<>' : '>'} ${edge.target}`).sort();
}

test('Relations 的四种写法:单值、行内列表、块列表、逗号分隔', () => {
	const notes = [
		note('Merlin.md', {
			ally: '[[Arthur]]',
			enemy: ['[[Morgana]]', '[[Mordred]]'],
			mentor: ['[[Arthur]]'],
			rival: '[[Nimue]], [[Morgana]]',
		}),
		note('Arthur.md', { type: 'npc' }),
		note('Morgana.md', { type: 'npc' }),
		note('Mordred.md', { type: 'npc' }),
		note('Nimue.md', { type: 'npc' }),
	];
	const result = read(notes);
	assert.equal(result.chart.nodes.length, 5);
	assert.deepEqual(edgeSet(result), [
		'Arthur -ally<> Merlin',
		'Arthur -mentor> Merlin',
		'Merlin -enemy<> Mordred',
		'Merlin -enemy<> Morgana',
		'Merlin -rival<> Morgana',
		'Merlin -rival<> Nimue',
	]);
});

test('对称关系两边都写了只画一条', () => {
	const notes = [
		note('People/Ann.md', { friend: '[[Ben]]', spouse: '[[Ben]]' }),
		note('People/Ben.md', { friend: '[[Ann]]' }),
	];
	const result = read(notes);
	assert.deepEqual(edgeSet(result), ['People/Ann -friend<> People/Ben', 'People/Ann -spouse<> People/Ben']);
});

test('方向:parent 写在孩子的笔记里,线从父母指向孩子', () => {
	const notes = [note('Mordred.md', { parent: ['[[Arthur|Father]]', '[[Morgana|Mother]]'] }), note('Arthur.md', { type: 'npc' }), note('Morgana.md', { type: 'npc' })];
	const result = read(notes);
	assert.deepEqual(edgeSet(result), ['Arthur -parent> Mordred', 'Morgana -parent> Mordred']);
	// 昵称不进关系名、不改人名
	assert.deepEqual(result.chart.nodes.map(node => node.name).sort(), ['Arthur', 'Mordred', 'Morgana']);
});

test('带别名和标题的 wikilink 指向同一篇', () => {
	const notes = [note('Eve.md', { friend: ['[[Frank#Early years|Frankie]]', '![[Gus]]'] }), note('Frank.md', { type: 'person' }), note('Gus.md', { type: 'person' })];
	assert.deepEqual(edgeSet(read(notes)), ['Eve -friend<> Frank', 'Eve -friend<> Gus']);
});

test('StoryLine 写法:值是人名不带 [[ ]],复数属性名去掉复数;对 aliases 也认', () => {
	const notes = [
		note('Codex/Characters/Ann.md', { allies: ['Ben', 'Lizzy'], mentors: 'Ben', role: 'Ben' }),
		note('Codex/Characters/Ben.md', { type: 'character' }),
		note('Codex/Characters/Elizabeth.md', { aliases: ['Lizzy'], type: 'character' }),
	];
	const result = read(notes);
	assert.deepEqual(edgeSet(result), [
		'Codex/Characters/Ann -ally<> Codex/Characters/Ben',
		'Codex/Characters/Ann -ally<> Codex/Characters/Elizabeth',
		'Codex/Characters/Ben -mentor> Codex/Characters/Ann',
	]);
	// role 是副标题,不拿来对人名
	assert.equal(result.chart.nodes.find(node => node.id === 'Codex/Characters/Ann')?.subtitle, 'Ben');
});

test('逗号分隔的纯文字人名', () => {
	const notes = [note('Characters/Ann.md', { enemies: 'Ben, Cid' }), note('Characters/Ben.md'), note('Characters/Cid.md')];
	assert.deepEqual(edgeSet(read(notes)), ['Characters/Ann -enemy<> Characters/Ben', 'Characters/Ann -enemy<> Characters/Cid']);
});

test('嵌套对象列表 { target, relation },没有 relation 用属性名;认不出的对象不报错', () => {
	const notes = [
		note('Characters/Ann.md', {
			relations: [
				{ target: '[[Ben]]', relation: 'sister', note: 'twins' },
				{ target: '[[Cid]]' },
				{ unrelated: { deeper: ['[[Ben]]'] } },
				{ target: 42 },
			],
			stats: { strength: 10, wisdom: [1, 2] },
		}),
		note('Characters/Ben.md'),
		note('Characters/Cid.md'),
	];
	assert.deepEqual(edgeSet(read(notes)), ['Characters/Ben -sister> Characters/Ann', 'Characters/Cid -relations> Characters/Ann']);
});

test('指向不存在的笔记、圈外笔记的链接:不画线,不报错', () => {
	const notes = [
		note('Characters/Ann.md', { ally: ['[[Nobody Here]]', '[[Ben]]'], home: '[[Rosings Park]]', enemy: '[[]]', friend: null, rival: 7 }),
		note('Characters/Ben.md'),
		note('Places/Rosings Park.md', { type: 'place' }),
	];
	const result = read(notes);
	assert.deepEqual(edgeSet(result), ['Characters/Ann -ally<> Characters/Ben']);
	assert.equal(result.chart.nodes.length, 2);
});

test('分组:faction 指向圈外笔记或写纯文字,都当分组;人的颜色取第一个分组', () => {
	const notes = [
		note('NPCs/Ann.md', { faction: '[[Red Hand]]', house: 'Stark' }),
		note('NPCs/Ben.md', { faction: ['[[Red Hand]]'] }),
		note('Factions/Red Hand.md', { type: 'faction' }),
	];
	const result = read(notes);
	assert.deepEqual(result.chart.groups.map(group => group.name), ['Red Hand', 'Stark']);
	const ann = result.chart.nodes.find(node => node.id === 'NPCs/Ann');
	assert.deepEqual(ann?.groups, ['group:red hand', 'group:stark']);
	assert.equal(ann?.color, result.chart.groups[0]?.color);
	assert.equal(result.chart.edges.length, 0);
});

test('缺省圈人:type、文件夹、标签、有关系属性;别的笔记不进图', () => {
	const notes = [
		note('Anywhere/One.md', { type: ['NPC', 'Villain'] }),
		note('people/Two.md'),
		note('Misc/Three.md', null, ['#npc/villain', '#character']),
		note('Misc/Four.md', { lover: '[[One]]' }),
		note('Misc/Five.md', { mood: 'cheerful' }),
		note('Session 1.md', { ally: '' }),
	];
	const ids = read(notes).chart.nodes.map(node => node.id).sort();
	assert.deepEqual(ids, ['Anywhere/One', 'Misc/Four', 'Misc/Three', 'people/Two']);
});

test('代码块的 from(文件夹、标签,含子标签)和 where', () => {
	const notes = [
		note('Cast/A.md', { type: 'npc' }, ['#npc']),
		note('Cast/B.md', { type: 'pc' }),
		note('Other/C.md', { type: 'npc' }, ['#npc/villain']),
	];
	assert.deepEqual(read(notes, { from: ['Cast'] }).chart.nodes.map(node => node.id), ['Cast/A', 'Cast/B']);
	assert.deepEqual(read(notes, { from: ['#npc'] }).chart.nodes.map(node => node.id), ['Cast/A', 'Other/C']);
	assert.deepEqual(read(notes, { where: { key: 'type', value: 'NPC' } }).chart.nodes.map(node => node.id), ['Cast/A', 'Other/C']);
	assert.deepEqual(read(notes, { from: ['Cast'], where: { key: 'type', value: 'pc' } }).chart.nodes.map(node => node.id), ['Cast/B']);
});

test('头像:属性顺序、wikilink、路径、网址、正文第一张图;别的协议不要', () => {
	const notes = [
		note('Characters/A.md', { image: '[[a.png]]', npcimage: '![[portraits/a2.webp|100]]' }),
		note('Characters/B.md', { portrait: 'Assets/b.jpg' }),
		note('Characters/C.md', { avatar: 'https://example.com/c.png' }),
		note('Characters/D.md', null, [], 'd.gif'),
		note('Characters/E.md', { image: 'javascript:alert(1)' }),
		note('Characters/F.md', { image: '[[missing.png]]' }),
	];
	const extra = ['Assets/a.png', 'Assets/portraits/a2.webp', 'Assets/b.jpg', 'Assets/d.gif'];
	const people = new Map(read(notes, {}, extra).people.map(person => [person.id, person.avatar]));
	assert.deepEqual(people.get('Characters/A'), { kind: 'vault', value: 'Assets/portraits/a2.webp' });
	assert.deepEqual(people.get('Characters/B'), { kind: 'vault', value: 'Assets/b.jpg' });
	assert.deepEqual(people.get('Characters/C'), { kind: 'url', value: 'https://example.com/c.png' });
	assert.deepEqual(people.get('Characters/D'), { kind: 'vault', value: 'Assets/d.gif' });
	assert.equal(people.get('Characters/E'), null);
	assert.equal(people.get('Characters/F'), null);
});

test('名字、副标题、颜色、位置', () => {
	const notes = [
		note('Characters/kai.md', { name: 'Kai Okoro', occupation: 'Salvage captain of the long-haul ship Meridian', color: '#0984E3' }),
		note('Characters/Mira.md', { color: 'url(https://evil.example/x)' }),
	];
	const result = read(notes, { layout: new Map([['Characters/kai', { x: 120, y: 40 }]]) });
	const kai = result.chart.nodes.find(node => node.id === 'Characters/kai');
	assert.equal(kai?.name, 'Kai Okoro');
	assert.equal(kai?.subtitle, 'Salvage captain of the long-h…');
	assert.equal(kai?.color, '#0984E3');
	assert.deepEqual(kai?.position, { x: 120, y: 40 });
	const mira = result.chart.nodes.find(node => node.id === 'Characters/Mira');
	assert.match(String(mira?.color), /^#[0-9A-Fa-f]{6}$/);
	assert.equal(mira?.position, undefined);
});

test('同名笔记在不同文件夹:id 用完整路径,不会撞', () => {
	const notes = [note('Book 1/Characters/John.md'), note('Book 2/Characters/John.md')];
	assert.deepEqual(read(notes).chart.nodes.map(node => node.id), ['Book 1/Characters/John', 'Book 2/Characters/John']);
});

test('关系名:下划线、连字符转空格,复数去掉', () => {
	assert.equal(relationLabelOf('sworn_enemy'), 'sworn enemy');
	assert.equal(relationLabelOf('half-sister'), 'half sister');
	assert.equal(relationLabelOf('children'), 'child');
	assert.equal(relationLabelOf('Allies'), 'ally');
});

test('mentionsInValue 不在奇怪的值上出错', () => {
	assert.deepEqual(mentionsInValue(null), []);
	assert.deepEqual(mentionsInValue(3), []);
	assert.deepEqual(mentionsInValue(true), []);
	assert.deepEqual(mentionsInValue({}), []);
	assert.deepEqual(mentionsInValue([[['[[A]]']]]).map(item => item.target), ['A']);
	assert.equal(mentionsInValue('[[Bob|Bobby]]')[0]?.nickname, 'Bobby');
});
