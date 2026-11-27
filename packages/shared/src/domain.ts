export type ChannelType = 'PHYSICAL_POS' | 'ONLINE';

export type LocationType = 'PHYSICAL_BRANCH' | 'WAREHOUSE';

export type MovementType =
  | 'OPENING_BALANCE'
  | 'POS_SALE'
  | 'ONLINE_FULFILLMENT'
  | 'CUSTOMER_RETURN'
  | 'SUPPLIER_RECEIPT'
  | 'TRANSFER_DISPATCH'
  | 'TRANSFER_RECEIPT'
  | 'MANUAL_ADJUSTMENT'
  | 'DAMAGED_MERCHANDISE'
  | 'STOCKTAKE_CORRECTION'
  | 'QUARANTINE_IN'
  | 'QUARANTINE_OUT';

export type OrderStatus =
  | 'ORDER_RECEIVED'
  | 'PAYMENT_PENDING'
  | 'PAYMENT_CONFIRMED'
  | 'STOCK_RESERVED'
  | 'PICKING'
  | 'PACKING'
  | 'READY_FOR_DISPATCH'
  | 'PARTIALLY_DISPATCHED'
  | 'DISPATCHED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'RETURNED'
  | 'RECONCILIATION_REQUIRED';

export type FulfillmentStatus =
  | 'PICKING'
  | 'PACKING'
  | 'READY_FOR_DISPATCH'
  | 'DISPATCHED'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentMethod =
  | 'CASH'
  | 'CARD_TERMINAL'
  | 'ONLINE_CARD'
  | 'ONLINE_WALLET'
  | 'BANK_TRANSFER'
  | 'STORE_CREDIT';

export const PRODUCT_STATUSES = ['DRAFT', 'ACTIVE', 'DISCONTINUED', 'ARCHIVED'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export const VARIANT_STATUSES = ['ACTIVE', 'INACTIVE', 'DISCONTINUED'] as const;
export type VariantStatus = (typeof VARIANT_STATUSES)[number];

export const BARCODE_TYPES = [
  'MANUFACTURER_EAN13',
  'MANUFACTURER_UPC',
  'MANUFACTURER_CODE128',
  'INTERNAL_CODE128',
  'INTERNAL_EAN13',
  'QR',
  'OTHER',
] as const;
export type BarcodeType = (typeof BARCODE_TYPES)[number];

export const RECEIPT_TYPES = ['SUPPLIER_RECEIPT', 'OPENING_BALANCE', 'TRANSFER_RECEIPT'] as const;
export type ReceiptType = (typeof RECEIPT_TYPES)[number];

export const ADJUSTMENT_TYPES = [
  'MANUAL_CORRECTION',
  'DAMAGED_MERCHANDISE',
  'SHRINKAGE',
  'FOUND_STOCK',
  'QUARANTINE_IN',
  'QUARANTINE_OUT',
  'TRANSFER_DISCREPANCY_RESOLUTION',
] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export const ADJUSTMENT_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'REJECTED',
] as const;
export type AdjustmentStatus = (typeof ADJUSTMENT_STATUSES)[number];

export const RETURN_CONDITIONS = [
  'RESELLABLE',
  'DAMAGED',
  'DEFECTIVE',
  'OPENED_INSPECTION',
] as const;
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number];

export const RESTOCK_DISPOSITIONS = [
  'RESTOCK_AVAILABLE',
  'QUARANTINE',
  'WRITE_OFF',
] as const;
export type RestockDisposition = (typeof RESTOCK_DISPOSITIONS)[number];

export const POS_PAYMENT_METHODS = ['CASH', 'CARD_TERMINAL', 'STORE_CREDIT'] as const;
export type PosPaymentMethod = (typeof POS_PAYMENT_METHODS)[number];

export const REFUND_METHODS = [
  'CASH',
  'ORIGINAL_PAYMENT_METHOD',
  'CARD_TERMINAL',
  'BANK_TRANSFER',
  'STORE_CREDIT',
] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];
