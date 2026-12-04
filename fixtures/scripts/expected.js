// Reference answers for fixtures/orders.csv.
//
//   node fixtures/scripts/expected.js          check every file in fixtures/expected/
//   node fixtures/scripts/expected.js --write  (re)write the files
//
// Rules used everywhere (same as Tableau):
// - SUM, AVG, MIN, MAX and COUNT skip null values. An aggregate over only nulls is null.
// - A null dimension value is its own group, shown as null and sorted last.
// - Money is summed in whole cents and rounded to 2 decimals, ratios to 4 decimals.
// - Text sorts by plain code point order, so "東京" sorts after "Zürich".
// - Months and years come from order_date.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readOrders } from './read-orders.js';

const expectedDir = fileURLToPath(new URL('../expected', import.meta.url));

// --- Small helpers ---

function toCents(value) {
    return Math.round(value * 100);
}

function sumMoney(orders, field) {
    const values = orders.map((order) => order[field]).filter((value) => value !== null);
    if (values.length === 0) return null;
    return values.reduce((total, value) => total + toCents(value), 0) / 100;
}

function sumNumber(orders, field) {
    const values = orders.map((order) => order[field]).filter((value) => value !== null);
    if (values.length === 0) return null;
    return values.reduce((total, value) => total + value, 0);
}

function average(values, decimals) {
    const present = values.filter((value) => value !== null);
    if (present.length === 0) return null;
    const total = present.reduce((sum, value) => sum + value, 0);
    return round(total / present.length, decimals);
}

function round(value, decimals) {
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
}

function countDistinct(orders, field) {
    return new Set(orders.map((order) => order[field]).filter((value) => value !== null)).size;
}

function compareText(a, b) {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a < b ? -1 : 1;
}

// Group orders by one or more keys, sorted by those keys
function groupBy(orders, keyFunctions) {
    const groups = new Map();

    for (const order of orders) {
        const keys = keyFunctions.map((keyFunction) => keyFunction(order));
        const id = JSON.stringify(keys);
        if (!groups.has(id)) groups.set(id, { keys, orders: [] });
        groups.get(id).orders.push(order);
    }

    return [...groups.values()].sort((a, b) => {
        for (let i = 0; i < a.keys.length; i++) {
            const result = compareText(a.keys[i], b.keys[i]);
            if (result !== 0) return result;
        }
        return 0;
    });
}

const field = (name) => (order) => order[name];
const orderMonth = (order) => order.order_date.slice(0, 7);
const orderYear = (order) => order.order_date.slice(0, 4);

function daysBetween(start, end) {
    return (Date.parse(end) - Date.parse(start)) / (24 * 60 * 60 * 1000);
}

// --- The queries ---

