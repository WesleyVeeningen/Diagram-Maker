// Opening a data file from anywhere in the editor: the file buttons and a drop on the window.
import { useCallback, useEffect, useRef, useState } from 'react';
import { dataFilesFromDrop, isFileDrag } from '../../data/index.ts';
import { openDataSourceCommand } from '../commands.ts';
import { useEditorStore } from '../context.ts';
import { useDataSession } from './session.ts';

// Reads a file into DuckDB, then opens a workbook on it (one undo step)
export function useOpenFile(): (file: File) => Promise<void> {
    const session = useDataSession();
    const store = useEditorStore();
    return useCallback(
        async (file: File) => {
            // One file at a time: a second drop while DuckDB reads the first is ignored
            if (session.state.getState().status === 'loading') return;
            const dataSource = await session.open(file);
            if (dataSource) store.getState().dispatch(openDataSourceCommand(dataSource, file.name));
        },
        [session, store],
    );
}

// True while files are dragged over the window. A drop opens the first data file in it.
export function useWindowFileDrop(onFile: (file: File) => void): boolean {
    const [over, setOver] = useState(false);
    // dragenter and dragleave fire for every element crossed, so count them
    const depth = useRef(0);
    const onFileRef = useRef(onFile);
    useEffect(() => {
        onFileRef.current = onFile;
    });

    useEffect(() => {
        function onEnter(event: DragEvent) {
            if (!isFileDrag(event)) return;
            depth.current++;
            setOver(true);
        }
        function onLeave(event: DragEvent) {
            if (!isFileDrag(event)) return;
            depth.current = Math.max(0, depth.current - 1);
            if (depth.current === 0) setOver(false);
        }
        function onOver(event: DragEvent) {
            if (!isFileDrag(event)) return;
            // Without this the browser opens the file itself
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        }
        function onDrop(event: DragEvent) {
            if (!isFileDrag(event)) return;
            event.preventDefault();
            depth.current = 0;
            setOver(false);
            // Another kind of file still goes through, so opening it can say why it failed
            const file = dataFilesFromDrop(event)[0] ?? event.dataTransfer?.files[0];
            if (file) onFileRef.current(file);
        }
        window.addEventListener('dragenter', onEnter);
        window.addEventListener('dragleave', onLeave);
        window.addEventListener('dragover', onOver);
        window.addEventListener('drop', onDrop);
        return () => {
            window.removeEventListener('dragenter', onEnter);
            window.removeEventListener('dragleave', onLeave);
            window.removeEventListener('dragover', onOver);
            window.removeEventListener('drop', onDrop);
        };
    }, []);

    return over;
}
