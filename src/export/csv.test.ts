// @vitest-environment node
// CSV export: the formatting rules on hand-made values, then a sheet run for real through
// src/data's DuckDB on fixtures/orders.csv, where the file must match the result exactly.
import fs from 'node:fs';
import { tableFromArrays } from 'apache-arrow';
import { compile } from '../compiler/index.ts';
import { ordersCsvPath, plainRows } from '../compiler/duckdbTesting.ts';
import type { QueryEngine, QueryResult } from '../data/engine.ts';
import { loadDataSource } from '../data/load.ts';
import { createNodeEngine } from '../data/nodeEngine.ts';
import { ordersSheet } from '../spec/examples/orders.ts';
import type { DataSource } from '../spec/index.ts';
import { csvText, escapeFormula, toCSV } from './csv.ts';
import { parseCsv } from './testing.ts';

describe('csvText on plain rows', () => {
    it('quotes commas, quotes and line breaks, and nothing else', () => {
        const rows = [
            { product: 'Desk Lamp, Brass', note: 'plain' },
            { product: 'Monitor 27" 4K', note: 'two\nlines' },
            { product: 'Carriage\rreturn', note: ' spaced ' },
        ];
        expect(csvText(rows)).toBe(
            'product,note\r\n' +
                '"Desk Lamp, Brass",plain\r\n' +
                '"Monitor 27"" 4K","two\nlines"\r\n' +
                '"Carriage\rreturn", spaced \r\n',
        );
    });

    it('writes null as an empty field and an empty string as ""', () => {
        const rows = [{ a: null, b: '', c: undefined, d: 0 }];
        expect(csvText(rows)).toBe('a,b,c,d\r\n,"",,0\r\n');
        expect(parseCsv(csvText(rows))[1]).toEqual([null, '', null, '0']);
    });

    it('keeps numbers at full precision', () => {
        const rows = [
            { n: 0.1 + 0.2 },
            { n: 1 / 3 },
            { n: -0.000001234 },
            { n: 1e21 },
            { n: 9007199254740993n },
            { n: Number.MAX_SAFE_INTEGER },
        ];
        const values = parseCsv(csvText(rows))
            .slice(1)
            .map((r) => r[0]);
        expect(values).toEqual([
            '0.30000000000000004',
            '0.3333333333333333',
            '-0.000001234',
            '1e+21',
            '9007199254740993',
            '9007199254740991',
        ]);
        // Every number reads back as the same number
        expect(values.slice(0, 4).map(Number)).toEqual(rows.slice(0, 4).map((r) => r.n));
    });

    it('writes unicode as is, with an optional byte order mark on the file', async () => {
        const rows = [{ city: 'Łódź' }, { city: '東京' }, { city: 'São Paulo' }];
        expect(csvText(rows)).toBe('city\r\nŁódź\r\n東京\r\nSão Paulo\r\n');

        const plain = new Uint8Array(await toCSV(rows).arrayBuffer());
        const withBom = new Uint8Array(await toCSV(rows, { bom: true }).arrayBuffer());
        expect([...plain.slice(0, 4)]).toEqual([...new TextEncoder().encode('city')]);
        expect([...withBom.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
        expect(new TextDecoder().decode(withBom.slice(3))).toBe(csvText(rows));
        expect(toCSV(rows).type).toBe('text/csv;charset=utf-8');
    });

    it('takes columns to pick, order and caption', () => {
        const rows = [{ d0: 'East', m0: 10, m1: 2 }];
        const text = csvText(rows, {
            columns: [{ name: 'm0', caption: 'SUM(Sales), €' }, 'd0'],
        });
        expect(text).toBe('"SUM(Sales), €",d0\r\n10,East\r\n');
    });

    it('collects columns from every row when rows differ', () => {
        expect(csvText([{ a: 1 }, { b: 2 }])).toBe('a,b\r\n1,\r\n,2\r\n');
    });

    it('writes Date objects as ISO', () => {
        expect(csvText([{ t: new Date(Date.UTC(2024, 1, 29, 12)) }])).toBe(
            't\r\n2024-02-29T12:00:00.000Z\r\n',
        );
    });
});

describe('formula injection (OWASP CSV Injection)', () => {
    // Payloads from the OWASP page and the usual bypasses
    const payloads = [
        '=1+1',
        '=HYPERLINK("http://evil.example","Click")',
        "+cmd|' /C calc'!A0",
        "-2+3+cmd|' /C calc'!A0",
        "@SUM(1+9)*cmd|' /C calc'!A0",
        '\t=1+1',
        '\r=1+1',
        '\n=1+1',
        '＝1+1',
        '＠SUM(1)',
    ];

    it('puts an apostrophe in front of text a spreadsheet would run', () => {
        for (const payload of payloads) expect(escapeFormula(payload)).toBe(`'${payload}`);
    });

    it('leaves ordinary text alone, and text that is just a number', () => {
        for (const text of [
            'East',
            'a=b',
            'Monitor 27" 4K',
            '',
            ' =1',
            '-5',
            '+0.25',
            '-1e-3',
            '.5',
        ])
            expect(escapeFormula(text)).toBe(text);
    });

    it('toCSV escapes text cells and captions, never numbers', async () => {
        const rows = [
            { name: '=1+1', profit: -5, note: '-2+3' },
            { name: '@SUM(A1)', profit: -0.25, note: 'fine' },
        ];
        const text = await toCSV(rows, {
            columns: ['name', 'profit', { name: 'note', caption: '=Note' }],
        }).text();
        expect(text).toBe("name,profit,'=Note\r\n'=1+1,-5,'-2+3\r\n'@SUM(A1),-0.25,fine\r\n");
        // The values themselves are kept after the apostrophe
        expect(parseCsv(text)[1]).toEqual(["'=1+1", '-5', "'-2+3"]);
    });

    it('quotes an escaped cell that needs it', () => {
        expect(csvText([{ a: '=1,2' }, { a: '\r=1' }], { escapeFormulas: true })).toBe(
            'a\r\n"\'=1,2"\r\n"\'\r=1"\r\n',
        );
    });

    it('is off in csvText and can be turned off in toCSV', async () => {
        const rows = [{ a: '=1+1' }];
        expect(csvText(rows)).toBe('a\r\n=1+1\r\n');
        expect(await toCSV(rows, { escapeFormulas: false }).text()).toBe('a\r\n=1+1\r\n');
    });
});

describe('csvText on Arrow results', () => {
    let engine: QueryEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(() => engine?.close());

    it('writes each DuckDB type in its exact, ISO form', async () => {
        const result = await engine.run(`SELECT
            DATE '2024-02-29' AS d,
            DATE '1969-12-31' AS d_old,
            TIMESTAMP '2024-01-02 03:04:05.678901' AS ts,
            TIMESTAMP '1969-12-31 23:59:59.5' AS ts_old,
            TIMESTAMP '2024-01-02 03:04:05' AS ts_whole,
            TIMESTAMPTZ '2024-01-02 03:04:05+00' AS tz,
            TIME '12:34:56.25' AS t,
            12345678901234567::BIGINT AS big,
            123.45::DECIMAL(10, 2) AS dec,
            -0.05::DECIMAL(10, 3) AS dec_neg,
            SUM(5::INTEGER) AS hugeint,
            0.1::DOUBLE + 0.2::DOUBLE AS dbl,
            TRUE AS yes,
            NULL::VARCHAR AS nothing,
            '' AS empty,
            [1, 2] AS list`);
        const [header, row] = parseCsv(csvText(result));
        expect(Object.fromEntries(header.map((name, i) => [name, row[i]]))).toEqual({
            d: '2024-02-29',
            d_old: '1969-12-31',
            ts: '2024-01-02T03:04:05.678901',
            ts_old: '1969-12-31T23:59:59.5',
            ts_whole: '2024-01-02T03:04:05',
            tz: '2024-01-02T03:04:05Z',
            t: '12:34:56.25',
            big: '12345678901234567',
            dec: '123.45',
            dec_neg: '-0.050',
            hugeint: '5',
            dbl: '0.30000000000000004',
            yes: 'true',
            nothing: null,
            empty: '',
            list: '[1,2]',
        });
    });

    it('reads a bare Arrow table and one split into several chunks', () => {
        const table = tableFromArrays({ city: ['Kraków', 'Zürich'], n: Float64Array.of(1.5, 2) });
        const twice = table.concat(table);
        expect(twice.getChild('city')!.data.length).toBe(2);
        expect(csvText(twice)).toBe(
            'city,n\r\nKraków,1.5\r\nZürich,2\r\nKraków,1.5\r\nZürich,2\r\n',
        );
    });

    it('escapes text from DuckDB, but negative numbers, decimals and dates stay numbers', async () => {
        const result = await engine.run(`SELECT
            '=cmd|''/C calc''!A0' AS payload,
            '-5' AS text_number,
            -5 AS int_neg,
            -0.05::DECIMAL(10, 3) AS dec_neg,
            -1.5::DOUBLE AS dbl_neg,
            DATE '2024-02-29' AS d`);
        const text = await toCSV(result).text();
        const [, row] = parseCsv(text);
        expect(row).toEqual(["'=cmd|'/C calc'!A0", '-5', '-5', '-0.050', '-1.5', '2024-02-29']);
    });

    it('throws on a column the result does not have', () => {
        const table = tableFromArrays({ a: Float64Array.of(1) });
        expect(() => csvText(table, { columns: ['b'] })).toThrow('no column "b"');
    });
});

// The values in a result, written the way the CSV must hold them
function expectedCells(result: QueryResult): (string | null)[][] {
    return plainRows(result.arrow).map((row) =>
        result.columns.map(({ name }) => {
            const value = row[name];
            return value === null ? null : String(value);
        }),
    );
}

describe('a sheet exported as CSV', () => {
    let engine: QueryEngine;
    let orders: DataSource;
    beforeAll(async () => {
        engine = await createNodeEngine();
        orders = await loadDataSource(engine, {
            name: 'orders.csv',
            bytes: fs.readFileSync(ordersCsvPath),
        });
    });
    afterAll(() => engine?.close());

    it('the raw rows round-trip to the fixture, value for value', async () => {
        const result = await engine.run('SELECT * FROM dsv_orders');
        const parsed = parseCsv(csvText(result));
        const fixture = parseCsv(fs.readFileSync(ordersCsvPath, 'utf8').replace(/\r?\n/g, '\r\n'));

        expect(parsed[0]).toEqual(fixture[0]);
        expect(parsed).toHaveLength(fixture.length);
        for (let r = 1; r < fixture.length; r++) {
            fixture[r].forEach((cell, c) => {
                // The fixture writes money as 24.50; DuckDB holds the number 24.5
                if (cell !== null && /^-?\d+\.\d+$/.test(cell))
                    expect(Number(parsed[r][c])).toBe(Number(cell));
                else expect(parsed[r][c]).toBe(cell);
            });
        }
    });

    it('Order ID × City × Product × Ship Date with SUM(Sales) and SUM(Profit)', async () => {
        const sheet = ordersSheet('sheet1', 'Orders table', {
            rows: [
                { id: 'p1', field: 'order_id' },
                { id: 'p2', field: 'city' },
                { id: 'p3', field: 'product' },
                { id: 'p4', field: 'ship_date', date: { mode: 'exact' } },
            ],
            layers: [
                {
                    id: 'l1',
                    markType: 'text',
                    encodings: {
                        label: [
                            { id: 'p5', field: 'sales', aggregation: 'sum' },
                            { id: 'p6', field: 'profit', aggregation: 'sum' },
                        ],
                        detail: [],
                        tooltip: [],
                    },
                },
            ],
        });
        const compiled = compile(sheet, orders);
        if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
        const result = await engine.run(compiled.sql ?? '');
        const text = csvText(result, { columns: compiled.plan.columns });
        const [header, ...rows] = parseCsv(text);

        // Captions from the compiler, values exactly as the query gave them
        expect(header).toEqual(compiled.plan.columns.map((column) => column.caption));
        const cells = expectedCells(result);
        const order = compiled.plan.columns.map((column) =>
            result.columns.findIndex((c) => c.name === column.name),
        );
        expect(rows).toEqual(cells.map((row) => order.map((i) => row[i])));
        expect(rows).toHaveLength(result.rowCount);

        // The fixture's edge cases made it through
        for (const city of ['Kraków', 'Łódź', '東京', 'Zürich', 'São Paulo', 'Malmö', 'Reykjavík'])
            expect(text).toContain(city);
        expect(text).toContain('"Monitor 27"" 4K"');
        expect(text).toContain('"Desk Lamp, Brass"');
        const byOrder = new Map(rows.map((row) => [row[0], row]));
        expect(byOrder.get('ORD-1043')![1]).toBeNull(); // null city
        expect(byOrder.get('ORD-1046')![3]).toBeNull(); // null ship date
        expect(byOrder.get('ORD-1021')![5]).toBeNull(); // only null profit
        expect(byOrder.get('ORD-1028')![3]).toBe('2024-03-04');
    });
});
