import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, freshApp, setupHousehold, uuid } from './helpers.js';

let env: Awaited<ReturnType<typeof freshApp>>;
let lee: Client;
let fridge: any, freezer: any, cupboard: any;

async function newProduct(c: Client, name: string, extra: Record<string, unknown> = {}) {
  const id = uuid();
  const r = await c.cmd('entity.upsert', { entity: 'products', id, fields: { name, unit: 'item', ...extra } });
  expect(r.ok).toBe(true);
  return id;
}
async function batchQty(c: Client, id: string) {
  const s = await c.snapshot();
  return s.by.batches.find((b: any) => b.id === id)?.quantity;
}

beforeAll(async () => {
  env = await freshApp();
  lee = await setupHousehold(env.app);
  const s = await lee.snapshot();
  fridge = s.by.locations.find((l: any) => l.kind === 'fridge');
  freezer = s.by.locations.find((l: any) => l.kind === 'freezer');
  cupboard = s.by.locations.find((l: any) => l.kind === 'cupboard');
});
afterAll(async () => env.close());

describe('setup and accounts', () => {
  it('allows setup only once', async () => {
    const other = new Client(env.app);
    const r = await other.req('POST', '/api/setup', { householdName: 'X', displayName: 'X', email: 'x@example.com', password: 'another long password' });
    expect(r.status).toBe(409);
  });

  it('rejects a wrong password and accepts the right one', async () => {
    const c = new Client(env.app);
    expect((await c.req('POST', '/api/auth/login', { email: 'lee@example.com', password: 'wrong password!' })).status).toBe(401);
    expect((await c.req('POST', '/api/auth/login', { email: 'LEE@example.com', password: 'correct horse battery' })).status).toBe(200);
    expect((await c.req('GET', '/api/me')).body.displayName).toBe('Lee');
  });

  it('lets a second person join with an invite, once', async () => {
    const inv = await lee.req('POST', '/api/invites');
    const sam = new Client(env.app);
    const r = await sam.req('POST', '/api/auth/join', { code: inv.body.code, displayName: 'Sam', email: 'sam@example.com', password: 'sams long password' });
    expect(r.status).toBe(200);
    expect((await sam.req('GET', '/api/me')).body.role).toBe('member');
    const again = await new Client(env.app).req('POST', '/api/auth/join', { code: inv.body.code, displayName: 'Z', email: 'z@example.com', password: 'zzzzzzzzzzzz' });
    expect(again.status).toBe(400);
  });

  it('needs a session for data', async () => {
    expect((await new Client(env.app).req('GET', '/api/sync?since=0')).status).toBe(401);
  });

  it('refuses cross-site writes', async () => {
    const r = await lee.req('POST', '/api/commands', { commands: [] }, { origin: 'https://evil.example', host: 'mise.local' });
    expect(r.status).toBe(403);
  });

  it('seeds the household', () => {
    expect(fridge.name).toBe('Kitchen fridge');
    expect(freezer).toBeTruthy();
    expect(cupboard).toBeTruthy();
  });
});

