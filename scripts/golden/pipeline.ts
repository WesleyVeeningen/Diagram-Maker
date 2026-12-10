// fixtures/golden/compile, assemble and scene: one pipeline, three goldens per case.
//   compile   sheet + options → SQL, pane layout, plan, diagnostics
//   assemble  the SQL's rows on fixtures/orders.csv → the assembled grid
//   scene     the grid → render input → scene, with approxMeasure so no font is involved
import { assemble, compile, type CompileOptions } from '../../src/compiler/index.ts';
import { openOrders } from '../../src/compiler/duckdbTesting.ts';
import { approxMeasure, buildScene, fromPaneGrid } from '../../src/render/index.ts';
import { renderCases } from '../../src/render/fixtures.ts';
import { testTheme } from '../../src/render/testing.ts';
import { ordersDataSource } from '../../src/spec/index.ts';
import { plain } from './canonical.ts';
import {
    fromExamples,
    orderOfOperations,
    viewsWithCalcs,
    type CompileCase,
} from './compileCases.ts';
import { everything } from './workbooks.ts';
import type { Files } from './io.ts';

// Scenes are built at one size, so the geometry is comparable
export const SCENE_SIZE = { width: 640, height: 400 };

function everythingCases(): CompileCase[] {
    return Object.entries(everything).flatMap(([name, workbook]) =>
        workbook.sheets.map((sheet) => ({
            name: `${name}-${sheet.id}`,
            from: `fixtures/spec/valid/${name}.dmw`,
            dataSource: workbook.dataSources.find((d) => d.id === sheet.dataSourceId)!,
            sheet,
            options: { now: '2024-12-31', parameters: workbook.parameters } as CompileOptions,
            // These views are made to use every spec key, not to run on the orders file
            run: false,
        })),
    );
}

export function allCases(): CompileCase[] {
    const cases = [
        ...fromExamples(),
        ...orderOfOperations(),
        ...viewsWithCalcs(),
        ...everythingCases(),
    ];
    const names = new Set<string>();
    for (const { name } of cases) {
        if (names.has(name)) throw new Error(`Two compile cases are called ${name}`);
        names.add(name);
    }
    return cases;
}

export async function writePipeline(files: Files) {
    const db = await openOrders(ordersDataSource);
    try {
        for (const c of allCases()) {
            const result = compile(c.sheet, c.dataSource, c.options);
            files.json(`golden/compile/${c.name}.json`, {
                from: c.from,
                // What compile() ran with. The week start is part of the data source.
                input: { dataSource: c.dataSource, sheet: c.sheet },
                options: {
                    now: c.options.now ?? null,
                    parameters: c.options.parameters ?? [],
                    source: c.options.source ?? null,
                    weekStart: c.dataSource.weekStart,
                },
                result: plain(result),
            });
            if (!result.ok || !result.sql || !c.run) continue;

            const rows = db.run(result.sql);
            const grid = assemble(result, rows);
            files.json(`golden/assemble/${c.name}.json`, {
                compile: `golden/compile/${c.name}.json`,
                rows: plain(rows),
                grid: plain(grid),
            });

            // The first Marks card, like the web app draws it
            const input = fromPaneGrid(grid, result);
            const scene = buildScene(input.layout, input.rows, input.encoding, {
                theme: testTheme,
                size: SCENE_SIZE,
                measureText: approxMeasure,
            });
            files.json(`golden/scene/${c.name}.json`, {
                assemble: `golden/assemble/${c.name}.json`,
                theme: 'src/render/testing.ts testTheme',
                size: SCENE_SIZE,
                input: plain(input),
                scene: plain(scene),
            });
        }
    } finally {
        db.close();
    }

    // The renderer's own cases: one per mark type, no compiler involved
    for (const c of renderCases()) {
        const scene = buildScene(c.layout, c.rows, c.encoding, {
            theme: testTheme,
            size: SCENE_SIZE,
            measureText: approxMeasure,
        });
        files.json(`golden/scene/render-${c.id}.json`, {
            theme: 'src/render/testing.ts testTheme',
            size: SCENE_SIZE,
            input: plain({ layout: c.layout, rows: c.rows, encoding: c.encoding }),
            scene: plain(scene),
        });
    }
}
