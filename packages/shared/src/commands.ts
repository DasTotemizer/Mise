import { z } from 'zod';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const money = z.number().finite().min(0).max(100000);
const qty = z.number().finite().min(0).max(100000);
const text = (max = 200) => z.string().trim().min(1).max(max);
const optText = (max = 2000) => z.string().trim().max(max).nullable().optional();

export const expiryConfidence = z.enum(['confirmed', 'estimated', 'unknown']);
export const expiryKind = z.enum(['use_by', 'best_before']);

/* ------------------------------------------------------------------ */
/* Field schemas for entities that are edited with entity.upsert        */
/* ------------------------------------------------------------------ */

export const entityFieldSchemas = {
  locations: z.object({
    name: text(60),
    kind: z.enum(['fridge', 'freezer', 'cupboard', 'other']),
    photoFileId: uuid.nullable().optional(),
    sortOrder: z.number().int().optional(),
  }),
  foods: z.object({
    name: text(80),
    category: optText(60),
    isStaple: z.boolean().optional(),
  }),
  products: z.object({
    name: text(120),
    brand: optText(80),
    foodId: uuid.nullable().optional(),
    category: optText(60),
    isFood: z.boolean().optional(),
    packSize: z.number().positive().nullable().optional(),
    packUnit: optText(10),
    unit: text(20).optional(),
    imageFileId: uuid.nullable().optional(),
    imageUrl: z.string().url().max(500).nullable().optional(),
    defaultLocationId: uuid.nullable().optional(),
    preferredRetailerId: uuid.nullable().optional(),
    aisle: optText(60),
    shelfLifeDays: z.number().int().positive().max(3650).nullable().optional(),
    minStock: z.number().min(0).max(1000).nullable().optional(),
    favourite: z.boolean().optional(),
    barcodes: z.array(z.string().regex(/^\d{6,14}$/)).max(10).optional(),
    source: z.enum(['manual', 'openfoodfacts', 'receipt']).optional(),
    notes: optText(),
  }),
  retailers: z.object({
    name: text(60),
    sortOrder: z.number().int().optional(),
    isCustom: z.boolean().optional(),
    travelCost: money.nullable().optional(),
  }),
  lists: z.object({
    name: text(60),
    isMain: z.boolean().optional(),
    archived: z.boolean().optional(),
  }),
  listItems: z.object({
    listId: uuid,
    productId: uuid.nullable().optional(),
    text: text(120),
    quantity: qty.optional(),
    unit: optText(20),
    retailerId: uuid.nullable().optional(),
    aisle: optText(60),
    // "purchased" is only reachable through trip.complete.
    state: z.enum(['needed', 'in_trolley', 'not_bought']).optional(),
    estimatedPrice: money.nullable().optional(),
    sourceRecipeId: uuid.nullable().optional(),
    notes: optText(),
  }),
  budgets: z.object({
    month: z.string().regex(/^\d{4}-\d{2}$/),
    amount: money,
  }),
  recipes: z.object({
    title: text(160),
    description: optText(4000),
    ingredients: z
      .array(
        z.object({
          id: uuid,
          text: text(300),
          quantity: z.number().nonnegative().nullable(),
          unit: z.string().max(20).nullable(),
          name: z.string().max(120),
          foodId: uuid.nullable(),
          optional: z.boolean(),
        }),
      )
      .max(100)
      .optional(),
    steps: z
      .array(z.object({ id: uuid, text: text(4000), timerSeconds: z.number().int().positive().max(86400).nullable() }))
      .max(100)
      .optional(),
    prepMinutes: z.number().int().min(0).max(10000).nullable().optional(),
    cookMinutes: z.number().int().min(0).max(10000).nullable().optional(),
    servings: z.number().int().min(1).max(100).nullable().optional(),
    cuisine: optText(60),
    categories: z.array(z.string().max(40)).max(20).optional(),
    sourceUrl: z.string().url().max(1000).nullable().optional(),
    sourceName: optText(120),
    imageUrl: z.string().url().max(1000).nullable().optional(),
    imageFileId: uuid.nullable().optional(),
    aiGenerated: z.boolean().optional(),
    adaptedFromId: uuid.nullable().optional(),
    adaptationNote: optText(),
    favourite: z.boolean().optional(),
    batchFriendly: z.boolean().optional(),
  }),
  ratings: z.object({
    recipeId: uuid,
    rating: z.enum(['loved', 'enjoyed', 'okay', 'never_again']),
  }),
  notes: z.object({
    recipeId: uuid,
    text: text(4000),
    shared: z.boolean().optional(),
  }),
  meals: z.object({
    date,
    slot: z.enum(['breakfast', 'lunch', 'dinner']),
    kind: z.enum(['recipe', 'simple', 'eating_out', 'takeaway', 'away', 'portion']),
    recipeId: uuid.nullable().optional(),
    title: text(160),
    forUserId: uuid.nullable().optional(),
    servings: z.number().int().min(1).max(100).nullable().optional(),
    confirmation: z.enum(['pending', 'postponed', 'skipped']).optional(),
    routineId: uuid.nullable().optional(),
  }),
  routines: z.object({
    name: text(60),
    slot: z.enum(['breakfast', 'lunch', 'dinner']),
    weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    title: text(160),
    recipeId: uuid.nullable().optional(),
    forUserId: uuid.nullable().optional(),
    active: z.boolean().optional(),
  }),
  absences: z.object({
    userId: uuid.nullable().optional(),
    startDate: date,
    endDate: date,
    note: optText(),
    preHolidayReviewedAt: z.string().nullable().optional(),
    postHolidayCheckDoneAt: z.string().nullable().optional(),
  }),
  exclusions: z.object({
    userId: uuid.nullable().optional(),
    term: text(60),
    kind: z.enum(['allergy', 'intolerance', 'exclusion', 'dislike']),
    note: optText(),
  }),
} as const;

