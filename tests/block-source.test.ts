// 代码块的字:读选项、写回位置、改名;在整篇里找块
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBlockSource, writeLayout, renameLayoutKey } from '../src/block/block-source.ts';
import { findFencedBlocks, replaceBlockBody, transformBlocks } from '../src/block/fence.ts';

test('读选项和 layout 段', () => {
	const options = parseBlockSource([
		'from: "#npc", Characters',
		'where: type = npc',
		'title: The Bennet circle',
		'height: 9999',
		'# a comment I wrote',
		'layout:',
		'  Characters/Kai: 120 40',
		'  Odd: name/with: colon: -3.5 7',
		'  "  spaced ": 1 2',
	].join('\n'));
	assert.deepEqual(options.from, ['#npc', 'Characters']);
	assert.deepEqual(options.where, { key: 'type', value: 'npc' });
	assert.equal(options.title, 'The Bennet circle');
	assert.equal(options.height, 2000);
	assert.deepEqual([...options.layout], [
		['Characters/Kai', { x: 120, y: 40 }],
		['Odd: name/with: colon', { x: -3.5, y: 7 }],
		['  spaced ', { x: 1, y: 2 }],
	]);
});

test('写回位置:只换 layout 段,别的行原样', () => {
	const source = 'from: "#npc"\n# keep me\nlayout:\n  A: 1 2\n  Gone: 5 5\nheight: 400';
	const next = writeLayout(source, [['A', { x: 10.4, y: -3.6 }], ['B', { x: 0, y: 0 }]]);
	assert.equal(next, 'from: "#npc"\n# keep me\nlayout:\n  A: 10 -4\n  B: 0 0\nheight: 400');
	assert.equal(writeLayout('', [['A', { x: 1, y: 1 }]]), 'layout:\n  A: 1 1');
	assert.equal(writeLayout('from: x\n\n', [['A', { x: 1, y: 1 }]]), 'from: x\nlayout:\n  A: 1 1');
	// 写出去再读回来,坐标一样
	assert.deepEqual([...parseBlockSource(next).layout], [['A', { x: 10, y: -4 }], ['B', { x: 0, y: 0 }]]);
});

test('改名只动对应的那一行', () => {
	const source = 'layout:\n  Characters/Kai: 1 2\n  Characters/Mira: 3 4';
	assert.equal(renameLayoutKey(source, id => (id === 'Characters/Kai' ? 'Crew/Kai Okoro' : null)), 'layout:\n  Crew/Kai Okoro: 1 2\n  Characters/Mira: 3 4');
	assert.equal(renameLayoutKey(source, () => null), null);
});

test('在整篇里找块:反引号、波浪线、callout、别的语言的块不算', () => {
	const text = [
		'# Note',
		'```js',
		'```relationmap inside js is not a block',
		'```',
		'```relationmap',
		'from: A',
		'```',
		'> [!info]',
		'> ~~~~relationmap',
		'> from: B',
		'>',
		'> ~~~~',
		'````relationmap',
		'from: C',
		'```',
		'````',
	].join('\n');
	const blocks = findFencedBlocks(text, 'relationmap');
	assert.deepEqual(blocks.map(block => [block.openLine, block.body]), [[4, 'from: A'], [8, 'from: B\n'], [12, 'from: C\n```']]);
	assert.equal(blocks[1]?.prefix, '> ');
});

test('换块里的字:按行号优先,其次按内容;找不到返回 null;保留 CRLF', () => {
	const text = 'a\r\n```relationmap\r\nfrom: A\r\n```\r\nb\r\n```relationmap\r\nfrom: A\r\n```\r\n';
	const replaced = replaceBlockBody(text, 'relationmap', 'from: A', 'from: A\nlayout:\n  X: 1 1', 5);
	assert.equal(replaced, 'a\r\n```relationmap\r\nfrom: A\r\n```\r\nb\r\n```relationmap\r\nfrom: A\r\nlayout:\r\n  X: 1 1\r\n```\r\n');
	assert.equal(replaceBlockBody(text, 'relationmap', 'from: Z', 'x', 1), null);
	const inCallout = '> ```relationmap\n> from: B\n> ```';
	assert.equal(replaceBlockBody(inCallout, 'relationmap', 'from: B', 'from: B\nlayout:\n  Y: 2 2', null), '> ```relationmap\n> from: B\n> layout:\n>   Y: 2 2\n> ```');
});

test('transformBlocks 改所有块,没变返回 null', () => {
	const text = '```relationmap\nlayout:\n  A: 1 1\n```\n```relationmap\nlayout:\n  B: 1 1\n```';
	const renamed = transformBlocks(text, 'relationmap', body => renameLayoutKey(body, id => (id === 'A' ? 'A2' : null)));
	assert.equal(renamed, '```relationmap\nlayout:\n  A2: 1 1\n```\n```relationmap\nlayout:\n  B: 1 1\n```');
	assert.equal(transformBlocks(text, 'relationmap', () => null), null);
});
