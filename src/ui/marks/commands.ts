// Commands from the Marks card and Show Me. Each one wraps a spec helper, so it is one
// undo step.
import type { Suggestion } from '../../showme/index.ts';
import {
    addMeasureLayer,
    removeMeasureLayer,
    setMarkType,
    type Id,
    type MarkType,
    type Workbook,
} from '../../spec/index.ts';
import type { Command } from '../store/editorStore.ts';
import { markTypeNames } from './cards.ts';

export function setMarkTypeCommand(sheetId: Id, layerId: Id, markType: MarkType): Command {
    return {
        label: `Change mark type to ${markTypeNames[markType]}`,
        apply: (wb) => setMarkType(wb, sheetId, markType, layerId),
    };
}

// Give a measure on Rows or Columns its own card, starting as a copy of All
export function separateCardCommand(sheetId: Id, pillId: Id, title: string): Command {
    return {
        label: `Give ${title} its own marks`,
        apply: (wb) => addMeasureLayer(wb, sheetId, pillId),
    };
}

// Drop a measure's own card: it draws with All again
export function shareCardCommand(sheetId: Id, layerId: Id, title: string): Command {
    return {
        label: `Draw ${title} with the All marks`,
        apply: (wb) => removeMeasureLayer(wb, sheetId, layerId),
    };
}

// Rebuild the sheet as a Show Me chart. Applying the chart the view already is adds no
// undo step.
export function showMeCommand(sheetId: Id, suggestion: Suggestion): Command {
    return {
        label: `Show Me ${suggestion.label}`,
        apply: (wb: Workbook) => {
            const sheet = wb.sheets.find((s) => s.id === sheetId);
            if (!sheet) return wb;
            const next = suggestion.apply(sheet);
            if (JSON.stringify(next) === JSON.stringify(sheet)) return wb;
            return { ...wb, sheets: wb.sheets.map((s) => (s.id === sheetId ? next : s)) };
        },
    };
}
