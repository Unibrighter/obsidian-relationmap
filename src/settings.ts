/**
 * settings.ts — 设置页,只放最少的几项。
 * 规矩照官方 Plugin guidelines:只有一节就不加标题,文字用 sentence case,标题用 setHeading。
 *   https://docs.obsidian.md/plugins/releasing/guidelines (2026-12-07 读)
 * 设置存在插件自己的 data.json 里;人物位置不存这里,存在笔记的代码块里(Sync 默认不同步插件数据)。
 */
import { App, PluginSettingTab, Setting } from 'obsidian';
import { DEFAULT_READER_SETTINGS, type ReaderSettings } from './reader/vault-reader.ts';
import type RelationMapPlugin from './main.ts';

export interface RelationMapSettings {
	characterFolders: string;
	groupKeys: string;
	avatarKeys: string;
	/** 头像写的是网址时要不要去取。缺省关:插件运行时不发网络请求 */
	loadWebPortraits: boolean;
}

export const DEFAULT_SETTINGS: RelationMapSettings = {
	characterFolders: 'Characters, NPCs, People',
	groupKeys: DEFAULT_READER_SETTINGS.groupKeys.join(', '),
	avatarKeys: DEFAULT_READER_SETTINGS.avatarKeys.join(', '),
	loadWebPortraits: false,
};

function list(text: string): string[] {
	return text.split(',').map(item => item.trim()).filter(Boolean);
}

export function readerSettingsOf(settings: RelationMapSettings): ReaderSettings {
	return {
		...DEFAULT_READER_SETTINGS,
		characterFolders: list(settings.characterFolders).map(folder => folder.toLowerCase()),
		groupKeys: list(settings.groupKeys),
		avatarKeys: list(settings.avatarKeys),
	};
}

export class RelationMapSettingTab extends PluginSettingTab {
	plugin: RelationMapPlugin;

	constructor(app: App, plugin: RelationMapPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		const save = async (patch: Partial<RelationMapSettings>) => {
			Object.assign(this.plugin.settings, patch);
			await this.plugin.saveSettings();
		};

		new Setting(containerEl)
			.setName('Character folders')
			.setDesc('Notes in these folders are characters, along with notes whose type is character, npc, person or pc. Separate with commas.')
			.addText(text => text.setValue(this.plugin.settings.characterFolders).onChange(value => save({ characterFolders: value })));

		new Setting(containerEl)
			.setName('Group properties')
			.setDesc('Properties that put a character in a group, such as a faction or house, instead of drawing a line.')
			.addText(text => text.setValue(this.plugin.settings.groupKeys).onChange(value => save({ groupKeys: value })));

		new Setting(containerEl)
			.setName('Portrait properties')
			.setDesc('Properties checked for a portrait, in order. Without one, the first image in the note is used, then initials.')
			.addText(text => text.setValue(this.plugin.settings.avatarKeys).onChange(value => save({ avatarKeys: value })));

		new Setting(containerEl)
			.setName('Load portraits from web addresses')
			.setDesc('Off: portraits written as web addresses show initials, and the plugin makes no network requests. Images stored in your vault always show.')
			.addToggle(toggle => toggle.setValue(this.plugin.settings.loadWebPortraits).onChange(value => save({ loadWebPortraits: value })));
	}
}
