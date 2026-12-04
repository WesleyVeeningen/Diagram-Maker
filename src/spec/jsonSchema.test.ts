// @vitest-environment node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import { toJSONSchema } from './jsonSchema.ts';

const schemaFile = fileURLToPath(new URL('./workbook.schema.json', import.meta.url));

// Regenerate with: UPDATE_SPEC_SCHEMA=1 pnpm vitest run src/spec/jsonSchema.test.ts
describe('workbook.schema.json', () => {
    it('matches the zod schemas', async () => {
        const generated = toJSONSchema();

        if (process.env.UPDATE_SPEC_SCHEMA) {
            const options = await prettier.resolveConfig(schemaFile);
            const text = await prettier.format(JSON.stringify(generated), {
                ...options,
                parser: 'json',
            });
            fs.writeFileSync(schemaFile, text);
        }

        const committed = JSON.parse(fs.readFileSync(schemaFile, 'utf8'));
        expect(
            committed,
            'Schema file is stale: run UPDATE_SPEC_SCHEMA=1 pnpm vitest run src/spec/jsonSchema.test.ts',
        ).toEqual(generated);
    });

    it('is a 2020-12 schema rooted at the workbook', () => {
        const schema = toJSONSchema() as {
            $schema: string;
            $ref: string;
            $defs: Record<string, unknown>;
        };
        expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
        expect(schema.$ref).toBe('#/$defs/Workbook');
        for (const name of [
            'Sheet',
            'Pill',
            'Filter',
            'Field',
            'Dashboard',
            'LayoutNode',
            'Action',
        ]) {
            expect(schema.$defs).toHaveProperty(name);
        }
    });
});
