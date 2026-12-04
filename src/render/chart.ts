// An interactive chart in a DOM element: canvas, tooltip, hover, select and highlight.
// The UI (src/ui/canvas, #19) owns where selection lives; this only reports changes.

import { hitAnnotation } from './analytics/draw.ts';
import { createCanvasRenderer, type Renderer } from './renderer.ts';
import { buildScene } from './scene.ts';
import type {
    ChartTheme,
    MarkKey,
    MeasureText,
    PaneLayout,
    RenderEncoding,
    Row,
    Scene,
    SceneAnnotation,
    SceneMark,
    Size,
    TooltipRow,
} from './types.ts';

/** Adds to a built scene, like the analytics overlays (src/render/analytics). */
export type SceneOverlay = (scene: Scene, theme: ChartTheme) => Scene;

export interface ChartOptions {
    theme: ChartTheme;
    /** Called after a click or Escape changes the selection. */
    onSelectionChange?: (keys: MarkKey[]) => void;
    onHover?: (mark: SceneMark | null) => void;
    /** Right-click on an analytics overlay. Point is in client coordinates. */
    onAnnotationMenu?: (annotation: SceneAnnotation, point: { x: number; y: number }) => void;
    dpr?: number;
}

export interface Chart {
    render(
        layout: PaneLayout,
        rows: readonly Row[],
        encoding: RenderEncoding,
        size: Size,
        overlay?: SceneOverlay,
    ): Scene;
    setSelection(keys: MarkKey[]): void;
    setHighlight(keys: MarkKey[]): void;
    setTheme(theme: ChartTheme): void;
    readonly selection: MarkKey[];
    readonly scene: Scene | null;
    readonly renderer: Renderer;
    readonly canvas: HTMLCanvasElement;
    destroy(): void;
}

/** Text widths from a scratch canvas, cached: headers measure the same labels every build. */
export function canvasMeasure(): MeasureText {
    const ctx = document.createElement('canvas').getContext('2d')!;
    const cache = new Map<string, number>();
    return (text, font) => {
        const k = font + '\u0000' + text;
        let w = cache.get(k);
        if (w === undefined) {
            if (cache.size > 5000) cache.clear();
            ctx.font = font;
            w = ctx.measureText(text).width;
            cache.set(k, w);
        }
        return w;
    };
}

