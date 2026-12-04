// export (#26): a sheet as PNG, SVG, PDF or CSV. Pure functions on a scene (from render's
// buildScene) or a query result (from src/data); the UI calls them and hands the file to
// download(). See docs/architecture.md §4.10.
export {
    toCSV,
    csvText,
    type CsvColumn,
    type CsvOptions,
    type CsvRow,
    type CsvSource,
} from './csv.ts';
export { toSVGFile, svgFileText, type SvgFileOptions } from './svg.ts';
export { toPNG, fitScale, type PngOptions } from './png.ts';
export { toPDF, pageLayout, PT_PER_PX, type PdfOptions, type PdfPage } from './pdf.ts';
export { download, safeFileName } from './download.ts';
export type { EmbeddedFont } from './fonts.ts';
