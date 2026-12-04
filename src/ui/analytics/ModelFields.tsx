// Edit fields for the Forecast, Cluster and Box Plot items (#34), and the "describe" part
// of their dialogs: the model each forecast picked and how well it fits, the clusters'
// centres and sums of squares. The numbers come from src/render/analytics/forecast for
// the view on screen; nothing is computed here.
import { useState } from 'react';
import { formatValue } from '../../render/index.ts';
import { models as modelsApi } from '../../render/analytics/index.ts';
import type { AnalyticsItem, Id } from '../../spec/index.ts';
import { Check, Field, ScopeField } from './fields.tsx';

type ForecastItem = Extract<AnalyticsItem, { kind: 'forecast' }>;
type ClusterItem = Extract<AnalyticsItem, { kind: 'cluster' }>;
type BoxPlotItem = Extract<AnalyticsItem, { kind: 'boxPlot' }>;
type Component = 'none' | 'additive' | 'multiplicative';
type Models = modelsApi.ModelsResult;

const number = (value: number | null | undefined, digits = 4) =>
    value === null || value === undefined || !Number.isFinite(value)
        ? '–'
        : formatValue(value, { d3: `,.${digits}~g` });

const componentLabels: Record<Component, string> = {
    none: 'None',
    additive: 'Additive',
    multiplicative: 'Multiplicative',
};

export function ForecastFields({
    item,
    onChange,
}: {
    item: ForecastItem;
    onChange(changes: Partial<ForecastItem>): void;
}) {
    const length = item.length;
    const model = item.model;
    return (
        <>
            <div className="dm-an-row2">
                <Field label="Forecast length">
                    <select
                        value={length.mode}
                        onChange={(event) => {
                            const mode = event.target.value as ForecastItem['length']['mode'];
                            onChange({
                                length:
                                    mode === 'exact'
                                        ? { mode, periods: 12 }
                                        : mode === 'until'
                                          ? { mode, date: `${new Date().getFullYear() + 1}-12-31` }
                                          : { mode },
                            });
                        }}
                    >
                        <option value="auto">Automatic</option>
                        <option value="exact">Exactly</option>
                        <option value="until">Until</option>
                    </select>
                </Field>
                {length.mode === 'exact' ? (
                    <Field label="Periods">
                        <input
                            type="number"
                            min={1}
                            value={length.periods}
                            onChange={(event) =>
                                onChange({
                                    length: { mode: 'exact', periods: Number(event.target.value) },
                                })
                            }
                        />
                    </Field>
                ) : length.mode === 'until' ? (
                    <Field label="Date">
                        <input
                            type="date"
                            value={length.date}
                            onChange={(event) =>
                                onChange({ length: { mode: 'until', date: event.target.value } })
                            }
                        />
                    </Field>
                ) : (
                    <span />
                )}
            </div>
            <div className="dm-an-row2">
                <Field label="Model">
                    <select
                        value={model.mode}
                        onChange={(event) => {
                            const mode = event.target.value as ForecastItem['model']['mode'];
                            onChange({
                                model:
                                    mode === 'custom'
                                        ? { mode, trend: 'additive', season: 'none' }
                                        : { mode },
                            });
                        }}
                    >
                        <option value="auto">Automatic</option>
                        <option value="autoNoSeason">Automatic without seasonality</option>
                        <option value="custom">Custom</option>
                    </select>
                </Field>
                <Field label="Prediction interval">
                    <select
                        value={item.predictionInterval ?? ''}
                        onChange={(event) =>
                            onChange({
                                predictionInterval: event.target.value
                                    ? (Number(event.target.value) as 0.9 | 0.95 | 0.99)
                                    : null,
                            })
                        }
                    >
                        <option value="">None</option>
                        <option value="0.9">90%</option>
                        <option value="0.95">95%</option>
                        <option value="0.99">99%</option>
                    </select>
                </Field>
            </div>
            {model.mode === 'custom' ? (
                <div className="dm-an-row2">
                    {(['trend', 'season'] as const).map((part) => (
                        <Field key={part} label={part === 'trend' ? 'Trend' : 'Season'}>
                            <select
                                value={model[part]}
                                onChange={(event) =>
                                    onChange({
                                        model: {
                                            ...model,
                                            [part]: event.target.value as Component,
                                        },
                                    })
                                }
                            >
                                {(Object.keys(componentLabels) as Component[]).map((c) => (
                                    <option key={c} value={c}>
                                        {componentLabels[c]}
                                    </option>
                                ))}
                            </select>
                        </Field>
                    ))}
                </div>
            ) : null}
            <div className="dm-an-row2">
                <Field label="Ignore last periods">
                    <input
                        type="number"
                        min={0}
                        value={item.ignoreLast}
                        onChange={(event) =>
                            onChange({ ignoreLast: Math.max(0, Number(event.target.value)) })
                        }
                    />
                </Field>
                <span />
            </div>
            <Check
                checked={item.fillMissingWithZero}
                label="Fill missing periods with zeros"
                onChange={(fillMissingWithZero) => onChange({ fillMissingWithZero })}
            />
        </>
    );
}

