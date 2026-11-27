export const ROLE_CODES = [
  'CASHIER',
  'BRANCH_MANAGER',
  'ACCOUNTANT',
  'ADMINISTRATOR',
  'ONLINE_CUSTOMER',
] as const;

export type RoleCode = (typeof ROLE_CODES)[number];

export const PERMISSION_CODES = [
  // POS
  'pos.sale.create',
  'pos.sale.read',
  'pos.sale.void',
  'pos.discount.apply',
  'pos.discount.override',
  'pos.return.create',
  'pos.receipt.reprint',
  'pos.shift.manage_own',
  'pos.shift.reconcile',
  // Inventory & Operations
  'inventory.read',
  'inventory.receive',
  'inventory.adjust.request',
  'inventory.adjust.approve',
  'transfers.request',
  'transfers.approve',
  'transfers.dispatch',
  'transfers.receive',
  'stock_counts.conduct',
  'stock_counts.approve',
  // Catalog, Pricing & Online Publishing
  'catalog.read',
  'catalog.manage',
  'pricing.manage',
  'online_publishing.manage',
  // Online Fulfillment
  'fulfillment.read',
  'fulfillment.process',
  // Customers
  'customers.read',
  'customers.write',
  'customers.merge',
  // Accounting, Tax & Admin
  'reports.branch.read',
  'reports.consolidated.read',
  'reports.export',
  'tax.configure',
  'users.manage',
  'system.configure',
  'audit.read',
  // Online Customer Self-Service
  'account.profile.manage',
  'account.orders.read',
  'account.returns.request',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

export const USER_TYPES = ['STAFF', 'CUSTOMER'] as const;

export type UserType = (typeof USER_TYPES)[number];
