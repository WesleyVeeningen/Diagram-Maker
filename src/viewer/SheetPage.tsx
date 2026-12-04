// A sheet on its own tab in the viewer, read-only: the chart, its legends, quick filters and
// the parameter controls. Story points (src/stories) show sheets with it too.
import { useState } from 'react';
import type { Sheet, Workbook } from '../spec/index.ts';
import { Legend } from '../ui/marks/index.ts';
import { FilterCard, ParameterControl } from './controls.tsx';
import { cardFilters } from './model.ts';
import { ViewerChart, type Drawing } from './ViewerChart.tsx';

export function SheetPage({ sheet, workbook }: { sheet: Sheet; workbook: Workbook }) {
    const [drawing, setDrawing] = useState<Drawing | null>(null);
    const dataSource = workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    if (!dataSource) {
        return (
            <main className="dm-viewer-work">
                <p className="dm-zone-message">This sheet’s data isn’t in the workbook</p>
            </main>
        );
    }
    const filters = cardFilters(sheet);
    const legends = drawing !== null && drawing.scene.legends.length > 0;
    const side = legends || filters.length > 0 || workbook.parameters.length > 0;
    return (
        <main className="dm-viewer-work dm-viewer-sheet" aria-label={sheet.name}>
            <article className="dm-viewer-sheet-card">
                <header className="dm-viewer-sheet-head">
                    <h2>{sheet.name}</h2>
                    <p>{dataSource.name}</p>
                </header>
                <ViewerChart
                    sheet={sheet}
                    dataSource={dataSource}
                    zoneId={`sheet:${sheet.id}`}
                    onDrawn={setDrawing}
                />
            </article>
            {side ? (
                <aside
                    className="dm-quick dm-viewer-side"
                    aria-label="Legends, filters and parameters"
                >
                    {drawing && legends ? (
                        <Legend
                            scene={drawing.scene}
                            rows={drawing.input.rows}
                            encoding={drawing.input.encoding}
                            onHighlight={drawing.highlight}
                        />
                    ) : null}
                    {filters.map((filter) => (
                        <FilterCard
                            key={filter.id}
                            sheet={sheet}
                            dataSource={dataSource}
                            filter={filter}
                        />
                    ))}
                    {workbook.parameters.map((parameter) => (
                        <ParameterControl key={parameter.id} parameter={parameter} />
                    ))}
                </aside>
            ) : null}
        </main>
    );
}
