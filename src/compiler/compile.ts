// compile(sheet, dataSource): our VizQL. Pure, no data needed. It decides what to ask
// DuckDB (one marks query, built as the CTE chain in stages.ts) and how the answer will be
// laid out (the pane layout). assemble() fills the layout with the rows that come back.
import {
    isDateType,
    isGeneratedField,
    MEASURE_NAMES,
    MEASURE_VALUES,
    sheetPills,
    type DataSource,
    type Diagnostic,
    type GeoRole,
    type Id,
    type MarksLayer,
    type Pill,
    type ResolvedPill,
    type Sheet,
} from '../spec/index.ts';
import { formatAlgebra, shelfAlgebra } from './algebra.ts';
import {
    createColumnSet,
    pillCaption,
    resolveOrReport,
    type Path,
    type Report,
} from './columns.ts';
import { stageExtensions } from './extensions.ts';
import { automaticMarkType, type InnerPill } from './markType.ts';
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
    const set = createColumnSet(dataSource, report);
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

    // The header order of a discrete pill. #21 owns sorting by a field or by hand.
    function sortDirection(pill: Pill, path: Path): 'asc' | 'desc' {
        const sort = pill.sort;
        if (!sort || sort.by === 'dataSource') return 'asc';
        if (sort.by === 'alphabetic') return sort.direction;
        report('warning', [...path, 'sort'], `Sorting by ${sort.by} is not applied yet`);
        return 'asc';
    }

    function headerLevel(pill: Pill, resolved: ResolvedPill, path: Path, join: 'nest' | 'cross') {
        const column = pillColumn(resolved, path);
        if (!column) return undefined;
        const level: HeaderLevel = {
            pill: pill.id,
            column,
            caption: pillCaption(resolved, aggregate),
            join,
            direction: sortDirection(pill, path),
        };
        // Measure Names shows the Measure Values pills, in shelf order
        if (pill.field === MEASURE_NAMES) level.members = members.map((member) => member.pill);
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
                const level = headerLevel(pill, resolved, path, join);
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
        const level = headerLevel(pill, resolved, path, 'nest');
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

    // The innermost pill of a shelf, as seen from one Marks card
    function innerPill(shelf: ShelfLayout, layer: MarksLayer): InnerPill | undefined {
        const shelfAxisPills = shelf.axes.flatMap((slot) => slot.pills);
        const axisPill =
            shelfAxisPills.find((candidate) => candidate.layer === layer.id) ?? shelfAxisPills[0];
        const pillId = axisPill?.pill ?? shelf.headers.at(-1)?.pill;
        if (!pillId) return undefined;

        const resolved = resolvedPills.get(pillId);
        const continuous = axisPill !== undefined;
        return {
            continuous,
            continuousDate:
                continuous &&
                resolved?.role === 'dimension' &&
                isDateType(resolved.dataType) &&
                resolved.field !== undefined,
            geoRole: resolved?.field?.geoRole,
        };
    }

    // Every discrete column a card adds to the level of detail
    const lodByLayer = new Map<Id, string[]>();

    function planLayer(layer: MarksLayer): LayerLayout {
        const layerIndex = sheet.layers.indexOf(layer);
        const encodingPath = (encoding: string, index?: number) => {
            const path: Path = ['layers', layerIndex, 'encodings', encoding];
            return index === undefined ? path : [...path, index];
        };
        const lod: string[] = [];
        const geoRoles: GeoRole[] = [];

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
            if (!onTooltip && resolved.kind === 'discrete' && resolved.field?.geoRole) {
                geoRoles.push(resolved.field.geoRole);
            }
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
        const markType: ResolvedMarkType =
            layer.markType === 'auto'
                ? automaticMarkType(innerPill(columns, layer), innerPill(rows, layer), {
                      geoRoles,
                      continuousColor: layout.color?.kind === 'continuous',
                  })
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
    stages.orderBy = orderBy([...pages, ...rows.headers, ...columns.headers], lod);

    // The later stages: filters, LODs, calcs, table calcs, totals
    for (const extension of stageExtensions) {
        extension({ sheet, dataSource, stages, columns: set.columns, post, report });
    }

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

// Headers in display order first (pages, rows, columns), then the other dimensions, so
// marks come back in a stable order. Nulls sort last, like the fixtures (and Tableau).
function orderBy(headers: HeaderLevel[], lod: string[]): string[] {
    const seen = new Set<string>();
    const terms: string[] = [];
    const add = (column: string, direction: 'asc' | 'desc') => {
        if (seen.has(column) || column.startsWith('$')) return;
        seen.add(column);
        terms.push(`${quoteId(column)} ${direction.toUpperCase()} NULLS LAST`);
    };
    headers.forEach((level) => add(level.column, level.direction));
    lod.forEach((column) => add(column, 'asc'));
    return terms;
}
