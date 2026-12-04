// Rules the schema can't express: references between ids, and view rules such as "strings
// can't be continuous". Returns diagnostics and never throws, so a file with problems can
// still be opened and shown with its errors.
import type { DimRef, Id, ParameterRef, Scalar } from './common.ts';
import type { Dashboard, LayoutNode } from './dashboard.ts';
import type { DataSource, Field } from './dataSource.ts';
import type { Filter, FilterCondition } from './filters.ts';
import {
    canBeContinuous,
    findField,
    isDateType,
    isGeneratedField,
    MEASURE_VALUES,
    resolvePill,
    sheetPills,
    type PillLocation,
} from './resolve.ts';
import type { Pill, Sheet } from './sheet.ts';
import type { PointState, Story } from './story.ts';
import type { Addressing } from './tableCalc.ts';
import type { Parameter, Workbook } from './workbook.ts';

export interface Diagnostic {
    severity: 'error' | 'warning';
    message: string;
    // Where in the workbook JSON, like ['sheets', 0, 'rows', 1]
    path: (string | number)[];
}

type Path = (string | number)[];
type Report = (severity: Diagnostic['severity'], path: Path, message: string) => void;

export function validate(workbook: Workbook): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];
    const report: Report = (severity, path, message) =>
        diagnostics.push({ severity, message, path });

    checkWorkbookIds(workbook, report);
    workbook.parameters.forEach((parameter, i) =>
        checkParameter(workbook, parameter, ['parameters', i], report),
    );
    workbook.dataSources.forEach((dataSource, i) =>
        checkDataSource(workbook, dataSource, ['dataSources', i], report),
    );
    workbook.sheets.forEach((sheet, i) => checkSheet(workbook, sheet, ['sheets', i], report));
    workbook.dashboards.forEach((dashboard, i) =>
        checkDashboard(workbook, dashboard, ['dashboards', i], report),
    );
    (workbook.stories ?? []).forEach((story, i) =>
        checkStory(workbook, story, ['stories', i], report),
    );
    return diagnostics;
}

// Report every id that appears more than once in one list
function checkUnique(ids: Id[], path: Path, what: string, report: Report) {
    const seen = new Set<Id>();
    for (const id of ids) {
        if (seen.has(id)) report('error', path, `Duplicate ${what} id "${id}"`);
        seen.add(id);
    }
}

function checkWorkbookIds(workbook: Workbook, report: Report) {
    checkUnique(
        workbook.dataSources.map((d) => d.id),
        ['dataSources'],
        'data source',
        report,
    );
    checkUnique(
        workbook.parameters.map((p) => p.id),
        ['parameters'],
        'parameter',
        report,
    );
    // Sheets, dashboards and stories share the tab order, so they share one namespace
    const tabs = [...workbook.sheets, ...workbook.dashboards, ...(workbook.stories ?? [])].map(
        (item) => item.id,
    );
    checkUnique(tabs, ['sheets'], 'sheet, dashboard or story', report);

    checkUnique(workbook.order, ['order'], 'tab order', report);
    for (const id of workbook.order) {
        if (!tabs.includes(id)) report('error', ['order'], `Tab order lists unknown "${id}"`);
    }
    for (const id of tabs) {
        if (!workbook.order.includes(id))
            report('error', ['order'], `"${id}" is missing from the tab order`);
    }
}

function checkParameterRef(workbook: Workbook, ref: ParameterRef, path: Path, report: Report) {
    if (!workbook.parameters.some((p) => p.id === ref.parameter)) {
        report('error', path, `Unknown parameter "${ref.parameter}"`);
    }
}

function isParameterRef(value: unknown): value is ParameterRef {
    return typeof value === 'object' && value !== null && 'parameter' in value;
}

