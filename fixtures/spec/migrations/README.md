# Migrations

Empty while version 1 is the only workbook version: there is no older file to migrate.

When `src/spec/migrate.ts` gets its first migration, `pnpm golden` writes here, per shipped
version, `<name>.v<from>.dmw` (the old file) and `<name>.dmw` (what it migrates to).
Both apps open the old file, and must save exactly the second one.
