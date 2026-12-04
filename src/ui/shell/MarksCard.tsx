// The Marks card: mark type, the encoding drop targets and the pills on them.
import type { DataSource, EncodingName, MarkType, Pill, Sheet } from '../../spec/index.ts';
import { markTypeCommand } from '../commands.ts';
import { useEditorStore } from '../context.ts';
import { useDropTarget } from '../dnd/hooks.ts';
import { encodingsFor } from '../dnd/rules.ts';
import { encodingLabels } from '../labels.ts';
import { Icon } from './Icon.tsx';
import { ShelfPill } from './ShelfPill.tsx';

const markTypes: { value: MarkType; name: string }[] = [
    { value: 'auto', name: 'Automatic' },
    { value: 'bar', name: 'Bar' },
    { value: 'line', name: 'Line' },
    { value: 'area', name: 'Area' },
    { value: 'square', name: 'Square' },
    { value: 'circle', name: 'Circle' },
    { value: 'shape', name: 'Shape' },
    { value: 'text', name: 'Text' },
    { value: 'map', name: 'Map' },
    { value: 'pie', name: 'Pie' },
    { value: 'gantt', name: 'Gantt bar' },
    { value: 'polygon', name: 'Polygon' },
];

// Keyboard drag order of each encoding, after Columns, Rows, Pages and Filters
const encodingOrder: Record<EncodingName, number> = {
    color: 5,
    size: 6,
    shape: 7,
    angle: 8,
    label: 9,
    detail: 10,
    tooltip: 11,
    path: 12,
};

function EncodingTile({ encoding }: { encoding: EncodingName }) {
    const { setNode: setDropNode, attributes: dropAttributes } = useDropTarget(
        { kind: 'encoding', encoding },
        encodingOrder[encoding],
        'single',
    );
    return (
        <div
            ref={setDropNode}
            {...dropAttributes}
            className="dm-encoding"
            data-testid={`encoding-${encoding}`}
        >
            <Icon name={encoding === 'tooltip' ? 'tooltip' : encoding} />
            {encodingLabels[encoding]}
        </div>
    );
}

// Every pill on the card, in encoding order
function encodedPills(sheet: Sheet): { encoding: EncodingName; pill: Pill }[] {
    const { encodings } = sheet.layers[0];
    const list: { encoding: EncodingName; pill: Pill }[] = [];
    for (const encoding of ['color', 'size', 'shape', 'path', 'angle'] as const) {
        const pill = encodings[encoding];
        if (pill) list.push({ encoding, pill });
    }
    for (const encoding of ['label', 'detail', 'tooltip'] as const) {
        for (const pill of encodings[encoding]) list.push({ encoding, pill });
    }
    return list;
}

export function MarksCard({ sheet, dataSource }: { sheet: Sheet; dataSource: DataSource }) {
    const store = useEditorStore();
    const layer = sheet.layers[0];
    const encodings = encodingsFor(layer.markType);

    return (
        <section className="dm-card" aria-labelledby="card-marks">
            <h2 id="card-marks" className="dm-caps">
                Marks
            </h2>
            <div className="dm-card-body">
                <label className="dm-select">
                    <span className="dm-visually-hidden">Mark type</span>
                    <Icon name="bar" />
                    <select
                        value={layer.markType}
                        onChange={(event) => {
                            const value = event.target.value as MarkType;
                            const name = markTypes.find((m) => m.value === value)?.name ?? value;
                            store.getState().dispatch(markTypeCommand(sheet.id, value, name));
                        }}
                    >
                        {markTypes.map((markType) => (
                            <option key={markType.value} value={markType.value}>
                                {markType.name}
                            </option>
                        ))}
                    </select>
                    <Icon name="chev" className="dm-select-chev" />
                </label>
                <div className="dm-encodings">
                    {encodings.map((encoding) => (
                        <EncodingTile key={encoding} encoding={encoding} />
                    ))}
                </div>
                <div className="dm-encoded" data-testid="marks-pills">
                    {encodedPills(sheet).map(({ encoding, pill }) => (
                        <div className="dm-encoded-row" key={pill.id}>
                            <span className="dm-encoded-lead" title={encodingLabels[encoding]}>
                                <Icon name={encoding} size={14} />
                            </span>
                            <ShelfPill
                                pill={pill}
                                sheetId={sheet.id}
                                dataSource={dataSource}
                                place={encodingLabels[encoding]}
                            />
                        </div>
                    ))}
                </div>
            </div>
        </section>
    );
}
