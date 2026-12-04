import type { DashboardItem, Workbook } from '../../spec/index.ts';

// A short name for a tile, for the layout pane and screen readers
export function zoneLabel(item: DashboardItem, workbook: Workbook): string {
    switch (item.kind) {
        case 'sheet':
            return workbook.sheets.find((s) => s.id === item.sheetId)?.name ?? 'Sheet';
        case 'text':
            return 'Text';
        case 'blank':
            return 'Blank';
        case 'legend':
            return 'Legend';
        case 'filterCard':
            return 'Filter';
        case 'parameterControl':
            return 'Parameter';
        case 'image':
            return 'Image';
        case 'webPage':
            return 'Web page';
        case 'navigation':
            return item.label || 'Navigation';
    }
}
