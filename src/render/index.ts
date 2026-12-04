// render: pane layout + rows + encoding → scene graph → Canvas or SVG (architecture.md §4.6).

export { buildScene } from './scene.ts';
export { fromPaneGrid, type RenderInput } from './compiled.ts';
export { drawCanvas, drawScene, drawHover, targetAlpha, marksForKey } from './canvas.ts';
export { toSVG, toSVG as sceneToSvg } from './svg.ts';
export { buildHitIndex, type Hit, type HitIndex } from './hit.ts';
export { createCanvasRenderer, type Renderer, type RendererOptions } from './renderer.ts';
export {
    createChart,
    canvasMeasure,
    type Chart,
    type ChartOptions,
    type SceneOverlay,
} from './chart.ts';
export { approxMeasure, formatValue } from './format.ts';
export { SYMBOLS } from './color.ts';
export type * from './types.ts';
