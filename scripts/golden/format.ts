// fixtures/golden/format: specifier × value → text. The spec stores d3-format specifiers
// (`$,.2f`) and d3-time-format ones (`%b %-d, %Y`), so the Mac app ports both grammars and
// is checked against what d3 writes here.
import { format as d3Format } from 'd3-format';
import { utcFormat } from 'd3-time-format';
import { approxMeasure, formatValue, compact, tickFormatter } from '../../src/render/format.ts';
import type { ValueFormat } from '../../src/render/types.ts';
import { plain } from './canonical.ts';
import type { Files } from './io.ts';

const numberSpecifiers = [
    '',
    ',',
    'd',
    ',d',
    'f',
    '.0f',
    '.1f',
    '.2f',
    ',.2f',
    ',.0f',
    '$,.2f',
    '$.0f',
    '$,.0f',
    '+.1f',
    '+,.2f',
    '(,.2f',
    '( .1f',
    ' .1f',
    '08.2f',
    '010,.1f',
    '<10.2f',
    '>10.2f',
    '^10.2f',
    '=+10.2f',
    '*^12,.1f',
    'e',
    '.2e',
    '.3e',
    'E',
    'g',
    '.3g',
    '.6g',
    '~g',
    'r',
    '.3r',
    '.5r',
    's',
    '.2s',
    '.3s',
    '.3~s',
    '~s',
    '.1%',
    '.0%',
    '.2%',
    '.1~%',
    '~%',
    '%',
    '#x',
    'x',
    'X',
    '#X',
    'o',
    '#o',
    'b',
    '#b',
    'c',
    '.2~f',
    '~f',
    ',~f',
    '$.2~f',
    '$,.3~s',
    '.0~f',
    ',r',
    '$.3s',
    '.4f',
    '+',
    '-',
    '(',
    '$',
    '.',
    '_',
    '.2z',
    'q',
    'not-a-specifier',
];
const numbers = [
    0,
    -0,
    1,
    -1,
    0.5,
    -0.5,
    1 / 3,
    2 / 3,
    12,
    99.5,
    999.5,
    1000,
    1234.5678,
    -1234.5678,
    12345.6789,
    99999.5,
    123456789,
    1e6,
    1.5e9,
    2 ** 53,
    1e21,
    1e-7,
    0.000123,
    -0.000123,
    255,
    0.045,
    1.005,
    2.5,
    3.5,
    -2.5,
];
const times = [
    '2024-02-29T13:45:30.123Z',
    '2023-12-31T23:59:59Z',
    '2024-01-01T00:00:00Z',
    '2021-01-03T08:05:09Z',
    '2020-12-31T12:00:00Z',
    '2024-07-04T00:00:00Z',
    '2026-12-10T19:30:00Z',
    '1999-03-01T00:00:00Z',
];
const timeSpecifiers = [
    '%Y-%m-%d',
    '%Y-%m-%dT%H:%M:%S',
    '%b %-d, %Y',
    '%B',
    '%b',
    '%A',
    '%a',
    '%e',
    '%d',
    '%-d',
    '%j',
    '%H',
    '%I',
    '%-I',
    '%M',
    '%S',
    '%L',
    '%f',
    '%p',
    '%y',
    '%Y',
    '%q',
    '%Z',
    '%u',
    '%w',
    '%U',
    '%W',
    '%V',
    '%G',
    '%g',
    '%s',
    '%Q',
    '%d/%m/%Y',
    '%x',
    '%X',
    '%c',
    '%%',
    '%b %Y',
    '%Y-%m',
    '%H:%M',
    '%a %e %b',
    'plain text',
    '%E',
    '%-m/%-d',
];

function tryFormat(make: () => string) {
    try {
        return make();
    } catch {
        return { invalid: true };
    }
}

const valueFormats: (ValueFormat | undefined)[] = [
    undefined,
    'number',
    'integer',
    'compact',
    'currency',
    'percent',
    'date',
    'month',
    'year',
    { d3: ',.1f' },
    { d3: '$,.0f' },
    { d3: '.1%' },
    { time: '%b %Y' },
    { time: '%Y-%m-%d' },
];
const values = [
    null,
    true,
    false,
    0,
    -0,
    1,
    -1,
    0.1234,
    12,
    1234.5678,
    -98765.4321,
    1234567,
    12345678901,
    1e21,
    1e-7,
    0.5,
    'text',
    '',
    '2024-02-29',
    '2024-02-29T13:45:30',
    '2023-12-31',
    'not a date',
    1709213130000,
    Infinity,
];

export function writeFormat(files: Files) {
    files.json('golden/format/d3-format.json', {
        description: 'd3-format: specifier × value. `invalid` when d3 rejects the specifier.',
        cases: plain(
            numberSpecifiers.map((specifier) => ({
                specifier,
                results: numbers.map((value) => ({
                    value,
                    // -0 is kept apart: JSON writes it as 0
                    negativeZero: Object.is(value, -0),
                    text: tryFormat(() => d3Format(specifier)(value)),
                })),
            })),
        ),
    });
    files.json('golden/format/d3-time-format.json', {
        description: 'd3-time-format utcFormat: specifier × UTC instant.',
        cases: plain(
            timeSpecifiers.map((specifier) => ({
                specifier,
                results: times.map((time) => ({
                    time,
                    text: tryFormat(() => utcFormat(specifier)(new Date(time))),
                })),
            })),
        ),
    });
    files.json('golden/format/format-value.json', {
        description:
            'formatValue(value, format) from src/render/format.ts: what labels, headers and tooltips show.',
        cases: values.map((value) => ({
            value:
                Number.isFinite(value as number) || typeof value !== 'number' ? value : 'Infinity',
            infinite: typeof value === 'number' && !Number.isFinite(value),
            negativeZero: Object.is(value, -0),
            results: valueFormats.map((format) => ({
                format: format ?? null,
                text: tryFormat(() => formatValue(value as never, format)),
            })),
        })),
    });
    files.json('golden/format/compact.json', {
        cases: [
            0, 1, 999, 999.4, 1000, 1500, 12345, 999999, 1e6, 2.5e9, 7e12, -1500, -2.5e9, 0.5,
        ].map((value) => ({
            value,
            text: compact(value),
        })),
    });
    files.json('golden/format/tick-formatter.json', {
        description: 'tickFormatter(maxAbs, format)(n): one style per axis, compact from 10,000',
        cases: [100, 9999, 10000, 250000, 3e9].flatMap((maxAbs) =>
            (
                ['number', 'integer', 'percent', { d3: '$,.0f' }, undefined] as (
                    ValueFormat | undefined
                )[]
            ).map((format) => ({
                maxAbs,
                format: format ?? null,
                ticks: [0, 0.25, 1, 5, 100, 2500, maxAbs / 2, maxAbs].map((n) => ({
                    n,
                    text: tryFormat(() => tickFormatter(maxAbs, format)(n)),
                })),
            })),
        ),
    });
    files.json('golden/format/approx-measure.json', {
        description:
            'approxMeasure(text, font): the deterministic text width the scene goldens use',
        cases: [
            '',
            'a',
            'Hello',
            'Office Supplies',
            'Zürich',
            '東京',
            'iiiiiiiiii',
            'WWWWWWWWWW',
            '12,345.67',
            '😀 ok',
        ].flatMap((text) =>
            [
                '400 11px sans-serif',
                '500 13px sans-serif',
                '600 18px "SF Mono", monospace',
                '400 12px "Inter", system-ui',
            ].map((font) => ({
                text,
                font,
                width: approxMeasure(text, font),
            })),
        ),
    });
}
