// src/dashboard/layout (#27): the dashboard layout engine. Pure functions only: the
// container tree and the floating list in, rectangles out, and the edits that change them.
export * from './types.ts';
export { canvasSize, describeSize, presetOf, sizePresets, type SizePreset } from './size.ts';
export {
    minItemSize,
    minNodeSize,
    rectOf,
    solveLayout,
    splitLength,
    zoneOf,
    type SplitChild,
} from './solve.ts';
export {
    addFloating,
    addTiled,
    bringToFront,
    detachNode,
    dropIntoTiled,
    findNode,
    itemNode,
    locateNode,
    moveToFloating,
    moveToTiled,
    newNodeId,
    nodeIdMaker,
    parentOf,
    removeNode,
    resizeSplit,
    sendToBack,
    setDashboardSize,
    setDistributeEvenly,
    setFloatingRect,
    setTileSize,
    updateItem,
} from './edit.ts';
export {
    defaultFloatingSize,
    edgeAt,
    floatingRectAt,
    OUTER_BAND,
    previewTiledDrop,
    tiledTargetAt,
    type DropSubject,
} from './hit.ts';
