// Screenshots for the visual review (only with SCREENSHOTS=1): every main view in dark and light.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { loginAlice, loginCarol } from './fixtures.ts';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to take them');

const shot = (page: Page, name: string) => page.screenshot({ path: `screenshots/${name}.png`, fullPage: false });

for (const scheme of ['dark', 'light'] as const) {
    test.describe(scheme, () => {
        test.use({ colorScheme: scheme });

        test(`views ${scheme}`, async ({ page }) => {
            await page.goto('/');
            await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
            await page.waitForTimeout(300);
            await shot(page, `login-${scheme}`);

            await loginAlice(page);
            await page.waitForTimeout(300);
            await shot(page, `guests-${scheme}`);

            await page.goto('/#/g/100/overview');
            await expect(page.getByTestId('chart-cpu').locator('svg path')).toHaveCount(1);
            await page.getByTestId('chart-cpu').locator('svg').hover({ position: { x: 380, y: 80 } });
            await shot(page, `overview-${scheme}`);

            await page.goto('/#/g/100/console');
            await expect(page.getByTestId('console-state')).toHaveText('Connected', { timeout: 15_000 });
            await page.waitForTimeout(500);
            await shot(page, `console-vnc-${scheme}`);

            await page.goto('/#/g/102/console');
            await expect(page.getByTestId('console-state')).toHaveText('Connected', { timeout: 15_000 });
            await page.getByTestId('console-screen').click();
            await page.keyboard.type('uptime');
            await page.keyboard.press('Enter');
            await page.waitForTimeout(400);
            await shot(page, `console-term-${scheme}`);

            await page.goto('/#/g/100/snapshots');
            await expect(page.getByTestId('snap-table')).toBeVisible();
            await shot(page, `snapshots-${scheme}`);

            await page.getByTestId('rollback-nightly').click();
            await page.getByTestId('typed').fill('night');
            await shot(page, `confirm-${scheme}`);
            await page.keyboard.press('Escape');

            await page.goto('/#/g/100/backups');
            await expect(page.getByTestId('backup-table')).toBeVisible();
            await shot(page, `backups-${scheme}`);

            await page.goto('/#/g/100/media');
            await expect(page.getByTestId('drive-ide2')).toBeVisible();
            await shot(page, `media-${scheme}`);

            await page.goto('/#/g/100/hardware');
            await expect(page.getByTestId('hardware')).toBeVisible();
            await shot(page, `hardware-${scheme}`);

            await page.goto('/#/tasks');
            await expect(page.getByTestId('task-table')).toBeVisible();
            await shot(page, `tasks-${scheme}`);
        });

        test(`read-only and phone ${scheme}`, async ({ page }) => {
            await loginCarol(page);
            await page.goto('/#/g/100/snapshots');
            await expect(page.getByTestId('forbidden')).toBeVisible();
            await shot(page, `forbidden-${scheme}`);

            await page.setViewportSize({ width: 390, height: 844 });
            await page.goto('/#/');
            await expect(page.getByTestId('guest-list')).toBeVisible();
            await shot(page, `phone-guests-${scheme}`);
            await page.goto('/#/g/100/overview');
            await expect(page.getByTestId('chart-cpu')).toBeVisible();
            await shot(page, `phone-overview-${scheme}`);
        });
    });
}