export type EditableEntity = keyof typeof entityFieldSchemas;
export const EDITABLE_ENTITIES = Object.keys(entityFieldSchemas) as EditableEntity[];

/* ------------------------------------------------------------------ */
/* Commands                                                             */
/* ------------------------------------------------------------------ */

const tripLine = z.object({
  id: uuid,
  listItemId: uuid.nullable(),
  productId: uuid.nullable(),
  name: text(160),
  outcome: z.enum(['purchased', 'not_bought', 'elsewhere']),
  retailerId: uuid.nullable(),
  quantity: qty,
  price: money.nullable(),
  priceConfidence: z.enum(['confirmed', 'estimated', 'unknown']),
  discount: money.nullable(),
  locationId: uuid.nullable(),
  printedExpiry: date.nullable(),
  isFood: z.boolean(),
});

const receiptLine = z.object({
  id: uuid,
  raw: z.string().max(500),
  name: text(160),
  productId: uuid.nullable(),
  matchConfidence: z.number().min(0).max(1),
  quantity: qty,
  price: z.number().finite().nullable(),
  discount: money.nullable(),
  promotion: z.string().max(120).nullable(),
  locationId: uuid.nullable(),
  isFood: z.boolean(),
  include: z.boolean(),
  ocrUncertain: z.boolean(),
});

