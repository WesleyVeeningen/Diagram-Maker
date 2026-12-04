// compile(sheet, dataSource): our VizQL. Pure, no data needed. It decides what to ask
// DuckDB (one marks query, built as the CTE chain in stages.ts) and how the answer will be
// laid out (the pane layout). assemble() fills the layout with the rows that come back.
import {
    isGeneratedField,
    MEASURE_NAMES,
    MEASURE_VALUES,
    sheetPills,
    type DataSource,
    type Diagnostic,
    type Id,
    type MarksLayer,
    type Pill,
    type ResolvedPill,
    type Sheet,
} from '../spec/index.ts';
import { createTableCalcPlanner } from '../calc/table-calcs/plan.ts';
import { autoMarkType } from '../showme/index.ts';
import { formatAlgebra, shelfAlgebra } from './algebra.ts';
import {
    createColumnSet,
    pillCaption,
    resolveOrReport,
    type Path,
    type Report,
} from './columns.ts';
import { stageExtensions } from './extensions.ts';
import { planSort, sortTerms, type SortRequest } from './filters/index.ts';
import { quoteId } from './sql.ts';
import { emptyStages, renderSql } from './stages.ts';
import {
    MEASURE_NAMES_COLUMN,
    MEASURE_VALUES_COLUMN,
    type AxisSlot,
    type CompileOptions,
    type CompileResult,
    type EncodingRef,
    type HeaderLevel,
    type LayerLayout,
    type MeasureValuesMember,
    type PostStep,
    type ResolvedMarkType,
    type ShelfLayout,
} from './types.ts';

const shelfNames = { rows: 'Rows', columns: 'Columns' };