function valueFitsType(value: Scalar, dataType: Parameter['dataType']): boolean {
    if (value === null) return true;
    switch (dataType) {
        case 'string':
            return typeof value === 'string';
        case 'boolean':
            return typeof value === 'boolean';
        case 'integer':
            return typeof value === 'number' && Number.isInteger(value);
        case 'float':
            return typeof value === 'number';
        case 'date':
            return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
        case 'datetime':
            return (
                typeof value === 'string' &&
                /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?$/.test(value)
            );
    }
}

function checkParameter(workbook: Workbook, parameter: Parameter, path: Path, report: Report) {
    if (!valueFitsType(parameter.value, parameter.dataType)) {
        report(
            'error',
            [...path, 'value'],
            `Value doesn't match the parameter's type ${parameter.dataType}`,
        );
    }
    const { allowed } = parameter;
    if (allowed.kind === 'list') {
        allowed.values.forEach((entry, i) => {
            if (!valueFitsType(entry.value, parameter.dataType)) {
                report(
                    'error',
                    [...path, 'allowed', 'values', i],
                    `List value doesn't match type ${parameter.dataType}`,
                );
            }
        });
        if (!allowed.values.some((entry) => entry.value === parameter.value)) {
            report(
                'warning',
                [...path, 'value'],
                'Current value is not in the list of allowed values',
            );
        }
    }
    if (allowed.kind === 'range' && parameter.value !== null) {
        const value = parameter.value;
        const below = allowed.min !== undefined && value < allowed.min;
        const above = allowed.max !== undefined && value > allowed.max;
        if (below || above)
            report('warning', [...path, 'value'], 'Current value is outside the allowed range');
    }
    if (parameter.onOpen) {
        const dataSource = workbook.dataSources.find(
            (d) => d.id === parameter.onOpen?.dataSourceId,
        );
        if (!dataSource)
            report(
                'error',
                [...path, 'onOpen'],
                `Unknown data source "${parameter.onOpen.dataSourceId}"`,
            );
        else if (!findField(dataSource, parameter.onOpen.field)) {
            report('error', [...path, 'onOpen'], `Unknown field "${parameter.onOpen.field}"`);
        }
    }
}

// A field id that must exist in the data source (Measure Names/Values count as existing)
function checkFieldRef(
    dataSource: DataSource,
    fieldId: Id,
    path: Path,
    report: Report,
): Field | undefined {
    if (isGeneratedField(fieldId)) return undefined;
    const field = findField(dataSource, fieldId);
    if (!field) report('error', path, `Unknown field "${fieldId}"`);
    return field;
}

function checkDataSource(workbook: Workbook, dataSource: DataSource, path: Path, report: Report) {
    const fieldsPath = [...path, 'fields'];
    checkUnique(
        dataSource.fields.map((f) => f.id),
        fieldsPath,
        'field',
        report,
    );
    checkUnique(
        dataSource.hierarchies.map((h) => h.id),
        [...path, 'hierarchies'],
        'hierarchy',
        report,
    );
    const filterIds = [...dataSource.extractFilters, ...dataSource.dataSourceFilters].map(
        (f) => f.id,
    );
    checkUnique(filterIds, path, 'data source filter', report);

    const names = new Set<string>();
    dataSource.fields.forEach((field, i) => {
        const at = [...fieldsPath, i];
        if (field.id.startsWith('$'))
            report('error', at, `Field id "${field.id}" uses the reserved "$" prefix`);
        if (names.has(field.name)) report('error', at, `Duplicate field name "${field.name}"`);
        names.add(field.name);

        const aggregationForKind = field.role === 'measure' ? field.defaultAggregation : undefined;
        if (field.kind === 'continuous' && !canBeContinuous(field.dataType, aggregationForKind)) {
            report('error', at, `A ${field.dataType} field can't be continuous`);
        }
        if (field.defaultAggregation === 'agg' && field.source !== 'calc') {
            report('error', at, 'Only a calculated field can use the AGG aggregation');
        }
        checkFieldDefinition(workbook, dataSource, field, at, report);
    });

    const inHierarchy = new Set<Id>();
    dataSource.hierarchies.forEach((hierarchy, i) => {
        hierarchy.levels.forEach((level, j) => {
            const at = [...path, 'hierarchies', i, 'levels', j];
            checkFieldRef(dataSource, level, at, report);
            if (inHierarchy.has(level))
                report('error', at, `Field "${level}" is in more than one hierarchy`);
            inHierarchy.add(level);
        });
    });

    for (const key of ['extractFilters', 'dataSourceFilters'] as const) {
        dataSource[key].forEach((filter, i) => {
            const at = [...path, key, i];
            const field = checkFieldRef(dataSource, filter.field, [...at, 'field'], report);
            checkDateOption(field, filter.date, at, report);
            checkConditionRefs(
                workbook,
                dataSource,
                filter.condition,
                [...at, 'condition'],
                report,
            );
        });
    }
}

