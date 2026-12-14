#!/usr/bin/env node
/**
 * make-large-vault.mjs — 造一个 N 个人物的测试库(验收 5:100 人首次画出来要多久、拖动掉不掉帧)
 * 名字是拼出来的,关系按固定种子随机(每次生成一样)。
 * 用法: node scripts/make-large-vault.mjs <目标目录> [人数=100]
 */
import fs from 'node:fs';
import path from 'node:path';

const target = process.argv[2];
const count = Number(process.argv[3] || 100);
if (!target) { console.error('usage: make-large-vault.mjs <dir> [count]'); process.exit(1); }

let seed = 20261207;
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = list => list[Math.floor(random() * list.length)];

const first = ['Ada', 'Bram', 'Cora', 'Dov', 'Eira', 'Fen', 'Gale', 'Hob', 'Ines', 'Jory', 'Kesh', 'Lio', 'Mave', 'Nils', 'Oona', 'Pell', 'Quin', 'Rhea', 'Sol', 'Tavi'];
const last = ['Ashdown', 'Brine', 'Coldwater', 'Dunmore', 'Embry', 'Fallow', 'Greaves', 'Holloway', 'Ivers', 'Juniper'];
const factions = ['Tidecallers', 'Salt Guard', 'Gullwatch', 'Ember Court', 'Lantern Guild'];
const relations = ['ally', 'enemy', 'friend', 'rival', 'mentor', 'parent', 'employer', 'creditor'];

const names = [];
for (let index = 0; names.length < count; index += 1) {
	const name = `${first[index % first.length]} ${last[Math.floor(index / first.length) % last.length]}${index >= first.length * last.length ? ` ${Math.floor(index / (first.length * last.length)) + 1}` : ''}`;
	names.push(name);
}

fs.mkdirSync(path.join(target, 'Characters'), { recursive: true });
let edgeLines = 0;
names.forEach((name, index) => {
	const lines = ['---', 'type: npc', `role: ${pick(['Smuggler', 'Priest', 'Guard', 'Scholar', 'Merchant', 'Sailor'])}`, `faction: "[[${pick(factions)}]]"`];
	const used = new Set();
	const relationCount = 1 + Math.floor(random() * 2);
	for (let item = 0; item < relationCount; item += 1) {
		const other = names[Math.floor(random() * names.length)];
		const relation = pick(relations);
		if (other === name || used.has(relation)) continue;
		used.add(relation);
		lines.push(`${relation}: "[[${other}]]"`);
		edgeLines += 1;
	}
	lines.push('---', `${name} is character ${index + 1}.`);
	fs.writeFileSync(path.join(target, 'Characters', `${name}.md`), `${lines.join('\n')}\n`);
});
fs.writeFileSync(path.join(target, 'Big map.md'), '# Big map\n\n```relationmap\nheight: 700\n```\n');
console.log(`${names.length} characters, ${edgeLines} relationship lines written (symmetric pairs written twice draw once)`);
