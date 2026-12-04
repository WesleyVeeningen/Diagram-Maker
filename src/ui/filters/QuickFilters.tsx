// Quick filters: a card per filter, next to the sheet, that changes the view as you click,
// drag or type. Lists, ranges, wildcards and relative dates get their control here; the
// rest (Top N, conditions, formulas) show what they keep and open the dialog to change it.
import {
    type DataSource,
    type Filter,
    type FilterCondition,
    type Sheet,
} from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { conditionCommand } from './commands.ts';
import { useOpenFilterDialog } from './dialogContext.ts';
import { FilterControl } from './FilterControl.tsx';
import { describeCondition, filterTitle } from './model.ts';

const quickKinds = new Set<FilterCondition['kind']>(['list', 'range', 'wildcard', 'relativeDate']);

function QuickFilter({
    sheet,
    dataSource,
    filter,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    filter: Filter;
}) {
    const store = useEditorStore();
    const openDialog = useOpenFilterDialog();
    const title = filterTitle(filter, dataSource);
    const headingId = `quick-filter-${filter.id}`;
    const quick = quickKinds.has(filter.condition.kind);

    return (
        <section
            className="dm-card dm-quick-filter"
            aria-labelledby={headingId}
            data-testid="quick-filter"
            data-filter-id={filter.id}
        >
            <h2 className="dm-caps" id={headingId}>
                <span className="dm-quick-title">{title}</span>
                {filter.stage === 'context' ? <span className="dm-tag">Context</span> : null}
                <button
                    type="button"
                    className="dm-link"
                    aria-label={`Edit filter on ${title}`}
                    onClick={() => openDialog(filter.id)}
                >
                    Edit
                </button>
            </h2>
            <div className="dm-card-body">
                {quick ? (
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
                    <p className="dm-filter-note">
                        {describeCondition(filter.condition, dataSource, filter.date)}
                    </p>
                )}
            </div>
        </section>
    );
}

export function QuickFilters({ sheet, dataSource }: { sheet: Sheet; dataSource: DataSource }) {
    if (sheet.filters.length === 0) return null;
    return (
        <aside className="dm-quick" aria-label="Quick filters">
            {sheet.filters.map((filter) => (
                <QuickFilter
                    key={filter.id}
                    sheet={sheet}
                    dataSource={dataSource}
                    filter={filter}
                />
            ))}
        </aside>
    );
}
