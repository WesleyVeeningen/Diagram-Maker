// The Columns and Rows shelves, and the Pages and Filters cards.
import type { KeyboardEvent } from 'react';
import { findField, type DataSource, type Filter, type Sheet } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { useDragSource, useDropTarget } from '../dnd/hooks.ts';
import { dropCommand, shelfLabels } from '../dnd/rules.ts';
import { describeCondition, useOpenFilterDialog } from '../filters/index.ts';
import { aggregationLabels, type PillText } from '../labels.ts';
import { Icon } from './Icon.tsx';
import { PillChip } from './PillChip.tsx';
import { ShelfPill } from './ShelfPill.tsx';

interface SheetProps {
    sheet: Sheet;
    dataSource: DataSource;
}

export function ShelfRow({ sheet, dataSource, shelf }: SheetProps & { shelf: 'columns' | 'rows' }) {
    const order = shelf === 'columns' ? 1 : 2;
    const {
        setNode: setDropNode,
        look,
        attributes: dropAttributes,
    } = useDropTarget({ kind: 'shelf', shelf }, order, 'list');
    const label = shelfLabels[shelf];

    return (
        <div className="dm-shelf" data-drop={look}>
            <div className="dm-shelf-label dm-caps" id={`shelf-${shelf}`}>
                <Icon name={shelf === 'columns' ? 'cols' : 'rows'} size={14} />
                {label}
            </div>
            <div
                ref={setDropNode}
                {...dropAttributes}
                className="dm-shelf-track"
                role="group"
                aria-labelledby={`shelf-${shelf}`}
                data-testid={`shelf-${shelf}`}
            >
                <div className="dm-slot-list" data-slot-list="" data-axis="x">
                    {sheet[shelf].map((pill) => (
                        <ShelfPill
                            key={pill.id}
                            pill={pill}
                            sheetId={sheet.id}
                            dataSource={dataSource}
                            place={label}
                        />
                    ))}
                </div>
            </div>
        </div>
    );
}

export function PagesCard({ sheet, dataSource }: SheetProps) {
    const { setNode: setDropNode, attributes: dropAttributes } = useDropTarget(
        { kind: 'shelf', shelf: 'pages' },
        3,
        'list',
    );
    return (
        <section
            ref={setDropNode}
            {...dropAttributes}
            className="dm-card"
            aria-labelledby="card-pages"
            data-testid="shelf-pages"
        >
            <h2 id="card-pages" className="dm-caps">
                Pages
            </h2>
            <div className="dm-card-body">
                <div
                    className="dm-slot-list is-stacked"
                    data-slot-list=""
                    data-axis="y"
                    role="group"
                >
                    {sheet.pages.map((pill) => (
                        <ShelfPill
                            key={pill.id}
                            pill={pill}
                            sheetId={sheet.id}
                            dataSource={dataSource}
                            place="Pages"
                        />
                    ))}
                </div>
                {sheet.pages.length === 0 ? (
                    <div className="dm-well">Drop a field to page through</div>
                ) : null}
            </div>
        </section>
    );
}

function filterText(filter: Filter, dataSource: DataSource): PillText {
    const field = findField(dataSource, filter.field);
    const name = field?.name ?? filter.field;
    if (filter.aggregation) {
        return {
            prefix: aggregationLabels[filter.aggregation].short,
            name,
            kind: 'continuous',
            field,
        };
    }
    const date = filter.date;
    const prefix =
        date?.mode === 'part'
            ? date.part.toUpperCase()
            : date?.mode === 'trunc'
              ? date.level.toUpperCase()
              : undefined;
    return { prefix, name, kind: 'discrete', field };
}

function FilterChip({ filter, sheet, dataSource }: SheetProps & { filter: Filter }) {
    const store = useEditorStore();
    const openDialog = useOpenFilterDialog();
    const text = filterText(filter, dataSource);
    const title = text.prefix ? `${text.prefix}(${text.name})` : text.name;
    const { setNode, handlers, attributes, dragging } = useDragSource(
        { kind: 'filter', filterId: filter.id },
        `filter on ${title}`,
    );

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === 'Enter') {
            event.preventDefault();
            openDialog(filter.id);
            return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            const { workbook } = store.getState();
            const drop = dropCommand(
                { kind: 'filter', filterId: filter.id },
                { kind: 'remove' },
                undefined,
                sheet,
                workbook,
            );
            if (drop) store.getState().dispatch(drop.command);
            return;
        }
        handlers?.onKeyDown?.(event);
    }

    return (
        <PillChip
            ref={setNode}
            text={text}
            {...attributes}
            {...handlers}
            onKeyDown={onKeyDown}
            onClick={() => openDialog(filter.id)}
            title={describeCondition(filter.condition, dataSource, filter.date)}
            aria-label={`Filter on ${title}. Press Enter to edit, drag off or press Delete to remove.`}
            data-stage={filter.stage}
            className={dragging ? 'is-dragging' : undefined}
            data-slot-item=""
            data-settle-id={`filter:${filter.id}`}
            data-testid="filter"
        />
    );
}

export function FiltersCard({ sheet, dataSource }: SheetProps) {
    const { setNode: setDropNode, attributes: dropAttributes } = useDropTarget(
        { kind: 'filters' },
        4,
        'end',
    );
    return (
        <section
            ref={setDropNode}
            {...dropAttributes}
            className="dm-card"
            aria-labelledby="card-filters"
            data-testid="shelf-filters"
        >
            <h2 id="card-filters" className="dm-caps">
                Filters
                {sheet.filters.length > 0 ? (
                    <span className="dm-count">{sheet.filters.length}</span>
                ) : null}
            </h2>
            <div className="dm-card-body">
                <div
                    className="dm-slot-list is-stacked"
                    data-slot-list=""
                    data-axis="y"
                    role="group"
                >
                    {sheet.filters.map((filter) => (
                        <FilterChip
                            key={filter.id}
                            filter={filter}
                            sheet={sheet}
                            dataSource={dataSource}
                        />
                    ))}
                </div>
                {sheet.filters.length === 0 ? (
                    <div className="dm-well">Drop a field to filter</div>
                ) : null}
            </div>
        </section>
    );
}