function checkFieldDefinition(
    workbook: Workbook,
    dataSource: DataSource,
    field: Field,
    path: Path,
    report: Report,
) {
    if (field.source === 'group' || field.source === 'bin' || field.source === 'set') {
        const base = checkFieldRef(dataSource, field.of, [...path, 'of'], report);
        if (field.source === 'bin' && base && !['integer', 'float'].includes(base.dataType)) {
            report('error', [...path, 'of'], 'Only a number field can be binned');
        }
    }
    if (field.source === 'bin' && isParameterRef(field.size)) {
        checkParameterRef(workbook, field.size, [...path, 'size'], report);
    }
    if (field.source !== 'set') return;

    const definition = field.definition;
    const at = [...path, 'definition'];
    if (definition.kind === 'combined') {
        for (const side of ['left', 'right'] as const) {
            const other = findField(dataSource, definition[side]);
            if (!other || other.source !== 'set') {
                report('error', [...at, side], `"${definition[side]}" is not a set`);
            } else if (other.of !== field.of) {
                report('error', [...at, side], 'Combined sets must be on the same field');
            }
        }
    }
    if (definition.kind === 'topN') {
        checkFieldRef(dataSource, definition.by, [...at, 'by'], report);
        if (isParameterRef(definition.n))
            checkParameterRef(workbook, definition.n, [...at, 'n'], report);
    }
    if (definition.kind === 'condition' && definition.condition.kind === 'compare') {
        checkFieldRef(dataSource, definition.condition.by, [...at, 'condition', 'by'], report);
        const value = definition.condition.value;
        if (isParameterRef(value))
            checkParameterRef(workbook, value, [...at, 'condition', 'value'], report);
    }
}

function checkDateOption(field: Field | undefined, date: unknown, path: Path, report: Report) {
    if (field && date && !isDateType(field.dataType)) {
        report(
            'error',
            [...path, 'date'],
            `Field "${field.id}" is not a date, so it has no date option`,
        );
    }
}

// Fields and parameters named inside a filter condition
function checkConditionRefs(
    workbook: Workbook,
    dataSource: DataSource,
    condition: FilterCondition,
    path: Path,
    report: Report,
) {
    if (condition.kind === 'range') {
        for (const bound of [condition.min, condition.max]) {
            if (isParameterRef(bound)) checkParameterRef(workbook, bound, path, report);
        }
    }
    if (condition.kind === 'relativeDate' && isParameterRef(condition.anchor)) {
        checkParameterRef(workbook, condition.anchor, [...path, 'anchor'], report);
    }
    if (
        condition.kind === 'relativeDate' &&
        (condition.mode === 'lastN' || condition.mode === 'nextN') &&
        !condition.n
    ) {
        report('error', [...path, 'n'], 'Last N and Next N need n');
    }
    if (condition.kind === 'topN') {
        checkFieldRef(dataSource, condition.by, [...path, 'by'], report);
        if (isParameterRef(condition.n))
            checkParameterRef(workbook, condition.n, [...path, 'n'], report);
    }
    if (condition.kind === 'compare') {
        checkFieldRef(dataSource, condition.by, [...path, 'by'], report);
        if (isParameterRef(condition.value))
            checkParameterRef(workbook, condition.value, [...path, 'value'], report);
    }
    if (condition.kind === 'tuples') {
        condition.fields.forEach((ref, i) =>
            checkFieldRef(dataSource, ref.field, [...path, 'fields', i], report),
        );
        condition.values.forEach((tuple, i) => {
            if (tuple.length !== condition.fields.length) {
                report(
                    'error',
                    [...path, 'values', i],
                    `Expected ${condition.fields.length} values, got ${tuple.length}`,
                );
            }
        });
    }
}

