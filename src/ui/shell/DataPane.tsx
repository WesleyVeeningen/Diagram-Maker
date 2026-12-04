// The data pane: a field search, Dimensions (with hierarchies), Measures and Parameters.
// It is also where a pill goes to be removed: drop it back here.
import { useEffect, useRef, useState } from 'react';
import type { DataSource, Field } from '../../spec/index.ts';
import { AnalyticsPane, pillCaptions } from '../analytics/index.ts';
import { useCalcEditor } from '../calc-editor/index.ts';
import { useEditor } from '../context.ts';
import { DialogHost } from '../data-pane/DialogHost.tsx';
import { useFieldActions } from '../data-pane/FieldActions.tsx';
import { FieldTree, ParametersSection } from '../data-pane/FieldTree.tsx';
import { ServerSourceBar } from '../data-pane/ServerSourceBar.tsx';
import { useDragSource, useDropTarget } from '../dnd/hooks.ts';
import { fieldIcon } from '../labels.ts';
import { activeSheet } from '../lookups.ts';
import { modKey } from '../shortcuts.ts';
import { Icon } from './Icon.tsx';

function FieldRow({
    field,
    dataSource,
    onEdit,
}: {
    field: Field;
    dataSource: DataSource;
    onEdit?: () => void;
}) {
    const { setNode, handlers, attributes, dragging } = useDragSource(
        { kind: 'field', fieldId: field.id },
        field.name,
    );
    // Create bins, groups and sets; drop target for hierarchies (src/ui/data-pane, #25)
    const actions = useFieldActions(field, dataSource);
    const classes = ['dm-field'];
    if (field.role === 'measure') classes.push('is-measure');
    if (dragging) classes.push('is-dragging');
    const tag = field.source === 'column' ? undefined : field.source;

    return (
        <>
            <div
                ref={setNode}
                {...attributes}
                {...handlers}
                className={classes.join(' ')}
                aria-label={`${field.name}, ${field.role}`}
                aria-keyshortcuts={onEdit ? 'F2' : undefined}
                title={onEdit ? 'Double-click or press F2 to edit' : undefined}
                data-testid={`field-${field.id}`}
                data-hierarchy-field={field.role === 'dimension' ? field.id : undefined}
                onDoubleClick={onEdit}
                onContextMenu={actions.onContextMenu}
                onKeyDown={(event) => {
                    if (onEdit && event.key === 'F2') {
                        event.preventDefault();
                        onEdit();
                        return;
                    }
                    handlers?.onKeyDown?.(event);
                }}
            >
                <Icon name={fieldIcon(field)} size={14} />
                <span className="dm-field-name">{field.name}</span>
                {tag ? <span className="dm-field-tag">{tag}</span> : null}
                {actions.button}
            </div>
            {actions.popup}
        </>
    );
}

function FieldGroup({
    title,
    fields,
    dataSource,
    onEdit,
}: {
    title: string;
    fields: Field[];
    dataSource: DataSource;
    onEdit(fieldId: string): void;
}) {
    const [open, setOpen] = useState(true);
    const id = `fields-${title.toLowerCase()}`;
    return (
        <div role="group" aria-labelledby={id}>
            <button
                type="button"
                id={id}
                className="dm-group-title dm-caps"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                <Icon name="chev" />
                {title} <span className="dm-count">{fields.length}</span>
            </button>
            {open ? (
                <FieldTree
                    fields={fields}
                    dataSource={dataSource}
                    renderField={(field) => (
                        <FieldRow
                            field={field}
                            dataSource={dataSource}
                            onEdit={field.source === 'calc' ? () => onEdit(field.id) : undefined}
                        />
                    )}
                />
            ) : null}
        </div>
    );
}

export function DataPane({ dataSource }: { dataSource: DataSource }) {
    const [query, setQuery] = useState('');
    const [tab, setTab] = useState<'data' | 'analytics'>('data');
    const sheet = useEditor((s) => activeSheet(s.workbook, s.activeId));
    const searchRef = useRef<HTMLInputElement>(null);
    const calcEditor = useCalcEditor(dataSource);
    const { setNode: setDropNode, attributes: dropAttributes } = useDropTarget(
        { kind: 'remove' },
        20,
        'single',
    );

    // Mod+F jumps to the field search
    useEffect(() => {
        function onKeyDown(event: KeyboardEvent) {
            if (
                (event.metaKey || event.ctrlKey) &&
                !event.shiftKey &&
                event.key.toLowerCase() === 'f'
            ) {
                event.preventDefault();
                searchRef.current?.focus();
            }
        }
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);

    const search = query.trim().toLowerCase();
    const shown = dataSource.fields.filter(
        (field) => !field.hidden && (!search || field.name.toLowerCase().includes(search)),
    );
    const dimensions = shown.filter((field) => field.role === 'dimension');
    const measures = shown.filter((field) => field.role === 'measure');

    return (
        <aside
            ref={setDropNode}
            {...dropAttributes}
            className="dm-data"
            aria-label="Data"
            data-testid="data-pane"
        >
            <div className="dm-data-head">
                {dataSource.connection.kind === 'server' ? (
                    <ServerSourceBar dataSource={dataSource} />
                ) : null}
                <div className="dm-segmented" role="tablist" aria-label="Pane">
                    {(['data', 'analytics'] as const).map((key) => (
                        <button
                            key={key}
                            type="button"
                            role="tab"
                            id={`pane-tab-${key}`}
                            aria-selected={tab === key}
                            aria-controls={`pane-panel-${key}`}
                            data-testid={`pane-tab-${key}`}
                            onClick={() => setTab(key)}
                        >
                            {key === 'data' ? 'Data' : 'Analytics'}
                        </button>
                    ))}
                </div>
                {tab === 'data' ? (
                    <>
                        <label className="dm-search">
                            <Icon name="search" size={12} />
                            <span className="dm-visually-hidden">Search fields</span>
                            <input
                                ref={searchRef}
                                type="search"
                                placeholder="Search fields"
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                onKeyDown={(event) => {
                                    if (event.key === 'Escape') setQuery('');
                                }}
                            />
                            <kbd>{modKey}F</kbd>
                        </label>
                        <button
                            type="button"
                            className="dm-btn dm-create-calc"
                            onClick={calcEditor.create}
                            data-testid="create-calc"
                        >
                            <Icon name="calc" size={14} />
                            Create calculated field
                        </button>
                    </>
                ) : null}
            </div>
            {tab === 'data' ? (
                <div
                    className="dm-fields"
                    role="tabpanel"
                    id="pane-panel-data"
                    aria-labelledby="pane-tab-data"
                >
                    <FieldGroup
                        title="Dimensions"
                        fields={dimensions}
                        dataSource={dataSource}
                        onEdit={calcEditor.edit}
                    />
                    <FieldGroup
                        title="Measures"
                        fields={measures}
                        dataSource={dataSource}
                        onEdit={calcEditor.edit}
                    />
                    <ParametersSection search={search} />
                    {shown.length === 0 ? (
                        <p className="dm-fields-empty">No field matches “{query}”</p>
                    ) : null}
                </div>
            ) : (
                <div
                    className="dm-fields"
                    role="tabpanel"
                    id="pane-panel-analytics"
                    aria-labelledby="pane-tab-analytics"
                >
                    <AnalyticsPane
                        sheet={sheet}
                        captions={sheet ? pillCaptions(sheet, dataSource) : {}}
                    />
                </div>
            )}
            <div className="dm-remove-hint" aria-hidden="true">
                Drop to remove from the view
            </div>
            {calcEditor.dialog}
            <DialogHost dataSource={dataSource} />
        </aside>
    );
}
