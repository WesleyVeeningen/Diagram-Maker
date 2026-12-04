// Flattens the nested header trees into leaves (pane rows or columns) and spans.

import type { HeaderNode } from './types.ts';

export interface HeaderSpan {
    node: HeaderNode;
    depth: number;
    /** First leaf index this header covers. */
    start: number;
    /** One past the last leaf index. */
    end: number;
    path: HeaderNode[];
}

export interface HeaderGrid {
    spans: HeaderSpan[];
    /** Root-to-leaf path for each pane line, in order (a spanning leaf repeats). */
    leaves: HeaderNode[][];
    depth: number;
    /** The field at each depth, outer to inner. */
    fields: string[];
}

export function flattenHeaders(roots: HeaderNode[]): HeaderGrid {
    const spans: HeaderSpan[] = [];
    const leaves: HeaderNode[][] = [];
    const fields: string[] = [];
    const walk = (node: HeaderNode, depth: number, path: HeaderNode[]) => {
        const here = [...path, node];
        fields[depth] ??= node.field;
        const start = leaves.length;
        if (node.children.length === 0)
            for (let i = 0; i < Math.max(1, node.span ?? 1); i++) leaves.push(here);
        else for (const child of node.children) walk(child, depth + 1, here);
        spans.push({ node, depth, start, end: leaves.length, path: here });
    };
    for (const root of roots) walk(root, 0, []);
    return { spans, leaves, depth: fields.length, fields };
}
