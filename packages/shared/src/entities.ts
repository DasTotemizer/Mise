/**
 * Synced entity types. Every synced row carries id, householdId, version,
 * updatedAt and deleted, so the client can apply the server's change feed
 * generically.
 */

export interface SyncedRow {
  id: string;
  householdId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  deleted: boolean;
}

export type ExpiryConfidence = 'confirmed' | 'estimated' | 'unknown';
export type ExpiryKind = 'use_by' | 'best_before';
export type LocationKind = 'fridge' | 'freezer' | 'cupboard' | 'other';

export interface StorageLocation extends SyncedRow {
  name: string;
  kind: LocationKind;
  photoFileId: string | null;
  sortOrder: number;
}

/** A generic food ("chopped tomatoes") that recipes and products both point at. */
export interface Food extends SyncedRow {
  name: string;
  category: string | null;
  /** Staples like pasta and rice: tracked as open packages with a hand-set "what's left". */
  isStaple: boolean;
}

export interface Product extends SyncedRow {
  name: string;
  brand: string | null;
  foodId: string | null;
  category: string | null;
  /** Food items count towards the food budget; non-food (toilet roll) does not. */
  isFood: boolean;
  packSize: number | null;
  packUnit: string | null;
  /** Counting unit for stock, e.g. "tin", "packet", "bottle". */
  unit: string;
  imageFileId: string | null;
  imageUrl: string | null;
  defaultLocationId: string | null;
  preferredRetailerId: string | null;
  aisle: string | null;
  /** Typical shelf life in days, used for estimated expiry only when entered by a person. */
  shelfLifeDays: number | null;
  minStock: number | null;
  favourite: boolean;
  barcodes: string[];
  /** Where the catalogue data came from, for attribution. */
  source: 'manual' | 'openfoodfacts' | 'receipt';
  notes: string | null;
}

export interface StockBatch extends SyncedRow {
  productId: string;
  locationId: string;
  /** Derived from movements; never edited directly. */
  quantity: number;
  purchasedAt: string | null;
  purchasePrice: number | null;
  printedExpiry: string | null;
  expiryKind: ExpiryKind | null;
  estimatedExpiry: string | null;
  estimateBasis: string | null;
  expiryConfidence: ExpiryConfidence;
  openedAt: string | null;
  frozenAt: string | null;
  defrostedAt: string | null;
  /** For opened staples: 0-100, set by hand. */
  remainingPercent: number | null;
  parentBatchId: string | null;
  notes: string | null;
}

export type MovementReason =
  | 'added'
  | 'purchased'
  | 'used'
  | 'cooked'
  | 'discarded'
  | 'spoiled'
  | 'moved_in'
  | 'moved_out'
  | 'opened_split'
  | 'count_correction'
  | 'undo';

export interface StockMovement extends SyncedRow {
  batchId: string;
  productId: string;
  delta: number;
  reason: MovementReason;
  source: string;
  commandId: string;
  userId: string;
  undoneById: string | null;
  note: string | null;
}

export interface Retailer extends SyncedRow {
  name: string;
  sortOrder: number;
  isCustom: boolean;
  /** Typical extra travel cost to include before suggesting a separate shop. */
  travelCost: number | null;
}

export interface ShoppingList extends SyncedRow {
  name: string;
  isMain: boolean;
  archived: boolean;
}

export type ListItemState = 'needed' | 'in_trolley' | 'purchased' | 'not_bought';

export interface ListItem extends SyncedRow {
  listId: string;
  productId: string | null;
  text: string;
  quantity: number;
  unit: string | null;
  retailerId: string | null;
  aisle: string | null;
  state: ListItemState;
  estimatedPrice: number | null;
  sourceRecipeId: string | null;
  addedById: string | null;
  tripId: string | null;
  notes: string | null;
}

export type TripState = 'open' | 'completed' | 'cancelled';

export interface ShoppingTrip extends SyncedRow {
  retailerId: string | null;
  listId: string | null;
  state: TripState;
  startedAt: string;
  completedAt: string | null;
  receiptId: string | null;
  totalPaid: number | null;
  /** Lines confirmed in review (JSON). */
  lines: TripLine[];
}

export interface TripLine {
  id: string;
  listItemId: string | null;
  productId: string | null;
  name: string;
  outcome: 'purchased' | 'not_bought' | 'elsewhere';
  retailerId: string | null;
  quantity: number;
  price: number | null;
  priceConfidence: 'confirmed' | 'estimated' | 'unknown';
  discount: number | null;
  locationId: string | null;
  printedExpiry: string | null;
  isFood: boolean;
}

export type PriceSource = 'receipt' | 'manual' | 'trip' | 'estimate';

export interface PriceObservation extends SyncedRow {
  productId: string;
  retailerId: string;
  observedOn: string;
  packSize: number | null;
  packUnit: string | null;
  quantity: number;
  /** Total actually paid for `quantity` packs. */
  paid: number;
  originalPrice: number | null;
  discount: number | null;
  promotion: string | null;
  unitPrice: number | null;
  unitPriceUnit: string | null;
  source: PriceSource;
  confidence: 'confirmed' | 'estimated';
  isFood: boolean;
  tripId: string | null;
}

export interface MonthlyBudget extends SyncedRow {
  month: string; // YYYY-MM
  amount: number;
}

export interface RecipeIngredient {
  id: string;
  text: string;
  quantity: number | null;
  unit: string | null;
  name: string;
  foodId: string | null;
  optional: boolean;
}

export interface RecipeStep {
  id: string;
  text: string;
  timerSeconds: number | null;
}