function pillPath(sheetPath: Path, sheet: Sheet, location: PillLocation): Path {
    if (location.shelf !== 'marks') return [...sheetPath, location.shelf, location.index];
    const layerIndex = sheet.layers.findIndex((l) => l.id === location.layerId);
    const base = [...sheetPath, 'layers', layerIndex, 'encodings', location.encoding];
    const single = ['color', 'size', 'shape', 'path', 'angle'].includes(location.encoding);
    return single ? base : [...base, location.index];
}

function sameDimRef(ref: DimRef, pill: Pill): boolean {
    return ref.field === pill.field && JSON.stringify(ref.date) === JSON.stringify(pill.date);
}

// Dimensions in the view, for table calc addressing
function viewDimensionsOf(sheet: Sheet, dataSource: DataSource): Pill[] {
    return sheetPills(sheet)
        .map((l) => resolvePill(l.pill, dataSource))
        .filter((r) => r?.role === 'dimension')
        .map((r) => r!.pill);
}

function checkSheet(workbook: Workbook, sheet: Sheet, path: Path, report: Report) {
    const located = sheetPills(sheet);
    checkUnique(
        located.map((l) => l.pill.id),
        path,
        'pill',
        report,
    );
    checkUnique(
        sheet.layers.map((l) => l.id),
        [...path, 'layers'],
        'marks layer',
        report,
    );
    checkUnique(
        sheet.filters.map((f) => f.id),
        [...path, 'filters'],
        'filter',
        report,
    );
    checkUnique(
        sheet.analytics.map((a) => a.id),
        [...path, 'analytics'],
        'analytics item',
        report,
    );

    const dataSource = workbook.dataSources.find((d) => d.id === sheet.dataSourceId);
    if (!dataSource) {
        report('error', [...path, 'dataSourceId'], `Unknown data source "${sheet.dataSourceId}"`);
        return;
    }

    const viewDimensions = viewDimensionsOf(sheet, dataSource);
    const axisPills = [...sheet.rows, ...sheet.columns];

    for (const { pill, location } of located) {
        const at = pillPath(path, sheet, location);
        const field = checkFieldRef(dataSource, pill.field, [...at, 'field'], report);
        const resolved = resolvePill(pill, dataSource);
        if (!resolved) continue;

        checkDateOption(field, pill.date, at, report);
        if (
            resolved.kind === 'continuous' &&
            !canBeContinuous(resolved.dataType, resolved.aggregation)
        ) {
            report('error', at, `A ${resolved.dataType} pill can't be continuous`);
        }
        if (
            location.shelf === 'marks' &&
            location.encoding === 'shape' &&
            resolved.kind !== 'discrete'
        ) {
            report('error', at, 'Shape only takes a discrete pill');
        }
        if (
            location.shelf === 'marks' &&
            location.encoding === 'angle' &&
            resolved.role !== 'measure'
        ) {
            report('error', at, 'Angle only takes a measure');
        }
        if (
            location.shelf === 'measureValues' &&
            (resolved.role !== 'measure' || pill.field === MEASURE_VALUES)
        ) {
            report('error', at, 'Measure Values only holds measures');
        }
        if (pill.aggregation === 'agg' && field?.defaultAggregation !== 'agg') {
            report(
                'error',
                [...at, 'aggregation'],
                'AGG only applies to a calculation that aggregates itself',
            );
        }
        if (
            field?.defaultAggregation === 'agg' &&
            resolved.role === 'measure' &&
            resolved.aggregation !== 'agg'
        ) {
            report(
                'error',
                [...at, 'aggregation'],
                'A calculation that aggregates itself can only use AGG',
            );
        }
        if (pill.tableCalc) {
            if (resolved.role !== 'measure')
                report('error', [...at, 'tableCalc'], 'Table calculations only apply to measures');
            checkAddressing(
                pill.tableCalc.compute,
                viewDimensions,
                [...at, 'tableCalc', 'compute'],
                report,
            );
        }
        if (pill.sort && resolved.role !== 'dimension') {
            report('warning', [...at, 'sort'], 'Only dimension pills are sorted');
        }
        if (pill.sort && (pill.sort.by === 'field' || pill.sort.by === 'nested')) {
            checkFieldRef(dataSource, pill.sort.field, [...at, 'sort', 'field'], report);
        }
        if (pill.dualAxis) {
            const onAxis = location.shelf === 'rows' || location.shelf === 'columns';
            const previous = onAxis ? sheet[location.shelf][location.index - 1] : undefined;
            const previousKind = previous ? resolvePill(previous, dataSource)?.kind : undefined;
            if (!onAxis || previousKind !== 'continuous' || resolved.kind !== 'continuous') {
                report(
                    'error',
                    [...at, 'dualAxis'],
                    'Dual axis needs a continuous pill right after another one on Rows or Columns',
                );
            }
        }
    }

    if (located.some((l) => l.pill.field === MEASURE_VALUES) && sheet.measureValues.length === 0) {
        report(
            'warning',
            [...path, 'measureValues'],
            'Measure Values is used but holds no measures',
        );
    }

    // Marks cards: the first is the shared card, the others belong to one axis measure each
    sheet.layers.forEach((layer, i) => {
        const at = [...path, 'layers', i];
        if (i === 0 && layer.pillId)
            report('error', [...at, 'pillId'], 'The first Marks card belongs to every measure');
        if (i > 0 && !layer.pillId)
            report('error', [...at, 'pillId'], 'Only the first Marks card can be shared');
        if (!layer.pillId) return;
        const pill = axisPills.find((p) => p.id === layer.pillId);
        if (!pill || resolvePill(pill, dataSource)?.kind !== 'continuous') {
            report(
                'error',
                [...at, 'pillId'],
                `"${layer.pillId}" is not a continuous pill on Rows or Columns`,
            );
        }
    });
    checkUnique(
        sheet.layers.flatMap((l) => (l.pillId ? [l.pillId] : [])),
        [...path, 'layers'],
        'Marks card measure',
        report,
    );

    sheet.filters.forEach((filter, i) =>
        checkFilter(workbook, dataSource, filter, viewDimensions, [...path, 'filters', i], report),
    );

    sheet.analytics.forEach((item, i) => {
        const at = [...path, 'analytics', i];
        if ('axisPillId' in item) {
            const pill = axisPills.find((p) => p.id === item.axisPillId);
            if (!pill || resolvePill(pill, dataSource)?.kind !== 'continuous') {
                report(
                    'error',
                    [...at, 'axisPillId'],
                    `"${item.axisPillId}" is not a continuous pill on Rows or Columns`,
                );
            }
        }
        const values =
            item.kind === 'referenceLine'
                ? [item.value]
                : item.kind === 'referenceBand'
                  ? [item.from, item.to]
                  : item.kind === 'distributionBand' && item.distribution.type === 'percentages'
                    ? [item.distribution.of]
                    : [];
        for (const value of values) {
            if (value.source === 'parameter') checkParameterRef(workbook, value, at, report);
            if (value.source === 'measure') checkFieldRef(dataSource, value.field, at, report);
        }
        if (item.kind === 'cluster') {
            item.variables.forEach((v, j) =>
                checkFieldRef(dataSource, v, [...at, 'variables', j], report),
            );
        }
    });
}

