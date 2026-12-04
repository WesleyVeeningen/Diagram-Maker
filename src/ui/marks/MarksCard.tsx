// The Marks card: a tab per measure once there are several, the mark type (Automatic shows
// what it picked), the encoding drop targets and the pills on them.
import { useRef, type KeyboardEvent } from 'react';
import type { DataSource, EncodingName, MarksLayer, MarkType, Sheet } from '../../spec/index.ts';
import { useEditorStore } from '../context.ts';
import { useDropTarget } from '../dnd/hooks.ts';
import { encodingLabels } from '../labels.ts';
import { Icon } from '../shell/Icon.tsx';
import { ShelfPill } from '../shell/ShelfPill.tsx';
import { cardStore, useCardTab } from './cardState.ts';
import {
    cardTabs,
    currentCard,
    encodedPills,
    markTypeNames,
    markTypes,
    resolvedMarkType,
    visibleEncodings,
    type CardInfo,
} from './cards.ts';
import { separateCardCommand, setMarkTypeCommand, shareCardCommand } from './commands.ts';
import { Glyph } from './Glyph.tsx';
import { markGlyphs } from './glyphs.tsx';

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

function EncodingTile({ encoding, markType }: { encoding: EncodingName; markType: string }) {
    const { setNode, attributes } = useDropTarget(
        { kind: 'encoding', encoding },
        encodingOrder[encoding],
        'single',
    );
    // Label is the mark itself on a text mark, so it reads Text there
    const name = encoding === 'label' && markType === 'text' ? 'Text' : encodingLabels[encoding];
    return (
        <div
            ref={setNode}
            {...attributes}
            className="dm-encoding"
            data-testid={`encoding-${encoding}`}
        >
            <Icon name={encoding} />
            {name}
        </div>
    );
}

function MarkTypePicker({
    sheet,
    dataSource,
    layer,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    layer: MarksLayer;
}) {
    const store = useEditorStore();
    const resolved = resolvedMarkType(sheet, dataSource, layer);
    const automatic = layer.markType === 'auto';
    return (
        <label className="dm-select dm-marks-picker" data-resolved={resolved}>
            <span className="dm-visually-hidden">Mark type</span>
            <Glyph>{markGlyphs[resolved]}</Glyph>
            <select
                value={layer.markType}
                data-testid="mark-type"
                aria-description={automatic ? `Draws ${markTypeNames[resolved]}` : undefined}
                onChange={(event) => {
                    const markType = event.target.value as MarkType;
                    store.getState().dispatch(setMarkTypeCommand(sheet.id, layer.id, markType));
                }}
            >
                {markTypes.map((markType) => (
                    <option key={markType} value={markType}>
                        {markTypeNames[markType]}
                    </option>
                ))}
            </select>
            {/* The closed picker says Automatic, with what it picked beside it */}
            {automatic ? (
                <span className="dm-marks-resolved" data-testid="mark-resolved" aria-hidden="true">
                    {markTypeNames[resolved]}
                </span>
            ) : null}
            <Icon name="chev" className="dm-select-chev" />
        </label>
    );
}

function CardTabs({
    sheetId,
    cards,
    current,
}: {
    sheetId: string;
    cards: CardInfo[];
    current: CardInfo;
}) {
    const listRef = useRef<HTMLDivElement>(null);

    // Arrow keys move along the tabs and open the one they reach
    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const index = cards.indexOf(current);
        const next = cards[(index + step + cards.length) % cards.length];
        cardStore.getState().setTab(sheetId, next.tab);
        listRef.current?.querySelector<HTMLElement>(`[data-tab="${next.tab}"]`)?.focus();
    }

    return (
        <div
            ref={listRef}
            className="dm-marks-tabs"
            role="tablist"
            aria-label="Marks cards"
            onKeyDown={onKeyDown}
        >
            {cards.map((card) => {
                const selected = card === current;
                return (
                    <button
                        key={card.tab}
                        type="button"
                        role="tab"
                        id={`marks-tab-${card.tab}`}
                        aria-selected={selected}
                        aria-controls="marks-panel"
                        tabIndex={selected ? 0 : -1}
                        data-tab={card.tab}
                        data-own={card.tab !== 'all' && card.layer ? '' : undefined}
                        title={card.title}
                        onClick={() => cardStore.getState().setTab(sheetId, card.tab)}
                    >
                        {card.title}
                    </button>
                );
            })}
        </div>
    );
}

// A measure tab that still draws with All: offer it a card of its own
function SharedCard({ sheet, card }: { sheet: Sheet; card: CardInfo }) {
    const store = useEditorStore();
    return (
        <div className="dm-marks-shared">
            <p>
                <span className="dm-marks-measure">{card.title}</span> uses the All marks.
            </p>
            <button
                type="button"
                className="dm-btn"
                onClick={() =>
                    store.getState().dispatch(separateCardCommand(sheet.id, card.tab, card.title))
                }
            >
                Give it its own marks
            </button>
        </div>
    );
}

function CardEditor({
    sheet,
    dataSource,
    card,
    layer,
}: {
    sheet: Sheet;
    dataSource: DataSource;
    card: CardInfo;
    layer: MarksLayer;
}) {
    const store = useEditorStore();
    const markType = resolvedMarkType(sheet, dataSource, layer);
    const pills = encodedPills(layer);
    return (
        <>
            <MarkTypePicker sheet={sheet} dataSource={dataSource} layer={layer} />
            <div className="dm-encodings">
                {visibleEncodings(sheet, dataSource, layer).map((encoding) => (
                    <EncodingTile key={encoding} encoding={encoding} markType={markType} />
                ))}
            </div>
            <div className="dm-encoded" data-testid="marks-pills">
                {pills.map(({ encoding, pill }) => (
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
            {card.tab !== 'all' ? (
                <div className="dm-marks-own">
                    <p>The chart draws one set of marks for now. These are kept with the sheet.</p>
                    <button
                        type="button"
                        className="dm-marks-link"
                        onClick={() =>
                            store
                                .getState()
                                .dispatch(shareCardCommand(sheet.id, layer.id, card.title))
                        }
                    >
                        Use the All marks
                    </button>
                </div>
            ) : null}
        </>
    );
}

export function MarksCard({ sheet, dataSource }: { sheet: Sheet; dataSource: DataSource }) {
    const tab = useCardTab(sheet.id);
    const cards = cardTabs(sheet, dataSource);
    const card = currentCard(cards, tab);

    return (
        <section className="dm-card dm-marks" aria-labelledby="card-marks" data-testid="marks-card">
            <h2 id="card-marks" className="dm-caps">
                Marks
            </h2>
            {cards.length > 1 ? <CardTabs sheetId={sheet.id} cards={cards} current={card} /> : null}
            <div
                className="dm-card-body"
                id="marks-panel"
                role={cards.length > 1 ? 'tabpanel' : undefined}
                aria-labelledby={cards.length > 1 ? `marks-tab-${card.tab}` : undefined}
            >
                {card.layer ? (
                    <CardEditor
                        sheet={sheet}
                        dataSource={dataSource}
                        card={card}
                        layer={card.layer}
                    />
                ) : (
                    <SharedCard sheet={sheet} card={card} />
                )}
            </div>
        </section>
    );
}
