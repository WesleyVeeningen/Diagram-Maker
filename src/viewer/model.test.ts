import { examples, type Dashboard, type Workbook } from '../spec/index.ts';
import type { ZoneMarkEvent } from '../ui/dashboard/events.ts';
import { createViewerActions, setViewerActions, type ViewerActionContext } from './actions.ts';
import { cardFilters, packageName, safeUrl, withEmbeddedData } from './model.ts';

const workbook = examples[examples.length - 1].workbook;

describe('safeUrl', () => {
    it('keeps http(s) and refuses the rest', () => {
        expect(safeUrl('https://example.com/a.png')).toBe('https://example.com/a.png');
        expect(safeUrl('http://example.com')).toBe('http://example.com/');
        expect(safeUrl('javascript:alert(1)')).toBeUndefined();
        expect(safeUrl('data:text/html,<script>')).toBeUndefined();
        expect(safeUrl('/relative')).toBeUndefined();
        expect(safeUrl(undefined)).toBeUndefined();
    });

    it('takes inline raster images only where asked', () => {
        const png = 'data:image/png;base64,iVBORw0KGgo=';
        expect(safeUrl(png)).toBeUndefined();
        expect(safeUrl(png, true)).toBe(png);
        expect(safeUrl('data:image/svg+xml;base64,PHN2Zz4=', true)).toBeUndefined();
    });
});

describe('cardFilters', () => {
    it('leaves out filters written by actions', () => {
        const sheet = workbook.sheets.find((s) => s.filters.length > 0)!;
        const fromAction = { ...sheet.filters[0], id: 'act', origin: { actionId: 'a1' } };
        expect(cardFilters({ ...sheet, filters: [...sheet.filters, fromAction] })).toEqual(
            sheet.filters,
        );
    });
});

describe('Share helpers', () => {
    it('embeds every file source and leaves the rest', () => {
        const embedded = withEmbeddedData(workbook);
        expect(
            embedded.dataSources.every(
                (d) => d.connection.kind === 'file' && d.connection.embedded,
            ),
        ).toBe(true);
        // The editor's workbook isn't touched
        expect(workbook.dataSources[0].connection).toMatchObject({ embedded: false });
    });

    it('names the package after the first dashboard', () => {
        expect(packageName(workbook)).toBe(`${workbook.dashboards[0].name}.dmwx`);
        const sheetsOnly: Workbook = { ...workbook, dashboards: [] };
        expect(packageName(sheetsOnly)).toBe(`${workbook.sheets[0].name}.dmwx`);
    });
});

describe('the action hook', () => {
    const dashboard = workbook.dashboards[0] as Dashboard;
    const context: ViewerActionContext = {
        dashboard,
        getWorkbook: () => workbook,
        apply: () => true,
        highlight: () => {},
        navigate: () => {},
    };
    const event = (dashboardId: string): ZoneMarkEvent => ({
        kind: 'select',
        dashboardId,
        zoneId: 'z1',
        sheetId: workbook.sheets[0].id,
        keys: [['East']],
    });

    it('does nothing until actions are plugged in', () => {
        expect(() => createViewerActions(context).run(event(dashboard.id))).not.toThrow();
    });

    it('gives the plugged-in runner this dashboard’s events and its context', () => {
        const seen: ZoneMarkEvent[] = [];
        let given: ViewerActionContext | undefined;
        const unplug = setViewerActions((ctx) => {
            given = ctx;
            return { run: (e) => seen.push(e) };
        });
        const actions = createViewerActions(context);
        expect(given).toBe(context);
        actions.run(event(dashboard.id));
        actions.run(event('another'));
        expect(seen).toHaveLength(1);
        unplug();
        createViewerActions(context).run(event(dashboard.id));
        expect(seen).toHaveLength(1);
    });

    it('keeps the viewer going when an action throws', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const unplug = setViewerActions(() => ({
            run: () => {
                throw new Error('boom');
            },
        }));
        expect(() => createViewerActions(context).run(event(dashboard.id))).not.toThrow();
        expect(error).toHaveBeenCalled();
        unplug();
        error.mockRestore();
    });
});
