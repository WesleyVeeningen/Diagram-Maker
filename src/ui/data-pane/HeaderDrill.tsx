// The drill + / − on the chart's headers: hovering a header of a level that can drill shows
// the control at the header's edge. A header level is the n-th discrete pill on its shelf.
import { useEffect, useState, type RefObject } from 'react';
import type { Scene } from '../../render/index.ts';
import type { DataSource, Sheet } from '../../spec/index.ts';
import { useEditor, useEditorStore } from '../context.ts';
import { pillText, pillTitle } from '../labels.ts';
import { Icon } from '../shell/Icon.tsx';
import { drillCommand } from './commands.ts';
import { headerPills } from './tree.ts';

interface Hovered {
    pillId: string;
    title: string;
    control: 'down' | 'up';
    // Where the control goes, relative to the host's offset parent
    left: number;
    top: number;
}

interface HeaderDrillProps {
    sheet: Sheet;
    dataSource: DataSource;
    host: RefObject<HTMLElement | null>;
    scene(): Scene | null;
}

const SIZE = 16;

export function HeaderDrill({ sheet, dataSource, host, scene }: HeaderDrillProps) {
    const store = useEditorStore();
    const workbook = useEditor((s) => s.workbook);
    const [hovered, setHovered] = useState<Hovered>();

    useEffect(() => {
        const element = host.current;
        if (!element) return;
        function onMove(event: PointerEvent) {
            const current = scene();
            const box = element!.getBoundingClientRect();
            const x = event.clientX - box.left;
            const y = event.clientY - box.top;
            const header = current?.headers.find(
                (h) =>
                    x >= h.rect.x &&
                    x <= h.rect.x + h.rect.width &&
                    y >= h.rect.y &&
                    y <= h.rect.y + h.rect.height,
            );
            if (!header) {
                setHovered(undefined);
                return;
            }
            const pill = headerPills(sheet, dataSource, header.key.axis)[
                header.key.path.length - 1
            ];
            const title = pill ? pillTitle(pillText(pill, dataSource)) : '';
            const drill = pill && drillCommand(workbook, sheet.id, pill.id, title);
            if (!pill || !drill) {
                setHovered(undefined);
                return;
            }
            const { rect } = header;
            setHovered({
                pillId: pill.id,
                title,
                control: drill.control,
                left: element!.offsetLeft + rect.x + 2,
                top: element!.offsetTop + rect.y + Math.min(rect.height, 28) / 2 - SIZE / 2,
            });
        }
        function onLeave(event: PointerEvent) {
            const to = event.relatedTarget;
            if (to instanceof Element && to.closest('.dm-header-drill')) return;
            setHovered(undefined);
        }
        element.addEventListener('pointermove', onMove);
        element.addEventListener('pointerleave', onLeave);
        return () => {
            element.removeEventListener('pointermove', onMove);
            element.removeEventListener('pointerleave', onLeave);
        };
    }, [host, scene, sheet, dataSource, workbook]);

    if (!hovered) return null;
    const down = hovered.control === 'down';
    return (
        <button
            type="button"
            className="dm-drill dm-header-drill"
            style={{ left: hovered.left, top: hovered.top }}
            aria-label={`${down ? 'Drill down' : 'Drill up'} on ${hovered.title}`}
            data-testid="header-drill"
            data-drill={hovered.control}
            onPointerLeave={() => setHovered(undefined)}
            onClick={() => {
                const drill = drillCommand(workbook, sheet.id, hovered.pillId, hovered.title);
                if (drill) store.getState().dispatch(drill.command);
                setHovered(undefined);
            }}
        >
            <Icon name={down ? 'plus' : 'minus'} size={10} />
        </button>
    );
}
