// dnd-kit's KeyboardSensor, without its scrolling. When the dragged item sits in a scroll
// container (a long field list), dnd-kit scrolls that container instead of moving the drag,
// so ArrowDown never reached the next shelf. Our keyboard drag jumps between drop targets
// (DragLayer's coordinateGetter), so it never wants that: the sensor sees no scroll
// containers. Everything else is the stock sensor.
import { KeyboardSensor, type KeyboardSensorProps } from '@dnd-kit/core';

export class JumpKeyboardSensor extends KeyboardSensor {
    constructor(props: KeyboardSensorProps) {
        const context = props.context;
        super({
            ...props,
            context: {
                get current() {
                    return { ...context.current, scrollableAncestors: [] };
                },
            },
        });
    }
}