export interface Recipe extends SyncedRow {
  title: string;
  description: string | null;
  ingredients: RecipeIngredient[];
  steps: RecipeStep[];
  prepMinutes: number | null;
  cookMinutes: number | null;
  servings: number | null;
  cuisine: string | null;
  categories: string[];
  sourceUrl: string | null;
  sourceName: string | null;
  imageUrl: string | null;
  imageFileId: string | null;
  aiGenerated: boolean;
  adaptedFromId: string | null;
  adaptationNote: string | null;
  favourite: boolean;
  batchFriendly: boolean;
  lastCookedAt: string | null;
}

export type Rating = 'loved' | 'enjoyed' | 'okay' | 'never_again';

export interface RecipeRating extends SyncedRow {
  recipeId: string;
  userId: string;
  rating: Rating;
}

export interface RecipeNote extends SyncedRow {
  recipeId: string;
  userId: string;
  text: string;
  shared: boolean;
}

export type MealSlot = 'breakfast' | 'lunch' | 'dinner';
export type PlannedMealKind = 'recipe' | 'simple' | 'eating_out' | 'takeaway' | 'away' | 'portion';
export type CookConfirmation = 'pending' | 'made' | 'made_other' | 'postponed' | 'skipped';

export interface PlannedMeal extends SyncedRow {
  date: string;
  slot: MealSlot;
  kind: PlannedMealKind;
  recipeId: string | null;
  title: string;
  /** null = shared by the household; otherwise this person only. */
  forUserId: string | null;
  servings: number | null;
  confirmation: CookConfirmation;
  confirmationNote: string | null;
  routineId: string | null;
  cookedBatchId: string | null;
  reminderSentAt: string | null;
}

export interface Routine extends SyncedRow {
  name: string;
  slot: MealSlot;
  /** ISO weekdays 1 (Mon) - 7 (Sun). */
  weekdays: number[];
  title: string;
  recipeId: string | null;
  forUserId: string | null;
  active: boolean;
}

export interface Absence extends SyncedRow {
  /** null = whole household (Holiday Mode). */
  userId: string | null;
  startDate: string;
  endDate: string;
  note: string | null;
  preHolidayReviewedAt: string | null;
  postHolidayCheckDoneAt: string | null;
}

export type PortionState = 'fridge' | 'frozen' | 'defrosting' | 'eaten' | 'discarded';

export interface CookedBatch extends SyncedRow {
  recipeId: string | null;
  title: string;
  cookedOn: string;
  totalPortions: number;
  reheatInstructions: string | null;
  notes: string | null;
}

export interface PreparedPortion extends SyncedRow {
  batchId: string;
  forUserId: string | null;
  locationId: string | null;
  state: PortionState;
  frozenAt: string | null;
  defrostedAt: string | null;
  eatenAt: string | null;
}

export type ExclusionKind = 'allergy' | 'intolerance' | 'exclusion' | 'dislike';

export interface Exclusion extends SyncedRow {
  /** null = household-wide. */
  userId: string | null;
  term: string;
  kind: ExclusionKind;
  note: string | null;
}

export interface Receipt extends SyncedRow {
  fileId: string;
  retailerId: string | null;
  purchasedOn: string | null;
  status: 'uploaded' | 'processing' | 'needs_review' | 'confirmed' | 'failed' | 'discarded';
  ocrText: string | null;
  ocrProvider: string | null;
  error: string | null;
  total: number | null;
  lines: ReceiptLine[];
  tripId: string | null;
  retainUntil: string | null;
}

export interface ReceiptLine {
  id: string;
  raw: string;
  name: string;
  productId: string | null;
  matchConfidence: number;
  quantity: number;
  price: number | null;
  discount: number | null;
  promotion: string | null;
  locationId: string | null;
  isFood: boolean;
  include: boolean;
  ocrUncertain: boolean;
}

export interface AuditEvent extends SyncedRow {
  userId: string | null;
  kind: string;
  entity: string;
  entityId: string;
  summary: string;
  data: Record<string, unknown> | null;
}

export interface HouseholdMember extends SyncedRow {
  displayName: string;
  role: 'admin' | 'member';
}

export interface EntityMap {
  locations: StorageLocation;
  foods: Food;
  products: Product;
  batches: StockBatch;
  movements: StockMovement;
  retailers: Retailer;
  lists: ShoppingList;
  listItems: ListItem;
  trips: ShoppingTrip;
  prices: PriceObservation;
  budgets: MonthlyBudget;
  recipes: Recipe;
  ratings: RecipeRating;
  notes: RecipeNote;
  meals: PlannedMeal;
  routines: Routine;
  absences: Absence;
  cookedBatches: CookedBatch;
  portions: PreparedPortion;
  exclusions: Exclusion;
  receipts: Receipt;
  audit: AuditEvent;
  members: HouseholdMember;
}

export type EntityName = keyof EntityMap;

export const ENTITY_NAMES: EntityName[] = [
  'locations',
  'foods',
  'products',
  'batches',
  'movements',
  'retailers',
  'lists',
  'listItems',
  'trips',
  'prices',
  'budgets',
  'recipes',
  'ratings',
  'notes',
  'meals',
  'routines',
  'absences',
  'cookedBatches',
  'portions',
  'exclusions',
  'receipts',
  'audit',
  'members',
];

export interface ChangeRecord {
  seq: number;
  entity: EntityName;
  id: string;
  row: SyncedRow | null;
}

export interface SyncResponse {
  cursor: number;
  changes: ChangeRecord[];
  more: boolean;
  /** True when the client must drop its cache and resync (e.g. after a restore). */
  reset?: boolean;
}

export interface CommandEnvelope {
  id: string;
  type: string;
  payload: unknown;
  createdAt: string;
}

export interface CommandResult {
  id: string;
  ok: boolean;
  error?: string;
  code?: string;
  result?: unknown;
  duplicate?: boolean;
}
