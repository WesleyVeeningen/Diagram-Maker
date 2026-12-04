// Create or edit bins of a numeric field: a name and a size, typed or from a parameter.
// The size starts at a suggestion from the field's range (src/calc/params/bins.ts).
import { useState } from 'react';
import {
    freeFieldName,
    isParameterRef,
    newBinField,
    suggestBinSize,
} from '../../calc/params/index.ts';
import type { BinField, DataSource, Field, Parameter } from '../../spec/index.ts';
import { addFieldCommand, replaceFieldCommand } from './commands.ts';
import { Dialog, FormRow } from './Dialog.tsx';
import { useRange } from './members.ts';
import { useRunCommand } from './run.ts';

interface BinDialogProps {
    dataSource: DataSource;
    of: Field;
    // Editing an existing bin field
    bin?: BinField;
    parameters: Parameter[];
    onClose(): void;
}

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

export function BinDialog({ dataSource, of, bin, parameters, onClose }: BinDialogProps) {
    const run = useRunCommand();
    const range = useRange(dataSource, of.id);
    const numeric = parameters.filter((p) => p.dataType === 'integer' || p.dataType === 'float');

    const [name, setName] = useState(bin?.name ?? freeFieldName(dataSource, `${of.name} (bin)`));
    const [fromParameter, setFromParameter] = useState(bin ? isParameterRef(bin.size) : false);
    const [parameterId, setParameterId] = useState(
        bin && isParameterRef(bin.size) ? bin.size.parameter : (numeric[0]?.id ?? ''),
    );
    // Typed text; undefined until the user types, so the suggestion can fill it in
    const [sizeText, setSizeText] = useState<string | undefined>(
        bin && !isParameterRef(bin.size) ? String(bin.size) : undefined,
    );
    const [error, setError] = useState<string>();

    const suggested =
        range.status === 'ready' && range.value.min !== null && range.value.max !== null
            ? suggestBinSize(range.value.min, range.value.max, range.value.count)
            : undefined;
    const shownSize = sizeText ?? (suggested !== undefined ? String(suggested) : '');
    const size = Number(shownSize);

    let problem: string | undefined;
    if (!name.trim()) problem = 'Give the bins a name';
    else if (fromParameter && !parameterId) problem = 'Pick a parameter';
    else if (!fromParameter && !(shownSize.trim() !== '' && size > 0 && Number.isFinite(size))) {
        problem = 'The size must be a number above 0';
    }

    function submit() {
        const field = newBinField(of, fromParameter ? { parameter: parameterId } : size, name);
        const command = bin
            ? replaceFieldCommand(dataSource.id, { ...field, id: bin.id } as BinField)
            : addFieldCommand(dataSource.id, field);
        const failed = run(command);
        if (failed) setError(failed);
        else onClose();
    }

    return (
        <Dialog
            title={bin ? `Edit ${bin.name}` : `Create bins of ${of.name}`}
            submitLabel={bin ? 'Save' : 'Create'}
            problem={problem ?? error}
            onSubmit={submit}
            onClose={onClose}
            testId="bin-dialog"
        >
            <FormRow label="Name" htmlFor="bin-name">
                <input
                    id="bin-name"
                    className="dm-input"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    autoComplete="off"
                />
            </FormRow>
            <FormRow
                label="Size"
                htmlFor="bin-size"
                hint={
                    range.status === 'ready' && range.value.min !== null ? (
                        <>
                            {numberFormat.format(range.value.min)} to{' '}
                            {numberFormat.format(range.value.max ?? 0)} over{' '}
                            {numberFormat.format(range.value.count)} values
                            {suggested !== undefined ? `, suggested ${suggested}` : ''}
                        </>
                    ) : range.status === 'loading' ? (
                        'Reading the field’s range…'
                    ) : undefined
                }
            >
                {numeric.length > 0 ? (
                    <div className="dm-segmented" role="radiogroup" aria-label="Size from">
                        <button
                            type="button"
                            role="radio"
                            aria-checked={!fromParameter}
                            onClick={() => setFromParameter(false)}
                        >
                            Fixed
                        </button>
                        <button
                            type="button"
                            role="radio"
                            aria-checked={fromParameter}
                            onClick={() => setFromParameter(true)}
                        >
                            Parameter
                        </button>
                    </div>
                ) : null}
                {fromParameter ? (
                    <div className="dm-select">
                        <select
                            aria-label="Size parameter"
                            value={parameterId}
                            onChange={(event) => setParameterId(event.target.value)}
                        >
                            {numeric.map((parameter) => (
                                <option key={parameter.id} value={parameter.id}>
                                    {parameter.name} ({String(parameter.value)})
                                </option>
                            ))}
                        </select>
                    </div>
                ) : (
                    <input
                        id="bin-size"
                        className="dm-input is-number"
                        inputMode="decimal"
                        value={shownSize}
                        onChange={(event) => setSizeText(event.target.value)}
                        autoComplete="off"
                    />
                )}
            </FormRow>
        </Dialog>
    );
}
