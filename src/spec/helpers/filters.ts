// Sheet filters (Filters shelf) and data source filters (extract and data source steps)
import type { Id } from '../common.ts';
import type { Filter, FilterCondition, FilterStage, SourceFilter } from '../filters.ts';
import { nextId, sheetIds } from '../ids.ts';
import { isGeneratedField } from '../resolve.ts';
import type { Workbook } from '../workbook.ts';
import { removeDashboardItems } from './dashboards.ts';
import {
    getDataSource,
    getField,
    getSheet,
    getSheetDataSource,
    replaceById,
    SpecError,
    updateDataSource,
    updateSheet,
    type WithOptionalId,
} from './internal.ts';

export type NewFilter = WithOptionalId<Filter>;

export function addFilter(workbook: Workbook, sheetId: Id, filter: NewFilter): Workbook {
    const sheet = getSheet(workbook, sheetId);
    if (!isGeneratedField(filter.field))
        getField(getSheetDataSource(workbook, sheet), filter.field);

    const taken = sheetIds(sheet);
    const id = filter.id ?? nextId('f', taken);
    if (taken.includes(id)) throw new SpecError(`Id "${id}" is already used on "${sheetId}"`);
    const added: Filter = { ...filter, id };
    return updateSheet(workbook, sheetId, (s) => ({ ...s, filters: [...s.filters, added] }));
}

// Removes the filter and its filter cards on dashboards
export function removeFilter(workbook: Workbook, sheetId: Id, filterId: Id): Workbook {
    const sheet = getSheet(workbook, sheetId);
    if (!sheet.filters.some((filter) => filter.id === filterId)) {
        throw new SpecError(`Unknown filter "${filterId}" on sheet "${sheetId}"`);
    }
    const withoutFilter = updateSheet(workbook, sheetId, (s) => ({
        ...s,
        filters: s.filters.filter((filter) => filter.id !== filterId),
    }));
    return removeDashboardItems(
        withoutFilter,
        (item) =>
            item.kind === 'filterCard' && item.sheetId === sheetId && item.filterId === filterId,
    );
}

function changeFilter(
    workbook: Workbook,
    sheetId: Id,
    filterId: Id,
    update: (filter: Filter) => Filter,
): Workbook {
    const sheet = getSheet(workbook, sheetId);
    if (!sheet.filters.some((filter) => filter.id === filterId)) {
        throw new SpecError(`Unknown filter "${filterId}" on sheet "${sheetId}"`);
    }
    return updateSheet(workbook, sheetId, (s) => {
        const filters = replaceById(s.filters, filterId, update);
        return filters === s.filters ? s : { ...s, filters };
    });
}

// "Add to context" / "Remove from context" and friends: only the stage changes.
// Moving to the measure stage needs an aggregation, so it is refused without one.
export function setFilterStage(
    workbook: Workbook,
    sheetId: Id,
    filterId: Id,
    stage: FilterStage,
): Workbook {
    return changeFilter(workbook, sheetId, filterId, (filter) => {
        if (filter.stage === stage) return filter;
        if (stage === 'measure' && !filter.aggregation) {
            throw new SpecError('A measure filter needs an aggregation');
        }
        return { ...filter, stage };
    });
}

// Replace what the filter keeps (the list, the range, the pattern, ...)
export function setFilterCondition(
    workbook: Workbook,
    sheetId: Id,
    filterId: Id,
    condition: FilterCondition,
): Workbook {
    return changeFilter(workbook, sheetId, filterId, (filter) =>
        JSON.stringify(filter.condition) === JSON.stringify(condition)
            ? filter
            : { ...filter, condition },
    );
}

// Which list a data source filter goes in: 'extract' (step 1) or 'dataSource' (step 2)
export type SourceFilterStep = 'extract' | 'dataSource';

function listKey(step: SourceFilterStep) {
    return step === 'extract' ? 'extractFilters' : 'dataSourceFilters';
}

export function addDataSourceFilter(
    workbook: Workbook,
    dataSourceId: Id,
    step: SourceFilterStep,
    filter: WithOptionalId<SourceFilter>,
): Workbook {
    const dataSource = getDataSource(workbook, dataSourceId);
    getField(dataSource, filter.field);
    const taken = [...dataSource.extractFilters, ...dataSource.dataSourceFilters].map((f) => f.id);
    const id = filter.id ?? nextId('dsf', taken);
    if (taken.includes(id)) throw new SpecError(`Id "${id}" is already used on "${dataSourceId}"`);

    const key = listKey(step);
    return updateDataSource(workbook, dataSourceId, (d) => ({
        ...d,
        [key]: [...d[key], { ...filter, id }],
    }));
}

export function removeDataSourceFilter(
    workbook: Workbook,
    dataSourceId: Id,
    filterId: Id,
): Workbook {
    const dataSource = getDataSource(workbook, dataSourceId);
    const inExtract = dataSource.extractFilters.some((f) => f.id === filterId);
    const inSource = dataSource.dataSourceFilters.some((f) => f.id === filterId);
    if (!inExtract && !inSource) {
        throw new SpecError(`Unknown data source filter "${filterId}" on "${dataSourceId}"`);
    }
    const key = listKey(inExtract ? 'extract' : 'dataSource');
    return updateDataSource(workbook, dataSourceId, (d) => ({
        ...d,
        [key]: d[key].filter((f) => f.id !== filterId),
    }));
}
