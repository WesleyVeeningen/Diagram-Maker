// The controls a viewer can still use: quick filters and parameter controls. They change the
// viewer's own copy of the workbook, never a file. Both reuse the editor's controls; filter
// cards leave out the Edit button that opens the filter dialog.
import type { DataSource, Filter, FilterCondition, Sheet } from '../spec/index.ts';
import { useEditorStore } from '../ui/context.ts';
import { conditionCommand } from '../ui/filters/commands.ts';
import { FilterControl } from '../ui/filters/FilterControl.tsx';
import { describeCondition, filterTitle } from '../ui/filters/index.ts';

const quickKinds = new Set<FilterCondition['kind']>(['list', 'range', 'wildcard', 'relativeDate']);

export function FilterCard({
    sheet,
    dataSource,
    filter,
    className = 'dm-card dm-quick-filter',
}: {
    sheet: Sheet;
    dataSource: DataSource;
    filter: Filter;
    className?: string;
}) {
    const store = useEditorStore();
    const title = filterTitle(filter, dataSource);
    const headingId = `viewer-filter-${sheet.id}-${filter.id}`;

    return (
        <section
            className={className}
            aria-labelledby={headingId}
            data-testid="viewer-filter"
            data-filter-id={filter.id}
        >
            <h2 className="dm-caps" id={headingId}>
                <span className="dm-quick-title">{title}</span>
            </h2>
            <div className="dm-card-body">
                {quickKinds.has(filter.condition.kind) ? (
                    <FilterControl
                        sheet={sheet}
                        dataSource={dataSource}
                        filter={filter}
                        condition={filter.condition}
                        compact
                        onChange={(condition, live) =>
                            store
                                .getState()
                                .dispatch(
                                    conditionCommand(sheet.id, filter.id, title, condition, live),
                                )
                        }
                    />
                ) : (
                    // Top N, conditions and formulas: what they keep, read-only
                    <p className="dm-filter-note">
                        {describeCondition(filter.condition, dataSource, filter.date)}
                    </p>
                )}
            </div>
        </section>
    );
}

export { ParameterControl } from '../ui/data-pane/ParameterControls.tsx';
