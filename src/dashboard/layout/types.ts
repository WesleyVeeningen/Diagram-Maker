// Shapes the layout engine works with. Everything is in canvas pixels, origin top left.
import type { DashboardItem, Id, LayoutContainer, LayoutNode } from '../../spec/index.ts';

export interface Size {
    width: number;
    height: number;
}

export interface Point {
    x: number;
    y: number;
}

export interface Rect extends Point, Size {}

// One drawn tile: a sheet, text, blank, legend or filter card
export interface SolvedZone {
    nodeId: Id;
    item: DashboardItem;
    rect: Rect;
    // 0 for tiled zones. Floating zones count up from 1 in list order, later on top.
    z: number;
    floating: boolean;
    // How many containers sit above it (the tiled root's children are at depth 1)
    depth: number;
    parentId?: Id;
}

// A container in the solved tree, kept for drop targets and the split handles
export interface SolvedContainer {
    nodeId: Id;
    direction: LayoutContainer['direction'];
    rect: Rect;
    z: number;
    floating: boolean;
    depth: number;
    parentId?: Id;
    // Its children in order, with their length along `direction`
    children: { nodeId: Id; length: number }[];
}

export interface SolvedLayout {
    // The canvas size after the size mode and the minimum sizes were applied
    canvas: Size;
    // Tiled zones first, then floating ones bottom to top
    zones: SolvedZone[];
    containers: SolvedContainer[];
}

// Which side of a tile a new tile takes. 'fill' only applies to an empty container.
export type DropEdge = 'left' | 'right' | 'top' | 'bottom' | 'fill';

export interface TiledDropTarget {
    nodeId: Id;
    edge: DropEdge;
}

export type { LayoutNode };
