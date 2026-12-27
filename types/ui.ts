import type { Transaction } from '@/types/schema';

/** A reviewable capture row, before it becomes a `Transaction`. */
export type ParsedTransaction = Pick<
  Transaction,
  | 'id'
  | 'merchant'
  | 'amount'
  | 'category'
  | 'date'
  | 'relatedHabitIds'
  | 'store'
  | 'accountId'
  | 'creditPayment'
  // Shared by every row split from ONE receipt (F-DASH-04); carried onto each
  // resulting `Transaction.receiptGroupId`.
  | 'receiptGroupId'
  // The bank's verbatim row text from a statement-scan capture.
  | 'bankDescriptor'
> & {
  selected: boolean;
};
