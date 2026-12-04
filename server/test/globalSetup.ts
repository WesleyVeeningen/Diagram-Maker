// Loads the test database once, before any test file runs, and hands the reader role's
// password to the test workers through the environment.
import { hasPostgres, setUpDatabase } from './pg.ts';

export default async function setup() {
    if (!hasPostgres) {
        console.warn('DM_TEST_PG_HOST is not set: skipping the Postgres server tests');
        return;
    }
    const database = await setUpDatabase();
    process.env.DM_TEST_PG_READER_PASSWORD = database.reader.password;
}
