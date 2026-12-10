// @vitest-environment node
// Every property path and union branch of workbook.schema.json must be used by at least one
// file in fixtures/spec/valid. A new optional key in the schema with no fixture fails here,
// and once a fixture uses it the Mac app's strict decoding fails until its model knows it.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { schemaPaths, unusedPaths } from '../../../scripts/golden/coverage.ts';
import { examples } from '../../../src/spec/index.ts';

const valid = path.resolve(import.meta.dirname, '../../../fixtures/spec/valid');

function validWorkbooks(): unknown[] {
    return fs
        .readdirSync(valid)
        .filter((name) => name.endsWith('.dmw'))
        .map((name) => JSON.parse(fs.readFileSync(path.join(valid, name), 'utf8')));
}

describe('schema coverage of fixtures/spec/valid', () => {
    it('uses every property path and union branch of workbook.schema.json', () => {
        const unused = unusedPaths(validWorkbooks());
        expect(
            unused,
            `${unused.length} schema path(s) are used by no file in fixtures/spec/valid. ` +
                `Add them to a workbook in scripts/golden/workbooks.ts and run pnpm golden:\n` +
                unused.join('\n'),
        ).toEqual([]);
    });

    it('finds the paths, so the check above can fail', () => {
        const paths = schemaPaths();
        expect(paths.length).toBeGreaterThan(600);
        expect(paths).toContain('#/$defs/Sheet/properties/rows');
        expect(paths).toContain('#/$defs/Connection/oneOf/1');
    });

    it('lists the paths a smaller corpus leaves out', () => {
        // The examples alone never use a server connection, stories or pivots
        const unused = unusedPaths(examples.map((example) => example.workbook));
        expect(unused).toContain('#/$defs/Connection/oneOf/1');
        expect(unused).toContain('#/$defs/Workbook/properties/stories');
        expect(unused).toContain('#/$defs/Transform/oneOf/0');
        expect(unused).not.toContain('#/$defs/Sheet/properties/rows');
        expect(unusedPaths([])).toHaveLength(schemaPaths().length);
    });
});
