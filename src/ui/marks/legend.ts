// Which marks a legend entry stands for, so pointing at it can highlight them
import type {
    LegendEntry,
    MarkKey,
    RenderEncoding,
    Row,
    Scene,
    SceneLegend,
} from '../../render/index.ts';

// The field a categorical legend is about. buildScene puts the colour legend first, so a
// categorical legend after it (or without discrete colour) is the shape legend.
export function legendField(
    legend: SceneLegend,
    index: number,
    encoding: RenderEncoding,
): string | undefined {
    if (legend.kind !== 'categorical') return undefined;
    const discreteColor = encoding.color?.type === 'discrete';
    if (discreteColor && index === 0) return encoding.color!.field;
    return encoding.shape?.field;
}

// The keys of every mark with this value. "Other" (null) matches the folded members too.
export function keysFor(
    scene: Scene,
    rows: readonly Row[],
    field: string,
    entry: LegendEntry,
    named: Set<unknown>,
): MarkKey[] {
    const folded = entry.label === 'Other' && entry.value === null;
    return scene.marks
        .filter((mark) => {
            const value = rows[mark.row][field] ?? null;
            return folded ? !named.has(value) : value === entry.value;
        })
        .map((mark) => mark.key);
}
