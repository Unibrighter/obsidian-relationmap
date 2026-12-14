/**
 * map-instance.ts — 一个 ```relationmap 块画出来的那张图:读库、画、拖、点人开笔记、写回位置
 *
 * 画布本身是 relationmap.io 新编辑器的模块(vendor/relationmap/,不改),这里是插件这一侧的胶水。
 *
 * 位置写回代码块,不存插件数据(实测见 README "Why positions live in the note"):
 *   2026-12-07 在 Obsidian 1.15.1(安装器 1.8.10,macOS)隔离实例里量:写回一次,代码块处理器一定会被重新调用(阅读视图 9 ms 后、
 *   实时预览 3–4 ms 后),旧元素和新元素在同一批 DOM 变动里换掉,150 帧里没有一帧是空的,滚动位置不变。
 *   会丢的只有画布自己的状态(缩放、平移)。所以写盘前先把这张图"停"在 main.ts 的停车场,
 *   新的处理器调用拿到一模一样的块内文字时直接把原来的 DOM 和状态接过去:不重建、不闪、缩放不丢。
 */
import { Keymap, Notice, setIcon, TFile, type App } from 'obsidian';
import {
	mountCanvas, createStore, readChart, writeChart, arrangeUnplaced, measureNodes, measureLabels, createMeasure,
	moveNodes as moveNodesAction, settleDrop, standingClashes,
	type Canvas, type Chart, type ChartNode, type PressEvent, type PressHandler, type Store, type View,
} from './canvas-module.ts';
import { CODE_BLOCK_LANGUAGE, WRITE_BACK_DELAY_MILLISECONDS } from '../constants.ts';
import { parseBlockSource, writeLayout, type Position } from '../block/block-source.ts';
import { replaceBlockBody, findFencedBlocks } from '../block/fence.ts';
import { readVault, type ReadPerson } from '../reader/vault-reader.ts';
import { collectNotes, readerHostFor } from '../obsidian/collect-notes.ts';
import { readerSettingsOf, type RelationMapSettings } from '../settings.ts';
import { loadAvatar } from './avatar-pictures.ts';
import { buildWebLink } from '../share/web-link.ts';
import { CANVAS_STYLE } from './canvas-style.ts';

export const DEFAULT_HEIGHT = 480;

/**
 * 画布样式装进 shadow root。用可构造样式表(adoptedStyleSheets),不往页面里插 <style>:
 * 样式只作用在这个 shadow root 里,不碰 Obsidian 和别的插件。
 * 支持度(MDN BCD 8.1.12,2026-12-03 版):Chrome / Android WebView 73、Safari / iOS Safari 16.4。
 *   https://developer.mozilla.org/en-US/docs/Web/API/ShadowRoot/adoptedStyleSheets#browser_compatibility
 * 桌面版 Electron 一定有;更老的 iOS 退回 <style>(也只在 shadow root 里)。所有图共用一张表。
 */
let sharedCanvasSheet: CSSStyleSheet | null = null;
function adoptCanvasStyle(shadow: ShadowRoot): void {
	if ('adoptedStyleSheets' in shadow && typeof CSSStyleSheet.prototype.replaceSync === 'function') {
		if (!sharedCanvasSheet) {
			sharedCanvasSheet = new CSSStyleSheet();
			sharedCanvasSheet.replaceSync(CANVAS_STYLE);
		}
		shadow.adoptedStyleSheets = [sharedCanvasSheet];
		return;
	}
	// 只装在本插件自己的 shadow root 里,作用不到页面
	const style = shadow.ownerDocument.createElement('style');
	style.textContent = CANVAS_STYLE;
	shadow.append(style);
}
const CLICK_DISTANCE = 4;               // 按下到松手挪了不到这么多屏幕像素,算点一下(开笔记)
const TOUCH_NODE_SLACK = 6;             // 和网站编辑器 gestures.js 的 TOUCH_SLACK.node 相同

export interface InstanceHost {
	app: App;
	settings: RelationMapSettings;
	version: string;
	/** 写盘之前调:把这张图按"写完之后的块内文字"停好,等重新渲染时接回去 */
	expectRerender(instance: MapInstance, nextBody: string): void;
	/** 记下这张图的视图,块被改了重建时还原 */
	rememberView(key: string, view: { k: number; x: number; y: number }): void;
	recalledView(key: string): { k: number; x: number; y: number } | null;
}