export const commandSchemas = {
  'entity.upsert': z.object({
    entity: z.enum(EDITABLE_ENTITIES as [EditableEntity, ...EditableEntity[]]),
    id: uuid,
    fields: z.record(z.unknown()),
    /** Values the client saw before editing, for conflict detection. */
    base: z.record(z.unknown()).optional(),
  }),
  'entity.delete': z.object({
    entity: z.enum(EDITABLE_ENTITIES as [EditableEntity, ...EditableEntity[]]),
    id: uuid,
  }),
  'stock.add': z.object({
    batchId: uuid,
    productId: uuid,
    locationId: uuid,
    quantity: z.number().positive().max(10000),
    purchasedAt: date.nullable().optional(),
    purchasePrice: money.nullable().optional(),
    printedExpiry: date.nullable().optional(),
    expiryKind: expiryKind.nullable().optional(),
    expiryConfidence: expiryConfidence.optional(),
    opened: z.boolean().optional(),
    frozen: z.boolean().optional(),
    notes: optText(),
    reason: z.enum(['added', 'purchased']).optional(),
  }),
  'stock.adjust': z.object({
    batchId: uuid,
    delta: z.number().finite().refine((n) => n !== 0, 'Delta must not be zero'),
    reason: z.enum(['added', 'used', 'discarded', 'spoiled']),
    note: optText(),
  }),
  'stock.count': z.object({
    batchId: uuid,
    quantity: qty,
    /** The quantity the user saw when counting; a mismatch is flagged. */
    seenQuantity: z.number().optional(),
  }),
  'stock.move': z.object({
    batchId: uuid,
    toLocationId: uuid,
    quantity: z.number().positive(),
    newBatchId: uuid,
    /** User accepted a food-safety warning (e.g. refreezing). */
    acknowledgedWarning: z.boolean().optional(),
  }),
  'stock.open': z.object({ batchId: uuid, newBatchId: uuid }),
  'stock.setRemaining': z.object({ batchId: uuid, remainingPercent: z.number().int().min(0).max(100) }),
  'stock.editBatch': z.object({
    batchId: uuid,
    printedExpiry: date.nullable().optional(),
    expiryKind: expiryKind.nullable().optional(),
    expiryConfidence: expiryConfidence.optional(),
    estimatedExpiry: date.nullable().optional(),
    estimateBasis: optText(200),
    openedAt: z.string().nullable().optional(),
    notes: optText(),
    purchasePrice: money.nullable().optional(),
  }),
  'stock.undo': z.object({ movementId: uuid }),
  'trip.start': z.object({ tripId: uuid, retailerId: uuid.nullable(), listId: uuid.nullable() }),
  'trip.cancel': z.object({ tripId: uuid }),
  'trip.complete': z.object({
    tripId: uuid,
    retailerId: uuid.nullable(),
    purchasedOn: date,
    lines: z.array(tripLine).max(300),
    totalPaid: money.nullable().optional(),
    receiptId: uuid.nullable().optional(),
  }),
  'meal.confirm': z.object({
    mealId: uuid,
    outcome: z.enum(['made', 'made_other', 'postponed', 'skipped']),
    note: optText(),
    rescheduleTo: date.nullable().optional(),
    deductions: z
      .array(z.object({ batchId: uuid, delta: z.number().negative(), remainingPercent: z.number().int().min(0).max(100).optional() }))
      .max(100)
      .optional(),
    remaining: z.array(z.object({ batchId: uuid, remainingPercent: z.number().int().min(0).max(100) })).max(100).optional(),
  }),
  'cook.batch': z.object({
    cookedBatchId: uuid,
    recipeId: uuid.nullable(),
    title: text(160),
    cookedOn: date,
    reheatInstructions: optText(),
    notes: optText(),
    portions: z
      .array(
        z.object({
          id: uuid,
          forUserId: uuid.nullable(),
          locationId: uuid.nullable(),
          state: z.enum(['fridge', 'frozen']),
        }),
      )
      .min(1)
      .max(60),
    deductions: z.array(z.object({ batchId: uuid, delta: z.number().negative() })).max(100).optional(),
    remaining: z.array(z.object({ batchId: uuid, remainingPercent: z.number().int().min(0).max(100) })).max(100).optional(),
  }),
  'portion.setState': z.object({
    portionId: uuid,
    state: z.enum(['fridge', 'frozen', 'defrosting', 'eaten', 'discarded']),
    locationId: uuid.nullable().optional(),
    acknowledgedWarning: z.boolean().optional(),
  }),
  'receipt.update': z.object({
    receiptId: uuid,
    retailerId: uuid.nullable().optional(),
    purchasedOn: date.nullable().optional(),
    lines: z.array(receiptLine).max(300).optional(),
  }),
  'receipt.confirm': z.object({
    receiptId: uuid,
    tripId: uuid,
    retailerId: uuid,
    purchasedOn: date,
    lines: z.array(receiptLine).max(300),
    total: money.nullable().optional(),
  }),
  'receipt.discard': z.object({ receiptId: uuid }),
} as const;

export type CommandType = keyof typeof commandSchemas;
export type CommandPayload<T extends CommandType> = z.infer<(typeof commandSchemas)[T]>;
export const COMMAND_TYPES = Object.keys(commandSchemas) as CommandType[];
