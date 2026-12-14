/**
 * avatar-pictures.ts — 库里的头像图 → 小 JPEG data URI
 *
 * 为什么要转:画布模块只放行 data:image、http(s) 和本站路径的头像(scene.js 的 safeImageHref),
 * Obsidian 给本地图片的 vault.getResourcePath 是 app:// 地址,直接给会被当成"没头像"。
 * 转成 data URI 还有一个用处:"在 relationmap.io 打开"要把头像塞进链接里。
 *
 * 做法:vault.readBinary 读出字节 → Blob URL → <img> 解码 → canvas 居中裁成正方形 → JPEG。
 * 不用 getResourcePath + <img>:跨源的 app:// 图画进 canvas 会弄脏画布,toDataURL 直接抛错。
 * Blob URL 和页面同源,不脏。整个过程不出本机,没有网络请求。
 * 按"路径 + 修改时间"缓存,同一张图一个会话只转一次。
 */
import type { App, TFile } from 'obsidian';

export const AVATAR_PIXELS = 128;
const JPEG_QUALITY = 0.82;
const MIME_TYPES: Record<string, string> = {
	png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
	avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp',
};

const cache = new Map<string, Promise<string | null>>();

function decode(url: string): Promise<HTMLImageElement | null> {
	return new Promise((resolve) => {
		const image = new Image();
		image.decoding = 'async';
		image.onload = () => resolve(image);
		image.onerror = () => resolve(null);
		image.src = url;
	});
}

async function convert(app: App, file: TFile): Promise<string | null> {
	const bytes = await app.vault.readBinary(file);
	const type = MIME_TYPES[file.extension.toLowerCase()] ?? 'application/octet-stream';
	const objectUrl = URL.createObjectURL(new Blob([bytes], { type }));
	try {
		const image = await decode(objectUrl);
		if (!image || !image.naturalWidth || !image.naturalHeight) return null;
		const canvas = createEl('canvas');
		canvas.width = AVATAR_PIXELS;
		canvas.height = AVATAR_PIXELS;
		const context = canvas.getContext('2d');
		if (!context) return null;
		// 透明的 PNG 转 JPEG 会变黑底,先铺白
		context.fillStyle = '#FFFFFF';
		context.fillRect(0, 0, AVATAR_PIXELS, AVATAR_PIXELS);
		const side = Math.min(image.naturalWidth, image.naturalHeight);
		const left = (image.naturalWidth - side) / 2;
		// 竖的人像往上取:脸一般在上半截
		const top = image.naturalHeight > image.naturalWidth ? (image.naturalHeight - side) * 0.2 : (image.naturalHeight - side) / 2;
		context.drawImage(image, left, top, side, side, 0, 0, AVATAR_PIXELS, AVATAR_PIXELS);
		return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
	} finally {
		URL.revokeObjectURL(objectUrl);
	}
}

function keyOf(file: TFile): string {
	return `${file.path}\u0000${file.stat.mtime}`;
}

export function loadAvatar(app: App, file: TFile): Promise<string | null> {
	const key = keyOf(file);
	let pending = cache.get(key);
	if (!pending) {
		pending = convert(app, file).catch(() => null);
		cache.set(key, pending);
	}
	return pending;
}
