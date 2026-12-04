// The status bar: what is on the shelves, the last change, and the data source.
import type { DataSource, Sheet } from '../../spec/index.ts';
import { useEditor } from '../context.ts';

function count(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`;
}

export function StatusBar({ sheet, dataSource }: { sheet?: Sheet; dataSource?: DataSource }) {
    const lastChange = useEditor((s) => s.lastChange);
    return (
        <footer className="dm-status">
            {sheet ? (
                <>
                    <span>
                        <b>{sheet.rows.length}</b> on rows by <b>{sheet.columns.length}</b> on
                        columns
                    </span>
                    <span>{count(sheet.filters.length, 'filter', 'filters')}</span>
                </>
            ) : null}
            <span className="dm-status-change" role="status" aria-live="polite">
                {lastChange ?? ''}
            </span>
            {dataSource ? (
                <span className="dm-status-right">
                    {dataSource.name} ·{' '}
                    {dataSource.connection.kind === 'file'
                        ? dataSource.connection.fileName
                        : 'server'}{' '}
                    · sample fields, no data loaded
                </span>
            ) : null}
        </footer>
    );
}
