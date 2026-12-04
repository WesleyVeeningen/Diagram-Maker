// Dashboards: tiled layout tree, floating items, actions and device layouts.
// See docs/recon/dashboards-sharing.md §1 and §2.
import * as z from 'zod';
import { aggregationSchema, datePartSchema, idSchema, scalarSchema } from './common.ts';

const pixels = z.number().int().nonnegative();

export const dashboardSizeSchema = z
    .discriminatedUnion('mode', [
        z.strictObject({ mode: z.literal('fixed'), width: pixels, height: pixels }),
        // Fills the window it's shown in
        z.strictObject({ mode: z.literal('automatic') }),
        z.strictObject({
            mode: z.literal('range'),
            minWidth: pixels,
            minHeight: pixels,
            maxWidth: pixels,
            maxHeight: pixels,
        }),
    ])
    .meta({ id: 'DashboardSize' });
export type DashboardSize = z.infer<typeof dashboardSizeSchema>;

// What a tile shows
export const dashboardItemSchema = z
    .discriminatedUnion('kind', [
        z.strictObject({
            kind: z.literal('sheet'),
            sheetId: idSchema,
            fit: z.enum(['standard', 'fitWidth', 'fitHeight', 'entire']),
            showTitle: z.boolean(),
        }),
        // The legend of one encoding of a sheet's Marks card
        z.strictObject({
            kind: z.literal('legend'),
            sheetId: idSchema,
            layerId: idSchema.optional(),
            encoding: z.enum(['color', 'size', 'shape']),
        }),
        z.strictObject({
            kind: z.literal('filterCard'),
            sheetId: idSchema,
            filterId: idSchema,
            display: z.enum([
                'singleList',
                'singleDropdown',
                'singleSlider',
                'multiList',
                'multiDropdown',
                'wildcard',
                'range',
                'relativeDate',
            ]),
            // Which members the card offers: all, only those left by the other filters,
            // or all within the context
            values: z.enum(['all', 'relevant', 'context']),
            showApply: z.boolean(),
        }),
        z.strictObject({
            kind: z.literal('parameterControl'),
            parameterId: idSchema,
            display: z.enum(['list', 'dropdown', 'slider', 'typeIn']),
        }),
        z.strictObject({ kind: z.literal('text'), text: z.string() }),
        z.strictObject({
            kind: z.literal('image'),
            src: z.string(),
            fit: z.enum(['fit', 'fill', 'center']),
            link: z.string().optional(),
        }),
        z.strictObject({ kind: z.literal('webPage'), url: z.string() }),
        z.strictObject({ kind: z.literal('blank') }),
        // Goes to a sheet, dashboard or story
        z.strictObject({ kind: z.literal('navigation'), target: idSchema, label: z.string() }),
    ])
    .meta({ id: 'DashboardItem' });
export type DashboardItem = z.infer<typeof dashboardItemSchema>;

// A tile's share of its parent container along the container's direction. Without a size,
// a tile fills with weight 1.
const tileSizeSchema = z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('fill'), weight: z.number().positive() }),
    z.strictObject({ mode: z.literal('fixed'), px: pixels }),
]);

export type LayoutItem = {
    id: string;
    type: 'item';
    item: DashboardItem;
    size?: z.infer<typeof tileSizeSchema>;
};
export type LayoutContainer = {
    id: string;
    type: 'container';
    direction: 'horizontal' | 'vertical';
    distributeEvenly: boolean;
    children: LayoutNode[];
    size?: z.infer<typeof tileSizeSchema>;
};
export type LayoutNode = LayoutItem | LayoutContainer;

export const layoutItemSchema = z
    .strictObject({
        id: idSchema,
        type: z.literal('item'),
        item: dashboardItemSchema,
        size: tileSizeSchema.optional(),
    })
    .meta({ id: 'LayoutItem' });

export const layoutContainerSchema = z
    .strictObject({
        id: idSchema,
        type: z.literal('container'),
        direction: z.enum(['horizontal', 'vertical']),
        // Give every child the same size along the direction
        distributeEvenly: z.boolean(),
        get children(): z.ZodArray<z.ZodType<LayoutNode>> {
            return z.array(layoutNodeSchema);
        },
        size: tileSizeSchema.optional(),
    })
    .meta({ id: 'LayoutContainer' });

// The tiled layout is a tree: containers split space, items fill it, nothing overlaps
export const layoutNodeSchema: z.ZodType<LayoutNode> = z
    .discriminatedUnion('type', [layoutContainerSchema, layoutItemSchema])
    .meta({ id: 'LayoutNode' });

