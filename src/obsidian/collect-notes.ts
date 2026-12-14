/**
 * collect-notes.ts — 从 Obsidian 的元数据缓存里取出读库适配器要的东西(这一层不做判断,判断全在 reader/)
 *
 * 用到的 API(npm obsidian 的 obsidian.d.ts):
 *   metadataCache.getFileCache(file)            frontmatter、embeds
 *   getAllTags(cache)                           正文和 frontmatter 的标签
 *   metadataCache.getFirstLinkpathDest(l, src)  和用户点链接时去的是同一篇
 * 全部是内存里的缓存,不读文件,所以每次重画都可以整库过一遍(100 人的库实测见 README)。
 */
import { getAllTags, type App } from 'obsidian';
import type { NoteRecord, ReaderHost } from '../reader/vault-reader.ts';

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;

export function collectNotes(app: App): NoteRecord[] {
	return app.vault.getMarkdownFiles().map((file) => {
		const cache = app.metadataCache.getFileCache(file);
		const embed = cache?.embeds?.find(item => IMAGE_EXTENSIONS.test(item.link.split('|')[0] ?? ''));
		return {
			path: file.path,
			basename: file.basename,
			frontmatter: cache?.frontmatter ?? null,
			tags: cache ? getAllTags(cache) ?? [] : [],
			firstImageEmbed: embed ? embed.link : null,
		};
	});
}

export function readerHostFor(app: App): ReaderHost {
	return {
		resolveLink(linkText, sourcePath) {
			return app.metadataCache.getFirstLinkpathDest(linkText, sourcePath)?.path ?? null;
		},
	};
}
