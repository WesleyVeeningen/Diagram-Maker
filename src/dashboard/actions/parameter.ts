// Change parameter actions: a field's value on the clicked mark(s) goes to a parameter.
// Several marks are combined with the action's aggregation; without one, they must agree.
import { allowedValue } from '../../calc/params/index.ts';
import { setParameterValue, type Action, type Scalar, type Workbook } from '../../spec/index.ts';
import type { ActionEvent } from './types.ts';
import { aggregateValues, distinctTuples } from './values.ts';

export type ParameterAction = Extract<Action, { kind: 'parameter' }>;

// The source column with the field: the plain field first, then any cut of it
function columnOf(action: ParameterAction, event: ActionEvent): number {
    const exact = event.fields.findIndex(
        (f) => f.field === action.field && (!f.date || f.date.mode === 'exact'),
    );
    return exact !== -1 ? exact : event.fields.findIndex((f) => f.field === action.field);
}

// The value the marks give, or undefined when they give none
export function parameterValueOf(action: ParameterAction, event: ActionEvent): Scalar | undefined {
    const column = columnOf(action, event);
    if (column === -1) return undefined;
    const values = event.marks.map((mark) => mark.values[column]);
    if (action.aggregation) return aggregateValues(values, action.aggregation);
    const distinct = distinctTuples(values.map((v) => [v]));
    return distinct.length === 1 ? distinct[0][0] : undefined;
}

export function runParameterAction(
    workbook: Workbook,
    action: ParameterAction,
    event: ActionEvent,
): Workbook {
    const parameter = workbook.parameters.find((p) => p.id === action.parameterId);
    if (!parameter) return workbook;

    let value: Scalar | undefined;
    if (event.marks.length === 0) {
        if (action.onClear.mode === 'keep') return workbook;
        value = action.onClear.value;
    } else {
        value = parameterValueOf(action, event);
    }
    if (value === undefined) return workbook;

    // The value must fit the parameter's type and its list or range, like typing it in
    const allowed = allowedValue(parameter, value);
    if (!allowed.ok || allowed.value === parameter.value) return workbook;
    return setParameterValue(workbook, parameter.id, allowed.value);
}
