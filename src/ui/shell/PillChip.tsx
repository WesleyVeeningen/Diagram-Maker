// A field pill as drawn: outlined when discrete, filled when continuous, "SUM(Sales)" in mono.
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react';
import { fieldIcon, type PillText } from '../labels.ts';
import { Icon } from './Icon.tsx';

interface PillChipProps extends HTMLAttributes<HTMLDivElement> {
    text: PillText;
    // The copy that follows the pointer while dragging
    ghost?: boolean;
    keyboard?: boolean;
    style?: CSSProperties;
    ref?: Ref<HTMLDivElement>;
    // Drawn before the type icon: the drill + / − (src/ui/data-pane)
    lead?: ReactNode;
}

export function PillChip({ text, ghost, keyboard, className, ref, lead, ...rest }: PillChipProps) {
    const icon = text.prefix && text.kind === 'continuous' ? 'number' : fieldIcon(text.field);
    const classes = ['dm-pill', text.kind === 'continuous' ? 'is-continuous' : 'is-discrete'];
    if (ghost) classes.push('dm-ghost');
    if (keyboard) classes.push('is-keyboard');
    if (className) classes.push(className);

    return (
        <div ref={ref} className={classes.join(' ')} data-ghost={ghost ? '' : undefined} {...rest}>
            {lead}
            <Icon name={icon} size={12} />
            <span className="dm-pill-label">
                {text.prefix ? (
                    <>
                        <span className="dm-pill-agg">{text.prefix}</span>({text.name})
                    </>
                ) : (
                    text.name
                )}
            </span>
            {text.tableCalc ? (
                <span className="dm-pill-tc" title="Table calculation">
                    Δ
                </span>
            ) : null}
        </div>
    );
}
