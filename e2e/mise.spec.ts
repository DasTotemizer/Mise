import { test, expect, type Page, type BrowserContext, request as pwRequest } from '@playwright/test';
import path from 'node:path';
import os from 'node:os';

/**
 * End-to-end tests on an emulated Android phone (Pixel 7, Chrome).
 * They run in order against one fresh household.
 */
test.describe.configure({ mode: 'serial' });

const STATE = path.join(os.tmpdir(), `mise-e2e-${process.pid}.json`);
const LEE = { email: 'lee@example.com', password: 'correct horse battery' };

async function signedIn(browser: import('@playwright/test').Browser, base?: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: STATE, ...(base ? { baseURL: base } : {}) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message));
  return { ctx, page };
}

async function ready(page: Page, path = '/') {
  await page.goto(path);
  await expect(page.locator('.nav')).toBeVisible();
}

test('first run: set up the household in the app', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Set up Mise' })).toBeVisible();
  await page.getByLabel('Household name').fill('Home');
  await page.getByLabel('Your name').fill('Lee');
  await page.getByLabel('Email').fill(LEE.email);
  await page.getByLabel('Password').fill(LEE.password);
  await page.getByRole('button', { name: 'Create household' }).click();
  await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening), Lee/ })).toBeVisible();
  await expect(page.getByText('Kitchen fridge')).toBeVisible();
  await expect(page.getByText('Garage freezer')).toBeVisible();
  await context.storageState({ path: STATE });
});

test('sign out and back in', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/settings');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Password').fill('wrong password here');
  await page.getByLabel('Email').fill(LEE.email);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('do not match');
  await page.getByLabel('Password').fill(LEE.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Your kitchen')).toBeVisible();
  await ctx.storageState({ path: STATE });
  await ctx.close();
});

test('add stock by name, use one, then undo', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/stock/add');
  await page.getByLabel('Item name').fill('Semi-skimmed milk');
  await page.getByRole('button', { name: /New item: “Semi-skimmed milk”/ }).click();
  await page.getByLabel('Counted in').selectOption('bottle');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Add Semi-skimmed milk' })).toBeVisible();
  await page.getByRole('group', { name: 'Quantity' }).getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Kitchen fridge' }).click();
  await page.getByLabel('Date on the pack (optional)').fill('2030-01-10');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('2 bottles in stock')).toBeVisible();
  await expect(page.getByText(/Use by/).first()).toBeVisible();

  await page.getByRole('button', { name: 'Use 1' }).click();
  await expect(page.getByText('1 bottle in stock')).toBeVisible();

  await page.goto('/stock');
  await expect(page.getByRole('link', { name: /Semi-skimmed milk/ })).toContainText('1 bottle');
  const recent = page.locator('.item', { hasText: 'Used 1 Semi-skimmed milk' });
  await expect(recent).toBeVisible();
  await recent.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('link', { name: /Semi-skimmed milk/ })).toContainText('2 bottles');
  await ctx.close();
});

