import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { ReceiptLine, RecipeIngredient, RecipeStep, TripLine } from '@mise/shared';

const ts = (name?: string) => (name ? timestamp(name, { withTimezone: true, mode: 'date' }) : timestamp({ withTimezone: true, mode: 'date' }));
const day = () => date({ mode: 'string' });

/** Columns every synced, household-owned row carries. */
const synced = () => ({
  id: uuid().primaryKey(),
  householdId: uuid().notNull(),
  version: integer().notNull().default(1),
  createdAt: ts().notNull().defaultNow(),
  updatedAt: ts().notNull().defaultNow(),
  deleted: boolean().notNull().default(false),
});

/* ---------------------------- Identity ---------------------------- */

export const households = pgTable('households', {
  id: uuid().primaryKey(),
  name: text().notNull(),
  createdAt: ts().notNull().defaultNow(),
});

export const users = pgTable(
  'users',
  {
    ...synced(),
    email: text().notNull(),
    displayName: text().notNull(),
    passwordHash: text().notNull(),
    role: text().$type<'admin' | 'member'>().notNull().default('member'),
    prefs: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [uniqueIndex('users_email_idx').on(sql`lower(${t.email})`)],
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text().primaryKey(),
    userId: uuid().notNull(),
    householdId: uuid().notNull(),
    createdAt: ts().notNull().defaultNow(),
    expiresAt: ts().notNull(),
    lastSeenAt: ts().notNull().defaultNow(),
    userAgent: text(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const invites = pgTable('invites', {
  code: text().primaryKey(),
  householdId: uuid().notNull(),
  createdById: uuid().notNull(),
  createdAt: ts().notNull().defaultNow(),
  expiresAt: ts().notNull(),
  usedById: uuid(),
});

export const apiTokens = pgTable('api_tokens', {
  id: uuid().primaryKey(),
  householdId: uuid().notNull(),
  name: text().notNull(),
  tokenHash: text().notNull().unique(),
  scopes: jsonb().$type<string[]>().notNull().default([]),
  createdById: uuid().notNull(),
  createdAt: ts().notNull().defaultNow(),
  lastUsedAt: ts(),
  revokedAt: ts(),
});

export const pushSubscriptions = pgTable('push_subscriptions', {
  endpoint: text().primaryKey(),
  userId: uuid().notNull(),
  householdId: uuid().notNull(),
  keys: jsonb().$type<{ p256dh: string; auth: string }>().notNull(),
  createdAt: ts().notNull().defaultNow(),
});

/* ---------------------------- Operations -------------------------- */

export const commandLog = pgTable('command_log', {
  id: uuid().primaryKey(),
  householdId: uuid().notNull(),
  userId: uuid(),
  type: text().notNull(),
  payload: jsonb().notNull(),
  ok: boolean().notNull(),
  result: jsonb(),
  createdAt: ts().notNull().defaultNow(),
});

export const changeFeed = pgTable(
  'change_feed',
  {
    seq: bigserial({ mode: 'number' }).primaryKey(),
    householdId: uuid().notNull(),
    entity: text().notNull(),
    entityId: uuid().notNull(),
    row: jsonb(),
    at: ts().notNull().defaultNow(),
  },
  (t) => [index('change_feed_household_seq_idx').on(t.householdId, t.seq)],
);

export const files = pgTable('files', {
  id: uuid().primaryKey(),
  householdId: uuid().notNull(),
  kind: text().$type<'receipt' | 'photo' | 'product' | 'recipe'>().notNull(),
  mime: text().notNull(),
  size: integer().notNull(),
  path: text().notNull(),
  createdById: uuid(),
  createdAt: ts().notNull().defaultNow(),
  deletedAt: ts(),
});

export const appSettings = pgTable(
  'app_settings',
  {
    householdId: uuid().notNull(),
    key: text().notNull(),
    value: jsonb().notNull(),
    secret: boolean().notNull().default(false),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.key] })],
);