describe('stock commands', () => {
  it('adds stock once even when the same command is sent twice', async () => {
    const productId = await newProduct(lee, 'Milk');
    const batchId = uuid();
    const cmdId = uuid();
    const a = await lee.cmd('stock.add', { batchId, productId, locationId: fridge.id, quantity: 2 }, cmdId);
    const b = await lee.cmd('stock.add', { batchId, productId, locationId: fridge.id, quantity: 2 }, cmdId);
    expect(a.ok).toBe(true);
    expect(b.duplicate).toBe(true);
    expect(await batchQty(lee, batchId)).toBe(2);
  });

  it('uses stock and undoes it', async () => {
    const productId = await newProduct(lee, 'Yoghurt');
    const batchId = uuid();
    await lee.cmd('stock.add', { batchId, productId, locationId: fridge.id, quantity: 4 });
    const used = await lee.cmd('stock.adjust', { batchId, delta: -1, reason: 'used' });
    expect(used.ok).toBe(true);
    expect(await batchQty(lee, batchId)).toBe(3);
    const s = await lee.snapshot();
    const mv = s.by.movements.find((m: any) => m.batchId === batchId && m.reason === 'used');
    expect((await lee.cmd('stock.undo', { movementId: mv.id })).ok).toBe(true);
    expect(await batchQty(lee, batchId)).toBe(4);
    const twice = await lee.cmd('stock.undo', { movementId: mv.id });
    expect(twice.ok).toBe(false);
  });

  it('does not let stock go below zero', async () => {
    const productId = await newProduct(lee, 'Eggs');
    const batchId = uuid();
    await lee.cmd('stock.add', { batchId, productId, locationId: fridge.id, quantity: 1 });
    const r = await lee.cmd('stock.adjust', { batchId, delta: -5, reason: 'used' });
    expect(r.ok).toBe(false);
    expect(await batchQty(lee, batchId)).toBe(1);
  });

  it('moves part of a batch into a child batch', async () => {
    const productId = await newProduct(lee, 'Chicken thighs');
    const batchId = uuid();
    await lee.cmd('stock.add', { batchId, productId, locationId: fridge.id, quantity: 3 });
    const newBatchId = uuid();
    const r = await lee.cmd('stock.move', { batchId, toLocationId: freezer.id, quantity: 2, newBatchId });
    expect(r.ok).toBe(true);
    const s = await lee.snapshot();
    const child = s.by.batches.find((b: any) => b.id === newBatchId);
    expect(child.parentBatchId).toBe(batchId);
    expect(child.quantity).toBe(2);
    expect(child.frozenAt).toBeTruthy();
    expect(s.by.batches.find((b: any) => b.id === batchId).quantity).toBe(1);
  });

  it('asks for confirmation before refreezing defrosted food', async () => {
    const productId = await newProduct(lee, 'Mince');
    const batchId = uuid();
    await lee.cmd('stock.add', { batchId, productId, locationId: freezer.id, quantity: 1, frozen: true });
    const thawed = uuid();
    expect((await lee.cmd('stock.move', { batchId, toLocationId: fridge.id, quantity: 1, newBatchId: thawed })).ok).toBe(true);
    const refreeze = { batchId: thawed, toLocationId: freezer.id, quantity: 1, newBatchId: uuid() };
    const blocked = await lee.cmd('stock.move', refreeze);
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('needs_confirmation');
    const ok = await lee.cmd('stock.move', { ...refreeze, acknowledgedWarning: true });
    expect(ok.ok).toBe(true);
  });

  it('opens one of several jars and tracks what is left of a staple', async () => {
    const s0 = await lee.snapshot();
    const pasta = s0.by.foods.find((f: any) => f.name === 'Pasta');
    const productId = await newProduct(lee, 'Fusilli 500g', { foodId: pasta.id });
    const batchId = uuid();
    await lee.cmd('stock.add', { batchId, productId, locationId: cupboard.id, quantity: 3 });
    const openedId = uuid();
    expect((await lee.cmd('stock.open', { batchId, newBatchId: openedId })).ok).toBe(true);
    expect((await lee.cmd('stock.setRemaining', { batchId: openedId, remainingPercent: 40 })).ok).toBe(true);
    const s = await lee.snapshot();
    expect(s.by.batches.find((b: any) => b.id === batchId).quantity).toBe(2);
    const opened = s.by.batches.find((b: any) => b.id === openedId);
    expect(opened.remainingPercent).toBe(40);
    expect(opened.openedAt).toBeTruthy();
  });

  it('will not delete a location that still has stock', async () => {
    const r = await lee.cmd('entity.delete', { entity: 'locations', id: fridge.id });
    expect(r.ok).toBe(false);
  });
});

describe('sync', () => {
  it('returns only newer changes after a cursor', async () => {
    const s = await lee.snapshot();
    await newProduct(lee, 'Butter');
    const r = await lee.req('GET', `/api/sync?since=${s.cursor}&epoch=${s.epoch}`);
    expect(r.body.reset).toBeFalsy();
    expect(r.body.changes.some((c: any) => c.entity === 'products' && c.row.name === 'Butter')).toBe(true);
    expect(r.body.cursor).toBeGreaterThan(s.cursor);
  });

  it('records an edit conflict but keeps the latest value', async () => {
    const id = await newProduct(lee, 'Cheddar', { aisle: 'Dairy' });
    await lee.cmd('entity.upsert', { entity: 'products', id, fields: { aisle: 'Chilled' }, base: { aisle: 'Dairy' } });
    const r = await lee.cmd('entity.upsert', { entity: 'products', id, fields: { aisle: 'Cheese' }, base: { aisle: 'Dairy' } });
    expect(r.ok).toBe(true);
    const s = await lee.snapshot();
    expect(s.by.products.find((p: any) => p.id === id).aisle).toBe('Cheese');
    expect(s.by.audit.some((a: any) => a.kind === 'conflict' && a.entityId === id)).toBe(true);
  });
});