test('moving defrosted food back to the freezer needs confirmation', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/stock/add');
  await page.getByLabel('Item name').fill('Beef mince');
  await page.getByRole('button', { name: /New item/ }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByRole('button', { name: 'Kitchen freezer' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('1 item in stock')).toBeVisible();
  await expect(page.getByText('Frozen', { exact: true })).toBeVisible();

  // Defrost: freezer to fridge.
  await page.getByRole('button', { name: 'Move', exact: true }).click();
  await page.getByRole('dialog').getByRole('radio', { name: 'Kitchen fridge' }).check();
  await expect(page.getByRole('dialog')).toContainText('Defrost');
  await page.getByRole('dialog').getByRole('button', { name: /Move 1 to Kitchen fridge/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.card', { hasText: 'Kitchen fridge' }).getByText('Defrosted', { exact: true })).toBeVisible();

  // Refreeze: blocked until acknowledged.
  await page.getByRole('button', { name: 'Move', exact: true }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('radio', { name: 'Kitchen freezer' }).check();
  const go = dlg.getByRole('button', { name: /Move 1 to Kitchen freezer/ });
  await expect(go).toBeDisabled();
  await expect(dlg.getByRole('link', { name: 'FSA guidance' }).first()).toBeVisible();
  await dlg.getByLabel("I've read this and want to move it anyway").check();
  await go.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.card', { hasText: 'Kitchen freezer' }).getByText('Frozen', { exact: true })).toBeVisible();
  await ctx.close();
});

test('staples: open a pack and update what is left', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/stock/add');
  await page.getByLabel('Item name').fill('Penne 500g');
  await page.getByRole('button', { name: /New item/ }).click();
  await page.getByRole('button', { name: 'More details' }).click();
  await page.getByLabel('Generic food').selectOption({ label: 'Pasta (staple)' });
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByRole('group', { name: 'Quantity' }).getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Main cupboard' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Open one' }).click();
  await expect(page.getByRole('button', { name: "Update what's left" })).toBeVisible();
  await page.getByRole('button', { name: "Update what's left" }).click();
  await page.getByRole('dialog').getByRole('button', { name: '25%' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save 25%' }).click();
  await expect(page.getByText('25%', { exact: true })).toBeVisible();
  await ctx.close();
});

test('shopping: list, trip at the shop, put away into stock', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/shopping');
  for (const item of ['Bananas', 'Toilet roll', 'Cheddar']) {
    await page.getByLabel('Add an item').fill(item);
    await page.getByLabel('Add an item').press('Enter');
    await expect(page.locator('.item', { hasText: item })).toBeVisible();
  }
  await page.getByRole('button', { name: "I'm at the shop" }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Aldi' }).click();
  await expect(page.getByRole('heading', { name: 'At Aldi' })).toBeVisible();
  await page.getByRole('button', { name: /Bananas/ }).click();
  await page.getByRole('button', { name: /Toilet roll/ }).click();
  await page.getByRole('button', { name: /Done shopping \(2 in the trolley\)/ }).click();

  const bananas = page.locator('.card', { hasText: 'Bananas' });
  await bananas.getByRole('button', { name: 'Main cupboard' }).click();
  await bananas.getByLabel('Bananas price each').fill('0.95');
  const loo = page.locator('.card', { hasText: 'Toilet roll' });
  await loo.getByLabel('Food').uncheck();
  await loo.getByLabel('Toilet roll price each').fill('4.50');
  await expect(page.locator('.card', { hasText: 'Cheddar' })).toContainText('Stays on the list');
  await page.getByRole('button', { name: 'Put away 2 items' }).click();

  await expect(page.getByRole('heading', { name: 'Shopping' })).toBeVisible();
  await expect(page.locator('.item', { hasText: 'Cheddar' })).toBeVisible();
  await expect(page.locator('.item', { hasText: 'Bananas' })).toHaveCount(0);

  await page.goto('/stock');
  await expect(page.getByRole('link', { name: /Bananas/ })).toContainText('Main cupboard');

  // Only food counts toward the budget.
  await page.goto('/shopping/budget');
  await expect(page.getByText('£0.95').first()).toBeVisible();
  await ctx.close();
});

test('receipts: pasted text becomes a receipt to check', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/shopping/receipts');
  await page.getByRole('button', { name: 'Paste receipt text' }).click();
  await page.getByLabel('Receipt text', { exact: true }).fill('ALDI STORES\n29/11/2026\nWHOLE MILK 4 PINTS 1.45\nBANANAS 0.95\nTOTAL 2.40');
  await page.getByRole('button', { name: 'Read it' }).click();
  await expect(page.getByRole('heading', { name: 'Check receipt' })).toBeVisible();
  await expect(page.getByLabel('Shop')).toHaveValue(/.+/);
  await expect(page.getByText('2 items · £2.40')).toBeVisible();
  for (const card of await page.locator('.card', { has: page.getByLabel('Item name') }).all()) {
    await card.getByRole('button', { name: 'Kitchen fridge' }).click();
  }
  await page.getByRole('button', { name: 'Put away 2 items' }).click();
  await expect(page.getByRole('heading', { name: 'Receipts' })).toBeVisible();
  await expect(page.getByText('Done')).toBeVisible();
  await ctx.close();
});

test('recipes: paste, check availability, add missing to the list, plan it', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/recipes/import');
  await page.getByRole('radio', { name: 'Paste text' }).click();
  await page.getByRole('textbox', { name: /^Recipe text/ }).fill(`Banana porridge
Serves 2

Ingredients
100g oats
2 bananas
300ml milk
1 tsp turmeric

Method
Put the oats and milk in a pan.
Simmer for 5 minutes, stirring.
Slice the bananas on top.`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'New recipe' })).toBeVisible();
  await expect(page.getByLabel('Title')).toHaveValue('Banana porridge');
  await page.getByRole('button', { name: 'Save recipe' }).click();

  await expect(page.getByRole('heading', { name: 'Banana porridge' })).toBeVisible();
  // The seeded household exclusion flags turmeric.
  await expect(page.getByText(/turmeric/i).first()).toBeVisible();
  await expect(page.getByRole('img', { name: 'In stock' }).first()).toBeVisible();
  await page.getByRole('button', { name: /missing to the list/ }).click();

  await page.getByRole('button', { name: 'Plan it' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add to planner' }).click();
  await expect(page.getByText(/Planned for/)).toBeVisible();
  await page.goto('/planner');
  await expect(page.getByRole('button', { name: /Banana porridge/ }).first()).toBeVisible();

  await page.goto('/shopping');
  await expect(page.locator('.item', { hasText: 'oats' })).toBeVisible();
  await ctx.close();
});

test('cooking mode: steps and a timer from the method', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/recipes');
  await page.getByRole('link', { name: /Banana porridge/ }).click();
  await page.getByRole('link', { name: 'Cook now' }).click();
  await expect(page.getByText('Step 1 of 3')).toBeVisible();
  await page.getByRole('button', { name: 'Next step' }).click();
  await page.getByRole('button', { name: /Start a 5 minute timer/ }).click();
  await expect(page.getByRole('timer')).toHaveText(/4:5\d|5:00/);
  await page.getByRole('button', { name: 'Next step' }).click();
  await page.getByRole('button', { name: 'Finished' }).click();
  await expect(page.getByRole('dialog', { name: 'All done' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Banana porridge' })).toBeVisible();
  await ctx.close();
});

test('offline: changes queue on the phone and sync when back online', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/shopping');
  await page.waitForTimeout(500);
  await ctx.setOffline(true);
  await page.getByLabel('Add an item').fill('Eggs');
  await page.getByLabel('Add an item').press('Enter');
  await expect(page.locator('.item', { hasText: 'Eggs' })).toBeVisible();
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));

  // The item made it to the server.
  const api = await pwRequest.newContext({ baseURL: test.info().project.use.baseURL, storageState: STATE });
  await expect
    .poll(async () => {
      const r = await api.get('/api/sync?since=0');
      const j = await r.json();
      return j.changes.some((c: { entity: string; row: { text?: string } }) => c.entity === 'listItems' && c.row?.text === 'Eggs');
    })
    .toBe(true);
  await api.dispose();
  await ctx.close();
});

