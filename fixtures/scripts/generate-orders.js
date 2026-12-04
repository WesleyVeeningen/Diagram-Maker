// Generate a large orders CSV with the same columns and edge cases as orders.csv.
// The output is not committed (see fixtures/.gitignore).
//
//   node fixtures/scripts/generate-orders.js                      1,000,000 rows to fixtures/orders-1m.csv
//   node fixtures/scripts/generate-orders.js 50000 /tmp/out.csv   custom row count and path
//
// The random generator is seeded, so the same row count always gives the same file.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const rowCount = Number(process.argv[2] || 1000000);
const outputPath = process.argv[3] || fileURLToPath(new URL('../orders-1m.csv', import.meta.url));
const seed = 20260229;

// Chance per row that a nullable field is left empty
const nullChance = 0.01;

const places = [
    { region: 'North', state: 'Noord-Holland', city: 'Amsterdam' },
    { region: 'North', state: 'Skåne', city: 'Malmö' },
    { region: 'North', state: 'Höfuðborgarsvæðið', city: 'Reykjavík' },
    { region: 'South', state: 'São Paulo', city: 'São Paulo' },
    { region: 'South', state: 'Andalucía', city: 'Sevilla' },
    { region: 'South', state: 'Sicilia', city: 'Catania' },
    { region: 'East', state: 'Małopolska', city: 'Kraków' },
    { region: 'East', state: 'Łódź Voivodeship', city: 'Łódź' },
    { region: 'East', state: 'Tokyo', city: '東京' },
    { region: 'West', state: 'Zürich', city: 'Zürich' },
    { region: 'West', state: 'Bretagne', city: 'Rennes' },
    { region: 'West', state: 'California', city: 'San José' },
];

const products = [
    {
        category: 'Furniture',
        subCategory: 'Chairs',
        name: 'Ergo Mesh Chair',
        price: 194.5,
        margin: 0.2,
    },
    {
        category: 'Furniture',
        subCategory: 'Chairs',
        name: 'Oak Side Chair',
        price: 72.5,
        margin: 0.2,
    },
    {
        category: 'Furniture',
        subCategory: 'Tables',
        name: 'Fold Desk 120',
        price: 256,
        margin: 0.05,
    },
    {
        category: 'Furniture',
        subCategory: 'Bookcases',
        name: 'Pine Bookcase 5-Shelf',
        price: 179,
        margin: 0.15,
    },
    {
        category: 'Furniture',
        subCategory: 'Furnishings',
        name: 'Desk Lamp, Brass',
        price: 34,
        margin: 0.3,
    },
    {
        category: 'Office Supplies',
        subCategory: 'Paper',
        name: 'Copy Paper A4 500',
        price: 4.9,
        margin: 0.25,
    },
    {
        category: 'Office Supplies',
        subCategory: 'Binders',
        name: 'Ring Binder 4cm',
        price: 3.9,
        margin: 0.3,
    },
    {
        category: 'Office Supplies',
        subCategory: 'Storage',
        name: 'Archive Box Set',
        price: 28,
        margin: 0.3,
    },
    {
        category: 'Technology',
        subCategory: 'Phones',
        name: 'Nova Phone X',
        price: 899,
        margin: 0.15,
    },
    {
        category: 'Technology',
        subCategory: 'Accessories',
        name: 'USB-C Hub 7-in-1',
        price: 59,
        margin: 0.3,
    },
    {
        category: 'Technology',
        subCategory: 'Accessories',
        name: 'Wireless Mouse',
        price: 13.3,
        margin: 0.3,
    },
    {
        category: 'Technology',
        subCategory: 'Accessories',
        name: 'Monitor 27" 4K',
        price: 329,
        margin: 0.2,
    },
    {
        category: 'Technology',
        subCategory: 'Machines',
        name: 'Laser Printer L200',
        price: 1250,
        margin: 0.25,
    },
];

const segments = ['Consumer', 'Corporate', 'Home Office'];
const discounts = [0, 0, 0, 0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.4];

// 2020-01-01 up to and including 2025-12-31, which covers the 2020 and 2024 leap days
const firstDay = Date.UTC(2020, 0, 1);
const dayCount = (Date.UTC(2025, 11, 31) - firstDay) / 86400000 + 1;

// mulberry32: small seeded random generator, returns a number in [0, 1)
function createRandom(startSeed) {
    let state = startSeed;
    return function () {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const random = createRandom(seed);
const pick = (list) => list[Math.floor(random() * list.length)];
const maybeNull = (value) => (random() < nullChance ? '' : value);

function formatDate(dayNumber) {
    return new Date(firstDay + dayNumber * 86400000).toISOString().slice(0, 10);
}

// Quote a CSV field when it contains a comma, quote or newline
function csvField(value) {
    const text = String(value);
    if (/[",\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
}

// Each customer always lives in the same place and segment, like in orders.csv
const customerCount = Math.max(12, Math.round(rowCount / 50));
function customerFor(customerNumber) {
    return {
        name: 'Customer ' + String(customerNumber).padStart(6, '0'),
        place: places[customerNumber % places.length],
        segment: segments[customerNumber % segments.length],
    };
}

function buildOrderLines(orderNumber) {
    const customer = customerFor(Math.floor(random() * customerCount));
    const orderDay = Math.floor(random() * dayCount);
    const shipDay = orderDay + 1 + Math.floor(random() * 7);
    const lineCount = random() < 0.8 ? 1 : 2 + Math.floor(random() * 3);
    const lines = [];

    for (let i = 0; i < lineCount; i++) {
        const product = pick(products);
        const quantity = 1 + Math.floor(random() * 10);
        const discount = pick(discounts);
        const sales = Math.round(product.price * quantity * (1 - discount) * 100) / 100;
        // Big discounts push profit below zero
        const profit = Math.round(sales * (product.margin - discount * 0.8) * 100) / 100;

        lines.push(
            [
                'ORD-' + String(orderNumber).padStart(8, '0'),
                formatDate(orderDay),
                maybeNull(formatDate(shipDay)),
                customer.name,
                customer.place.region,
                customer.place.state,
                maybeNull(customer.place.city),
                product.category,
                product.subCategory,
                maybeNull(customer.segment),
                product.name,
                sales.toFixed(2),
                quantity,
                maybeNull(discount),
                maybeNull(profit.toFixed(2)),
            ]
                .map(csvField)
                .join(','),
        );
    }

    return lines;
}

function main() {
    const header =
        'order_id,order_date,ship_date,customer_name,region,state,city,category,sub_category,segment,product,sales,quantity,discount,profit';
    const file = fs.openSync(outputPath, 'w');
    fs.writeSync(file, header + '\n');

    let written = 0;
    let orderNumber = 1;
    let buffer = [];

    // Write in chunks so a million rows don't sit in memory as one string
    while (written < rowCount) {
        const lines = buildOrderLines(orderNumber).slice(0, rowCount - written);
        buffer.push(...lines);
        written += lines.length;
        orderNumber++;

        if (buffer.length >= 10000) {
            fs.writeSync(file, buffer.join('\n') + '\n');
            buffer = [];
        }
    }

    if (buffer.length > 0) fs.writeSync(file, buffer.join('\n') + '\n');
    fs.closeSync(file);
    console.log(`wrote ${written} rows to ${outputPath}`);
}

main();
