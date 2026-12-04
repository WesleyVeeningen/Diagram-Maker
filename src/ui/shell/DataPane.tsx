// The data pane: a field search, and Dimensions and Measures to drag from.
// It is also where a pill goes to be removed: drop it back here.
import { useEffect, useRef, useState } from 'react';
import type { DataSource, Field } from '../../spec/index.ts';
import { useDragSource, useDropTarget } from '../dnd/hooks.ts';
import { fieldIcon } from '../labels.ts';
import { modKey } from '../shortcuts.ts';
import { Icon } from './Icon.tsx';

function FieldRow({ field }: { field: Field }) {
    const { setNode, handlers, attributes, dragging } = useDragSource(
        { kind: 'field', fieldId: field.id },
        field.name,
    );
    const classes = ['dm-field'];
    if (field.role === 'measure') classes.push('is-measure');
    if (dragging) classes.push('is-dragging');

    return (
        <div
            ref={setNode}
            {...attributes}
            {...handlers}
            className={classes.join(' ')}
            aria-label={`${field.name}, ${field.role}`}
            data-testid={`field-${field.id}`}
        >
            <Icon name={fieldIcon(field)} size={14} />
            <span className="dm-field-name">{field.name}</span>
            {field.source === 'calc' ? <span className="dm-field-tag">calc</span> : null}
        </div>
    );
}

function FieldGroup({ title, fields }: { title: string; fields: Field[] }) {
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
            {open ? fields.map((field) => <FieldRow key={field.id} field={field} />) : null}
        </div>
    );
}

export function DataPane({ dataSource }: { dataSource: DataSource }) {
    const [query, setQuery] = useState('');
    const searchRef = useRef<HTMLInputElement>(null);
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
                <div className="dm-segmented" role="tablist" aria-label="Pane">
                    <button type="button" role="tab" aria-selected="true">
                        Data
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected="false"
                        aria-disabled="true"
                        title="The Analytics pane is not built yet"
                    >
                        Analytics
                    </button>
                </div>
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
            </div>
            <div className="dm-fields">
                <FieldGroup title="Dimensions" fields={dimensions} />
                <FieldGroup title="Measures" fields={measures} />
                {shown.length === 0 ? (
                    <p className="dm-fields-empty">No field matches “{query}”</p>
                ) : null}
            </div>
            <div className="dm-remove-hint" aria-hidden="true">
                Drop to remove from the view
            </div>
        </aside>
    );
}
