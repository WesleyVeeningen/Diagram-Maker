// Formula conditions ("Condition → By formula", and boolean formulas on the Filters shelf)
// to SQL, through the calc compiler (src/calc/sql, #22). The formula's level decides where
// it runs: a row-level formula before aggregation (WHERE), an aggregate one after (HAVING).
import { formulaToSql } from '../../calc/sql/index.ts';
import type { Level } from '../../calc/index.ts';
import type { DataSource, Parameter } from '../../spec/index.ts';
import { calcScope, type Path, type Report } from '../columns.ts';

export interface FormulaSql {
    sql: string;
    // 'row' runs before aggregation (WHERE), 'aggregate' after it (HAVING)
    level: Level;
}

export function formulaSql(
    formula: string,
    dataSource: DataSource,
    parameters: Parameter[],
    path: Path,
    report: Report,
): FormulaSql | undefined {
    const result = formulaToSql(formula, calcScope(dataSource, parameters));
    if (!result.ok) {
        const first =
            result.diagnostics.find((d) => d.severity === 'error') ?? result.diagnostics[0];
        report('error', path, `Formula: ${first?.message ?? 'not a valid formula'}`);
        return undefined;
    }
    if (result.dataType !== 'boolean') {
        report('error', path, 'A filter formula must be true or false');
        return undefined;
    }
    if (result.level === 'tableCalc' || result.level === 'viewLod') {
        report('error', path, 'Filter formulas with table calcs or LODs are not supported yet');
        return undefined;
    }
    return { sql: result.sql, level: result.level };
}
