/**
 * web-link.ts — 图 → "在 relationmap.io 打开"的链接
 *
 * 格式照网站编辑器 public/edit/js/external-open.js:#data=<base64url(gzip(UTF-8 JSON))>,解压后上限 1 MB。
 * 用 hash 不用 query:浏览器不把 hash 发给服务器;编辑器 head 里的脚本赶在统计脚本之前把它从地址栏收走。
 * 查询串里的 UTM 不受影响。
 *
 * CompressionStream('gzip'):Chrome 80 / Safari 16.4 起有,
 *   https://github.com/mdn/browser-compat-data/blob/main/api/CompressionStream.json (2026-12-07 查)
 *   没有它就不压缩,编辑器也认没压缩的 base64url JSON。
 *
 * 只在用户点按钮时生成、用 window.open 交给系统浏览器;插件自己不发任何请求。
 */
import {
	UTM_CAMPAIGN_OPEN_IN_WEB, UTM_MEDIUM, UTM_SOURCE, WEB_EDITOR_URL, WEB_LINK_AVATAR_BUDGET_BYTES, WEB_LINK_MAXIMUM_BYTES,
} from '../constants.ts';

export interface WebLink {
	url: string;
	jsonBytes: number;
	droppedAvatars: number;
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let index = 0; index < bytes.length; index += chunk) {
		binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
	if (typeof CompressionStream !== 'function') return bytes;
	const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** chart 是 writeChart 写出来的 v1.2 JSON。本地头像(data URI)总量超预算就全去掉。 */
export async function buildWebLink(chart: Record<string, unknown>, pluginVersion: string): Promise<WebLink> {
	const nodes = Array.isArray(chart.nodes) ? (chart.nodes as Array<Record<string, unknown>>) : [];
	const inlineAvatarBytes = nodes.reduce((total, node) => total + (typeof node.avatar === 'string' && node.avatar.startsWith('data:') ? node.avatar.length : 0), 0);
	let droppedAvatars = 0;
	let outgoing = chart;
	if (inlineAvatarBytes > WEB_LINK_AVATAR_BUDGET_BYTES) {
		outgoing = {
			...chart,
			nodes: nodes.map((node) => {
				if (typeof node.avatar !== 'string' || !node.avatar.startsWith('data:')) return node;
				droppedAvatars += 1;
				const { avatar: _dropped, ...rest } = node;
				return rest;
			}),
		};
	}
	const meta = (outgoing.meta && typeof outgoing.meta === 'object' ? outgoing.meta : {}) as Record<string, unknown>;
	// 让网站认得出插件来的图;编辑器原样带着不认识的 meta 键
	outgoing = { ...outgoing, meta: { ...meta, generator: `relationmap-obsidian@${pluginVersion}` } };
	const json = new TextEncoder().encode(JSON.stringify(outgoing));
	if (json.length > WEB_LINK_MAXIMUM_BYTES) throw new Error(`The map is ${Math.ceil(json.length / 1024)} KB, more than a link can carry (1 MB).`);
	const payload = toBase64Url(await gzip(json));
	const parameters = new URLSearchParams({
		utm_source: UTM_SOURCE, utm_medium: UTM_MEDIUM, utm_campaign: UTM_CAMPAIGN_OPEN_IN_WEB, utm_content: pluginVersion,
	});
	return { url: `${WEB_EDITOR_URL}?${parameters.toString()}#data=${payload}`, jsonBytes: json.length, droppedAvatars };
}
