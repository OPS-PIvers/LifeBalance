/**
 * Plain TypeScript types for the Gemini service.
 *
 * This file intentionally imports nothing from `@google/genai` so that
 * callers who only need the type definitions do not pull the SDK into their
 * bundle at import time.
 *
 * `services/geminiService.ts` re-exports everything defined here so that
 * existing import paths (`import { ParsedExpense } from '@/services/geminiService'`)
 * continue to compile without changes.
 */

import type { MealPlanItem, ShoppingItem, ToDo } from '@/types/schema';
import type { WeeklyPlan } from '@/types/weeklyPlan';

// ---------------------------------------------------------------------------
// Receipt scanning
// ---------------------------------------------------------------------------

export interface ReceiptData {
  merchant: string;
  amount: number;
  category: string;
  date?: string; // Optional - may not be visible on all receipts
  suggestedHabits?: string[];
  store?: string;
}

// ---------------------------------------------------------------------------
// Bank statement scanning
// ---------------------------------------------------------------------------

/** One row of a bank/card transaction-list screenshot (`parseBankStatement`). */
export interface BankTransactionData {
  merchant: string;
  amount: number;
  category: string;
  date: string;
  suggestedHabits?: string[];
  store?: string;
  /** The row's text copied exactly as printed in the image — no cleanup, no
   *  abbreviation expansion, no reformatting. Captured alongside the cleaned
   *  `merchant` so the bank's own descriptor survives for identity matching
   *  (see `Transaction.bankDescriptor`). Absent when the model omits it. */
  rawDescriptor?: string;
}

// ---------------------------------------------------------------------------
// Itemized receipt line-item splitting (F-DASH-04)
// ---------------------------------------------------------------------------

/**
 * One extracted line from an itemized receipt: a purchased item's description,
 * its price in decimal dollars, and the budget category it best fits.
 */
export interface ReceiptLineItem {
  description: string;
  amount: number;
  category: string;
}

/**
 * What kind of image the itemized-receipt parser was actually given.
 *
 * `'transaction_list'` means a bank/credit-card account-activity screenshot or
 * statement — MANY separate purchases at MANY merchants, each of which must
 * become its own transaction. Those images look structurally identical to an
 * itemized receipt (rows of description + amount), so the parser has to say
 * which one it saw; the caller cannot tell them apart from the items alone.
 */
export type CaptureDocumentType = 'receipt' | 'transaction_list';

/**
 * The full result of `parseReceiptLineItems`: the shared merchant/date/store for
 * the whole receipt plus every extracted line item. The caller splits these into
 * several categorized transactions (grouped by category) that share one
 * `receiptGroupId`. `suggestedHabits` is receipt-level (one shopping trip), not
 * per-item, and is applied to every transaction the receipt is split into.
 *
 * Every field except `documentType` describes ONE purchase. When
 * `documentType === 'transaction_list'` none of them apply (there is no single
 * merchant or date) and `items` is empty — the caller re-parses the image with
 * `parseBankStatement` instead.
 */
export interface ReceiptLineItemsData {
  /** Absent on legacy/partial responses; the service normalizes it to `'receipt'`. */
  documentType?: CaptureDocumentType;
  merchant: string;
  date?: string;
  store?: string;
  suggestedHabits?: string[];
  items: ReceiptLineItem[];
}

// ---------------------------------------------------------------------------
// Natural-language command parsing
// ---------------------------------------------------------------------------

export interface ParsedShoppingList {
  items: Array<{
    item: string;
    quantity: number;
    category: string;
  }>;
}

export interface ParsedTodoList {
  tasks: Array<{
    task: string;
    priority: NonNullable<ToDo['priority']>;
  }>;
}

// ---------------------------------------------------------------------------
// Photo-to-tasklist (F-TODO-06): parse a handwritten/whiteboard note into
// discrete task lines. Distinct from ParsedTodoList (natural-language command
// parse) — this is an image OCR parse and carries no priority.
// ---------------------------------------------------------------------------

export interface ParsedTaskList {
  tasks: Array<{
    text: string;
  }>;
}

