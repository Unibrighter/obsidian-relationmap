/**
 * main.ts — 插件的生命周期:注册代码块、命令、设置,监听库的变化
 *
 * 这一版插件不发任何网络请求(没有 fetch / requestUrl / 远程 import),"在 relationmap.io 打开"只是用户点了以后
 * 用 window.open 把链接交给系统浏览器。
 */
import { MarkdownRenderChild, Notice, Plugin, TFile, TFolder, normalizePath, type TAbstractFile } from 'obsidian';
import { CODE_BLOCK_LANGUAGE } from './constants.ts';
import { DEFAULT_SETTINGS, RelationMapSettingTab, type RelationMapSettings } from './settings.ts';
import { MapInstance, type InstanceHost } from './view/map-instance.ts';
import { renameLayoutKey } from './block/block-source.ts';
import { transformBlocks } from './block/fence.ts';
import { noteIdOf } from './reader/vault-reader.ts';

/** 停着的图等多久没人接就拆掉。实测重新渲染在写盘后 3–9 ms 内发生,留足余量 */
const PARK_MILLISECONDS = 3000;
const REFRESH_DEBOUNCE_MILLISECONDS = 250;

interface Parked {
	instance: MapInstance;
	timer: number;
	/** true = 块被拿走了(笔记关了、光标进了代码块),没人接就拆;false = 我们自己写盘,等着重新渲染 */
	released: boolean;
}

function normalizedBody(body: string): string {
	return body.split(/\r?\n/).map(line => line.replace(/\s+$/, '')).join('\n').replace(/\n+$/, '');
}

class MapBlockChild extends MarkdownRenderChild {
	private readonly onUnload: () => void;

	constructor(containerEl: HTMLElement, onUnload: () => void) {
		super(containerEl);
		this.onUnload = onUnload;
	}

	onunload(): void {
		this.onUnload();
	}
}

export default class RelationMapPlugin extends Plugin {
	settings: RelationMapSettings = { ...DEFAULT_SETTINGS };
	private readonly parked = new Map<string, Parked>();
	private readonly live = new Set<MapInstance>();
	private readonly attachments = new Map<MapInstance, number>();
	private readonly views = new Map<string, { k: number; x: number; y: number }>();
	private refreshTimer = 0;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addSettingTab(new RelationMapSettingTab(this.app, this));

		this.registerMarkdownCodeBlockProcessor(CODE_BLOCK_LANGUAGE, (source, element, context) => {
			const lineHint = context.getSectionInfo(element)?.lineStart ?? null;
			const instance = this.takeParked(context.sourcePath, source) ?? new MapInstance(this.instanceHost(), source, context.sourcePath, lineHint);
			if (lineHint !== null) instance.lineHint = lineHint;
			instance.sourcePath = context.sourcePath;
			element.appendChild(instance.root);
			this.live.add(instance);
			const attachment = (this.attachments.get(instance) ?? 0) + 1;
			this.attachments.set(instance, attachment);
			context.addChild(new MapBlockChild(element, () => this.release(instance, attachment)));
		});