export class MapInstance {
	readonly root: HTMLDivElement;
	body: string;
	sourcePath: string;
	lineHint: number | null;
	destroyed = false;

	private readonly host: InstanceHost;
	private readonly canvasHost: HTMLDivElement;
	private readonly surface: HTMLDivElement;
	private readonly status: HTMLDivElement;
	private readonly measure = createMeasure();
	private store: Store | null = null;
	private canvas: Canvas | null = null;
	private people = new Map<string, ReadPerson>();
	private readSignature = '';
	private writeTimer = 0;
	private writePending = false;
	private avatarRequest = 0;
	/** 首次画出来花了多久(毫秒),验收用;README 里的数字从这里来 */
	firstRenderMilliseconds = 0;

	constructor(host: InstanceHost, source: string, sourcePath: string, lineHint: number | null) {
		this.host = host;
		this.body = source;
		this.sourcePath = sourcePath;
		this.lineHint = lineHint;
		this.root = createDiv({ cls: 'relationmap-block' });
		const options = parseBlockSource(source);
		this.root.setCssProps({ '--relationmap-height': `${options.height ?? DEFAULT_HEIGHT}px` });
		this.canvasHost = this.root.createDiv({ cls: 'relationmap-canvas' });
		// 画布放进 shadow root,原因见 canvas-style.ts 开头
		const shadow = this.canvasHost.attachShadow({ mode: 'open' });
		adoptCanvasStyle(shadow);
		this.surface = createDiv({ cls: 'relationmap-surface' });
		shadow.append(this.surface);
		this.syncTheme();
		this.status = this.root.createDiv({ cls: 'relationmap-status' });
		this.buildToolbar();
		// 不按 Ctrl / ⌘ 的滚轮交还给笔记滚动(画布模块的滚轮一律缩放,放进笔记里会把页面卡住);
		// 触控板捏合在 Chromium 里报成带 ctrlKey 的 wheel,照样缩放
		this.canvasHost.addEventListener('wheel', (event) => {
			if (!event.ctrlKey && !event.metaKey) event.stopPropagation();
		}, { capture: true });
		// 看得见了才画:阅读视图里,藏着的实时预览编辑器也会把同一个块渲染一份(display: none),
		// 100 人第一次自动排版一份要 200 ms 左右,两份就是两倍(2026-12-07 实测)。
		// ResizeObserver 的回调在布局之后、绘制之前,第一帧就画好,不会先闪一下空框。
		this.visibilityObserver = new ResizeObserver(() => {
			if (this.store || this.destroyed || !this.root.clientWidth || !this.root.clientHeight) return;
			this.visibilityObserver?.disconnect();
			this.visibilityObserver = null;
			const started = performance.now();
			this.render();
			this.firstRenderMilliseconds = performance.now() - started;
		});
		this.visibilityObserver.observe(this.root);
	}

	private visibilityObserver: ResizeObserver | null = null;

	/** 明暗主题切换时调(main.ts 听 workspace 的 css-change)。主题类 Obsidian 每个窗口的 body 上都有,用 activeDocument(审核规则 prefer-active-doc) */
	syncTheme(): void {
		this.canvasHost.toggleClass('is-dark', activeDocument.body.hasClass('theme-dark'));
	}

	get viewKey(): string {
		return `${this.sourcePath}\u0000${this.lineHint ?? -1}`;
	}

