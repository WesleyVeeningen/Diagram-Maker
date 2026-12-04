// Starts the server: `pnpm server` (node server/src/main.ts, Node 24+ type stripping).
// Prints the address and the token the app's "Connect to Postgres" dialog asks for, the way
// a local notebook server prints its link. See server/README.md.
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';

const config = loadConfig();
const app = createApp(config);

app.server.listen(config.port, config.host, () => {
    const address = app.server.address();
    const port = typeof address === 'object' && address ? address.port : config.port;
    const host = config.host.includes(':') ? `[${config.host}]` : config.host;
    console.log(`Diagram Maker server on http://${host}:${port}`);
    console.log(`Allowed origins: ${config.allowedOrigins.join(', ')}`);
    if (process.env.DM_SERVER_TOKEN) {
        console.log('Token: the one in DM_SERVER_TOKEN');
    } else {
        // Shown once, on this terminal only. A new one is made on every start.
        console.log(`Token for the Connect to Postgres dialog: ${config.token}`);
    }
});

function shutdown() {
    // A query stuck in Postgres must not keep the server running: give up after 5 s
    setTimeout(() => process.exit(1), 5_000).unref();
    app.server.closeAllConnections();
    app.close().finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
