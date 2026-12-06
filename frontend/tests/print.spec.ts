import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const agent = 'a'.repeat(32);
const agentHeaders = { Authorization: 'Bearer test-agent' };

async function enterToken(page: Page) {
  await page.goto('/app/');
  await page.getByRole('button', { name: 'Connect printer' }).click();
  await page.getByLabel('Submission token').fill('test-submit');
  await page.getByRole('button', { name: 'Save token' }).click();
  await expect(page.getByText('Submission token saved.', { exact: true })).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: 'Print', exact: true }).click();
}

async function claim(request: APIRequestContext) {
  const response = await request.post('/v1/agent/claim', { headers: agentHeaders, data: { agent } });
  expect(response.status()).toBe(200);
  return response.json();
}

test('opens in the form, is installable, and resets only after confirmed output', async ({ page, request }) => {
  const violations: string[] = [];
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (event) => {
    console.error('CSP violation:', event.violatedDirective, event.blockedURI);
  }));
  page.on('console', (message) => {
    if (message.text().startsWith('CSP violation:')) violations.push(message.text());
  });
  await page.route('**/app/', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), 'Content-Security-Policy': "script-src 'self'" },
    });
  });
  await enterToken(page);
  const manifestLink = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(manifestLink).toBeTruthy();
  const manifest = await (await request.get(manifestLink!)).json();
  expect(manifest).toMatchObject({ start_url: '/app/', scope: '/app/', display: 'standalone' });
  expect((await request.get('/app/icons/apple-touch-icon.png')).headers()['content-type']).toContain('image/png');
  expect((await request.get('/app/sw.js')).ok()).toBe(true);

  const localDate = await page.evaluate(() => {
    const now = new Date();
    return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  });
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue(localDate);
  await page.getByLabel('Label text').fill('Chicken soup');
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await page.getByRole('button', { name: 'Decrease quantity' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Quantity' })).toHaveValue('2');
  await page.getByLabel('Date prefix').fill('frozen:');
  await page.getByLabel('Date', { exact: true }).fill('2024-02-29');

  const submitted = page.waitForResponse('**/api/v1/print-leftover-label');
  await page.getByRole('button', { name: 'Print 2 labels' }).click();
  const { id } = await (await submitted).json();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Waiting for the printer to pick up your label…')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Print more labels' })).toHaveCount(0);
  const claimed = await claim(request);
  expect(claimed).toMatchObject({ id, copies: 2 });
  expect(Buffer.from(claimed.pdf, 'base64').toString()).toContain(Buffer.from('frozen: 2024-02-29').toString('hex'));
  await expect(dialog.getByText('Waiting for the printer to confirm output…')).toBeVisible();

  const reported = await request.post('/v1/agent/jobs/' + id + '/outcome', {
    headers: agentHeaders, data: { agent, state: 'printed', detail: 'CUPS confirmed both copies',
      cups_id: 'dymo-2', completed_copies: 2, cups_ids: ['dymo-1', 'dymo-2'] },
  });
  expect(reported.ok()).toBe(true);
  await expect(dialog.getByRole('heading', { name: 'Labels printed' })).toBeVisible();
  await expect(dialog.getByText('The printer confirmed all 2 labels.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Print more labels' }).click();
  await expect(page.getByLabel('Label text')).toHaveValue('');
  await expect(page.getByRole('spinbutton', { name: 'Quantity' })).toHaveValue('1');
  await expect(page.getByLabel('Date prefix')).toHaveValue('made:');
  await expect(page.getByLabel('Date', { exact: true })).toHaveValue(localDate);
  expect(violations).toEqual([]);
});

test('recovers a lost submission response with the same key and displays a printer failure', async ({ page, request }) => {
  await enterToken(page);
  await page.getByLabel('Label text').fill('Casserole');
  let originalId: string | undefined;
  let originalKey: string | undefined;
  await page.route('**/api/v1/print-leftover-label', async (route) => {
    const key = route.request().headers()['idempotency-key'];
    if (originalId) {
      expect(key).toBe(originalKey);
      return route.continue();
    }
    const response = await route.fetch();
    originalKey = key;
    originalId = (await response.json()).id;
    await route.abort();
  });
  await page.getByRole('button', { name: 'Print label', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Check again' })).toBeVisible();
  expect(originalId).toBeTruthy();
  await page.reload();
  await expect(page.getByLabel('Label text')).toHaveValue('Casserole');

  let blockedPoll = false;
  await page.route('**/v1/jobs/*', async (route) => {
    if (blockedPoll) return route.continue();
    blockedPoll = true;
    await route.fulfill({ status: 503 });
  });
  await page.getByRole('button', { name: 'Check print status' }).click();
  await expect(page.getByRole('dialog').getByText('Reconnecting to check the printer…')).toBeVisible();

  const claimed = await claim(request);
  expect(claimed.id).toBe(originalId);
  const reported = await request.post('/v1/agent/jobs/' + claimed.id + '/outcome', {
    headers: agentHeaders, data: { agent, state: 'failed', detail: 'CUPS reported aborted',
      cups_id: 'dymo-3', completed_copies: 0, cups_ids: ['dymo-3'] },
  });
  expect(reported.ok()).toBe(true);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Print failed' })).toBeVisible();
  await expect(dialog.getByText('CUPS reported aborted')).toBeVisible();
  await dialog.getByRole('button', { name: 'Back to form' }).click();
  await expect(page.getByLabel('Label text')).toHaveValue('Casserole');
  expect((await request.post('/v1/agent/claim', { headers: agentHeaders, data: { agent } })).status()).toBe(204);
});

test('the floating tabs preserve each screen and adapt the icon layout', async ({ page }) => {
  await page.goto('/app/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const print = nav.getByRole('link', { name: 'Print', exact: true });
  const settings = nav.getByRole('link', { name: 'Settings', exact: true });
  await expect(print).toHaveAttribute('aria-current', 'page');
  await expect(print).toHaveCSS('flex-direction', 'column');
  const calendarClickTarget = await page.locator('.calendar-indicator').evaluate((indicator) => {
    const bounds = indicator.getBoundingClientRect();
    return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.id;
  });
  expect(calendarClickTarget).toBe('date');

  await page.getByLabel('Label text').fill('Lentil soup');
  await settings.click();
  await expect(settings).toHaveAttribute('aria-current', 'page');
  await page.getByLabel('Submission token').fill('unsaved-token');
  await print.click();
  await expect(print).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('Label text')).toHaveValue('Lentil soup');
  await settings.click();
  await expect(page.getByLabel('Submission token')).toHaveValue('unsaved-token');

  await page.setViewportSize({ width: 800, height: 800 });
  await expect(settings).toHaveCSS('flex-direction', 'row');
});