test('offline banner shows and queued changes survive a reload', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/shopping');
  await ctx.setOffline(true);
  await page.getByLabel('Add an item').fill('Butter');
  await page.getByLabel('Add an item').press('Enter');
  await expect(page.getByText(/offline|Can't reach/)).toBeVisible({ timeout: 15000 });
  await ctx.setOffline(false);
  await page.reload();
  await expect(page.locator('.item', { hasText: 'Butter' })).toBeVisible();
  await ctx.close();
});

test('two people: an invite, and live updates between phones', async ({ browser }) => {
  const { ctx: leeCtx, page: lee } = await signedIn(browser);
  await ready(lee, '/settings/household');
  await lee.getByRole('button', { name: 'Create an invite code' }).click();
  const code = (await lee.locator('div', { hasText: /^[A-Z0-9-]{6,}$/ }).last().textContent())!.trim();

  const samCtx = await browser.newContext();
  const sam = await samCtx.newPage();
  await sam.goto(`/join?code=${code}`);
  await sam.getByLabel('Your name').fill('Sam');
  await sam.getByLabel('Email').fill('sam@example.com');
  await sam.getByLabel('Password').fill('sams long password');
  await sam.getByRole('button', { name: 'Join' }).click();
  await expect(sam.getByRole('heading', { name: /Sam/ })).toBeVisible();
  await sam.goto('/shopping');
  await expect(sam.locator('.item', { hasText: 'Cheddar' })).toBeVisible();

  await lee.goto('/shopping');
  await lee.getByLabel('Add an item').fill('Coffee');
  await lee.getByLabel('Add an item').press('Enter');
  // Arrives on Sam's phone without a refresh.
  await expect(sam.locator('.item', { hasText: 'Coffee' })).toBeVisible({ timeout: 10000 });
  await samCtx.close();
  await leeCtx.close();
});

test('settings: dark theme and simple list home layout', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/settings/profile');
  await page.getByRole('radio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('radio', { name: 'Simple list' }).click();
  await page.goto('/');
  await expect(page.locator('.loc-grid')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Kitchen fridge/ })).toBeVisible();
  await page.goto('/settings/profile');
  await page.getByRole('radio', { name: 'Light' }).click();
  await page.getByRole('radio', { name: 'Photo cards' }).click();
  await ctx.close();
});

test('holiday mode flags food that passes its date while away', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  await ready(page, '/stock/add');
  await page.getByLabel('Item name').fill('Yoghurt');
  await page.getByRole('button', { name: /New item/ }).click();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByRole('button', { name: 'Kitchen fridge' }).click();
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  await page.getByLabel('Date on the pack (optional)').fill(soon);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('1 item in stock')).toBeVisible();

  await page.goto('/planner/away');
  await page.getByRole('button', { name: 'Add time away' }).click();
  const start = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await page.getByLabel('From').fill(start);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Holiday Mode', { exact: true })).toBeVisible();
  await expect(page.getByText(/pass their date while you're away/)).toBeVisible();
  await expect(page.locator('a', { hasText: 'Yoghurt' })).toBeVisible();
  await ctx.close();
});

test('every main screen loads without errors', async ({ browser }) => {
  const { ctx, page } = await signedIn(browser);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  for (const p of ['/', '/stock', '/stock/portions', '/recipes', '/planner', '/planner/batch', '/shopping', '/shopping/prices', '/shopping/budget', '/shopping/receipts', '/assistant', '/settings', '/settings/locations', '/settings/shops', '/settings/exclusions', '/settings/integrations', '/settings/backups', '/settings/data', '/settings/about']) {
    await page.goto(p);
    await expect(page.locator('.topbar h1')).toBeVisible();
  }
  expect(errors).toEqual([]);
  await ctx.close();
});
