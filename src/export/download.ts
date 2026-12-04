// Saves a file the browser's way: a temporary link to an object URL, clicked.

/** Characters no file system takes, swapped for a dash. */
export function safeFileName(name: string): string {
    const cleaned = Array.from(name, (char) => (char.charCodeAt(0) < 32 ? '-' : char))
        .join('')
        .replace(/[\\/:*?"<>|]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+/, '');
    return cleaned || 'export';
}

export function download(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeFileName(name);
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
    // Some browsers read the URL after click() returns, so let it go a moment later
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
