// Step 9: table calc filters. They run in JS on the marks, after every table calc, and
// only hide marks. Nothing in step 8 is computed again (architecture.md §6).
import type { Scalar } from '../../spec/index.ts';
import type { Row } from '../types.ts';

// What a mark's value must pass to stay visible. compile() resolves parameters and relative
// dates up front, so a test is plain data and needs no clock.
export type MarkTest =
    | { kind: 'list'; values: Scalar[]; exclude: boolean }
    // Inclusive bounds, except `before`, which is exclusive (the end of a relative date)
    | {
          kind: 'range';
          min?: number | string;
          max?: number | string;
          before?: string;
          includeNull: boolean;
      }
    | { kind: 'special'; keep: 'null' | 'nonNull' }
    | {
          kind: 'wildcard';
          mode: 'contains' | 'startsWith' | 'endsWith' | 'exact';
          pattern: string;
          exclude: boolean;
      };

// Numbers compare as numbers, dates as ISO text (which sorts like the dates themselves)
function compare(a: number | string, b: number | string): number {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

export function passes(value: Scalar, test: MarkTest): boolean {
    switch (test.kind) {
        case 'list': {
            const inList = test.values.some((member) => member === value);
            return test.exclude ? !inList : inList;
        }
        case 'range': {
            if (value === null) return test.includeNull;
            if (typeof value === 'boolean') return false;
            if (test.min !== undefined && compare(value, test.min) < 0) return false;
            if (test.max !== undefined && compare(value, test.max) > 0) return false;
            if (test.before !== undefined && compare(value, test.before) >= 0) return false;
            return true;
        }
        case 'special':
            return test.keep === 'null' ? value === null : value !== null;
        case 'wildcard': {
            // An empty pattern matches everything, nulls included
            if (test.pattern === '') return !test.exclude;
            if (value === null) return test.exclude;
            const text = String(value).toLowerCase();
            const pattern = test.pattern.toLowerCase();
            const matches = {
                contains: () => text.includes(pattern),
                startsWith: () => text.startsWith(pattern),
                endsWith: () => text.endsWith(pattern),
                exact: () => text === pattern,
            }[test.mode]();
            return test.exclude ? !matches : matches;
        }
    }
}

// The marks that stay visible
export function maskMarks(marks: Row[], column: string, test: MarkTest): Row[] {
    return marks.filter((mark) => passes(mark[column] ?? null, test));
}
