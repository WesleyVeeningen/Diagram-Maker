// How Share reads a data source's rows out of the editor's DuckDB. App provides it; an
// editor without it (tests) can still copy sample links, not export a .dmwx.
import { createContext } from 'react';
import type { ExportData } from '../workbook/index.ts';

export const ShareContext = createContext<{ exportData: ExportData } | null>(null);