// Absolute position in pixels. Later entries in the list draw on top.
export const floatingSchema = z
    .strictObject({
        node: layoutNodeSchema,
        x: z.number().int(),
        y: z.number().int(),
        width: pixels,
        height: pixels,
        hidden: z.boolean().optional(),
    })
    .meta({ id: 'Floating' });
export type Floating = z.infer<typeof floatingSchema>;

// A device layout without root/floating follows the default layout
export const deviceLayoutSchema = z
    .strictObject({
        size: dashboardSizeSchema.optional(),
        root: layoutNodeSchema.optional(),
        floating: z.array(floatingSchema).optional(),
    })
    .meta({ id: 'DeviceLayout' });
export type DeviceLayout = z.infer<typeof deviceLayoutSchema>;

const runOnSchema = z.enum(['hover', 'select', 'menu']);

// Every action: a name (actions of one kind run in name order), the sheets the user clicks
// in, and the trigger
const actionBase = {
    id: idSchema,
    name: z.string().min(1),
    sources: z.array(idSchema).min(1),
    runOn: runOnSchema,
};

export const actionSchema = z
    .discriminatedUnion('kind', [
        // Filters the target sheets to the selected marks. Written as dimension filters
        // with origin.actionId on the targets.
        z.strictObject({
            ...actionBase,
            kind: z.literal('filter'),
            targets: z.array(idSchema).min(1),
            // When the targets live on another dashboard, the user is taken there
            targetDashboard: idSchema.optional(),
            singleSelectOnly: z.boolean(),
            fields: z.discriminatedUnion('mode', [
                z.strictObject({ mode: z.literal('all') }),
                z.strictObject({
                    mode: z.literal('selected'),
                    pairs: z.array(z.strictObject({ source: idSchema, target: idSchema })).min(1),
                }),
            ]),
            onClear: z.enum(['keep', 'showAll', 'excludeAll']),
        }),
        // Dims the non-matching marks on the targets. No query, nothing removed.
        z.strictObject({
            ...actionBase,
            kind: z.literal('highlight'),
            targets: z.array(idSchema).min(1),
            fields: z.discriminatedUnion('mode', [
                z.strictObject({ mode: z.literal('all') }),
                z.strictObject({ mode: z.literal('selected'), fields: z.array(idSchema).min(1) }),
                z.strictObject({ mode: z.literal('dates'), part: datePartSchema }),
            ]),
        }),
        z.strictObject({
            ...actionBase,
            kind: z.literal('url'),
            // With <Field> placeholders
            template: z.string(),
            target: z.discriminatedUnion('mode', [
                z.strictObject({ mode: z.literal('newTab') }),
                z.strictObject({ mode: z.literal('sameTab') }),
                z.strictObject({ mode: z.literal('webPage'), itemId: idSchema }),
            ]),
            encodeValues: z.boolean(),
            multipleValues: z
                .strictObject({ delimiter: z.string().min(1), escape: z.string() })
                .optional(),
        }),
        // Sets a parameter to a field's value on the clicked mark(s)
        z.strictObject({
            ...actionBase,
            kind: z.literal('parameter'),
            parameterId: idSchema,
            field: idSchema,
            aggregation: aggregationSchema.optional(),
            onClear: z.discriminatedUnion('mode', [
                z.strictObject({ mode: z.literal('keep') }),
                z.strictObject({ mode: z.literal('set'), value: scalarSchema }),
            ]),
        }),
        // Replaces a set's members with the clicked marks. Add/Remove modes are left out on
        // purpose: they make the set depend on click history.
        z.strictObject({
            ...actionBase,
            kind: z.literal('set'),
            setField: idSchema,
            mode: z.literal('assign'),
            onClear: z.enum(['keep', 'addAll', 'removeAll']),
        }),
        z.strictObject({ ...actionBase, kind: z.literal('goToSheet'), target: idSchema }),
    ])
    .meta({ id: 'Action' });
export type Action = z.infer<typeof actionSchema>;

export const dashboardSchema = z
    .strictObject({
        id: idSchema,
        name: z.string().min(1),
        size: dashboardSizeSchema,
        root: layoutNodeSchema,
        floating: z.array(floatingSchema),
        actions: z.array(actionSchema),
        deviceLayouts: z
            .strictObject({
                desktop: deviceLayoutSchema.optional(),
                tablet: deviceLayoutSchema.optional(),
                phone: deviceLayoutSchema.optional(),
            })
            .optional(),
    })
    .meta({ id: 'Dashboard' });
export type Dashboard = z.infer<typeof dashboardSchema>;
