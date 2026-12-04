// data module (#12): files, the DuckDB-WASM engine and field inference.
// The Node engine (nodeEngine.ts) is not exported here, so browser bundles never pull in
// node: modules. Tests import it directly.
export {
    abortError,
    isAbortError,
    type QueryEngine,
    type QueryResult,
    type RunOptions,
} from './engine.ts';
export { createEngine, type EngineOptions } from './browserEngine.ts';
export {
    buildViewSql,
    dropDataSource,
    exportParquet,
    formatOfFile,
    idFromFileName,
    loadDataSource,
    refreshView,
    type DataFile,
    type FileFormat,
    type LoadOptions,
} from './load.ts';
export {
    classifyText,
    guessGeoRole,
    inferField,
    inferFields,
    inferTextType,
    prettyName,
    type ColumnInfo,
} from './infer.ts';
export { renameField, setFieldDataType, setFieldHidden, setFieldRole } from './fields.ts';
export { ACCEPTED_FILES, dataFilesFromDrop, isFileDrag, pickDataFile } from './files.ts';
export { quoteIdent, quoteString, tableName, viewName } from './sql.ts';