// Specific Dimensions must name dimensions that are in the view
function checkAddressing(
    addressing: Addressing,
    viewDimensions: Pill[],
    path: Path,
    report: Report,
) {
    if (addressing.using !== 'specific') return;
    const refs = [
        ...addressing.fields.map((ref, i) => ({ ref, at: [...path, 'fields', i] })),
        ...(addressing.atLevel ? [{ ref: addressing.atLevel, at: [...path, 'atLevel'] }] : []),
        ...(addressing.restartEvery
            ? [{ ref: addressing.restartEvery, at: [...path, 'restartEvery'] }]
            : []),
    ];
    for (const { ref, at } of refs) {
        if (!viewDimensions.some((pill) => sameDimRef(ref, pill))) {
            report('error', at, `"${ref.field}" is not a dimension in the view`);
        }
    }
}

function checkFilter(
    workbook: Workbook,
    dataSource: DataSource,
    filter: Filter,
    viewDimensions: Pill[],
    path: Path,
    report: Report,
) {
    const field = checkFieldRef(dataSource, filter.field, [...path, 'field'], report);
    checkDateOption(field, filter.date, path, report);
    checkConditionRefs(workbook, dataSource, filter.condition, [...path, 'condition'], report);

    if (filter.stage === 'measure' && !filter.aggregation) {
        report('error', [...path, 'aggregation'], 'A measure filter needs an aggregation');
    }
    if ((filter.stage === 'context' || filter.stage === 'dimension') && filter.aggregation) {
        report('error', [...path, 'aggregation'], 'An aggregated filter runs at the measure stage');
    }
    if (filter.tableCalc && filter.stage !== 'tableCalc') {
        report(
            'error',
            [...path, 'tableCalc'],
            'A filter with a table calc runs at the table calc stage',
        );
    }
    if (filter.tableCalc) {
        checkAddressing(
            filter.tableCalc.compute,
            viewDimensions,
            [...path, 'tableCalc', 'compute'],
            report,
        );
    }
    const { condition } = filter;
    if (condition.kind === 'tuples') {
        const first = condition.fields[0];
        if (
            first.field !== filter.field ||
            JSON.stringify(first.date) !== JSON.stringify(filter.date)
        ) {
            report(
                'error',
                [...path, 'condition', 'fields', 0],
                "The first tuple field must be the filter's own field",
            );
        }
    }
    if (filter.origin) {
        const actionId = filter.origin.actionId;
        const exists = workbook.dashboards.some((d) => d.actions.some((a) => a.id === actionId));
        if (!exists)
            report(
                'warning',
                [...path, 'origin'],
                `Filter comes from unknown action "${actionId}"`,
            );
    }
}

