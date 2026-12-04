/// <reference lib="dom" />
/// <reference types="vite/client" />
// Renderer test page. Every mark type on mock data, in light and dark.
//   /tests/e2e/render-page/index.html                     gallery
//   ?case=bar&theme=dark                                  one chart, for screenshots
//   ?case=perf                                            10k marks, for the perf test
// Run it with `pnpm dev` and open the path above; the e2e specs start their own server.

import '../../../src/ui/theme/tokens.css';
import '../../../src/ui/theme/base.css';
import './page.css';
import {
    buildScene,
    canvasMeasure,
    createChart,
    toSVG,
    type Chart,
    type ChartTheme,
    type MarkKey,
    type Scene,
} from '../../../src/render/index.ts';
import { perfCase, renderCases, type RenderCase } from '../../../src/render/fixtures.ts';
import { chartTheme } from '../../../src/ui/canvas/theme.ts';

const params = new URLSearchParams(location.search);
const mode = params.get('theme') === 'dark' ? 'dark' : 'light';
const only = params.get('case');
const width = Number(params.get('w') ?? 720);
const height = Number(params.get('h') ?? 440);

const root = document.getElementById('root')!;
const charts = new Map<string, { chart: Chart; c: RenderCase }>();

function card(c: RenderCase, theme: ChartTheme, size: { width: number; height: number }) {
    const el = document.createElement('section');
    el.className = 'card';
    el.dataset.case = c.id;
    const head = document.createElement('header');
    const h = document.createElement('h2');
    h.textContent = c.title;
    head.append(h);
    const body = document.createElement('div');
    body.className = 'card-body';
    const plot = document.createElement('div');
    plot.className = 'plot';
    plot.dataset.testid = `plot-${c.id}`;
    const legend = document.createElement('aside');
    legend.className = 'legend';
    body.append(plot, legend);
    el.append(head, body);
    root.append(el);

    const status = document.createElement('p');
    status.className = 'status';
    const chart = createChart(plot, {
        theme,
        onSelectionChange: (keys) => {
            status.textContent = keys.length ? `${keys.length} selected` : '';
        },
    });
    head.append(status);
    const scene = chart.render(c.layout, c.rows, c.encoding, size);
    renderLegend(legend, scene, c, chart);
    charts.set(c.id, { chart, c });
}

/** HTML legend; hovering an entry highlights its marks, like a legend highlight action. */
function renderLegend(el: HTMLElement, scene: Scene, c: RenderCase, chart: Chart) {
    el.replaceChildren();
    for (const lg of scene.legends) {
        const title = document.createElement('h3');
        title.textContent = lg.title;
        const list = document.createElement('ul');
        for (const e of lg.entries) {
            const li = document.createElement('li');
            const sw = document.createElement('span');
            sw.className = 'swatch';
            sw.style.background = e.color;
            if (e.symbol) sw.dataset.symbol = e.symbol;
            const label = document.createElement('span');
            label.textContent = e.label;
            li.append(sw, label);
            if (lg.kind === 'categorical') {
                const field = c.encoding.color?.field ?? c.encoding.shape?.field ?? '';
                li.addEventListener('pointerenter', () =>
                    chart.setHighlight(keysWhere(scene, c, field, e.value)),
                );
                li.addEventListener('pointerleave', () => chart.setHighlight([]));
            }
            list.append(li);
        }
        el.append(title, list);
    }
}

function keysWhere(scene: Scene, c: RenderCase, field: string, value: unknown): MarkKey[] {
    return scene.marks.filter((m) => c.rows[m.row][field] === value).map((m) => m.key);
}

async function main() {
    // chartTheme reads the rule and shadow tokens of the theme on <html>
    document.documentElement.dataset.theme = mode;
    await document.fonts.ready;
    const theme = chartTheme(mode);
    document.body.dataset.mode = only ? 'single' : 'gallery';

    if (only) {
        const c = only === 'perf' ? perfCase() : renderCases().find((x) => x.id === only);
        if (!c) throw new Error(`Unknown case ${only}`);
        card(c, theme, { width, height });
    } else {
        const bar = document.createElement('div');
        bar.className = 'toolbar';
        const h1 = document.createElement('h1');
        h1.textContent = 'Renderer';
        const toggle = document.createElement('a');
        toggle.href = `?theme=${mode === 'dark' ? 'light' : 'dark'}`;
        toggle.textContent = mode === 'dark' ? 'Light' : 'Dark';
        bar.append(h1, toggle);
        root.append(bar);
        for (const c of renderCases()) card(c, theme, { width: 560, height: 380 });
    }
    document.body.dataset.ready = 'true';
}

