// Plain helpers behind the viewer's components and Share, kept apart so they're testable
// without React.
import type { Filter, Sheet, Workbook } from '../spec/index.ts';

// Filters the viewer shows a card for. Filters written by an action (#28) follow clicks on
// the dashboard; they get no card, like in the editor's quick filters.
export function cardFilters(sheet: Sheet): Filter[] {
    return sheet.filters.filter((filter) => !filter.origin);
}

// An http(s) URL, or undefined for anything else (javascript:, data: and the like). Images
// may also be inline PNG, JPEG, GIF or WebP.
export function safeUrl(url: string | undefined, allowDataImage = false): string | undefined {
    if (!url) return undefined;
    if (allowDataImage && /^data:image\/(png|jpeg|gif|webp);base64,/i.test(url)) return url;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:'
            ? parsed.href
            : undefined;
    } catch {
        return undefined;
    }
}

// Every file source travels inside the package, so the link works without the files
export function withEmbeddedData(workbook: Workbook): Workbook {
    return {
        ...workbook,
        dataSources: workbook.dataSources.map((dataSource) =>
            dataSource.connection.kind === 'file'
                ? { ...dataSource, connection: { ...dataSource.connection, embedded: true } }
                : dataSource,
        ),
    };
}

// "Sales overview.dmwx" from the first dashboard, else the first sheet
export function packageName(workbook: Workbook): string {
    const name = workbook.dashboards[0]?.name ?? workbook.sheets[0]?.name ?? 'Workbook';
    return `${name}.dmwx`;
}
