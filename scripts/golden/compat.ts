// fixtures/compat/web: a .dmw and a .dmwx saved by the web code, for the Mac app to open.
// The workbook is the one tests/e2e/definition-of-done.spec.ts builds through the UI, built
// here with the same helpers the UI calls, on the data source src/data infers from
// fixtures/orders.csv. The Mac app writes fixtures/compat/mac, which a web test opens.
import './env.ts';
import fs from 'node:fs';
import path from 'node:path';
import {
    addAction,
    addCalculatedField,
    addDashboard,
    addDataSource,
    addFieldToShelf,
    addFilter,
    addSheet,
    createWorkbook,
    setDateOption,
    type Workbook,
} from '../../src/spec/index.ts';
import { addTiled } from '../../src/dashboard/layout/index.ts';
import { exportParquet, loadDataSource } from '../../src/data/load.ts';
import { createNodeEngine } from '../../src/data/nodeEngine.ts';
import { packWorkbook } from '../../src/workbook/index.ts';
import { saveWorkbook } from '../../src/workbook/save.ts';
import { withEmbeddedData } from '../../src/viewer/model.ts';
import type { Files } from './io.ts';

const ordersCsv = path.resolve(import.meta.dirname, '../../fixtures/orders.csv');

export async function writeCompat(files: Files) {
    const engine = await createNodeEngine();
    try {
        const bytes = new Uint8Array(fs.readFileSync(ordersCsv));
        const dataSource = await loadDataSource(engine, { name: 'orders.csv', bytes });

        let wb: Workbook = addDataSource(createWorkbook(), dataSource);
        const id = dataSource.id;

        // Sheet 1: sales by region by month, split by category, without Technology
        wb = addSheet(wb, { dataSourceId: id, id: 'sheet1', name: 'Sheet 1' });
        wb = addFieldToShelf(wb, 'sheet1', 'region', { shelf: 'rows' });
        wb = addFieldToShelf(wb, 'sheet1', 'order_date', { shelf: 'columns' });
        wb = setDateOption(wb, 'sheet1', 'p2', { mode: 'part', part: 'month' });
        wb = addFieldToShelf(wb, 'sheet1', 'sales', { shelf: 'rows' });
        wb = addFieldToShelf(wb, 'sheet1', 'category', { shelf: 'marks', encoding: 'color' });
        wb = addFilter(wb, 'sheet1', {
            field: 'category',
            stage: 'dimension',
            condition: { kind: 'list', values: ['Technology'], exclude: true },
        });

        // Profit Ratio in the calc editor, and sheet 2 with it
        wb = addCalculatedField(wb, id, {
            name: 'Profit Ratio',
            formula: 'SUM([Profit]) / SUM([Sales])',
            dataType: 'float',
            role: 'measure',
        });
        wb = addSheet(wb, { dataSourceId: id, id: 'sheet2', name: 'Sheet 2' });
        wb = addFieldToShelf(wb, 'sheet2', 'region', { shelf: 'rows' });
        wb = addFieldToShelf(wb, 'sheet2', 'calc1', { shelf: 'columns' });

        // A dashboard with both sheets, and a filter action: select on sheet 2, filter sheet 1
        wb = addDashboard(wb, { id: 'dashboard1', name: 'Dashboard 1' });
        let dashboard = wb.dashboards[0];
        const tile = (sheetId: string) => ({
            kind: 'sheet' as const,
            sheetId,
            fit: 'entire' as const,
            showTitle: true,
        });
        dashboard = addTiled(dashboard, tile('sheet1'), {
            nodeId: dashboard.root.id,
            edge: 'fill',
        });
        const first = (dashboard.root as Extract<typeof dashboard.root, { type: 'container' }>)
            .children[0];
        dashboard = addTiled(dashboard, tile('sheet2'), { nodeId: first.id, edge: 'right' });
        wb = { ...wb, dashboards: [dashboard] };
        wb = addAction(wb, 'dashboard1', {
            id: 'action1',
            name: 'Filter Sheet 1',
            kind: 'filter',
            sources: ['sheet2'],
            runOn: 'select',
            targets: ['sheet1'],
            singleSelectOnly: false,
            fields: { mode: 'all' },
            onClear: 'showAll',
        });

        files.text('compat/web/dashboard-1.dmw', saveWorkbook(wb));
        const dmwx = await packWorkbook(withEmbeddedData(wb), (sourceId) =>
            exportParquet(engine, sourceId),
        );
        files.bytes('compat/web/dashboard-1.dmwx', dmwx);
    } finally {
        await engine.close?.();
    }
}
