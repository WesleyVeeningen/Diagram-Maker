// The JSON Schema for .dmw files, generated from the zod schemas so the two can't drift.
// workbook.schema.json is this output, committed; a test fails when it is stale.
import * as z from 'zod';
import { workbookSchema } from './workbook.ts';

export function toJSONSchema() {
    return z.toJSONSchema(workbookSchema);
}
