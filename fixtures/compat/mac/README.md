# Files saved by the Mac app

The Mac app writes a `.dmw` and a `.dmwx` here (#84 onwards). `tests/unit/golden/compat.test.ts` opens every
`.dmw` and `.dmwx` in this folder: each must open, validate with no errors, compile, and run against its data.
`.dmw` files read `fixtures/orders.csv` when their data source is `orders.csv`.

The web app's own files are in `../web`, written by `pnpm golden`.
