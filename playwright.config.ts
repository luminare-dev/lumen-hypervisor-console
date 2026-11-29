import { defineConfig, devices } from '@playwright/test';

// End-to-end tests of the built web app (web/dist) served by the console server, which talks to
// the mock PVE API. One worker: the mock keeps state across tests.
const CONSOLE = 'http://127.0.0.1:18080';

export default defineConfig({
    testDir: 'e2e',
    fullyParallel: false,
    workers: 1,
    retries: process.env.CI ? 1 : 0,
    timeout: 45_000,
    reporter: process.env.CI ? [['list'], ['github']] : 'list',
    use: {
        baseURL: CONSOLE,
        locale: 'en-GB',
        timezoneId: 'Europe/Vienna',
        trace: 'retain-on-failure',
        ...devices['Desktop Chrome'],
        viewport: { width: 1360, height: 860 },
    },
    webServer: [
        {
            command: 'node mock/pve-mock.ts --port 18006',
            port: 18006,
            reuseExistingServer: false,
        },
        {
            command: 'node src/server/main.ts',
            url: `${CONSOLE}/api/health`,
            reuseExistingServer: false,
            env: {
                LUMEN_LISTEN: '127.0.0.1:18080',
                LUMEN_PUBLIC_URL: CONSOLE,
                LUMEN_DEV_ALLOW_HTTP: 'true',
                PVE_URL: 'http://127.0.0.1:18006',
                LUMEN_WEB_DIR: 'web/dist',
                LUMEN_AUDIT_LOG: 'off',
                LUMEN_LOGIN_ATTEMPTS_PER_IP: '1000',
            },
        },
    ],
});
