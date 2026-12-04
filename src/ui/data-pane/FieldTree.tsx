// Dimensions with their hierarchies: each hierarchy is a folder with its levels in drill
// order, the other fields follow on their own. Parameters get their own list.
import './data-pane.css';
import { useState, type ReactNode } from 'react';
import { displayValue } from '../../calc/params/index.ts';
import type { DataSource, Field, Hierarchy, Parameter } from '../../spec/index.ts';
import { useEditor } from '../context.ts';
import { Icon } from '../shell/Icon.tsx';
import { openDialog } from './dialogState.ts';
import { treeItems } from './tree.ts';

function HierarchyFolder({ hierarchy, children }: { hierarchy: Hierarchy; children: ReactNode }) {
    const [open, setOpen] = useState(true);
    return (
        <div role="group" aria-label={`${hierarchy.name} hierarchy`} className="dm-hierarchy">
            <button
                type="button"
                className="dm-hierarchy-title"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                data-testid={`hierarchy-${hierarchy.id}`}
            >
                <Icon name="chev" size={10} />
                <Icon name="hierarchy" size={14} />
                <span className="dm-field-name">{hierarchy.name}</span>
            </button>
            {open ? <div className="dm-hierarchy-levels">{children}</div> : null}
        </div>
    );
}

export function FieldTree({
    fields,
    dataSource,
    renderField,
}: {
    fields: Field[];
    dataSource: DataSource;
    renderField(field: Field): ReactNode;
}) {
    return (
        <>
            {treeItems(fields, dataSource).map((item) =>
                item.kind === 'field' ? (
                    <div key={item.field.id}>{renderField(item.field)}</div>
                ) : (
                    <HierarchyFolder key={item.hierarchy.id} hierarchy={item.hierarchy}>
                        {item.fields.map((field) => (
                            <div key={field.id}>{renderField(field)}</div>
                        ))}
                    </HierarchyFolder>
                ),
            )}
        </>
    );
}

function ParameterRow({ parameter }: { parameter: Parameter }) {
    return (
        <button
            type="button"
            className="dm-field dm-param-row"
            onClick={() => openDialog({ kind: 'parameter', parameter: parameter.id })}
            aria-label={`Edit parameter ${parameter.name}`}
            data-testid={`parameter-row-${parameter.id}`}
        >
            <Icon name="param" size={14} />
            <span className="dm-field-name">{parameter.name}</span>
            <span className="dm-field-tag">{displayValue(parameter)}</span>
        </button>
    );
}

// The Parameters list under Measures, with a button to create one
export function ParametersSection({ search }: { search: string }) {
    const parameters = useEditor((s) => s.workbook.parameters);
    const [open, setOpen] = useState(true);
    const shown = parameters.filter((p) => !search || p.name.toLowerCase().includes(search));
    return (
        <div role="group" aria-labelledby="fields-parameters">
            <div className="dm-group-row">
                <button
                    type="button"
                    id="fields-parameters"
                    className="dm-group-title dm-caps"
                    aria-expanded={open}
                    onClick={() => setOpen(!open)}
                >
                    <Icon name="chev" />
                    Parameters <span className="dm-count">{shown.length}</span>
                </button>
                <button
                    type="button"
                    className="dm-btn is-icon dm-group-add"
                    aria-label="Create a parameter"
                    title="Create a parameter"
                    data-testid="create-parameter"
                    onClick={() => openDialog({ kind: 'parameter' })}
                >
                    <Icon name="plus" size={14} />
                </button>
            </div>
            {open ? shown.map((p) => <ParameterRow key={p.id} parameter={p} />) : null}
        </div>
    );
}
