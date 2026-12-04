// Starts the API on a free port for a test, with a fresh token
import type { AddressInfo } from 'node:net';
import { createApp, type App } from '../src/app.ts';
import { hostsFor, loadConfig, newToken, type ServerConfig } from '../src/config.ts';

export const APP_ORIGIN = 'http://localhost:4173';

export interface TestServer {
    app: App;
    config: ServerConfig;
    url: string;
    token: string;
    close(): Promise<void>;
}

export async function startServer(overrides: Partial<ServerConfig> = {}): Promise<TestServer> {
    const config: ServerConfig = {
        ...loadConfig({}),
        port: 0,
        token: newToken(),
        allowedOrigins: [APP_ORIGIN],
        ...overrides,
    };
    const app = createApp(config);
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address() as AddressInfo;
    // Now that the port is known, answer to it (the config object is the app's own)
    config.allowedHosts = hostsFor('127.0.0.1', port);
    return {
        app,
        config,
        url: `http://127.0.0.1:${port}`,
        token: config.token,
        close: () => app.close(),
    };
}
