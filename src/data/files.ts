// Getting a data file from the user: the file picker and drag and drop. Plain DOM, so any
// part of the UI can use it.
import { formatOfFile } from './load.ts';

export const ACCEPTED_FILES = '.csv,.tsv,.txt,.parquet,.pq,.json,.jsonl,.ndjson';

function isDataFile(file: File): boolean {
    try {
        formatOfFile(file.name);
        return true;
    } catch {
        return false;
    }
}

// Opens the browser's file picker. Resolves with null when the user cancels.
export function pickDataFile(): Promise<File | null> {
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = ACCEPTED_FILES;
        input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
        input.addEventListener('cancel', () => resolve(null));
        input.click();
    });
}

// The data files in a drop, in the order they were dropped. Other files are skipped.
export function dataFilesFromDrop(event: DragEvent): File[] {
    const files = Array.from(event.dataTransfer?.files ?? []);
    return files.filter(isDataFile);
}

// True while something with files is dragged over, so a drop zone can light up
export function isFileDrag(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes('Files') ?? false;
}
