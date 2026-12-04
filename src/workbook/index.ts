// src/workbook: saving and opening workbooks. See README.md in this folder.
export { saveWorkbook } from './save.ts';
export { openWorkbook, type OpenOptions, type Result } from './open.ts';
export {
    packWorkbook,
    unpackWorkbook,
    MANIFEST_PATH,
    WORKBOOK_PATH,
    PACKAGE_FORMAT,
    PACKAGE_VERSION,
    type ExportData,
    type Manifest,
    type Unpacked,
    type UnpackLimits,
    type UnpackOptions,
    UNPACK_LIMITS,
} from './pack.ts';