// ---------------------------------------------------------------------------
// Photo-to-meal-plan (F-TODO-06 owner note): parse a handwritten/whiteboard
// weekly menu into meal-plan entries. `day` is a weekday name the client maps
// onto the currently-displayed week; `type` is the meal slot.
// ---------------------------------------------------------------------------

export type MealPlanSlot = MealPlanItem['type'];

export interface ParsedMealPlan {
  meals: Array<{
    /** Weekday name (Monday…Sunday). Empty/absent when the note has no day column. */
    day?: string;
    type: MealPlanSlot;
    mealName: string;
  }>;
}

export interface ParsedExpense {
  amount?: number;
  merchant?: string;
  category?: string;
  notes?: string;
  error?: string;
}

/**
 * The one-shot "unknown type" natural-language response: a `detectedType`
 * discriminant plus the union of every per-type data field (the loose schema
 * only fills the branch that matches).
 */
export type NaturalLanguageUnknownResponse = {
  detectedType: 'shopping' | 'todo' | 'expense' | 'unclear';
  confidence: number;
} & Partial<ParsedShoppingList> &
  Partial<ParsedTodoList> &
  ParsedExpense;

// ---------------------------------------------------------------------------
// Meals
// ---------------------------------------------------------------------------

export interface MealSuggestionResponse {
  name: string;
  description: string;
  ingredients: { name: string; quantity: string }[];
  instructions: string[];
  recipeUrl: string;
  tags: string[];
  reasoning: string;
}

/**
 * Shape Gemini returns for a generated week. Stores come back as an array
 * (response schemas can't express a dynamically-keyed map) and are normalized
 * into the WeeklyPlan `stores` record afterwards.
 */
export type GeneratedWeeklyPlan = Pick<WeeklyPlan, 'weekLabel' | 'subtitle' | 'meals' | 'items'> & {
  stores?: { key: string; name: string; why?: string }[];
};

// ---------------------------------------------------------------------------
// Grocery list optimisation
// ---------------------------------------------------------------------------

/**
 * Interface for items that can be optimized by AI.
 * Used to normalize grocery items across components.
 * The optional fields allow for flexibility in what data is available
 * for optimization.
 */
export type OptimizableItem = Pick<ShoppingItem, 'id' | 'name'> &
  Partial<Pick<ShoppingItem, 'category' | 'quantity' | 'store'>>;

/** One grocery line read off a receipt photo (`parseGroceryReceipt`). */
export type GroceryItem = Pick<ShoppingItem, 'name' | 'category' | 'quantity' | 'store'>;

// ---------------------------------------------------------------------------
// Habit coaching
// ---------------------------------------------------------------------------

export interface HabitPatternInsight {
  title: string;
  description: string;
  type: 'praise' | 'critique' | 'suggestion';
  relatedHabitId?: string;
}

export interface HabitReorganizationPlan {
  habits: {
    id: string;
    category: string;
    order: number;
  }[];
  reasoning: string;
}

export interface HabitPointAdjustmentSuggestion {
  habitId: string;
  habitTitle: string;
  currentPoints: number;
  suggestedPoints: number;
  reasoning: string;
}

// ---------------------------------------------------------------------------
// Wall display voice commands (docs/plans/wall-display-kiosk.md §4.10)
// ---------------------------------------------------------------------------

export type WallVoiceIntent = 'add_shopping' | 'add_todo' | 'unknown';

export interface WallVoiceCommand {
  /** What the model heard. Always present on the audio path; echoes the input on the text path. */
  transcript: string;
  intent: WallVoiceIntent;
  items?: { name: string; quantity?: string }[];
  /** `due` is 'today' | 'tomorrow' | a yyyy-MM-dd date. */
  todo?: { text: string; assigneeName?: string; due?: string };
}

/** Household context the voice prompt is grounded in. */
export interface WallVoiceContext {
  memberNames: string[];
  /** Grocery catalog names, most-used first; the prompt sends at most 200. */
  catalogNames: string[];
  /** Caller-local yyyy-MM-dd. */
  today: string;
  /** IANA zone, e.g. America/Chicago. */
  timeZone: string;
}
