// Opening the filter dialog from anywhere in the editor: the Filters card's chips and the
// quick filter cards. FilterDialogProvider gives the function.
import { createContext, useContext } from 'react';
import type { Id } from '../../spec/index.ts';

export const FilterDialogContext = createContext<((filterId: Id) => void) | null>(null);

// Opens the filter dialog for a filter of the sheet on screen
export function useOpenFilterDialog(): (filterId: Id) => void {
    const open = useContext(FilterDialogContext);
    if (!open) throw new Error('useOpenFilterDialog needs a <FilterDialogProvider> above it');
    return open;
}
