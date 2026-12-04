// The legends beside the sheet: colour (categorical slots or a ramp), shape and size, read
// from the scene the renderer built. Pointing at a categorical entry highlights its marks.
import type { CSSProperties } from 'react';
import type {
    LegendEntry,
    MarkKey,
    RenderEncoding,
    Row,
    Scene,
    SceneLegend,
    SymbolName,
} from '../../render/index.ts';
import { keysFor, legendField } from './legend.ts';

interface LegendProps {
    scene: Scene;
    rows: readonly Row[];
    encoding: RenderEncoding;
    onHighlight(keys: MarkKey[]): void;
}

// A symbol drawn with CSS: circle, square or a rounded diamond-ish fallback for the rest
function Swatch({ entry, kind }: { entry: LegendEntry; kind: SceneLegend['kind'] }) {
    const symbol: SymbolName = entry.symbol ?? 'square';
    if (kind === 'size') {
        // Mark area in px², shown at its real size up to the legend's width
        const side = Math.min(28, Math.sqrt(entry.size ?? 64));
        const style: CSSProperties = { width: side, height: side };
        return (
            <span className="dm-legend-size" aria-hidden="true">
                <span className={`dm-legend-sizemark is-${symbol}`} style={style} />
            </span>
        );
    }
    return (
        <span
            className={`dm-legend-swatch is-${symbol}`}
            style={{ '--swatch': entry.color } as CSSProperties}
            aria-hidden="true"
        />
    );
}

function Ramp({ legend }: { legend: SceneLegend }) {
    const stops = legend.stops ?? legend.entries.map((entry) => entry.color);
    const first = legend.entries[0];
    const last = legend.entries[legend.entries.length - 1];
    const middle = legend.kind === 'diverging' ? legend.entries[1] : undefined;
    return (
        <div className="dm-legend-ramp">
            <span
                className="dm-legend-bar"
                style={{ background: `linear-gradient(to right, ${stops.join(', ')})` }}
                aria-hidden="true"
            />
            <span className="dm-legend-ends">
                <span>{first?.label}</span>
                {middle ? <span>{middle.label}</span> : null}
                <span>{last?.label}</span>
            </span>
        </div>
    );
}

export function Legend({ scene, rows, encoding, onHighlight }: LegendProps) {
    if (scene.legends.length === 0) return null;
    return (
        <aside className="dm-legend" aria-label="Legends" data-testid="legend">
            {scene.legends.map((legend, index) => {
                const field = legendField(legend, index, encoding);
                const named = new Set(legend.entries.map((entry) => entry.value));
                const continuous = legend.kind === 'sequential' || legend.kind === 'diverging';
                return (
                    <section
                        key={`${legend.kind}:${legend.title}:${index}`}
                        className="dm-legend-card"
                        data-kind={legend.kind}
                        aria-label={`${legend.title} legend`}
                    >
                        <h3 className="dm-caps">
                            <span className="dm-legend-title">{legend.title}</span>
                            {continuous ? null : (
                                <span className="dm-count">{legend.entries.length}</span>
                            )}
                        </h3>
                        {continuous ? (
                            <Ramp legend={legend} />
                        ) : (
                            <ul onPointerLeave={() => onHighlight([])}>
                                {legend.entries.map((entry) => (
                                    <li
                                        key={String(entry.value) + entry.label}
                                        onPointerEnter={
                                            field
                                                ? () =>
                                                      onHighlight(
                                                          keysFor(scene, rows, field, entry, named),
                                                      )
                                                : undefined
                                        }
                                    >
                                        <Swatch entry={entry} kind={legend.kind} />
                                        <span className="dm-legend-label">{entry.label}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                );
            })}
        </aside>
    );
}