	private buildToolbar(): void {
		const toolbar = this.root.createDiv({ cls: 'relationmap-toolbar' });
		const button = (icon: string, label: string, onClick: () => void) => {
			const element = toolbar.createEl('button', { cls: 'clickable-icon relationmap-button', attr: { 'aria-label': label, type: 'button' } });
			setIcon(element, icon);
			element.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); onClick(); });
			return element;
		};
		button('maximize', 'Fit map', () => this.canvas?.fit());
		button('external-link', 'Open in relationmap.io', () => { void this.openInWeb(); });
	}

	// ─────────────────────────── 读库 ───────────────────────────

	private readFromVault(): { chart: Chart; signature: string; people: ReadPerson[]; options: ReturnType<typeof parseBlockSource> } {
		const options = parseBlockSource(this.body);
		const title = options.title ?? (this.sourcePath.split('/').pop() ?? '').replace(/\.md$/i, '');
		const result = readVault(collectNotes(this.host.app), readerHostFor(this.host.app), {
			title, from: options.from, where: options.where, layout: new Map(), settings: readerSettingsOf(this.host.settings),
		});
		// 位置单独并进去:签名只看人和线,拖动不算"图变了"
		const signature = JSON.stringify([result.chart, result.people, this.host.settings.loadWebPortraits]);
		for (const node of result.chart.nodes) {
			const avatar = result.people.find(person => person.id === node.id)?.avatar;
			if (avatar?.kind === 'url' && this.host.settings.loadWebPortraits) node.avatar = avatar.value;
		}
		return { chart: readChart(result.chart), signature, people: result.people, options };
	}

	private withPositions(chart: Chart, positions: Map<string, Position>): Chart {
		const nodes = chart.nodes.map((node: ChartNode) => {
			const position = positions.get(node.id);
			return position ? { ...node, x: position.x, y: position.y } : node;
		});
		const placed = { ...chart, nodes };
		const width = this.surface.clientWidth || 700;
		const height = this.surface.clientHeight || DEFAULT_HEIGHT;
		return arrangeUnplaced(placed, measureNodes(placed, this.measure), { aspect: width / height, labels: measureLabels(placed, this.measure) });
	}

	private render(): void {
		const { chart, signature, people, options } = this.readFromVault();
		this.readSignature = signature;
		this.people = new Map(people.map(person => [person.id, person]));
		const withAvatars = this.withCachedAvatars(chart);
		const placed = this.withPositions(withAvatars, options.layout);
		this.store = createStore(placed);
		this.canvas = mountCanvas(this.surface, this.store, {
			measure: this.measure,
			padding: () => ({ top: 44, right: 16, bottom: 28, left: 16 }),
			onPress: (press: PressEvent) => this.onPress(press),
		});
		const recalled = this.host.recalledView(this.viewKey);
		if (recalled) this.canvas.setView(recalled);
		this.canvas.on('view', (view: View) => this.host.rememberView(this.viewKey, view));
		this.updateStatus();
		this.requestAvatars();
	}

	/** 库里有东西变了(元数据缓存 changed / 删除 / 改名之后):人和线变了才重画,位置用画布上现在的 */
	refresh(): void {
		if (this.destroyed || !this.store) return;
		const { chart, signature, people } = this.readFromVault();
		if (signature === this.readSignature) return;
		this.readSignature = signature;
		this.people = new Map(people.map(person => [person.id, person]));
		const current = new Map<string, Position>();
		for (const node of this.store.chart.nodes) if (node.x !== null && node.y !== null) current.set(node.id, { x: node.x, y: node.y });
		const wasEmpty = this.store.chart.nodes.length === 0;
		const next = this.withPositions(this.withCachedAvatars(chart), current);
		// apply 不是 load:load 会重新取景(canvas-view.js 里 source === 'load' 时 showFirstGlance)
		this.store.apply(() => next, { record: false });
		// 打开时元数据还没索引完(空图),现在有人了:重新取景
		if (wasEmpty) this.canvas?.showFirstGlance();
		this.updateStatus();
		this.requestAvatars();
	}

	private updateStatus(): void {
		if (!this.store) return;
		const { nodes, edges } = this.store.chart;
		this.root.toggleClass('is-empty', nodes.length === 0);
		this.status.setText(nodes.length === 0
			? 'No characters found. Give a note the property type: character, or add from: "Folder" to this block.'
			: `${nodes.length} ${nodes.length === 1 ? 'character' : 'characters'} · ${edges.length} ${edges.length === 1 ? 'relationship' : 'relationships'}`);
	}

	// ─────────────────────────── 头像 ───────────────────────────

	private avatarFileOf(id: string): TFile | null {
		const avatar = this.people.get(id)?.avatar;
		if (!avatar || avatar.kind !== 'vault') return null;
		const file = this.host.app.vault.getFileByPath(avatar.value);
		return file instanceof TFile ? file : null;
	}

	private readyAvatars = new Map<string, string>();

	private withCachedAvatars(chart: Chart): Chart {
		const nodes = chart.nodes.map((node: ChartNode) => {
			const file = this.avatarFileOf(node.id);
			const ready = file ? this.readyAvatars.get(`${file.path}\u0000${file.stat.mtime}`) : undefined;
			return ready ? { ...node, avatar: ready } : node;
		});
		return { ...chart, nodes };
	}

	/** 没转好的头像在后台转,转好一批画一次。先画首字母,不让整张图等图片 */
	private requestAvatars(): void {
		const request = ++this.avatarRequest;
		const pending: Array<Promise<void>> = [];
		for (const id of this.people.keys()) {
			const file = this.avatarFileOf(id);
			if (!file) continue;
			const key = `${file.path}\u0000${file.stat.mtime}`;
			if (this.readyAvatars.has(key)) continue;
			pending.push(loadAvatar(this.host.app, file).then((dataUri) => { if (dataUri) this.readyAvatars.set(key, dataUri); }));
		}
		if (!pending.length) return;
		void Promise.all(pending).then(() => {
			if (request !== this.avatarRequest || this.destroyed || !this.store) return;
			this.store.apply((chart: Chart) => this.withCachedAvatars(chart), { record: false });
		});
	}

	// ─────────────────────────── 拖、点 ───────────────────────────

	private onPress({ event, world }: PressEvent): PressHandler | null {
		if (!this.canvas || !this.store) return null;
		const slack = event.pointerType === 'mouse' ? 0 : TOUCH_NODE_SLACK;
		const hit = this.canvas.hitAtWorld(world, slack);
		if (!hit || hit.kind !== 'node') return null;
		const id = hit.id;
		const box = this.canvas.scene.nodes.get(id);
		if (!box) return null;
		const canvas = this.canvas;
		const store = this.store;
		const offset = { x: world.x - box.x, y: world.y - box.y };
		const start = { x: event.clientX, y: event.clientY };
		const standing = standingClashes(canvas.scene, id);
		let dragging = false;
		return {
			pans: false,
			move: ({ event: moveEvent, world: moveWorld }: PressEvent) => {
				if (!dragging && Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) < CLICK_DISTANCE) return;
				if (!dragging) { dragging = true; canvas.raiseNode(id); }
				canvas.moveNodes([{ id, x: moveWorld.x - offset.x, y: moveWorld.y - offset.y }]);
			},
			up: ({ event: upEvent }: PressEvent) => {
				if (!dragging) { void this.openNote(id, upEvent); return; }
				// 压到别人就挪到最近的空位(和网站编辑器同一个函数)
				const settled = settleDrop(canvas.scene, id, { standing }) ?? box;
				const x = Math.round(settled.x);
				const y = Math.round(settled.y);
				canvas.moveNodes([{ id, x, y }]);
				canvas.restoreNodeOrder(id);
				store.apply((chart: Chart) => moveNodesAction(chart, [{ id, x, y }]));
				canvas.settleNodes([id]);
				this.scheduleWrite();
			},
			cancel: () => {
				const node = store.chart.nodes.find((item: ChartNode) => item.id === id);
				if (node) canvas.moveNodes([{ id, x: node.x, y: node.y }]);
				canvas.restoreNodeOrder(id);
			},
		};
	}

	private async openNote(id: string, event: PointerEvent): Promise<void> {
		const person = this.people.get(id);
		if (!person) return;
		await this.host.app.workspace.openLinkText(person.path, this.sourcePath, Keymap.isModEvent(event));
	}

	// ─────────────────────────── 写回位置 ───────────────────────────

	private scheduleWrite(): void {
		window.clearTimeout(this.writeTimer);
		this.writePending = true;
		this.writeTimer = window.setTimeout(() => { void this.writePositions(); }, WRITE_BACK_DELAY_MILLISECONDS);
	}

	/** 现在画布上每个人的位置,按图里的先后 */
	private currentPositions(): Array<[string, Position]> {
		if (!this.store) return [];
		return this.store.chart.nodes
			.filter((node: ChartNode) => node.x !== null && node.y !== null)
			.map((node: ChartNode): [string, Position] => [node.id, { x: node.x ?? 0, y: node.y ?? 0 }]);
	}

	async writePositions(): Promise<boolean> {
		window.clearTimeout(this.writeTimer);
		this.writePending = false;
		if (this.destroyed || !this.store) return false;
		const file = this.host.app.vault.getFileByPath(this.sourcePath);
		if (!(file instanceof TFile)) return false;
		const previousBody = this.body;
		const nextBody = writeLayout(previousBody, this.currentPositions());
		if (nextBody === previousBody) return true;
		this.host.expectRerender(this, nextBody);
		this.body = nextBody;
		const written = this.writeThroughEditor(file, previousBody, nextBody) || await this.writeThroughVault(file, previousBody, nextBody);
		if (!written) {
			this.body = previousBody;
			new Notice('Could not save positions: the map block changed while you were dragging.');
		}
		return written;
	}

	/**
	 * 这篇笔记正开在编辑器里(源码 / 实时预览):走 Editor API,光标、选区、折叠都不丢
	 * (官方 Plugin guidelines:"Prefer the Editor API instead of Vault.modify to the active file")。
	 */
	private writeThroughEditor(file: TFile, previousBody: string, nextBody: string): boolean {
		for (const leaf of this.host.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view as unknown as { file?: TFile; getMode?: () => string; editor?: EditorLike };
			if (view.file?.path !== file.path || view.getMode?.() !== 'source' || !view.editor) continue;
			const editor = view.editor;
			const text = editor.getValue();
			const replaced = replaceBlockBody(text, CODE_BLOCK_LANGUAGE, previousBody, nextBody, this.lineHint);
			if (replaced === null) return false;
			const block = findFencedBlocks(text, CODE_BLOCK_LANGUAGE)
				.filter(candidate => candidate.body.replace(/\s+$/gm, '') === previousBody.replace(/\s+$/gm, ''))
				.sort((left, right) => Math.abs(left.openLine - (this.lineHint ?? 0)) - Math.abs(right.openLine - (this.lineHint ?? 0)))[0];
			if (!block) return false;
			const lines = text.split('\n');
			const from = { line: block.openLine + 1, ch: 0 };
			const to = { line: block.closeLine - 1, ch: (lines[block.closeLine - 1] ?? '').length };
			const replacement = nextBody.split('\n').map(line => block.prefix + line).join('\n');
			if (block.closeLine - 1 < block.openLine + 1) editor.replaceRange(`${replacement}\n`, from, from);
			else editor.replaceRange(replacement, from, to);
			return true;
		}
		return false;
	}

	private async writeThroughVault(file: TFile, previousBody: string, nextBody: string): Promise<boolean> {
		let written = false;
		await this.host.app.vault.process(file, (text) => {
			const replaced = replaceBlockBody(text, CODE_BLOCK_LANGUAGE, previousBody, nextBody, this.lineHint);
			written = replaced !== null;
			return replaced ?? text;
		});
		return written;
	}

	// ─────────────────────────── 在网页打开 ───────────────────────────

	async openInWeb(): Promise<string | null> {
		if (!this.store) return null;
		try {
			const link = await buildWebLink(writeChart(this.store.chart), this.host.version);
			if (link.droppedAvatars) new Notice(`Portraits were left out so the map fits in a link (${link.droppedAvatars} removed).`);
			window.open(link.url);
			return link.url;
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'Could not build the link.');
			return null;
		}
	}

	/** 验收脚本和命令用:不开浏览器,只给链接 */
	async webLink(): Promise<string | null> {
		if (!this.store) return null;
		return (await buildWebLink(writeChart(this.store.chart), this.host.version)).url;
	}

	get chart(): Chart | null {
		return this.store ? this.store.chart : null;
	}

	get view(): { k: number; x: number; y: number } | null {
		return this.canvas ? this.canvas.view : null;
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		window.clearTimeout(this.writeTimer);
		this.visibilityObserver?.disconnect();
		this.canvas?.destroy();
		this.root.remove();
	}

	/** 有没写盘的位置就马上写(插件卸载、笔记关闭前) */
	async flush(): Promise<void> {
		if (this.writePending) await this.writePositions();
	}
}

interface EditorLike {
	getValue(): string;
	replaceRange(text: string, from: { line: number; ch: number }, to?: { line: number; ch: number }): void;
}