export const backups = pgTable('backups', {
  id: uuid().primaryKey(),
  fileName: text().notNull(),
  size: integer().notNull().default(0),
  kind: text().$type<'scheduled' | 'manual' | 'pre_update'>().notNull(),
  status: text().$type<'running' | 'ok' | 'failed'>().notNull(),
  verified: boolean().notNull().default(false),
  error: text(),
  appVersion: text(),
  createdAt: ts().notNull().defaultNow(),
  finishedAt: ts(),
});

export const haEvents = pgTable(
  'ha_events',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    householdId: uuid().notNull(),
    type: text().notNull(),
    data: jsonb().notNull(),
    createdAt: ts().notNull().defaultNow(),
  },
  (t) => [index('ha_events_household_idx').on(t.householdId, t.id)],
);

export const jobs = pgTable(
  'jobs',
  {
    id: uuid().primaryKey(),
    householdId: uuid(),
    type: text().notNull(),
    payload: jsonb().notNull().default({}),
    status: text().$type<'queued' | 'running' | 'done' | 'failed'>().notNull().default('queued'),
    attempts: integer().notNull().default(0),
    runAfter: ts().notNull().defaultNow(),
    lastError: text(),
    createdAt: ts().notNull().defaultNow(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [index('jobs_status_idx').on(t.status, t.runAfter)],
);

export const receiptAliases = pgTable(
  'receipt_aliases',
  {
    householdId: uuid().notNull(),
    retailerId: uuid().notNull(),
    alias: text().notNull(),
    productId: uuid().notNull(),
    updatedAt: ts().notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.householdId, t.retailerId, t.alias] })],
);

/* ---------------------------- Inventory ---------------------------- */

export const locations = pgTable('locations', {
  ...synced(),
  name: text().notNull(),
  kind: text().$type<'fridge' | 'freezer' | 'cupboard' | 'other'>().notNull().default('cupboard'),
  photoFileId: uuid(),
  sortOrder: integer().notNull().default(0),
});

export const foods = pgTable('foods', {
  ...synced(),
  name: text().notNull(),
  category: text(),
  isStaple: boolean().notNull().default(false),
});

export const products = pgTable(
  'products',
  {
    ...synced(),
    name: text().notNull(),
    brand: text(),
    foodId: uuid(),
    category: text(),
    isFood: boolean().notNull().default(true),
    packSize: doublePrecision(),
    packUnit: text(),
    unit: text().notNull().default('item'),
    imageFileId: uuid(),
    imageUrl: text(),
    defaultLocationId: uuid(),
    preferredRetailerId: uuid(),
    aisle: text(),
    shelfLifeDays: integer(),
    minStock: doublePrecision(),
    favourite: boolean().notNull().default(false),
    barcodes: jsonb().$type<string[]>().notNull().default([]),
    source: text().$type<'manual' | 'openfoodfacts' | 'receipt'>().notNull().default('manual'),
    notes: text(),
  },
  (t) => [index('products_household_idx').on(t.householdId), index('products_barcodes_idx').using('gin', t.barcodes)],
);

export const batches = pgTable(
  'batches',
  {
    ...synced(),
    productId: uuid().notNull(),
    locationId: uuid().notNull(),
    quantity: doublePrecision().notNull().default(0),
    purchasedAt: day(),
    purchasePrice: doublePrecision(),
    printedExpiry: day(),
    expiryKind: text().$type<'use_by' | 'best_before'>(),
    estimatedExpiry: day(),
    estimateBasis: text(),
    expiryConfidence: text().$type<'confirmed' | 'estimated' | 'unknown'>().notNull().default('unknown'),
    openedAt: ts(),
    frozenAt: ts(),
    defrostedAt: ts(),
    remainingPercent: integer(),
    parentBatchId: uuid(),
    notes: text(),
  },
  (t) => [index('batches_product_idx').on(t.householdId, t.productId)],
);

