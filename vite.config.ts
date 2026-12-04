import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
    plugins: [react()],
    // DuckDB-WASM ships its own workers and .wasm files, so don't pre-bundle it
    optimizeDeps: {
        exclude: ['@duckdb/duckdb-wasm'],
    },
});
