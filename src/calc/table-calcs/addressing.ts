// "Compute using": which view dimensions a table calc moves along (addressing) and which
// split it into partitions (calculations.md §3.1). Every dimension in the view is in
// exactly one of the two. Lists are outermost first: the first dimension changes slowest
// as the calc moves through a partition.
import type { Addressing, DateOption, DimRef, FieldId } from '../../spec/index.ts';
import type { OrderKey } from './types.ts';

// A dimension of the view: a column of the marks query and where its pill sits
export interface ViewDimension {
    column: string;
    field: FieldId;
    date?: DateOption;
    // Columns and Rows count for Table and Pane. Pages and the Marks card only ever
    // partition, unless Specific Dimensions picks them.
    place: 'columns' | 'rows' | 'pages' | 'marks';
    // How the view orders this dimension's values: its header sort
    order: OrderKey[];
}

export interface ResolvedAddressing {
    addressing: ViewDimension[];
    partitioning: ViewDimension[];
    // Specific Dimensions only: references that aren't a dimension in the view
    missing: { ref: DimRef; key: 'fields' | 'atLevel' | 'restartEvery'; index?: number }[];
}

export function sameDimension(ref: DimRef, dimension: ViewDimension): boolean {
    return (
        ref.field === dimension.field &&
        JSON.stringify(ref.date ?? null) === JSON.stringify(dimension.date ?? null)
    );
}

export function resolveAddressing(
    compute: Addressing,
    dimensions: ViewDimension[],
): ResolvedAddressing {
    const across = dimensions.filter((dimension) => dimension.place === 'columns');
    const down = dimensions.filter((dimension) => dimension.place === 'rows');
    const innermost = (list: ViewDimension[]) => list.slice(-1);
    const missing: ResolvedAddressing['missing'] = [];

    let addressing: ViewDimension[];
    switch (compute.using) {
        case 'tableAcross':
            addressing = across;
            break;
        case 'tableDown':
            addressing = down;
            break;
        // Across then down: move along a row first, so Rows is the outer level
        case 'tableAcrossThenDown':
            addressing = [...down, ...across];
            break;
        case 'tableDownThenAcross':
            addressing = [...across, ...down];
            break;
        case 'paneAcross':
            addressing = innermost(across);
            break;
        case 'paneDown':
            addressing = innermost(down);
            break;
        case 'paneAcrossThenDown':
            addressing = [...innermost(down), ...innermost(across)];
            break;
        case 'paneDownThenAcross':
            addressing = [...innermost(across), ...innermost(down)];
            break;
        case 'cell':
            addressing = [];
            break;
        case 'specific': {
            addressing = [];
            compute.fields.forEach((ref, index) => {
                const found = dimensions.find((dimension) => sameDimension(ref, dimension));
                if (!found) missing.push({ ref, key: 'fields', index });
                else if (!addressing.includes(found)) addressing.push(found);
            });

            // Restarting every X: X and everything outside it partition
            if (compute.restartEvery) {
                const at = addressing.findIndex((d) => sameDimension(compute.restartEvery!, d));
                if (at === -1) missing.push({ ref: compute.restartEvery, key: 'restartEvery' });
                else addressing = addressing.slice(at + 1);
            }
            // At the level X: the calc steps along X and the levels outside it. Levels
            // inside X partition, so each one is compared with its own kind: with Year,
            // Month at the level of Year, March is compared with the March before.
            if (compute.atLevel) {
                const at = addressing.findIndex((d) => sameDimension(compute.atLevel!, d));
                if (at === -1) missing.push({ ref: compute.atLevel, key: 'atLevel' });
                else addressing = addressing.slice(0, at + 1);
            }
            break;
        }
    }

    const partitioning = dimensions.filter((dimension) => !addressing.includes(dimension));
    return { addressing, partitioning, missing };
}

// The default "compute using" for a new table calc: Table (across), or Table (down) when
// nothing is across and something is down, so a table of months on Rows runs down it
export function defaultAddressing(dimensions: ViewDimension[]): Addressing {
    const across = dimensions.some((dimension) => dimension.place === 'columns');
    const down = dimensions.some((dimension) => dimension.place === 'rows');
    return { using: !across && down ? 'tableDown' : 'tableAcross' };
}