const queries = [
    {
        name: 'sales-by-region',
        description: 'SUM(sales) per region.',
        query: { rows: ['region'], measures: ['SUM(sales)'], sort: 'region ascending' },
        compute: (orders) =>
            groupBy(orders, [field('region')]).map((group) => ({
                region: group.keys[0],
                sum_sales: sumMoney(group.orders, 'sales'),
            })),
    },
    {
        name: 'sales-by-month',
        description:
            'SUM(sales) per month of order_date (continuous month, yyyy-mm). Every month in 2023-2024 has orders.',
        query: { rows: ['MONTH(order_date)'], measures: ['SUM(sales)'], sort: 'month ascending' },
        compute: (orders) =>
            groupBy(orders, [orderMonth]).map((group) => ({
                month: group.keys[0],
                sum_sales: sumMoney(group.orders, 'sales'),
            })),
    },
    {
        name: 'sales-by-year',
        description:
            'SUM(sales) and SUM(profit) per year of order_date. ORD-1024 ships in 2024 but counts for 2023.',
        query: {
            rows: ['YEAR(order_date)'],
            measures: ['SUM(sales)', 'SUM(profit)'],
            sort: 'year ascending',
        },
        compute: (orders) =>
            groupBy(orders, [orderYear]).map((group) => ({
                year: group.keys[0],
                sum_sales: sumMoney(group.orders, 'sales'),
                sum_profit: sumMoney(group.orders, 'profit'),
            })),
    },
    {
        name: 'profit-ratio-by-category',
        description:
            'Profit ratio = SUM(profit) / SUM(sales) per category. Aggregate first, then divide. Null profits are skipped in SUM(profit) but their sales still count in SUM(sales).',
        query: {
            rows: ['category'],
            measures: ['SUM(profit)', 'SUM(sales)', 'SUM(profit) / SUM(sales)'],
            sort: 'category ascending',
        },
        compute: (orders) =>
            groupBy(orders, [field('category')]).map((group) => {
                const sumSales = sumMoney(group.orders, 'sales');
                const sumProfit = sumMoney(group.orders, 'profit');
                return {
                    category: group.keys[0],
                    sum_sales: sumSales,
                    sum_profit: sumProfit,
                    profit_ratio: round(sumProfit / sumSales, 4),
                };
            }),
    },
    {
        name: 'running-total-sales-by-month',
        description:
            'RUNNING_SUM(SUM(sales)) across months of order_date, table across, no restart at year boundaries.',
        query: {
            rows: ['MONTH(order_date)'],
            measures: ['SUM(sales)', 'RUNNING_SUM(SUM(sales))'],
            sort: 'month ascending',
        },
        compute: (orders) => {
            let runningCents = 0;
            return groupBy(orders, [orderMonth]).map((group) => {
                const sumSales = sumMoney(group.orders, 'sales');
                runningCents += toCents(sumSales);
                return {
                    month: group.keys[0],
                    sum_sales: sumSales,
                    running_sum_sales: runningCents / 100,
                };
            });
        },
    },
    {
        name: 'fixed-lod-sales-per-customer',
        description:
            '{FIXED [customer_name] : SUM([sales])}. One row per customer, independent of any other dimension in the view.',
        query: {
            rows: ['customer_name'],
            measures: ['{FIXED [customer_name] : SUM([sales])}'],
            sort: 'customer_name ascending',
        },
        compute: (orders) =>
            groupBy(orders, [field('customer_name')]).map((group) => ({
                customer_name: group.keys[0],
                customer_sales: sumMoney(group.orders, 'sales'),
            })),
    },
    {
        name: 'fixed-lod-customer-cohort-by-year',
        description:
            'Cohort analysis: YEAR({FIXED [customer_name] : MIN([order_date])}) as a dimension, COUNTD(customer_name) and SUM(sales) of all their orders (any year).',
        query: {
            rows: ['YEAR({FIXED [customer_name] : MIN([order_date])})'],
            measures: ['COUNTD(customer_name)', 'SUM(sales)'],
            sort: 'cohort year ascending',
        },
        compute: (orders) => {
            // First order date per customer, attached to every row of that customer
            const firstOrder = {};
            for (const order of orders) {
                const current = firstOrder[order.customer_name];
                if (!current || order.order_date < current)
                    firstOrder[order.customer_name] = order.order_date;
            }

            return groupBy(orders, [(order) => firstOrder[order.customer_name].slice(0, 4)]).map(
                (group) => ({
                    cohort_year: group.keys[0],
                    countd_customers: countDistinct(group.orders, 'customer_name'),
                    sum_sales: sumMoney(group.orders, 'sales'),
                }),
            );
        },
    },
    {
        name: 'sales-profit-by-region-category',
        description: 'SUM(sales) and SUM(profit) per region and category (two dimensions on rows).',
        query: {
            rows: ['region', 'category'],
            measures: ['SUM(sales)', 'SUM(profit)'],
            sort: 'region, then category ascending',
        },
        compute: (orders) =>
            groupBy(orders, [field('region'), field('category')]).map((group) => ({
                region: group.keys[0],
                category: group.keys[1],
                sum_sales: sumMoney(group.orders, 'sales'),
                sum_profit: sumMoney(group.orders, 'profit'),
            })),
    },
    {
        name: 'orders-by-segment',
        description:
            'COUNTD(order_id), COUNT of lines and SUM(quantity) per segment. One line (ORD-1041) has a null segment and forms its own group.',
        query: {
            rows: ['segment'],
            measures: ['COUNTD(order_id)', 'COUNT(order_id)', 'SUM(quantity)'],
            sort: 'segment ascending, null last',
        },
        compute: (orders) =>
            groupBy(orders, [field('segment')]).map((group) => ({
                segment: group.keys[0],
                countd_orders: countDistinct(group.orders, 'order_id'),
                count_lines: group.orders.length,
                sum_quantity: sumNumber(group.orders, 'quantity'),
            })),
    },
    {
        name: 'avg-discount-by-sub-category',
        description:
            'AVG(discount) per sub_category. Null discounts (ORD-1012, ORD-1034, both Binders) are skipped, not counted as 0.',
        query: {
            rows: ['sub_category'],
            measures: ['AVG(discount)'],
            sort: 'sub_category ascending',
        },
        compute: (orders) =>
            groupBy(orders, [field('sub_category')]).map((group) => ({
                sub_category: group.keys[0],
                avg_discount: average(
                    group.orders.map((order) => order.discount),
                    4,
                ),
            })),
    },
    {
        name: 'top-5-products-by-sales',
        description:
            'Top 5 products by SUM(sales), descending. Product names include a comma and a double quote.',
        query: {
            rows: ['product'],
            measures: ['SUM(sales)'],
            filter: 'top 5 by SUM(sales)',
            sort: 'SUM(sales) descending',
        },
        compute: (orders) =>
            groupBy(orders, [field('product')])
                .map((group) => ({
                    product: group.keys[0],
                    sum_sales: sumMoney(group.orders, 'sales'),
                }))
                .sort((a, b) => b.sum_sales - a.sum_sales)
                .slice(0, 5),
    },
    {
        name: 'negative-profit-lines',
        description:
            'Row-level filter profit < 0. Null profit does not pass the filter, profit = 0 (ORD-1014) does not either.',
        query: {
            columns: ['order_id', 'product', 'profit'],
            filter: 'profit < 0',
            sort: 'profit ascending',
        },
        compute: (orders) =>
            orders
                .filter((order) => order.profit !== null && order.profit < 0)
                .map((order) => ({
                    order_id: order.order_id,
                    product: order.product,
                    profit: order.profit,
                }))
                .sort((a, b) => a.profit - b.profit || compareText(a.order_id, b.order_id)),
    },
    {
        name: 'avg-days-to-ship-by-region',
        description:
            "AVG(DATEDIFF('day', order_date, ship_date)) per region. ORD-1046 has no ship_date and is skipped. The leap-day order (2024-02-29 to 2024-03-04) is 4 days.",
        query: {
            rows: ['region'],
            measures: ["AVG(DATEDIFF('day', order_date, ship_date))"],
            sort: 'region ascending',
        },
        compute: (orders) =>
            groupBy(orders, [field('region')]).map((group) => ({
                region: group.keys[0],
                avg_days_to_ship: average(
                    group.orders.map((order) =>
                        order.ship_date === null
                            ? null
                            : daysBetween(order.order_date, order.ship_date),
                    ),
                    4,
                ),
            })),
    },
    {
        name: 'sales-by-city',
        description:
            'SUM(sales) per city. Unicode names must survive round trips; ORD-1043 has a null city.',
        query: {
            rows: ['city'],
            measures: ['SUM(sales)'],
            sort: 'city ascending (code point), null last',
        },
        compute: (orders) =>
            groupBy(orders, [field('city')]).map((group) => ({
                city: group.keys[0],
                sum_sales: sumMoney(group.orders, 'sales'),
            })),
    },
    {
        name: 'grand-totals',
        description:
            'Whole-table aggregates with no dimensions. Useful as a first smoke test and to check null counting.',
        query: {
            rows: [],
            measures: [
                'COUNT rows',
                'COUNTD(order_id)',
                'COUNTD(customer_name)',
                'SUM(sales)',
                'SUM(quantity)',
                'SUM(profit)',
                'COUNT(profit)',
                'AVG(discount)',
                'MIN(order_date)',
                'MAX(order_date)',
            ],
        },
        compute: (orders) => [
            {
                count_rows: orders.length,
                countd_orders: countDistinct(orders, 'order_id'),
                countd_customers: countDistinct(orders, 'customer_name'),
                sum_sales: sumMoney(orders, 'sales'),
                sum_quantity: sumNumber(orders, 'quantity'),
                sum_profit: sumMoney(orders, 'profit'),
                count_profit: orders.filter((order) => order.profit !== null).length,
                avg_discount: average(
                    orders.map((order) => order.discount),
                    4,
                ),
                min_order_date: orders.map((order) => order.order_date).sort()[0],
                max_order_date: orders
                    .map((order) => order.order_date)
                    .sort()
                    .at(-1),
            },
        ],
    },
];

// --- Write or check ---

function buildFile(query, orders) {
    return {
        name: query.name,
        description: query.description,
        query: query.query,
        result: query.compute(orders),
    };
}

function main() {
    const orders = readOrders();
    const shouldWrite = process.argv.includes('--write');
    let failures = 0;

    for (const query of queries) {
        const filePath = path.join(expectedDir, `${query.name}.json`);
        const contents = JSON.stringify(buildFile(query, orders), null, 2) + '\n';

        if (shouldWrite) {
            fs.writeFileSync(filePath, contents);
            console.log(`wrote ${query.name}.json`);
            continue;
        }

        // Check that the committed file still matches the data
        const committed = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
        if (committed === contents) {
            console.log(`ok   ${query.name}.json`);
        } else {
            console.error(
                `FAIL ${query.name}.json does not match orders.csv (run with --write after checking the change by hand)`,
            );
            failures++;
        }
    }

    if (failures > 0) process.exit(1);
}

main();