function forecastNote(group: modelsApi.ForecastGroup, warnings: string[]): string {
    const parts = [`${group.quality.n} periods fitted`];
    if (group.filled > 0) parts.push(`${group.filled} filled in`);
    if (group.ignored > 0) parts.push(`the last ${group.ignored} ignored`);
    return [`${group.model.name}: ${parts.join(', ')}.`, ...warnings].join(' ');
}

// What each forecast series is fitted with, as the view on screen ran it
export function DescribeForecast({ models }: { models: Models | undefined }) {
    const groups = models?.forecasts ?? [];
    const warnings = (models?.warnings ?? []).filter((w) => w.startsWith('The forecast'));
    if (groups.length === 0) {
        return (
            <section className="dm-an-describe" aria-label="Describe forecast">
                <h3 className="dm-an-label">Describe forecast</h3>
                <p className="dm-an-note" data-testid="forecast-diagnostic">
                    {warnings[0] ?? 'No forecast is drawn on this view yet.'}
                </p>
            </section>
        );
    }
    return (
        <section className="dm-an-describe" aria-label="Describe forecast">
            <h3 className="dm-an-label">Describe forecast</h3>
            <div className="dm-an-table-wrap">
                <table className="dm-an-table" data-testid="forecast-describe">
                    <thead>
                        <tr>
                            <th scope="col">Series</th>
                            <th scope="col">Model</th>
                            <th scope="col">α</th>
                            <th scope="col">β</th>
                            <th scope="col">γ</th>
                            <th scope="col">AIC</th>
                            <th scope="col">RMSE</th>
                            <th scope="col">MAPE</th>
                        </tr>
                    </thead>
                    <tbody>
                        {groups.map((group, i) => (
                            <tr key={i}>
                                <th scope="row">{group.series || 'All'}</th>
                                <td title={group.model.name}>{group.model.code}</td>
                                <td>{number(group.smoothing.alpha, 3)}</td>
                                <td>{number(group.smoothing.beta, 3)}</td>
                                <td>{number(group.smoothing.gamma, 3)}</td>
                                <td>{number(group.quality.aic, 5)}</td>
                                <td>{number(group.quality.rmse, 4)}</td>
                                <td>
                                    {group.quality.mape === null
                                        ? '–'
                                        : `${number(group.quality.mape, 3)}%`}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="dm-an-note">{forecastNote(groups[0], warnings)}</p>
        </section>
    );
}

export function ClusterFields({
    item,
    measures,
    onChange,
}: {
    item: ClusterItem;
    measures: { field: Id; caption: string }[];
    onChange(changes: Partial<ClusterItem>): void;
}) {
    const [text, setText] = useState(item.clusters === 'auto' ? '3' : String(item.clusters));
    // Variables the item names that aren't in the view any more still show, to untick
    const listed = [
        ...measures,
        ...item.variables
            .filter((field) => !measures.some((m) => m.field === field))
            .map((field) => ({ field, caption: `${field} (not in the view)` })),
    ];
    return (
        <>
            <div className="dm-an-row2">
                <Field label="Number of clusters">
                    <select
                        value={item.clusters === 'auto' ? 'auto' : 'fixed'}
                        onChange={(event) =>
                            onChange({
                                clusters:
                                    event.target.value === 'auto'
                                        ? 'auto'
                                        : Math.max(2, Math.round(Number(text)) || 3),
                            })
                        }
                    >
                        <option value="auto">Automatic</option>
                        <option value="fixed">Exactly</option>
                    </select>
                </Field>
                {item.clusters === 'auto' ? (
                    <span />
                ) : (
                    <Field label="Clusters">
                        <input
                            type="number"
                            min={2}
                            value={text}
                            onChange={(event) => {
                                setText(event.target.value);
                                const k = Math.round(Number(event.target.value));
                                if (Number.isFinite(k) && k >= 2) onChange({ clusters: k });
                            }}
                        />
                    </Field>
                )}
            </div>
            <fieldset className="dm-an-section">
                <legend className="dm-an-label">Variables</legend>
                {listed.map((measure) => (
                    <Check
                        key={measure.field}
                        checked={item.variables.includes(measure.field)}
                        label={measure.caption}
                        onChange={(on) =>
                            onChange({
                                variables: on
                                    ? [...item.variables, measure.field]
                                    : item.variables.filter((v) => v !== measure.field),
                            })
                        }
                    />
                ))}
            </fieldset>
        </>
    );
}

export function DescribeClusters({ models }: { models: Models | undefined }) {
    const summary = models?.clusters;
    const warnings = (models?.warnings ?? []).filter((w) => w.startsWith('Clusters'));
    if (!summary) {
        return (
            <section className="dm-an-describe" aria-label="Describe clusters">
                <h3 className="dm-an-label">Describe clusters</h3>
                <p className="dm-an-note">{warnings[0] ?? 'No clusters on this view yet.'}</p>
            </section>
        );
    }
    const share = summary.total > 0 ? summary.between / summary.total : 0;
    return (
        <section className="dm-an-describe" aria-label="Describe clusters">
            <h3 className="dm-an-label">Describe clusters</h3>
            <div className="dm-an-table-wrap">
                <table className="dm-an-table" data-testid="cluster-describe">
                    <thead>
                        <tr>
                            <th scope="col">Cluster</th>
                            <th scope="col">Marks</th>
                            {summary.variables.map((v) => (
                                <th scope="col" key={v.column}>
                                    {v.caption}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {summary.clusters.map((cluster) => (
                            <tr key={cluster.label}>
                                <th scope="row">{cluster.label}</th>
                                <td>{cluster.size}</td>
                                {cluster.centre.map((value, j) => (
                                    <td key={j}>{number(value, 5)}</td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="dm-an-note">
                {summary.k} clusters{summary.auto ? ', picked by the Calinski-Harabasz index' : ''}.
                Centres are the means of each cluster. On standardised variables, the between-group
                sum of squares is {number(summary.between)} and the within-group{' '}
                {number(summary.within)} ({Math.round(share * 100)}% of the total is between
                groups).
                {summary.excluded > 0 ? ` ${summary.excluded} marks without values left out.` : ''}
            </p>
        </section>
    );
}

export function BoxPlotFields({
    item,
    onChange,
}: {
    item: BoxPlotItem;
    onChange(changes: Partial<BoxPlotItem>): void;
}) {
    return (
        <>
            <ScopeField scope={item.scope} onChange={(scope) => onChange({ scope })} />
            <div className="dm-an-row2">
                <Field label="Whiskers">
                    <select
                        value={item.whiskers}
                        onChange={(event) =>
                            onChange({ whiskers: event.target.value as BoxPlotItem['whiskers'] })
                        }
                    >
                        <option value="iqr">Within 1.5 × IQR</option>
                        <option value="extent">Maximum extent of the data</option>
                    </select>
                </Field>
                <span />
            </div>
            <Check
                checked={item.hideUnderlyingMarks}
                label="Hide the marks, except outliers"
                onChange={(hideUnderlyingMarks) => onChange({ hideUnderlyingMarks })}
            />
        </>
    );
}