function layoutItems(node: LayoutNode, path: Path): { node: LayoutNode; path: Path }[] {
    if (node.type === 'item') return [{ node, path }];
    return [
        { node, path },
        ...node.children.flatMap((child, i) => layoutItems(child, [...path, 'children', i])),
    ];
}

function checkDashboard(workbook: Workbook, dashboard: Dashboard, path: Path, report: Report) {
    const nodes = [
        ...layoutItems(dashboard.root, [...path, 'root']),
        ...dashboard.floating.flatMap((f, i) =>
            layoutItems(f.node, [...path, 'floating', i, 'node']),
        ),
    ];
    checkUnique(
        [...nodes.map((n) => n.node.id), ...dashboard.actions.map((a) => a.id)],
        path,
        'layout node or action',
        report,
    );

    const sheetIds = workbook.sheets.map((s) => s.id);
    const tabIds = workbook.order;
    for (const { node, path: at } of nodes) {
        if (node.type !== 'item') continue;
        const item = node.item;
        if (item.kind === 'sheet' || item.kind === 'legend' || item.kind === 'filterCard') {
            const sheet = workbook.sheets.find((s) => s.id === item.sheetId);
            if (!sheet) {
                report('error', [...at, 'item', 'sheetId'], `Unknown sheet "${item.sheetId}"`);
                continue;
            }
            if (item.kind === 'filterCard' && !sheet.filters.some((f) => f.id === item.filterId)) {
                report(
                    'error',
                    [...at, 'item', 'filterId'],
                    `Unknown filter "${item.filterId}" on "${sheet.id}"`,
                );
            }
            if (
                item.kind === 'legend' &&
                item.layerId &&
                !sheet.layers.some((l) => l.id === item.layerId)
            ) {
                report(
                    'error',
                    [...at, 'item', 'layerId'],
                    `Unknown marks layer "${item.layerId}"`,
                );
            }
        }
        if (
            item.kind === 'parameterControl' &&
            !workbook.parameters.some((p) => p.id === item.parameterId)
        ) {
            report(
                'error',
                [...at, 'item', 'parameterId'],
                `Unknown parameter "${item.parameterId}"`,
            );
        }
        if (item.kind === 'navigation' && !tabIds.includes(item.target)) {
            report(
                'error',
                [...at, 'item', 'target'],
                `Unknown sheet, dashboard or story "${item.target}"`,
            );
        }
    }

    const dataSourcesOf = (ids: Id[]) =>
        workbook.sheets
            .filter((s) => ids.includes(s.id))
            .map((s) => workbook.dataSources.find((d) => d.id === s.dataSourceId))
            .filter((d): d is DataSource => d !== undefined);
    const existsIn = (dataSources: DataSource[], fieldId: Id) =>
        isGeneratedField(fieldId) || dataSources.some((d) => findField(d, fieldId));

    dashboard.actions.forEach((action, i) => {
        const at = [...path, 'actions', i];
        action.sources.forEach((id, j) => {
            if (!sheetIds.includes(id))
                report('error', [...at, 'sources', j], `Unknown sheet "${id}"`);
        });
        const sources = dataSourcesOf(action.sources);

        if (action.kind === 'filter' || action.kind === 'highlight') {
            action.targets.forEach((id, j) => {
                if (!sheetIds.includes(id))
                    report('error', [...at, 'targets', j], `Unknown sheet "${id}"`);
            });
            const targets = dataSourcesOf(action.targets);
            if (action.kind === 'filter' && action.fields.mode === 'selected') {
                action.fields.pairs.forEach((pair, j) => {
                    if (!existsIn(sources, pair.source))
                        report(
                            'error',
                            [...at, 'fields', 'pairs', j, 'source'],
                            `Unknown field "${pair.source}"`,
                        );
                    if (!existsIn(targets, pair.target))
                        report(
                            'error',
                            [...at, 'fields', 'pairs', j, 'target'],
                            `Unknown field "${pair.target}"`,
                        );
                });
            }
            if (action.kind === 'highlight' && action.fields.mode === 'selected') {
                action.fields.fields.forEach((fieldId, j) => {
                    if (!existsIn(sources, fieldId))
                        report(
                            'error',
                            [...at, 'fields', 'fields', j],
                            `Unknown field "${fieldId}"`,
                        );
                });
            }
        }
        if (action.kind === 'filter' && action.targetDashboard) {
            if (!workbook.dashboards.some((d) => d.id === action.targetDashboard)) {
                report(
                    'error',
                    [...at, 'targetDashboard'],
                    `Unknown dashboard "${action.targetDashboard}"`,
                );
            }
        }
        if (action.kind === 'parameter') {
            if (!workbook.parameters.some((p) => p.id === action.parameterId)) {
                report(
                    'error',
                    [...at, 'parameterId'],
                    `Unknown parameter "${action.parameterId}"`,
                );
            }
            if (!existsIn(sources, action.field))
                report('error', [...at, 'field'], `Unknown field "${action.field}"`);
        }
        if (action.kind === 'set') {
            const isSet = sources.some((d) => findField(d, action.setField)?.source === 'set');
            if (!isSet) report('error', [...at, 'setField'], `"${action.setField}" is not a set`);
        }
        if (action.kind === 'goToSheet' && !tabIds.includes(action.target)) {
            report(
                'error',
                [...at, 'target'],
                `Unknown sheet, dashboard or story "${action.target}"`,
            );
        }
        if (action.kind === 'url' && action.target.mode === 'webPage') {
            const itemId = action.target.itemId;
            const target = nodes.find((n) => n.node.id === itemId)?.node;
            if (target?.type !== 'item' || target.item.kind !== 'webPage') {
                report('error', [...at, 'target', 'itemId'], `"${itemId}" is not a web page tile`);
            }
        }
    });
}