// Hooks for the e2e specs.
declare global {
    interface Window {
        __render: typeof api;
    }
}
const api = {
    charts,
    scene: (id: string) => charts.get(id)?.chart.scene ?? null,
    svg: (id: string) => {
        const s = charts.get(id)?.chart.scene;
        return s ? toSVG(s) : '';
    },
    /** Time buildScene for a case, in ms (median of `runs`). */
    timeBuild(id: string, runs = 5) {
        const entry = charts.get(id)!;
        const measure = canvasMeasure();
        const times: number[] = [];
        for (let i = 0; i < runs; i++) {
            const t0 = performance.now();
            buildScene(entry.c.layout, entry.c.rows, entry.c.encoding, {
                theme: chartTheme(mode),
                size: entry.chart.scene!,
                measureText: measure,
            });
            times.push(performance.now() - t0);
        }
        return times.sort((a, b) => a - b)[Math.floor(runs / 2)];
    },
    /**
     * Drives `frames` animation frames. Each frame moves the hover to another mark and,
     * every 10th frame, toggles a highlight (which repaints every mark). Returns the
     * frame intervals and the work per frame, in ms.
     */
    async frameStats(id: string, frames = 120) {
        const { chart } = charts.get(id)!;
        const scene = chart.scene!;
        const r = chart.renderer;
        const work: number[] = [];
        const intervals: number[] = [];
        let prev = performance.now();
        for (let i = 0; i < frames; i++) {
            await new Promise<void>((resolve) =>
                requestAnimationFrame((now) => {
                    intervals.push(now - prev);
                    prev = now;
                    const t0 = performance.now();
                    const m = scene.marks[(i * 7919) % scene.marks.length];
                    const x = m.bounds.x + m.bounds.width / 2;
                    const y = m.bounds.y + m.bounds.height / 2;
                    const hit = r.hitTest(x, y);
                    r.setState({ hover: hit?.mark?.key ?? null });
                    if (i % 10 === 0)
                        r.setState(
                            {
                                highlight:
                                    i % 20 === 0
                                        ? scene.marks.slice(0, 2000).map((mk) => mk.key)
                                        : [],
                            },
                            { instant: true },
                        );
                    work.push(performance.now() - t0);
                    resolve();
                }),
            );
        }
        return { work, intervals: intervals.slice(1) };
    },
    /**
     * Worst-case highlight: every mark but one is picked, so the dimmed layer is blitted
     * and 9,999 marks are redrawn on top. In ms (median).
     */
    timeWorstHighlight(id: string, runs = 9) {
        const { chart } = charts.get(id)!;
        const scene = chart.scene!;
        const almostAll = scene.marks.slice(1).map((m) => m.key);
        const times: number[] = [];
        for (let i = 0; i < runs; i++) {
            const t0 = performance.now();
            chart.renderer.setState({ selection: i % 2 ? [] : almostAll }, { instant: true });
            times.push(performance.now() - t0);
        }
        chart.renderer.setState({ selection: [] }, { instant: true });
        return times.sort((a, b) => a - b)[Math.floor(runs / 2)];
    },
    /** A first draw of a new scene, which paints every mark into the cached layer. In ms. */
    timeColdDraw(id: string, runs = 5) {
        const { chart } = charts.get(id)!;
        const scene = chart.scene!;
        const times: number[] = [];
        for (let i = 0; i < runs; i++) {
            const fresh = { ...scene };
            const t0 = performance.now();
            chart.renderer.draw(fresh);
            times.push(performance.now() - t0);
        }
        return times.sort((a, b) => a - b)[Math.floor(runs / 2)];
    },
};
window.__render = api;

void main();
