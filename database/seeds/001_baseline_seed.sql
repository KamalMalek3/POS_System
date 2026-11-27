-- 001_baseline_seed.sql
-- Idempotent baseline seed data: tax classes, system settings, 4 physical branches,
-- 5 sales channels (4 physical POS + Virtual Branch 5 Online Store), registers, and RBAC roles/permissions.

-- ============================================================================
-- TAX CLASSES & SYSTEM SETTINGS
-- ============================================================================

INSERT INTO public.tax_classes (code, name, rate, is_default, is_active)
VALUES
    ('STANDARD',   'Standard Sales Tax (11%)', 0.1100, true,  true),
    ('EXEMPT',     'Tax Exempt',               0.0000, false, true),
    ('ZERO_RATED', 'Zero-Rated Tax',           0.0000, false, true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.system_settings (key, value_json, description)
VALUES
    ('default_currency',               '"USD"'::jsonb,                                    'Default ISO-4217 currency code for catalog and sales'),
    ('default_tax_class_code',         '"STANDARD"'::jsonb,                               'Default tax class applied to new products'),
    ('online_reservation_ttl_minutes', '15'::jsonb,                                       'Default TTL for unpaid online checkout stock reservations'),
    ('stock_count_default_policy',     '"SNAPSHOT_WITH_DELTA_RECONCILIATION"'::jsonb,     'Default concurrency policy for physical stocktakes'),
    ('allow_guest_checkout',           'true'::jsonb,                                     'Whether anonymous guest checkout is permitted online'),
    ('allow_mixed_pos_payments',       'true'::jsonb,                                     'Whether split cash/card tender is enabled at POS')
ON CONFLICT (key) DO NOTHING;

-- ============================================================================
-- 4 PHYSICAL BRANCHES & 5 SALES CHANNELS
-- ============================================================================

INSERT INTO public.stock_locations (
    code, name, location_type, country_code, timezone, is_active, online_fulfillment_enabled, online_priority
)
VALUES
    ('BR-01', 'Branch 1', 'PHYSICAL_BRANCH', 'US', 'UTC', true, true, 10),
    ('BR-02', 'Branch 2', 'PHYSICAL_BRANCH', 'US', 'UTC', true, true, 20),
    ('BR-03', 'Branch 3', 'PHYSICAL_BRANCH', 'US', 'UTC', true, true, 30),
    ('BR-04', 'Branch 4', 'PHYSICAL_BRANCH', 'US', 'UTC', true, true, 40)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.sales_channels (code, name, channel_type, stock_location_id, is_active)
VALUES
    ('POS-BR-01',    'Branch 1 Physical POS',   'PHYSICAL_POS', (SELECT id FROM public.stock_locations WHERE code = 'BR-01'), true),
    ('POS-BR-02',    'Branch 2 Physical POS',   'PHYSICAL_POS', (SELECT id FROM public.stock_locations WHERE code = 'BR-02'), true),
    ('POS-BR-03',    'Branch 3 Physical POS',   'PHYSICAL_POS', (SELECT id FROM public.stock_locations WHERE code = 'BR-03'), true),
    ('POS-BR-04',    'Branch 4 Physical POS',   'PHYSICAL_POS', (SELECT id FROM public.stock_locations WHERE code = 'BR-04'), true),
    ('ONLINE-STORE', 'Branch 5 — Online Store', 'ONLINE',       NULL,                                                      true)
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- DEFAULT POS REGISTERS (ONE PER PHYSICAL BRANCH)
-- ============================================================================

INSERT INTO public.registers (stock_location_id, code, name, is_active)
VALUES
    ((SELECT id FROM public.stock_locations WHERE code = 'BR-01'), 'REG-BR01-01', 'Branch 1 Main Register', true),
    ((SELECT id FROM public.stock_locations WHERE code = 'BR-02'), 'REG-BR02-01', 'Branch 2 Main Register', true),
    ((SELECT id FROM public.stock_locations WHERE code = 'BR-03'), 'REG-BR03-01', 'Branch 3 Main Register', true),
    ((SELECT id FROM public.stock_locations WHERE code = 'BR-04'), 'REG-BR04-01', 'Branch 4 Main Register', true)
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- RBAC ROLES & PERMISSIONS
-- ============================================================================

INSERT INTO public.roles (code, name, description, is_system)
VALUES
    ('CASHIER',         'Cashier',         'POS checkout, permitted returns, customer lookup, own shift operations', true),
    ('BRANCH_MANAGER',  'Branch Manager',  'Branch inventory, staff supervision, transfers, permitted discounts, stocktakes', true),
    ('ACCOUNTANT',      'Accountant',      'Consolidated reporting, reconciliation, financial exports, approved adjustments, tax review', true),
    ('ADMINISTRATOR',   'Administrator',   'Full catalog, pricing, online publication, user management, tax & system configuration', true),
    ('ONLINE_CUSTOMER', 'Online Customer', 'Personal storefront account, orders, addresses, and permitted returns', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.permissions (code, module, description)
VALUES
    -- POS
    ('pos.sale.create',          'pos',               'Create and complete POS sales'),
    ('pos.sale.read',            'pos',               'View POS sales and transaction history'),
    ('pos.sale.void',            'pos',               'Void POS sales with authorization'),
    ('pos.discount.apply',       'pos',               'Apply permitted discounts at POS'),
    ('pos.discount.override',    'pos',               'Approve above-limit POS discounts'),
    ('pos.return.create',        'pos',               'Process customer returns and exchanges at POS'),
    ('pos.receipt.reprint',      'pos',               'Reprint POS sale receipts'),
    ('pos.shift.manage_own',     'pos',               'Open and close own register shift'),
    ('pos.shift.reconcile',      'pos',               'Reconcile register sessions and cash variances'),
    -- Inventory & Operations
    ('inventory.read',           'inventory',         'View branch and cross-branch inventory balances'),
    ('inventory.receive',        'inventory',         'Receive supplier shipments and opening stock'),
    ('inventory.adjust.request', 'inventory',         'Create draft stock adjustment requests'),
    ('inventory.adjust.approve', 'inventory',         'Approve and post stock adjustments'),
    ('transfers.request',        'transfers',         'Create branch stock transfer requests'),
    ('transfers.approve',        'transfers',         'Approve branch stock transfers'),
    ('transfers.dispatch',       'transfers',         'Pick and dispatch approved transfers'),
    ('transfers.receive',        'transfers',         'Receive incoming branch transfers'),
    ('stock_counts.conduct',     'stock_counts',      'Conduct physical stock counts'),
    ('stock_counts.approve',     'stock_counts',      'Approve and reconcile physical stock counts'),
    -- Catalog, Pricing & Online Publishing
    ('catalog.read',             'catalog',           'Read product catalog, variants, and barcodes'),
    ('catalog.manage',           'catalog',           'Create and edit categories, products, variants, and barcodes'),
    ('pricing.manage',           'pricing',           'Manage product and channel pricing'),
    ('online_publishing.manage', 'online_publishing', 'Control online product publication, source branches, and buffers'),
    -- Online Fulfillment
    ('fulfillment.read',         'fulfillment',       'View online orders and branch allocations'),
    ('fulfillment.process',      'fulfillment',       'Pick, pack, and dispatch online order fulfillments'),
    -- Customers
    ('customers.read',           'customers',         'Search and view customer profiles and purchase history'),
    ('customers.write',          'customers',         'Create and update customer records'),
    ('customers.merge',          'customers',         'Merge duplicate customer records'),
    -- Accounting, Tax & Admin
    ('reports.branch.read',      'accounting',        'View branch-scoped operational and sales reports'),
    ('reports.consolidated.read','accounting',        'View consolidated multi-branch & online financial reports'),
    ('reports.export',           'accounting',        'Export financial and stocktake reports to CSV/Excel'),
    ('tax.configure',            'tax',               'Configure tax classes and rates'),
    ('users.manage',             'users',             'Manage staff users, roles, and branch assignments'),
    ('system.configure',         'system',            'Manage system settings and registers'),
    ('audit.read',               'audit',             'Inspect inventory movement ledger and audit trails'),
    -- Online Customer Self-Service
    ('account.profile.manage',   'account',           'Manage own online customer profile and addresses'),
    ('account.orders.read',      'account',           'View own online and in-store order history'),
    ('account.returns.request',  'account',           'Request returns on eligible online orders')
ON CONFLICT (code) DO NOTHING;

-- Map permissions to roles idempotently.
WITH role_perm_map(role_code, perm_code) AS (
    VALUES
        -- CASHIER
        ('CASHIER', 'pos.sale.create'),
        ('CASHIER', 'pos.sale.read'),
        ('CASHIER', 'pos.discount.apply'),
        ('CASHIER', 'pos.return.create'),
        ('CASHIER', 'pos.receipt.reprint'),
        ('CASHIER', 'pos.shift.manage_own'),
        ('CASHIER', 'inventory.read'),
        ('CASHIER', 'catalog.read'),
        ('CASHIER', 'customers.read'),
        ('CASHIER', 'customers.write'),

        -- BRANCH_MANAGER
        ('BRANCH_MANAGER', 'pos.sale.create'),
        ('BRANCH_MANAGER', 'pos.sale.read'),
        ('BRANCH_MANAGER', 'pos.sale.void'),
        ('BRANCH_MANAGER', 'pos.discount.apply'),
        ('BRANCH_MANAGER', 'pos.discount.override'),
        ('BRANCH_MANAGER', 'pos.return.create'),
        ('BRANCH_MANAGER', 'pos.receipt.reprint'),
        ('BRANCH_MANAGER', 'pos.shift.manage_own'),
        ('BRANCH_MANAGER', 'pos.shift.reconcile'),
        ('BRANCH_MANAGER', 'inventory.read'),
        ('BRANCH_MANAGER', 'inventory.receive'),
        ('BRANCH_MANAGER', 'inventory.adjust.request'),
        ('BRANCH_MANAGER', 'transfers.request'),
        ('BRANCH_MANAGER', 'transfers.dispatch'),
        ('BRANCH_MANAGER', 'transfers.receive'),
        ('BRANCH_MANAGER', 'stock_counts.conduct'),
        ('BRANCH_MANAGER', 'catalog.read'),
        ('BRANCH_MANAGER', 'fulfillment.read'),
        ('BRANCH_MANAGER', 'fulfillment.process'),
        ('BRANCH_MANAGER', 'customers.read'),
        ('BRANCH_MANAGER', 'customers.write'),
        ('BRANCH_MANAGER', 'reports.branch.read'),

        -- ACCOUNTANT
        ('ACCOUNTANT', 'pos.sale.read'),
        ('ACCOUNTANT', 'pos.shift.reconcile'),
        ('ACCOUNTANT', 'inventory.read'),
        ('ACCOUNTANT', 'inventory.adjust.approve'),
        ('ACCOUNTANT', 'stock_counts.approve'),
        ('ACCOUNTANT', 'catalog.read'),
        ('ACCOUNTANT', 'fulfillment.read'),
        ('ACCOUNTANT', 'customers.read'),
        ('ACCOUNTANT', 'reports.branch.read'),
        ('ACCOUNTANT', 'reports.consolidated.read'),
        ('ACCOUNTANT', 'reports.export'),
        ('ACCOUNTANT', 'audit.read'),

        -- ONLINE_CUSTOMER
        ('ONLINE_CUSTOMER', 'account.profile.manage'),
        ('ONLINE_CUSTOMER', 'account.orders.read'),
        ('ONLINE_CUSTOMER', 'account.returns.request')
)
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM role_perm_map m
  JOIN public.roles r ON r.code = m.role_code
  JOIN public.permissions p ON p.code = m.perm_code
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ADMINISTRATOR receives every permission.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM public.roles r
  CROSS JOIN public.permissions p
 WHERE r.code = 'ADMINISTRATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;