		this.addCommand({
			id: 'create-cast-map',
			name: 'Create cast map',
			callback: () => { void this.createCastMap(); },
		});
		this.addCommand({
			id: 'open-in-web-editor',
			name: 'Open this note\'s map in the web editor',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				const instance = [...this.live].find(candidate => candidate.sourcePath === file?.path);
				if (!instance) return false;
				if (!checking) void instance.openInWeb();
				return true;
			},
		});

		// 人物笔记改了、删了:重读(元数据缓存更新之后才发 changed,所以读到的是新的)
		this.registerEvent(this.app.metadataCache.on('changed', () => this.scheduleRefresh()));
		this.registerEvent(this.app.metadataCache.on('resolved', () => this.scheduleRefresh()));
		this.registerEvent(this.app.vault.on('delete', () => this.scheduleRefresh()));
		this.registerEvent(this.app.workspace.on('css-change', () => { for (const instance of this.live) instance.syncTheme(); }));
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => { void this.onRename(file, oldPath); }));
	}

	onunload(): void {
		window.clearTimeout(this.refreshTimer);
		for (const instance of this.live) {
			void instance.flush();
			instance.destroy();
		}
		for (const parked of this.parked.values()) {
			window.clearTimeout(parked.timer);
			parked.instance.destroy();
		}
		this.live.clear();
		this.parked.clear();
		this.attachments.clear();
	}

	async loadSettings(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<RelationMapSettings> | null) };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.scheduleRefresh();
	}

	/** 验收脚本用(经 app.plugins.plugins.relationmap 拿) */
	liveInstances(): MapInstance[] {
		return [...this.live];
	}

	private instanceHost(): InstanceHost {
		return {
			app: this.app,
			settings: this.settings,
			version: this.manifest.version,
			expectRerender: (instance, nextBody) => this.park(instance, nextBody, false),
			rememberView: (key, view) => { this.views.set(key, view); },
			recalledView: key => this.views.get(key) ?? null,
		};
	}

	// ─────────────────────────── 停车场 ───────────────────────────

	private parkKey(path: string, body: string): string {
		return `${path}\u0000${normalizedBody(body)}`;
	}

	private park(instance: MapInstance, body: string, released: boolean): void {
		const key = this.parkKey(instance.sourcePath, body);
		const existing = this.parked.get(key);
		if (existing) {
			window.clearTimeout(existing.timer);
			// 同一个键上已经停着另一份、它也不在页面上了:先拆掉,不然被顶掉以后再没人拆它。
			// 阅读视图里关笔记就是这样:看得见的那份和藏着的实时预览那份同一个键,前后脚停进来。
			if (existing.instance !== instance && !this.live.has(existing.instance)) this.retire(existing.instance);
		}
		const timer = window.setTimeout(() => {
			if (this.parked.get(key)?.instance !== instance) return;
			this.parked.delete(key);
			if (released) this.retire(instance);
		}, PARK_MILLISECONDS);
		this.parked.set(key, { instance, timer, released });
	}

	/**
	 * 拆掉一份不再用的图,attachments 里也删掉。
	 * 2026-12-14 在 Obsidian 隔离实例里量:改之前阅读视图开关笔记一次,内存里多留 2 个实例(一个被顶掉没拆、一个拆了但 attachments 还拿着),
	 * Pride and Prejudice 那张图开关 12 次,回收以后堆多 2.1 MB。
	 */
	private retire(instance: MapInstance): void {
		instance.destroy();
		this.attachments.delete(instance);
	}

	private takeParked(path: string, body: string): MapInstance | null {
		const key = this.parkKey(path, body);
		const parked = this.parked.get(key);
		if (!parked || parked.instance.destroyed) return null;
		window.clearTimeout(parked.timer);
		this.parked.delete(key);
		return parked.instance;
	}

	/** 块从页面上拿走了。已经被新的块接走(attachment 变了)就什么都不做 */
	private release(instance: MapInstance, attachment: number): void {
		if (this.attachments.get(instance) !== attachment) return;
		this.live.delete(instance);
		void instance.flush();
		this.park(instance, instance.body, true);
	}

	// ─────────────────────────── 库变了 ───────────────────────────

	private scheduleRefresh(): void {
		window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			for (const instance of this.live) instance.refresh();
		}, REFRESH_DEBOUNCE_MILLISECONDS);
	}

	/**
	 * 笔记改名、移动(移动也是 rename):把所有 relationmap 块的 layout 段里的旧 id 换成新 id,位置跟着人走。
	 * 哪些笔记有块:先看元数据缓存里有没有代码段,有才读全文(不建索引,改名不常发生)。
	 * 人物笔记里的链接由 Obsidian 自己改("Automatically update internal links")。
	 */
	private async onRename(file: TAbstractFile, oldPath: string): Promise<void> {
		let rename: (id: string) => string | null;
		if (file instanceof TFile) {
			if (file.extension !== 'md') return;
			const oldId = noteIdOf(oldPath);
			const newId = noteIdOf(file.path);
			rename = id => (id === oldId ? newId : null);
		} else if (file instanceof TFolder) {
			const oldPrefix = `${oldPath}/`;
			const newPrefix = `${file.path}/`;
			rename = id => (id.startsWith(oldPrefix) ? newPrefix + id.slice(oldPrefix.length) : null);
		} else {
			return;
		}
		// 拖完还没写盘的位置先写掉,免得改名之后又按旧 id 写一遍
		await Promise.all([...this.live].map(instance => instance.flush()));
		for (const candidate of this.app.vault.getMarkdownFiles()) {
			const sections = this.app.metadataCache.getFileCache(candidate)?.sections ?? [];
			if (!sections.some(section => section.type === 'code')) continue;
			const text = await this.app.vault.cachedRead(candidate);
			if (!text.includes(CODE_BLOCK_LANGUAGE)) continue;
			if (transformBlocks(text, CODE_BLOCK_LANGUAGE, body => renameLayoutKey(body, rename)) === null) continue;
			await this.app.vault.process(candidate, current => transformBlocks(current, CODE_BLOCK_LANGUAGE, body => renameLayoutKey(body, rename)) ?? current);
		}
		this.scheduleRefresh();
	}

	// ─────────────────────────── 命令 ───────────────────────────

	private async createCastMap(): Promise<void> {
		const folder = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? '');
		const base = folder.isRoot() ? '' : `${folder.path}/`;
		let path = normalizePath(`${base}Cast map.md`);
		for (let index = 2; this.app.vault.getAbstractFileByPath(path); index += 1) path = normalizePath(`${base}Cast map ${index}.md`);
		const file = await this.app.vault.create(path, '```relationmap\n```\n');
		await this.app.workspace.getLeaf(false).openFile(file);
		new Notice('Cast map created. Drag people to arrange them; positions are saved in the note.');
	}
}
