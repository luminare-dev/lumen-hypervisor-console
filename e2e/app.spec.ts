import { expect, test } from '@playwright/test';
import { BOB_TOTP, login, loginAlice, loginCarol, totp } from './fixtures.ts';

test('login page offers the password realms and rejects a wrong password', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    const realms = await page.getByLabel('Realm').locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
    expect(realms).toEqual(['pam', 'pve']);
    await login(page, 'alice', 'wrong-password');
    await expect(page.getByRole('alert')).toContainText('Sign-in failed');
});

test('a user sees only the guests in their pools', async ({ page }) => {
    await loginAlice(page);
    const list = page.getByTestId('guest-list');
    await expect(list.getByTestId('guest-100')).toContainText('web-a');
    await expect(list.getByTestId('guest-101')).toContainText('db-a');
    await expect(list.getByTestId('guest-102')).toContainText('cache-a');
    await expect(list.locator('a.guest-card')).toHaveCount(3);
    await page.getByLabel('Search by name').fill('cache');
    await expect(list.locator('a.guest-card')).toHaveCount(1);
});

test('the session cookie is HttpOnly and nothing sits in localStorage', async ({ page, context }) => {
    await loginAlice(page);
    const cookies = await context.cookies();
    const sid = cookies.find((c) => c.name === 'lumen_sid');
    expect(sid?.httpOnly).toBe(true);
    expect(sid?.sameSite).toBe('Strict');
    const stored = await page.evaluate(() => JSON.stringify(localStorage));
    expect(stored).not.toContain('PVE:');
    expect(await page.evaluate(() => document.cookie)).toBe('');
});

test('start a stopped VM after confirming', async ({ page }) => {
    await loginAlice(page);
    await page.getByTestId('guest-101').click();
    await expect(page.getByTestId('guest-name')).toHaveText('db-a');
    await page.getByTestId('power-start').click();
    await expect(page.getByRole('dialog')).toContainText('The guest boots.');
    await page.getByTestId('confirm').click();
    await expect(page.getByText('Start: db-a finished')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.guest-head .status')).toHaveText('Running', { timeout: 15_000 });
});

test('overview shows the resource graphs with a table view', async ({ page }) => {
    await loginAlice(page);
    await page.goto('/#/g/100/overview');
    const cpu = page.getByTestId('chart-cpu');
    await expect(cpu.locator('svg path')).toHaveCount(1);
    await cpu.locator('svg').hover();
    await expect(cpu.locator('.tooltip')).toBeVisible();
    await page.getByTestId('timeframe').selectOption('day');
    await expect(cpu.locator('summary')).toHaveText('Show as table');
});

test('snapshots: create, then rollback needs the typed name', async ({ page }) => {
    await loginAlice(page);
    await page.goto('/#/g/101/snapshots');
    await page.getByTestId('snap-name').fill('e2e-snap');
    await page.getByTestId('snap-create').click();
    await expect(page.getByTestId('snap-table')).toContainText('e2e-snap', { timeout: 15_000 });
    await page.getByTestId('rollback-e2e-snap').click();
    const confirm = page.getByTestId('confirm');
    await expect(confirm).toBeDisabled();
    await page.getByTestId('typed').fill('e2e');
    await expect(confirm).toBeDisabled();
    await page.getByTestId('typed').fill('e2e-snap');
    await confirm.click();
    await expect(page.getByText('Roll back: e2e-snap finished')).toBeVisible({ timeout: 15_000 });
});

test('VM console connects through the console server (noVNC)', async ({ page }) => {
    await loginAlice(page);
    await page.goto('/#/g/100/console');
    await expect(page.getByTestId('console-state')).toHaveText('Connected', { timeout: 15_000 });
    await expect(page.getByTestId('console-screen').locator('canvas')).toBeVisible();
});

test('container console runs a command (xterm.js over termproxy)', async ({ page }) => {
    await loginAlice(page);
    await page.goto('/#/g/102/console');
    await expect(page.getByTestId('console-state')).toHaveText('Connected', { timeout: 15_000 });
    const screen = page.getByTestId('console-screen');
    await expect(screen).toContainText('root@cache-a');
    await screen.click();
    await page.keyboard.type('hostname');
    await page.keyboard.press('Enter');
    await expect(screen.locator('.xterm-rows')).toContainText('cache-a', { timeout: 5000 });
});

test('insert and eject an ISO', async ({ page }) => {
    await loginAlice(page);
    await page.goto('/#/g/101/media');
    const drive = page.getByTestId('drive-ide2');
    await expect(drive.getByTestId('drive-current')).toHaveText('Empty');
    await drive.getByTestId('iso-select').selectOption('local:iso/debian-13.2.0-amd64-netinst.iso');
    await drive.getByTestId('iso-insert').click();
    await expect(drive.getByTestId('drive-current')).toHaveText('debian-13.2.0-amd64-netinst.iso');
    await drive.getByTestId('iso-eject').click();
    await expect(drive.getByTestId('drive-current')).toHaveText('Empty');
});

test('start a backup to the allowed storage', async ({ page }) => {
    await loginAlice(page);
    await page.goto('/#/g/102/backups');
    const rows = page.getByTestId('backup-table').locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await page.getByTestId('backup-start').click();
    await expect(page.getByText('Back up now: cache-a finished')).toBeVisible({ timeout: 15_000 });
    await expect(rows).toHaveCount(3);
});

test('hardware is read only, tasks list my guests', async ({ page }) => {
    await loginAlice(page);
    await page.goto('/#/g/100/hardware');
    await expect(page.getByTestId('hardware')).toContainText('scsi0');
    await expect(page.getByTestId('hardware').locator('input, select')).toHaveCount(0);
    await page.getByTestId('nav-tasks').click();
    await expect(page.getByTestId('task-table')).toBeVisible();
    await page.getByTestId('task-table').locator('tbody tr').first().click();
    await expect(page.getByRole('dialog')).toContainText('TASK OK');
});

test('a read-only user sees clear permission states', async ({ page }) => {
    await loginCarol(page);
    await page.getByTestId('guest-100').click();
    await expect(page.getByTestId('power-reboot')).toBeDisabled();
    await expect(page.getByTestId('power-denied')).toContainText('VM.PowerMgmt');
    await page.getByTestId('tab-snapshots').click();
    await expect(page.getByTestId('forbidden')).toContainText('VM.Snapshot');
    await page.getByTestId('tab-console').click();
    await expect(page.getByTestId('forbidden')).toContainText('VM.Console');
});

test('TOTP second factor', async ({ page }) => {
    await login(page, 'bob', 'bob-demo-pass', 'pam');
    await expect(page.getByRole('heading', { name: 'Second factor' })).toBeVisible();
    await page.getByLabel('Code').fill('000000');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByRole('alert')).toContainText('did not work');
    await page.getByLabel('Code').fill(totp(BOB_TOTP));
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByTestId('guest-list')).toContainText('web-b');
    await expect(page.getByTestId('guest-list').locator('a.guest-card')).toHaveCount(2);
});

test('German, theme switch and sign out', async ({ page }) => {
    await loginAlice(page);
    await page.getByTestId('user-menu').click();
    await page.getByTestId('lang-de').click();
    await expect(page.getByRole('heading', { name: 'Meine Gäste' })).toBeVisible();
    await page.getByTestId('mode-light').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByTestId('logout').click();
    await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
    await page.goto('/#/g/100');
    await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
});
