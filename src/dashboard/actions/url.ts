// Go to URL actions: fill a template's <Field> placeholders with the clicked marks' values.
// Placeholders name a field by its name or id, or a parameter as <Parameters.Name>.
import { findField, type Action, type Scalar, type Workbook } from '../../spec/index.ts';
import type { ActionEvent } from './types.ts';
import { distinctTuples } from './values.ts';

export type UrlAction = Extract<Action, { kind: 'url' }>;

// Only links that open a page or a mail. A value can't turn the link into script.
const SAFE_URL = /^(https?:|mailto:)/i;

function text(value: Scalar): string {
    return value === null ? '' : String(value);
}

export function buildUrl(
    workbook: Workbook,
    action: UrlAction,
    event: ActionEvent,
): string | undefined {
    if (event.marks.length === 0) return undefined;
    const sheet = workbook.sheets.find((s) => s.id === event.sheetId);
    const dataSource = sheet && workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    const encode = (value: string) => (action.encodeValues ? encodeURIComponent(value) : value);

    function fieldValues(name: string): Scalar[] | undefined {
        const field =
            dataSource &&
            (dataSource.fields.find((f) => f.name === name) ?? findField(dataSource, name));
        if (!field) return undefined;
        const column = event.fields.findIndex((f) => f.field === field.id);
        if (column === -1) return undefined;
        return distinctTuples(event.marks.map((mark) => [mark.values[column]])).map(([v]) => v);
    }

    const href = action.template.replace(/<([^<>]+)>/g, (_, raw: string) => {
        const name = raw.trim();
        if (name.startsWith('Parameters.')) {
            const parameter = workbook.parameters.find(
                (p) => p.name === name.slice('Parameters.'.length),
            );
            return parameter ? encode(text(parameter.value)) : '';
        }
        const values = fieldValues(name);
        if (!values || values.length === 0) return '';
        const multiple = action.multipleValues;
        if (!multiple) return encode(text(values[0]));
        // The delimiter inside a value gets the escape in front of it
        return values
            .map((value) =>
                encode(
                    text(value).replaceAll(
                        multiple.delimiter,
                        multiple.escape + multiple.delimiter,
                    ),
                ),
            )
            .join(multiple.delimiter);
    });
    return SAFE_URL.test(href.trim()) ? href.trim() : undefined;
}