export function compile(
    sheet: Sheet,
    dataSource: DataSource,
    options: CompileOptions = {},
): CompileResult {
    const diagnostics: Diagnostic[] = [];
    const report: Report = (severity, path, message) =>
        diagnostics.push({ severity, message, path });

    if (sheet.dataSourceId !== dataSource.id) {
        report('error', ['dataSourceId'], `Sheet uses data source "${sheet.dataSourceId}"`);
        return { ok: false, diagnostics };
    }

    const aggregate = sheet.options.aggregateMeasures;
    const parameters = options.parameters ?? [];
    const set = createColumnSet(dataSource, report, parameters);
    const tableCalcs = createTableCalcPlanner({ dataSource, parameters, aggregate, report });
    // Every pill we resolved, for the Automatic mark rule
    const resolvedPills = new Map<Id, ResolvedPill>();

    // A layer with pillId is the whole Marks card for that one measure, the first layer is
    // the card for everything else
    function layerFor(pillId: Id): Id {
        return sheet.layers.find((layer) => layer.pillId === pillId)?.id ?? sheet.layers[0].id;
    }

    // The result column a pill reads. Measure Names and Measure Values only exist after the
    // unpivot in assemble(). A dimension on Tooltip doesn't split marks, so it's shown as
    // ATTR() (vizql.md §3).
    function pillColumn(resolved: ResolvedPill, path: Path, onTooltip = false) {
        resolvedPills.set(resolved.pill.id, resolved);
        if (resolved.pill.field === MEASURE_NAMES) return MEASURE_NAMES_COLUMN;
        if (resolved.pill.field === MEASURE_VALUES) return MEASURE_VALUES_COLUMN;

        // A table calc pill reads the calc's column, which assemble() fills (#23). A quick
        // table calc's input is the column the pill reads without it.
        if (tableCalcs.handles(resolved)) {
            const plain = { ...resolved, pill: { ...resolved.pill, tableCalc: undefined } };
            return tableCalcs.pillColumn(resolved, path, () => plainColumn(plain, path, onTooltip));
        }
        return plainColumn(resolved, path, onTooltip);
    }

    function plainColumn(resolved: ResolvedPill, path: Path, onTooltip: boolean) {
        if (resolved.role === 'dimension') {
            if (onTooltip && aggregate) {
                return set.add(resolved, { role: 'measure', aggregation: 'attr' }, path)?.name;
            }
            return set.add(resolved, { role: 'dimension' }, path)?.name;
        }
        const aggregation = aggregate ? resolved.aggregation : undefined;
        return set.add(resolved, { role: 'measure', aggregation }, path)?.name;
    }

    // Measure Values: the measures behind it, each its own column
    const usesMeasureValues = sheetPills(sheet).some(({ pill, location }) => {
        return location.shelf !== 'measureValues' && isGeneratedField(pill.field);
    });
    const members: MeasureValuesMember[] = [];
    if (usesMeasureValues) {
        sheet.measureValues.forEach((pill, index) => {
            const path = ['measureValues', index];
            const resolved = resolveOrReport(pill, dataSource, path, report);
            if (!resolved) return;
            if (resolved.role !== 'measure' || isGeneratedField(pill.field)) {
                report('error', path, 'Measure Values only holds measures');
                return;
            }
            const column = pillColumn(resolved, path);
            if (column) {
                members.push({ pill: pill.id, column, caption: pillCaption(resolved, aggregate) });
            }
        });
        if (sheet.measureValues.length === 0) {
            report('error', ['measureValues'], 'Measure Values has no measures');
        }
    }

    // Header levels sorted by a field, built into the query by addSorts (compiler/filters)
    const sorts: SortRequest[] = [];

    // `outer` holds the levels before this one, for a nested sort
    function headerLevel(
        pill: Pill,
        resolved: ResolvedPill,
        path: Path,
        join: 'nest' | 'cross',
        outer: HeaderLevel[],
    ) {
        const column = pillColumn(resolved, path);
        if (!column) return undefined;
        const level: HeaderLevel = {
            pill: pill.id,
            column,
            caption: pillCaption(resolved, aggregate),
            join,
            direction: 'asc',
        };
        // Measure Names shows the Measure Values pills, in shelf order
        if (pill.field === MEASURE_NAMES) level.members = members.map((member) => member.pill);
        planSort(level, resolved, outer, dataSource, sorts, path, report);
        return level;
    }

    // Rows or Columns: discrete pills first (headers), then continuous pills (axes).
    // Anything else is a layout we don't guess at (architecture.md risk R1).
    function planShelf(shelf: 'rows' | 'columns', showEmpty: boolean): ShelfLayout {
        const headers: HeaderLevel[] = [];
        const axes: AxisSlot[] = [];

        sheet[shelf].forEach((pill, index) => {
            const path = [shelf, index];
            const resolved = resolveOrReport(pill, dataSource, path, report);
            if (!resolved) return;

            if (resolved.kind === 'discrete') {
                if (axes.length > 0) {
                    report(
                        'error',
                        path,
                        `Put discrete fields before continuous fields on ${shelfNames[shelf]}`,
                    );
                    return;
                }
                const join = headers.length > 0 && showEmpty ? 'cross' : 'nest';
                const level = headerLevel(pill, resolved, path, join, headers);
                if (level) headers.push(level);
                return;
            }

            const column = pillColumn(resolved, path);
            if (!column) return;
            const axisPill = {
                pill: pill.id,
                column,
                caption: pillCaption(resolved, aggregate),
                layer: layerFor(pill.id),
                includeZero: resolved.role === 'measure',
            };

            // Dual axis: share the slot of the continuous pill right before this one
            if (pill.dualAxis) {
                const previous = axes[axes.length - 1];
                const previousPill = sheet[shelf][index - 1];
                const followsAxis = previous?.pills.at(-1)?.pill === previousPill?.id;
                if (!previous || !followsAxis || previous.pills.length > 1) {
                    report('error', path, 'Dual axis needs one continuous field right before it');
                    return;
                }
                previous.pills.push(axisPill);
                previous.synchronized = pill.dualAxis.synchronized;
                return;
            }
            axes.push({ pills: [axisPill], synchronized: false });
        });

        return { algebra: formatAlgebra(shelfAlgebra(headers, axes)), headers, axes };
    }

    // Columns first, so x columns come before y columns in the SELECT
    const columns = planShelf('columns', sheet.options.showEmptyColumns);
    const rows = planShelf('rows', sheet.options.showEmptyRows);

    // Pages: one grid per member, so only discrete pills make sense
    const pages: HeaderLevel[] = [];
    sheet.pages.forEach((pill, index) => {
        const path = ['pages', index];
        const resolved = resolveOrReport(pill, dataSource, path, report);
        if (!resolved) return;
        if (resolved.kind !== 'discrete') {
            report('error', path, 'Pages only takes discrete fields');
            return;
        }
        const level = headerLevel(pill, resolved, path, 'nest', pages);
        if (level) pages.push(level);
    });

    // The Marks cards that draw something: the first card, unless every measure has its
    // own, and the card of each measure on Rows or Columns
    const axisPills = [...rows.axes, ...columns.axes].flatMap((slot) => slot.pills);
    const drawingLayers = sheet.layers.filter((layer, index) => {
        if (layer.pillId) return axisPills.some((axisPill) => axisPill.pill === layer.pillId);
        return (
            index === 0 && (axisPills.length === 0 || axisPills.some((p) => p.layer === layer.id))
        );
    });

    // Every discrete column a card adds to the level of detail
    const lodByLayer = new Map<Id, string[]>();

    function planLayer(layer: MarksLayer): LayerLayout {
        const layerIndex = sheet.layers.indexOf(layer);
        const encodingPath = (encoding: string, index?: number) => {
            const path: Path = ['layers', layerIndex, 'encodings', encoding];
            return index === undefined ? path : [...path, index];
        };
        const lod: string[] = [];

        function encodingRef(pill: Pill, path: Path, onTooltip = false) {
            const resolved = resolveOrReport(pill, dataSource, path, report);
            if (!resolved) return undefined;
            const column = pillColumn(resolved, path, onTooltip);
            if (!column) return undefined;

            const ref: EncodingRef = {
                pill: pill.id,
                column,
                caption: pillCaption(resolved, aggregate),
                kind: resolved.kind,
            };
            const splitsMarks =
                !onTooltip && (resolved.role === 'dimension' || pill.field === MEASURE_NAMES);
            if (splitsMarks) lod.push(column);
            return ref;
        }

        const { encodings } = layer;
        const layout: LayerLayout['encodings'] = { label: [], detail: [], tooltip: [] };
        for (const name of ['color', 'size', 'shape', 'path', 'angle'] as const) {
            const pill = encodings[name];
            if (!pill) continue;
            const ref = encodingRef(pill, encodingPath(name));
            if (name === 'shape' && ref?.kind === 'continuous') {
                report('error', encodingPath(name), 'Shape only takes discrete fields');
            }
            if (ref) layout[name] = ref;
        }
        for (const name of ['label', 'detail', 'tooltip'] as const) {
            encodings[name].forEach((pill, index) => {
                const ref = encodingRef(pill, encodingPath(name, index), name === 'tooltip');
                if (ref) layout[name].push(ref);
            });
        }
        lodByLayer.set(layer.id, lod);

        const automatic = layer.markType === 'auto';
        // The Automatic rule lives in Show Me (#17), so the compiler and its suggestions
        // always agree on what a card draws
        const markType: ResolvedMarkType =
            layer.markType === 'auto'
                ? autoMarkType(sheet, dataSource.fields, layer.id)
                : layer.markType;

        const stack = sheet.options.stack;
        const stacked = stack === 'on' || (stack === 'auto' && ['bar', 'area'].includes(markType));
        return { id: layer.id, markType, automatic, stacked, encodings: layout };
    }

    const layers = drawingLayers.map(planLayer);

    // One query serves every card only when they split marks the same way
    // TODO: one query per distinct level of detail, like Polaris
    const lodKeys = new Set(
        drawingLayers.map((layer) => [...new Set(lodByLayer.get(layer.id))].sort().join('|')),
    );
    if (lodKeys.size > 1) {
        report('error', ['layers'], 'Marks cards with different detail are not supported yet');
    }

    // Measure Values becomes one row per measure in assemble()
    const post: PostStep[] = [];
    if (usesMeasureValues) post.push({ kind: 'unpivotMeasureValues', measures: members });

    // The marks query
    const stages = emptyStages(options.source ?? `dsv_${dataSource.id}`);
    const dimensions = set.columns.filter((column) => column.role === 'dimension');
    const measures = set.columns.filter((column) => column.role === 'measure');
    const lod = dimensions.map((column) => column.name);
    stages.marks.select = [...dimensions, ...measures].map(
        (column) => `${column.sql} AS ${quoteId(column.name)}`,
    );
    stages.marks.groupBy = aggregate && lod.length > 0;
    stages.orderBy = sortTerms([...pages, ...rows.headers, ...columns.headers], lod, set.columns);

    // The later stages: filters, LODs, calcs, sorts, table calcs, totals, table calc filters
    const context = {
        sheet,
        dataSource,
        parameters,
        options,
        stages,
        columns: set.columns,
        post,
        sorts,
        report,
        layout: { columns, rows, pages, layers },
        tableCalcs,
    };
    for (const extension of stageExtensions) extension(context);

    if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        return { ok: false, diagnostics };
    }

    const sql = set.columns.length > 0 ? renderSql(stages) : null;
    const x = shelfAlgebra(columns.headers, columns.axes);
    const y = shelfAlgebra(rows.headers, rows.axes);
    return {
        ok: true,
        sql,
        paneLayout: {
            columns,
            rows,
            pages,
            layers,
            ...(usesMeasureValues ? { measureValues: members } : {}),
        },
        plan: { algebra: { x, y }, lod, columns: [...dimensions, ...measures], post },
        diagnostics,
    };
}
