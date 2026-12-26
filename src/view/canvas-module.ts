/**
 * canvas-module.ts — 给拷进来的画布模块(vendor/relationmap/,纯 JS、不许手改)套上类型
 *
 * 插件侧所有对画布模块的引用都从这里走,不直接 import vendor。
 * vendor-canvas.d.ts 只告诉 tsc 那几个模块有哪些导出,签名都写在这里。
 * 类型只写插件用到的那几样,按 2026-12-05 那版(SOURCE.json 里的 commit)的实际返回值写;
 * 网站那边改了签名,同步脚本更新 vendor 之后 tsc 不会报,要靠真 Obsidian 里跑一遍验收脚本兜底。
 */
import { mountCanvas as mountCanvasUntyped } from '../../vendor/relationmap/edit-next/js/canvas-view.js';
import { createStore as createStoreUntyped } from '../../vendor/relationmap/edit-next/js/store.js';
import { readChart as readChartUntyped, writeChart as writeChartUntyped } from '../../vendor/relationmap/edit-next/js/chart-schema.js';
import { arrangeUnplaced as arrangeUnplacedUntyped } from '../../vendor/relationmap/edit-next/js/layout.js';
import { measureNodes as measureNodesUntyped, measureLabels as measureLabelsUntyped } from '../../vendor/relationmap/edit-next/js/scene.js';
import { createMeasure as createMeasureUntyped } from '../../vendor/relationmap/edit-next/js/measure.js';
import { moveNodes as moveNodesUntyped } from '../../vendor/relationmap/edit-next/js/actions.js';
import { settleDrop as settleDropUntyped, standingClashes as standingClashesUntyped } from '../../vendor/relationmap/edit-next/js/placing.js';

export interface ChartNode {
	id: string;
	name: string;
	x: number | null;
	y: number | null;
	avatar?: string | null;
	[key: string]: unknown;
}

export interface ChartEdge {
	source: string;
	target: string;
	label: string;
	bidirectional?: boolean;
	[key: string]: unknown;
}

export interface ChartGroup {
	id: string;
	name: string;
	[key: string]: unknown;
}

export interface Chart {
	nodes: ChartNode[];
	edges: ChartEdge[];
	groups: ChartGroup[];
	meta?: Record<string, unknown>;
	[key: string]: unknown;
}

export interface View { k: number; x: number; y: number }
export interface Point { x: number; y: number }

export interface Store {
	readonly chart: Chart;
	apply(change: (chart: Chart) => Chart, options?: { record?: boolean }): void;
}

/** 画布内部的量尺(量字宽),插件只是原样传来传去 */
export type Measure = { readonly __measure: unique symbol };
export type Boxes = { readonly __boxes: unique symbol };
export type Labels = { readonly __labels: unique symbol };
export type Clashes = { readonly __clashes: unique symbol };

export interface SceneBox { x: number; y: number }
export interface Scene { nodes: Map<string, SceneBox> }

export interface PressEvent {
	event: PointerEvent;
	point: Point;
	world: Point;
}

export interface PressHandler {
	pans: boolean;
	move(press: PressEvent): void;
	up(press: PressEvent): void;
	cancel(): void;
}

export interface MountOptions {
	measure: Measure;
	padding: () => { top: number; right: number; bottom: number; left: number };
	onPress: (press: PressEvent) => PressHandler | null;
}

export interface Canvas {
	readonly view: View;
	readonly scene: Scene;
	fit(): void;
	setView(view: View): void;
	showFirstGlance(): void;
	on(type: 'view', listener: (view: View) => void): void;
	hitAtWorld(world: Point, slack: number): { kind: string; id: string } | null;
	clientFromWorld(x: number, y: number): Point;
	moveNodes(moves: Array<{ id: string; x: number | null; y: number | null }>): void;
	settleNodes(ids: string[]): void;
	raiseNode(id: string): void;
	restoreNodeOrder(id: string): void;
	destroy(): void;
}

export const mountCanvas = mountCanvasUntyped as unknown as (container: HTMLElement, store: Store, options: MountOptions) => Canvas;
export const createStore = createStoreUntyped as unknown as (chart: Chart) => Store;
export const readChart = readChartUntyped as unknown as (json: unknown) => Chart;
export const writeChart = writeChartUntyped as unknown as (chart: Chart) => Record<string, unknown>;
export const arrangeUnplaced = arrangeUnplacedUntyped as unknown as (chart: Chart, boxes: Boxes, options: { aspect: number; labels: Labels }) => Chart;
export const measureNodes = measureNodesUntyped as unknown as (chart: Chart, measure: Measure) => Boxes;
export const measureLabels = measureLabelsUntyped as unknown as (chart: Chart, measure: Measure) => Labels;
export const createMeasure = createMeasureUntyped as unknown as () => Measure;
export const moveNodes = moveNodesUntyped as unknown as (chart: Chart, moves: Array<{ id: string; x: number; y: number }>) => Chart;
export const standingClashes = standingClashesUntyped as unknown as (scene: Scene, nodeId: string) => Clashes;
export const settleDrop = settleDropUntyped as unknown as (scene: Scene, nodeId: string, options: { standing: Clashes }) => SceneBox | null;