export const movements = pgTable(
  'movements',
  {
    ...synced(),
    batchId: uuid().notNull(),
    productId: uuid().notNull(),
    delta: doublePrecision().notNull(),
    reason: text().notNull(),
    source: text().notNull().default('app'),
    commandId: uuid().notNull(),
    userId: uuid().notNull(),
    undoneById: uuid(),
    note: text(),
  },
  (t) => [index('movements_batch_idx').on(t.batchId), index('movements_household_created_idx').on(t.householdId, t.createdAt)],
);

/* ---------------------------- Shopping ----------------------------- */

export const retailers = pgTable('retailers', {
  ...synced(),
  name: text().notNull(),
  sortOrder: integer().notNull().default(0),
  isCustom: boolean().notNull().default(false),
  travelCost: doublePrecision(),
});

export const lists = pgTable('lists', {
  ...synced(),
  name: text().notNull(),
  isMain: boolean().notNull().default(false),
  archived: boolean().notNull().default(false),
});

export const listItems = pgTable(
  'list_items',
  {
    ...synced(),
    listId: uuid().notNull(),
    productId: uuid(),
    text: text().notNull(),
    quantity: doublePrecision().notNull().default(1),
    unit: text(),
    retailerId: uuid(),
    aisle: text(),
    state: text().$type<'needed' | 'in_trolley' | 'purchased' | 'not_bought'>().notNull().default('needed'),
    estimatedPrice: doublePrecision(),
    sourceRecipeId: uuid(),
    addedById: uuid(),
    tripId: uuid(),
    notes: text(),
  },
  (t) => [index('list_items_list_idx').on(t.listId)],
);

export const trips = pgTable('trips', {
  ...synced(),
  retailerId: uuid(),
  listId: uuid(),
  state: text().$type<'open' | 'completed' | 'cancelled'>().notNull().default('open'),
  startedAt: ts().notNull().defaultNow(),
  completedAt: ts(),
  receiptId: uuid(),
  totalPaid: doublePrecision(),
  lines: jsonb().$type<TripLine[]>().notNull().default([]),
});

export const prices = pgTable(
  'prices',
  {
    ...synced(),
    productId: uuid().notNull(),
    retailerId: uuid().notNull(),
    observedOn: day().notNull(),
    packSize: doublePrecision(),
    packUnit: text(),
    quantity: doublePrecision().notNull().default(1),
    paid: doublePrecision().notNull(),
    originalPrice: doublePrecision(),
    discount: doublePrecision(),
    promotion: text(),
    unitPrice: doublePrecision(),
    unitPriceUnit: text(),
    source: text().$type<'receipt' | 'manual' | 'trip' | 'estimate'>().notNull(),
    confidence: text().$type<'confirmed' | 'estimated'>().notNull(),
    isFood: boolean().notNull().default(true),
    tripId: uuid(),
  },
  (t) => [index('prices_product_idx').on(t.householdId, t.productId), index('prices_month_idx').on(t.householdId, t.observedOn)],
);

export const budgets = pgTable(
  'budgets',
  {
    ...synced(),
    month: text().notNull(),
    amount: doublePrecision().notNull(),
  },
  (t) => [uniqueIndex('budgets_month_idx').on(t.householdId, t.month)],
);

export const receipts = pgTable('receipts', {
  ...synced(),
  fileId: uuid().notNull(),
  retailerId: uuid(),
  purchasedOn: day(),
  status: text().$type<'uploaded' | 'processing' | 'needs_review' | 'confirmed' | 'failed' | 'discarded'>().notNull().default('uploaded'),
  ocrText: text(),
  ocrProvider: text(),
  error: text(),
  total: doublePrecision(),
  lines: jsonb().$type<ReceiptLine[]>().notNull().default([]),
  tripId: uuid(),
  retainUntil: day(),
  externalId: text(),
});

/* ---------------------------- Recipes ------------------------------ */