describe('shopping trips', () => {
  it('turns a completed trip into stock, prices and ticked items', async () => {
    const s = await lee.snapshot();
    const list = s.by.lists.find((l: any) => l.isMain);
    const aldi = s.by.retailers.find((r: any) => r.name === 'Aldi');
    const itemId = uuid();
    await lee.cmd('entity.upsert', { entity: 'listItems', id: itemId, fields: { listId: list.id, text: 'Bananas', quantity: 1 } });
    const tripId = uuid();
    await lee.cmd('trip.start', { tripId, retailerId: aldi.id, listId: list.id });
    const line = { id: uuid(), listItemId: itemId, productId: null, name: 'Bananas', outcome: 'purchased', retailerId: aldi.id, quantity: 1, price: 0.95, priceConfidence: 'confirmed', discount: null, locationId: null, printedExpiry: null, isFood: true };
    const missing = await lee.cmd('trip.complete', { tripId, retailerId: aldi.id, purchasedOn: '2026-11-29', lines: [line] });
    expect(missing.code).toBe('needs_location');
    const done = await lee.cmd('trip.complete', { tripId, retailerId: aldi.id, purchasedOn: '2026-11-29', lines: [{ ...line, locationId: cupboard.id }] });
    expect(done.ok).toBe(true);
    const after = await lee.snapshot();
    expect(after.by.listItems.find((i: any) => i.id === itemId).state).toBe('purchased');
    const bananas = after.by.products.find((p: any) => p.name === 'Bananas');
    expect(after.by.batches.some((b: any) => b.productId === bananas.id && b.quantity === 1)).toBe(true);
    expect(after.by.prices.some((p: any) => p.productId === bananas.id && Number(p.paid) === 0.95)).toBe(true);
  });

  it('does not let a purchased item be edited back', async () => {
    const s = await lee.snapshot();
    const item = s.by.listItems.find((i: any) => i.state === 'purchased');
    const r = await lee.cmd('entity.upsert', { entity: 'listItems', id: item.id, fields: { state: 'needed' } });
    expect(r.ok).toBe(false);
  });

  it('parses pasted receipt text into a receipt to review', async () => {
    const r = await lee.req('POST', '/api/receipts/text', { text: 'ALDI STORES\n29/11/2026\nMILK 4 PINTS 1.45\nBANANAS 0.95\nTOTAL 2.40' });
    expect(r.status).toBe(200);
    const s = await lee.snapshot();
    const rec = s.by.receipts.at(-1);
    expect(rec.lines.length).toBe(2);
  });
});

describe('Home Assistant API', () => {
  it('needs a token with the ha scope and the integration turned on', async () => {
    const t = await lee.req('POST', '/api/tokens', { name: 'Home Assistant', scopes: ['ha'] });
    const auth = { authorization: `Bearer ${t.body.token}` };
    const c = new Client(env.app);
    expect((await c.req('GET', '/api/ha/state', undefined, auth)).status).toBe(403);
    const cur = await lee.req('GET', '/api/settings/integrations');
    const put = await lee.req('PUT', '/api/settings/integrations', { ...cur.body, homeAssistant: { ...cur.body.homeAssistant, enabled: true } });
    expect(put.status).toBe(200);
    const st = await c.req('GET', '/api/ha/state', undefined, auth);
    expect(st.status).toBe(200);
    const add = await c.req('POST', '/api/ha/shopping', { text: 'Bread' }, auth);
    expect(add.status).toBe(200);
    const list = await c.req('GET', '/api/ha/shopping', undefined, auth);
    expect(JSON.stringify(list.body)).toContain('Bread');
    expect((await c.req('GET', '/api/sync?since=0', undefined, auth)).status).toBe(403);
  });
});