// ---------- stories ----------

function checkStory(workbook: Workbook, story: Story, path: Path, report: Report) {
    checkUnique(
        story.points.map((p) => p.id),
        [...path, 'points'],
        'story point',
        report,
    );
    const stories = new Set((workbook.stories ?? []).map((s) => s.id));
    const shows = new Set([...workbook.sheets, ...workbook.dashboards].map((item) => item.id));
    story.points.forEach((point, i) => {
        const at = [...path, 'points', i];
        checkPointState(workbook, point.state, [...at, 'state'], report);
        if (shows.has(point.target)) return;
        if (stories.has(point.target)) {
            report(
                'error',
                [...at, 'target'],
                `A story point can't show a story ("${point.target}")`,
            );
        } else {
            // Deleting a sheet keeps the points that showed it, so the author sees what's
            // missing instead of losing the caption and state without a word
            report(
                'warning',
                [...at, 'target'],
                `Story point shows "${point.target}", which is gone`,
            );
        }
    });
}

// A point's state is checked like the workbook parts it overrides, but its problems are
// warnings: showing the point only skips what doesn't fit. Keys for sheets, parameters or
// set fields that are gone are skipped when the point shows, so they aren't reported.
function checkPointState(workbook: Workbook, state: PointState, path: Path, report: Report) {
    const warn: Report = (_severity, at, message) => report('warning', at, message);

    for (const [sheetId, patch] of Object.entries(state.filters)) {
        const sheet = workbook.sheets.find((s) => s.id === sheetId);
        const dataSource = workbook.dataSources.find((d) => d.id === sheet?.dataSourceId);
        if (!sheet || !dataSource) continue;
        const viewDimensions = viewDimensionsOf(sheet, dataSource);
        patch.set.forEach((filter, i) =>
            checkFilter(
                workbook,
                dataSource,
                filter,
                viewDimensions,
                [...path, 'filters', sheetId, 'set', i],
                warn,
            ),
        );
    }

    for (const [parameterId, value] of Object.entries(state.parameters)) {
        const parameter = workbook.parameters.find((p) => p.id === parameterId);
        if (parameter && !valueFitsType(value, parameter.dataType)) {
            warn(
                'error',
                [...path, 'parameters', parameterId],
                `Value doesn't match the parameter's type ${parameter.dataType}`,
            );
        }
    }

    for (const [dataSourceId, definitions] of Object.entries(state.sets)) {
        const dataSource = workbook.dataSources.find((d) => d.id === dataSourceId);
        if (!dataSource) continue;
        for (const [fieldId, definition] of Object.entries(definitions)) {
            const field = findField(dataSource, fieldId);
            if (field?.source !== 'set') continue;
            checkFieldDefinition(
                workbook,
                dataSource,
                { ...field, definition },
                [...path, 'sets', dataSourceId, fieldId],
                warn,
            );
        }
    }
}
