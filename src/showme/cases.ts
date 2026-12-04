// One case per Show Me chart for the tests: a selection that enables it, one that
// doesn't, and a fuller one that exercises more of its layout. Not exported from index.ts.
import type { FieldId } from '../spec/index.ts';
import type { ChartId } from './charts.ts';

export interface ChartCase {
    chart: ChartId;
    enabledWith: FieldId[];
    disabledWith: FieldId[];
    rich: FieldId[];
}

export const chartCases: ChartCase[] = [
    {
        chart: 'textTable',
        enabledWith: ['region'],
        disabledWith: ['sales'],
        rich: ['region', 'category', 'sales', 'profit'],
    },
    {
        chart: 'heatMap',
        enabledWith: ['region', 'sales'],
        disabledWith: ['region', 'sales', 'profit', 'quantity'],
        rich: ['region', 'category', 'sales', 'profit'],
    },
    {
        chart: 'highlightTable',
        enabledWith: ['region', 'sales'],
        disabledWith: ['region', 'sales', 'profit'],
        rich: ['region', 'category', 'segment', 'sales'],
    },
    {
        chart: 'symbolMap',
        enabledWith: ['state'],
        disabledWith: ['region', 'sales'],
        rich: ['state', 'city', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'filledMap',
        enabledWith: ['state', 'sales'],
        disabledWith: ['state', 'sales', 'profit'],
        rich: ['state', 'segment', 'sales'],
    },
    {
        chart: 'pie',
        enabledWith: ['region', 'sales'],
        disabledWith: ['region'],
        rich: ['region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'horizontalBars',
        enabledWith: ['sales'],
        disabledWith: ['region'],
        rich: ['region', 'category', 'sales', 'profit'],
    },
    {
        chart: 'stackedBars',
        enabledWith: ['region', 'sales'],
        disabledWith: ['sales'],
        rich: ['region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'sideBySideBars',
        enabledWith: ['region', 'sales'],
        disabledWith: ['sales'],
        rich: ['region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'treemap',
        enabledWith: ['region', 'sales'],
        disabledWith: ['region', 'sales', 'profit', 'quantity'],
        rich: ['region', 'category', 'sales', 'profit'],
    },
    {
        chart: 'circleView',
        enabledWith: ['region', 'sales'],
        disabledWith: ['region'],
        rich: ['region', 'segment', 'category', 'sales', 'profit'],
    },
    {
        chart: 'sideBySideCircles',
        enabledWith: ['region', 'sales'],
        disabledWith: ['region'],
        rich: ['region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'continuousLines',
        enabledWith: ['order_date', 'sales'],
        disabledWith: ['region', 'sales'],
        rich: ['order_date', 'ship_date', 'region', 'sales', 'profit'],
    },
    {
        chart: 'discreteLines',
        enabledWith: ['order_date', 'sales'],
        disabledWith: ['order_date'],
        rich: ['order_date', 'region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'dualLines',
        enabledWith: ['order_date', 'sales', 'profit'],
        disabledWith: ['order_date', 'sales'],
        rich: ['order_date', 'region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'continuousArea',
        enabledWith: ['order_date', 'sales'],
        disabledWith: ['region', 'sales'],
        rich: ['order_date', 'region', 'sales'],
    },
    {
        chart: 'discreteArea',
        enabledWith: ['order_date', 'sales'],
        disabledWith: ['order_date'],
        rich: ['order_date', 'segment', 'sales'],
    },
    {
        chart: 'dualCombination',
        enabledWith: ['order_date', 'sales', 'profit'],
        disabledWith: ['order_date', 'sales', 'profit', 'quantity'],
        rich: ['order_date', 'region', 'sales', 'profit'],
    },
    {
        chart: 'scatterPlot',
        enabledWith: ['sales', 'profit'],
        disabledWith: ['region', 'sales'],
        rich: ['region', 'segment', 'sales', 'profit', 'quantity', 'discount'],
    },
    {
        chart: 'histogram',
        enabledWith: ['sales'],
        disabledWith: ['region', 'sales'],
        rich: ['sales'],
    },
    {
        chart: 'boxAndWhisker',
        enabledWith: ['sales'],
        disabledWith: ['region'],
        rich: ['region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'gantt',
        enabledWith: ['order_date', 'region'],
        disabledWith: ['order_date', 'sales'],
        rich: ['order_date', 'region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'bulletGraph',
        enabledWith: ['sales', 'profit'],
        disabledWith: ['sales'],
        rich: ['region', 'segment', 'sales', 'profit'],
    },
    {
        chart: 'packedBubbles',
        enabledWith: ['region', 'sales'],
        disabledWith: ['region'],
        rich: ['region', 'segment', 'sales', 'profit'],
    },
];
