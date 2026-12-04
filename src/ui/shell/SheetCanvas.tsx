// The sheet on its drafting table. The chart itself comes with the renderer (#19); until
// then the sheet reads back what is on the shelves, so every drop shows up somewhere.
import type { DataSource, Pill, Sheet } from '../../spec/index.ts';
import { encodingLabels, pillText, pillTitle } from '../labels.ts';

function titles(pills: Pill[], dataSource: DataSource): string {
    return pills.map((pill) => pillTitle(pillText(pill, dataSource))).join('  ·  ');
}

export function SheetCanvas({ sheet, dataSource }: { sheet: Sheet; dataSource: DataSource }) {
    const layer = sheet.layers[0];
    const lines: { label: string; value: string }[] = [];
    if (sheet.columns.length)
        lines.push({ label: 'Columns', value: titles(sheet.columns, dataSource) });
    if (sheet.rows.length) lines.push({ label: 'Rows', value: titles(sheet.rows, dataSource) });
    for (const encoding of ['color', 'size', 'shape', 'path', 'angle'] as const) {
        const pill = layer.encodings[encoding];
        if (pill)
            lines.push({ label: encodingLabels[encoding], value: titles([pill], dataSource) });
    }
    for (const encoding of ['label', 'detail', 'tooltip'] as const) {
        const pills = layer.encodings[encoding];
        if (pills.length)
            lines.push({ label: encodingLabels[encoding], value: titles(pills, dataSource) });
    }
    if (sheet.pages.length) lines.push({ label: 'Pages', value: titles(sheet.pages, dataSource) });

    return (
        <div className="dm-sheet-wrap">
            <article className="dm-sheet" aria-labelledby="sheet-title">
                <header className="dm-sheet-head">
                    <h2 id="sheet-title">{sheet.name}</h2>
                    <p>{dataSource.name}</p>
                </header>
                {lines.length === 0 ? (
                    <div className="dm-sheet-empty">
                        <p className="dm-sheet-empty-title">Drag a field to Columns or Rows</p>
                        <p>Dimensions split the view, measures give it an axis.</p>
                    </div>
                ) : (
                    <dl className="dm-sheet-summary" data-testid="view-summary">
                        {lines.map((line) => (
                            <div key={line.label}>
                                <dt>{line.label}</dt>
                                <dd>{line.value}</dd>
                            </div>
                        ))}
                    </dl>
                )}
            </article>
        </div>
    );
}
