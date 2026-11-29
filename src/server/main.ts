// Entry point: node src/server/main.ts (Node 22.18+ runs the TypeScript directly).

import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { App } from './app.ts';
import { Audit, fileSink } from './audit.ts';
import { ConfigError, loadConfig } from './config.ts';
import type { Config } from './config.ts';
import { PveClient } from './pve.ts';

export const VERSION = '0.0.0'; // x-release-please-version

export function createConsoleServer(config: Config, audit = new Audit(fileSink(config.auditLog))): { server: Server; app: App } {
    const pve = new PveClient(config.pveUrl, { ca: config.pveCa, fingerprints: config.pveFingerprints }, config.pveTimeoutMs);
    const app = new App({ config, pve, audit });
    const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, (req, res) => {
        void app.handle(req, res);
    });
    server.on('upgrade', (req, socket, head) => app.handleUpgrade(req, socket, head));
    server.on('close', () => {
        app.close();
        pve.close();
    });
    return { server, app };
}

function main(): void {
    if (process.argv.includes('--version')) {
        process.stdout.write(`${VERSION}\n`);
        return;
    }
    let config: Config;
    try {
        config = loadConfig();
    } catch (err) {
        process.stderr.write(`${err instanceof ConfigError ? err.message : String(err)}\n`);
        process.exit(2);
    }
    const { server } = createConsoleServer(config);
    server.listen(config.listenPort, config.listenHost, () => {
        process.stderr.write(`lumen-hypervisor-console ${VERSION} on http://${config.listenHost}:${config.listenPort} -> ${config.pveUrl.origin}\n`);
    });
    const stop = () => {
        server.close();
        server.closeAllConnections();
        setTimeout(() => process.exit(0), 2000).unref();
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
