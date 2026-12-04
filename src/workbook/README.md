# src/workbook: save and open

Turns a `Workbook` (the spec from `src/spec`) into files and back ([#18](https://github.com/WesleyVeeningen/Diagram-Maker/issues/18)). Two formats, like a workbook and a packaged workbook:

| Format  | What it is                                                                         | Functions                        |
| ------- | ---------------------------------------------------------------------------------- | -------------------------------- |
| `.dmw`  | The spec as JSON. No data: opening it needs the original files.                    | `saveWorkbook`, `openWorkbook`   |
| `.dmwx` | A zip with the spec plus a Parquet copy of each embedded data source. Opens alone. | `packWorkbook`, `unpackWorkbook` |

```ts
const text = saveWorkbook(wb); // string, keys sorted, two-space JSON
const opened = openWorkbook(text); // parse -> migrate -> validate
if (opened.ok) use(opened.value, opened.diagnostics);
else showErrors(opened.diagnostics);

const bytes = await packWorkbook(wb, (id) => exportParquet(engine, id)); // Uint8Array
const unpacked = unpackWorkbook(bytes); // Result<{ workbook, data: Record<Id, Uint8Array> }>
```

## Opening

- `openWorkbook` parses the JSON, runs `migrate` from `src/spec` (old versions are lifted one step at a time, then checked against the strict schema) and then `validate`.
- **Fails** (`ok: false`) when the file can't be read: not JSON, not a workbook, from a newer version, no migration for its version, or not matching the schema. Never throws.
- **Opens with diagnostics** (`ok: true`) when only `validate` finds problems, such as a pill pointing at a removed field. The UI shows them on the broken sheet instead of refusing the whole workbook.

## `.dmwx` layout

```
manifest.json        { format, packageVersion, specVersion, data: [{ dataSourceId, path, byteLength }] }
workbook.json        exactly what saveWorkbook writes
data/<id>.parquet    one per data source with connection { kind: 'file', embedded: true }
```

- File names use `encodeURIComponent(id)`. The manifest maps ids to paths, so read it rather than guessing.
- Parquet is stored without compression (it's compressed already), the JSON is deflated, and every entry has a fixed timestamp, so the same workbook always packs to the same bytes.
- `packageVersion` is the zip layout. The spec inside has its own version and goes through the same migrations as a `.dmw`.
- Unpacking only inflates the entries it knows about. Missing or wrongly sized data comes back as a warning: the workbook still opens and that source needs reloading.
- `packWorkbook` takes the export function as a parameter, so this module doesn't depend on `src/data` or DuckDB. Bind it to `exportParquet` from `src/data`.

Undo isn't here: it lives in `src/ui/store`.
