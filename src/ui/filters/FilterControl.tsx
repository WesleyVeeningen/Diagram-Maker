// The control for a condition, by its kind, with the values it offers read from DuckDB.
// The dialog shows it for a draft, a quick filter card for the filter itself.
import {
    findField,
    type DataSource,
    type Filter,
    type FilterCondition,
    type Sheet,
} from '../../spec/index.ts';
import {
    CompareControl,
    FormulaControl,
    ListControl,
    RangeControl,
    RelativeDateControl,
    SpecialControl,
    TopControl,
    WildcardControl,
} from './controls.tsx';
import { useFilterDomain, type DomainNeed } from './domain.ts';
import { describeCondition, rangeType } from './model.ts';

function needOf(condition: FilterCondition): DomainNeed | undefined {
    if (condition.kind === 'list') return 'members';
    if (condition.kind === 'range') return 'range';
    return undefined;
}

export function FilterControl({
    sheet,
    dataSource,
    filter,
    condition,
    onChange,
    compact,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    filter: Filter;
    condition: FilterCondition;
    onChange(condition: FilterCondition, live?: boolean): void;
    compact?: boolean;
}) {
    const domain = useFilterDomain(sheet, dataSource, filter, needOf(condition));
    const field = findField(dataSource, filter.field);
    const props = { onChange, compact };

    switch (condition.kind) {
        case 'list':
            return (
                <ListControl
                    {...props}
                    condition={condition}
                    domain={domain}
                    plain={filter.date?.mode === 'part'}
                />
            );
        case 'range':
            return (
                <RangeControl
                    {...props}
                    condition={condition}
                    domain={domain}
                    type={rangeType(field?.dataType, filter.aggregation)}
                />
            );
        case 'wildcard':
            return <WildcardControl {...props} condition={condition} />;
        case 'relativeDate':
            return (
                <RelativeDateControl
                    {...props}
                    condition={condition}
                    weekStart={dataSource.weekStart}
                />
            );
        case 'special':
            return <SpecialControl {...props} condition={condition} />;
        case 'compare':
            return <CompareControl {...props} condition={condition} dataSource={dataSource} />;
        case 'topN':
            return <TopControl {...props} condition={condition} dataSource={dataSource} />;
        case 'formula':
            return <FormulaControl {...props} condition={condition} />;
        case 'tuples':
            return (
                <p className="dm-filter-note">
                    {describeCondition(condition, dataSource, filter.date)}
                </p>
            );
    }
}