export const recipes = pgTable('recipes', {
  ...synced(),
  title: text().notNull(),
  description: text(),
  ingredients: jsonb().$type<RecipeIngredient[]>().notNull().default([]),
  steps: jsonb().$type<RecipeStep[]>().notNull().default([]),
  prepMinutes: integer(),
  cookMinutes: integer(),
  servings: integer(),
  cuisine: text(),
  categories: jsonb().$type<string[]>().notNull().default([]),
  sourceUrl: text(),
  sourceName: text(),
  imageUrl: text(),
  imageFileId: uuid(),
  aiGenerated: boolean().notNull().default(false),
  adaptedFromId: uuid(),
  adaptationNote: text(),
  favourite: boolean().notNull().default(false),
  batchFriendly: boolean().notNull().default(false),
  lastCookedAt: ts(),
});

export const ratings = pgTable(
  'ratings',
  {
    ...synced(),
    recipeId: uuid().notNull(),
    userId: uuid().notNull(),
    rating: text().$type<'loved' | 'enjoyed' | 'okay' | 'never_again'>().notNull(),
  },
  (t) => [uniqueIndex('ratings_user_recipe_idx').on(t.recipeId, t.userId)],
);

export const notes = pgTable('notes', {
  ...synced(),
  recipeId: uuid().notNull(),
  userId: uuid().notNull(),
  text: text().notNull(),
  shared: boolean().notNull().default(false),
});

/* ---------------------------- Planning ----------------------------- */

export const meals = pgTable(
  'meals',
  {
    ...synced(),
    date: day().notNull(),
    slot: text().$type<'breakfast' | 'lunch' | 'dinner'>().notNull(),
    kind: text().$type<'recipe' | 'simple' | 'eating_out' | 'takeaway' | 'away' | 'portion'>().notNull(),
    recipeId: uuid(),
    title: text().notNull(),
    forUserId: uuid(),
    servings: integer(),
    confirmation: text().$type<'pending' | 'made' | 'made_other' | 'postponed' | 'skipped'>().notNull().default('pending'),
    confirmationNote: text(),
    routineId: uuid(),
    cookedBatchId: uuid(),
    reminderSentAt: ts(),
  },
  (t) => [index('meals_date_idx').on(t.householdId, t.date)],
);

export const routines = pgTable('routines', {
  ...synced(),
  name: text().notNull(),
  slot: text().$type<'breakfast' | 'lunch' | 'dinner'>().notNull(),
  weekdays: jsonb().$type<number[]>().notNull().default([]),
  title: text().notNull(),
  recipeId: uuid(),
  forUserId: uuid(),
  active: boolean().notNull().default(true),
});

export const absences = pgTable('absences', {
  ...synced(),
  userId: uuid(),
  startDate: day().notNull(),
  endDate: day().notNull(),
  note: text(),
  preHolidayReviewedAt: ts(),
  postHolidayCheckDoneAt: ts(),
});

export const cookedBatches = pgTable('cooked_batches', {
  ...synced(),
  recipeId: uuid(),
  title: text().notNull(),
  cookedOn: day().notNull(),
  totalPortions: integer().notNull(),
  reheatInstructions: text(),
  notes: text(),
});

export const portions = pgTable('portions', {
  ...synced(),
  batchId: uuid().notNull(),
  forUserId: uuid(),
  locationId: uuid(),
  state: text().$type<'fridge' | 'frozen' | 'defrosting' | 'eaten' | 'discarded'>().notNull(),
  frozenAt: ts(),
  defrostedAt: ts(),
  eatenAt: ts(),
});

export const exclusions = pgTable('exclusions', {
  ...synced(),
  userId: uuid(),
  term: text().notNull(),
  kind: text().$type<'allergy' | 'intolerance' | 'exclusion' | 'dislike'>().notNull(),
  note: text(),
});

export const auditEvents = pgTable(
  'audit_events',
  {
    ...synced(),
    userId: uuid(),
    kind: text().notNull(),
    entity: text().notNull(),
    entityId: uuid().notNull(),
    summary: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>(),
  },
  (t) => [index('audit_household_created_idx').on(t.householdId, t.createdAt)],
);