export function createChart(container: HTMLElement, options: ChartOptions): Chart {
    let theme = options.theme;
    const measureText = canvasMeasure();
    const canvas = document.createElement('canvas');
    canvas.style.display = 'block';
    // The tooltip is placed inside the container. Only give it a position when it has
    // none: an inline style would override a stylesheet's absolute (a host that fills
    // its box), and the chart would shrink to the canvas's default 300×150.
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    if (!container.hasAttribute('tabindex')) container.tabIndex = 0;
    container.append(canvas);
    const renderer = createCanvasRenderer(canvas, {
        dpr: options.dpr,
        transition: { duration: theme.motion.fast, easing: theme.motion.easeOut },
    });
    const tip = createTooltip(container, () => theme);

    let selection: MarkKey[] = [];
    let last: {
        layout: PaneLayout;
        rows: readonly Row[];
        encoding: RenderEncoding;
        size: Size;
        overlay?: SceneOverlay;
    } | null = null;
    let hovered: SceneMark | null = null;

    const setSelection = (keys: MarkKey[], notify: boolean) => {
        selection = keys;
        renderer.setState({ selection });
        if (notify) options.onSelectionChange?.(keys);
    };

    const point = (e: MouseEvent) => {
        const r = canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const onMove = (e: PointerEvent) => {
        const { x, y } = point(e);
        const hit = renderer.hitTest(x, y);
        const mark = hit?.mark ?? null;
        canvas.style.cursor = hit?.mark || hit?.header ? 'pointer' : 'default';
        if (mark !== hovered) {
            hovered = mark;
            renderer.setState({ hover: mark?.key ?? null });
            options.onHover?.(mark);
        }
        // Off the marks, a reference line, band or trend line can answer
        const scene = renderer.scene;
        const annotation = !mark && scene ? hitAnnotation(scene, x, y) : null;
        if (mark) tip.show(mark, x, y);
        else if (annotation) tip.show(annotation, x, y);
        else tip.hide();
    };
    const onLeave = () => {
        hovered = null;
        renderer.setState({ hover: null });
        options.onHover?.(null);
        tip.hide();
    };
    const onClick = (e: MouseEvent) => {
        const { x, y } = point(e);
        const hit = renderer.hitTest(x, y);
        const scene = renderer.scene;
        if (!scene) return;
        const additive = e.shiftKey || e.metaKey || e.ctrlKey;
        if (hit?.mark) {
            const id = hit.mark.keyId;
            const has = selection.some((k) => JSON.stringify(k) === id);
            if (additive)
                setSelection(
                    has
                        ? selection.filter((k) => JSON.stringify(k) !== id)
                        : [...selection, hit.mark.key],
                    true,
                );
            else setSelection(has && selection.length === 1 ? [] : [hit.mark.key], true);
        } else if (hit?.header) {
            // Clicking a header selects every mark under it.
            const h = scene.headers.find((s) => s.key === hit.header)!;
            const keys = new Map<string, MarkKey>();
            for (const m of scene.marks) {
                const pr = scene.panes[m.pane].rect;
                const c = hit.header.axis === 'row' ? pr.y + pr.height / 2 : pr.x + pr.width / 2;
                const [lo, len] =
                    hit.header.axis === 'row'
                        ? [h.rect.y, h.rect.height]
                        : [h.rect.x, h.rect.width];
                if (c >= lo && c <= lo + len) keys.set(m.keyId, m.key);
            }
            setSelection([...keys.values()], true);
        } else if (selection.length) setSelection([], true);
    };
    const onContextMenu = (e: MouseEvent) => {
        const scene = renderer.scene;
        if (!scene || !options.onAnnotationMenu) return;
        const { x, y } = point(e);
        const annotation = hitAnnotation(scene, x, y);
        if (!annotation) return;
        e.preventDefault();
        tip.hide();
        options.onAnnotationMenu(annotation, { x: e.clientX, y: e.clientY });
    };
    const onKey = (e: KeyboardEvent) => {
        // Keyboard actions never animate.
        if (e.key === 'Escape' && selection.length) {
            selection = [];
            renderer.setState({ selection }, { instant: true });
            options.onSelectionChange?.([]);
        }
    };
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('click', onClick);
    canvas.addEventListener('contextmenu', onContextMenu);
    container.addEventListener('keydown', onKey);

    const rebuild = () => {
        if (!last) return null;
        const built = buildScene(last.layout, last.rows, last.encoding, {
            theme,
            size: last.size,
            measureText,
        });
        const scene = last.overlay ? last.overlay(built, theme) : built;
        renderer.draw(scene);
        return scene;
    };

    return {
        render(layout, rows, encoding, size, overlay) {
            last = { layout, rows, encoding, size, overlay };
            hovered = null;
            tip.hide();
            return rebuild()!;
        },
        setSelection: (keys) => setSelection(keys, false),
        setHighlight: (keys) => renderer.setState({ highlight: keys }),
        setTheme(next) {
            theme = next;
            rebuild();
        },
        get selection() {
            return selection;
        },
        get scene() {
            return renderer.scene;
        },
        renderer,
        canvas,
        destroy() {
            canvas.removeEventListener('pointermove', onMove);
            canvas.removeEventListener('pointerleave', onLeave);
            canvas.removeEventListener('click', onClick);
            canvas.removeEventListener('contextmenu', onContextMenu);
            container.removeEventListener('keydown', onKey);
            renderer.destroy();
            canvas.remove();
            tip.destroy();
        },
    };
}

// ─── Tooltip ─────────────────────────────────────────────────────────────────────────

/**
 * One tooltip element, reused. The first show fades and scales in from the corner
 * nearest the pointer (120ms, ease-out); moving between marks after that is instant,
 * so scanning a chart never waits on an animation. Labels are data: textContent only.
 */
function createTooltip(container: HTMLElement, theme: () => ChartTheme) {
    const el = document.createElement('div');
    el.setAttribute('role', 'tooltip');
    el.dataset.chartTooltip = '';
    const title = document.createElement('div');
    const swatch = document.createElement('span');
    const titleText = document.createElement('span');
    const rows = document.createElement('div');
    title.append(swatch, titleText);
    el.append(title, rows);
    container.append(el);
    let visible = false;
    el.style.left = '0px';
    el.style.top = '0px';

    const style = () => {
        const t = theme();
        const reduce =
            typeof matchMedia === 'function' &&
            matchMedia('(prefers-reduced-motion: reduce)').matches;
        Object.assign(el.style, {
            position: 'absolute',
            zIndex: '10',
            pointerEvents: 'none',
            minWidth: '168px',
            maxWidth: '280px',
            padding: '8px 12px 10px',
            borderRadius: `${t.radius}px`,
            background: t.raised,
            color: t.ink,
            boxShadow: t.shadow,
            border: `1px solid ${t.rule}`,
            font: `400 ${t.fontSize.sm}px ${t.font}`,
            lineHeight: '1.4',
            fontVariantNumeric: 'tabular-nums',
            opacity: visible ? '1' : '0',
            transform: visible || reduce ? 'none' : 'scale(0.97)',
            transitionProperty: 'opacity, transform',
            transitionTimingFunction: t.motion.easeOut,
            // Exit a little faster than the entrance.
            transitionDuration: reduce
                ? '0ms'
                : `${visible ? t.motion.fast : Math.round(t.motion.fast * 0.67)}ms`,
        } satisfies Partial<CSSStyleDeclaration>);
        Object.assign(title.style, {
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            fontWeight: '600',
            marginBottom: '4px',
        });
        Object.assign(swatch.style, {
            width: '8px',
            height: '8px',
            borderRadius: '2px',
            flex: 'none',
        });
        Object.assign(rows.style, {
            display: 'grid',
            gridTemplateColumns: '1fr auto',
            columnGap: '16px',
            rowGap: '2px',
        });
    };
    style();

    return {
        show(
            mark: { color: string; tooltip: { title: string; rows: TooltipRow[] } },
            x: number,
            y: number,
        ) {
            const t = theme();
            swatch.style.background = mark.color;
            titleText.textContent = mark.tooltip.title;
            rows.replaceChildren(
                ...mark.tooltip.rows.flatMap((r) => {
                    const label = document.createElement('span');
                    label.textContent = r.label;
                    label.style.color = t.ink2;
                    const value = document.createElement('span');
                    value.textContent = r.value;
                    value.style.textAlign = 'right';
                    value.style.fontWeight = '500';
                    return [label, value];
                }),
            );
            const w = el.offsetWidth;
            const h = el.offsetHeight;
            const cw = container.clientWidth;
            const ch = container.clientHeight;
            const flipX = x + 16 + w > cw;
            const flipY = y + 16 + h > ch;
            el.style.left = `${Math.max(0, flipX ? x - 16 - w : x + 16)}px`;
            el.style.top = `${Math.max(0, flipY ? y - 16 - h : y + 16)}px`;
            el.style.transformOrigin = `${flipX ? 'right' : 'left'} ${flipY ? 'bottom' : 'top'}`;
            if (!visible) {
                visible = true;
                style();
            }
        },
        hide() {
            if (!visible) return;
            visible = false;
            style();
        },
        destroy() {
            el.remove();
        },
    };
}
