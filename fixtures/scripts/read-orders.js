import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ordersPath = fileURLToPath(new URL('../orders.csv', import.meta.url));

const numberColumns = ['sales', 'quantity', 'discount', 'profit'];

// Split one CSV line into fields, handling "quoted, values" and "" escapes
export function splitCsvLine(line) {
    const fields = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const char = line[i];

        if (inQuotes) {
            if (char === '"' && line[i + 1] === '"') {
                current += '"';
                i++;
            } else if (char === '"') {
                inQuotes = false;
            } else {
                current += char;
            }
        } else if (char === '"') {
            inQuotes = true;
        } else if (char === ',') {
            fields.push(current);
            current = '';
        } else {
            current += char;
        }
    }

    fields.push(current);
    return fields;
}

// Read orders.csv into objects. Empty fields become null, number columns become numbers.
export function readOrders(filePath = ordersPath) {
    const lines = fs
        .readFileSync(filePath, 'utf8')
        .split('\n')
        .filter((line) => line !== '');
    const header = splitCsvLine(lines[0]);

    return lines.slice(1).map((line) => {
        const fields = splitCsvLine(line);
        const order = {};

        header.forEach((column, index) => {
            const value = fields[index];

            if (value === '' || value === undefined) {
                order[column] = null;
            } else if (numberColumns.includes(column)) {
                order[column] = Number(value);
            } else {
                order[column] = value;
            }
        });

        return order;
    });
}
