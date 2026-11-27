# Database Architecture & ERD — Centralized Multi-Branch Retail POS & E-Commerce Platform

## Overview

- **Engine:** PostgreSQL (verified on PostgreSQL 18.6; compatible with managed PostgreSQL 15+)
- **Primary Development Database:** `pos_system`
- **Automated Test Database:** `pos_system_test`
- **Schema:** `public`
- **Migration Runner:** [`database/scripts/migrate.sh`](./scripts/migrate.sh)

```bash
# Create databases, apply all migrations, and run idempotent baseline seeds
./database/scripts/migrate.sh --create-db --db pos_system --seed
./database/scripts/migrate.sh --create-db --db pos_system_test --seed
```

---

## Core Non-Negotiable Invariants Enforced in PostgreSQL

1. **Virtual Online Branch Never Holds Physical Stock:**
   - `sales_channels` enforces `CHECK ((channel_type = 'PHYSICAL_POS' AND stock_location_id IS NOT NULL) OR (channel_type = 'ONLINE' AND stock_location_id IS NULL))`.
   - `v_online_branch_availability` and `v_online_variant_availability` calculate online stock dynamically from enabled physical branches (`BR-01`..`BR-04`), publication precedence (variant > product > category), and safety buffers.
2. **Non-Negative & Consistent Inventory Balances:**
   - `inventory_balances` tracks `on_hand_qty`, `reserved_qty`, `quarantined_qty`, `incoming_qty`, `outgoing_transfer_qty`, and generated `available_qty = on_hand_qty - reserved_qty - quarantined_qty`.
   - `CHECK (on_hand_qty >= reserved_qty + quarantined_qty)` forbids overselling at the database layer.
3. **Append-Only Inventory & Audit History:**
   - Triggers on `inventory_operations`, `inventory_movements`, `audit_events`, and `tax_rate_history` block `UPDATE` and `DELETE` (`SQLSTATE 42501`).
   - `payment_events` blocks `DELETE` and prevents mutating `provider_name`, `provider_event_id`, `event_type`, `signature_verified`, `payload`, or `received_at`.
4. **Concurrency & Deadlock Prevention:**
   - Transactional PL/pgSQL functions (`apply_inventory_movement`, `reserve_stock`, `release_stock_reservation`, `consume_stock_reservation`) always acquire `SELECT ... FOR UPDATE` row locks on `inventory_balances` **before** `stock_reservations`.
5. **No Partial Sales or Unlinked Dispatches:**
   - `pos_sales.inventory_operation_id` is `NOT NULL UNIQUE` referencing `inventory_operations`.
   - `fulfillments` enforces `status NOT IN ('DISPATCHED','DELIVERED') OR inventory_operation_id IS NOT NULL`.
6. **No Ambiguous Barcodes & No Auto-Restock of Damaged Returns:**
   - `variant_barcodes` enforces `UNIQUE (upper(btrim(barcode))) WHERE is_active = true`, while allowing multiple active barcodes per variant.
   - `return_items` enforces `CHECK (item_condition = 'RESELLABLE' OR restock_disposition <> 'RESTOCK_AVAILABLE')`.
7. **Idempotency & Auditability:**
   - Unique `idempotency_key` constraints on `pos_sales`, `orders`, `payments`, `payment_attempts`, `refunds`, `returns`, `inventory_operations`, `stock_reservations`, `fulfillments`, `stock_transfers`, `stock_adjustments`, `stock_receipts`, plus `idempotency_records (scope, idempotency_key)`.
8. **Sales Channel vs. Physical Stock Location Attribution:**
   - `v_channel_revenue_summary` separates sales channel (`POS-BR-01`..`04` vs `ONLINE-STORE`) from physical stock-supplying branch (`order_allocations.stock_location_id`).

---

## Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ user_roles : "assigned"
    roles ||--o{ user_roles : "granted via"
    roles ||--o{ role_permissions : "includes"
    permissions ||--o{ role_permissions : "mapped"
    users ||--o{ branch_assignments : "works at"
    stock_locations ||--o{ branch_assignments : "staffed by"
    users ||--o| customers : "portal account"

    tax_classes ||--o{ tax_rate_history : "rate changes"
    tax_classes ||--o{ products : "default tax"
    categories ||--o{ categories : "parent"
    categories ||--o{ products : "categorizes"
    products ||--o{ product_variants : "has"
    product_variants ||--o{ variant_barcodes : "scanned via"
    product_variants ||--o{ product_prices : "priced by"
    products ||--o{ product_images : "media"

    stock_locations ||--o| sales_channels : "physical POS"
    sales_channels ||--o{ online_listings : "publishes"
    sales_channels ||--o{ online_category_publications : "publishes category"
    online_listings ||--o{ online_listing_sources : "sources from"
    stock_locations ||--o{ online_listing_sources : "fulfills online"
    sales_channels ||--o{ online_stock_buffers : "buffers"

    product_variants ||--o{ inventory_balances : "stocked as"
    stock_locations ||--o{ inventory_balances : "holds"
    inventory_operations ||--o{ inventory_movements : "posts"
    product_variants ||--o{ inventory_movements : "ledger line"
    stock_locations ||--o{ inventory_movements : "location ledger"

    stock_locations ||--o{ registers : "houses"
    registers ||--o{ register_sessions : "shifts"
    register_sessions ||--o{ pos_sales : "processes"
    customers ||--o{ pos_sales : "attached to"
    pos_sales ||--o{ pos_sale_items : "lines"
    inventory_operations ||--|| pos_sales : "deducts"

    customers ||--o{ customer_contacts : "contacts"
    customers ||--o{ customer_addresses : "addresses"
    customers ||--o{ orders : "places"
    sales_channels ||--o{ orders : "online channel"
    orders ||--o{ order_items : "lines"
    order_items ||--o{ order_allocations : "split across branches"
    stock_locations ||--o{ order_allocations : "allocates"
    order_allocations ||--o{ stock_reservations : "reserves"
    orders ||--o{ fulfillments : "dispatched via"
    fulfillments ||--o{ fulfillment_items : "ships"
    inventory_operations ||--o| fulfillments : "consumes stock"

    stock_transfers ||--o{ stock_transfer_items : "moves"
    stock_counts ||--o{ stock_count_items : "counts"
    stock_adjustments ||--o{ stock_adjustment_items : "adjusts"
    stock_receipts ||--o{ stock_receipt_items : "receives"

    pos_sales ||--o{ payments : "paid by"
    orders ||--o{ payments : "paid by"
    orders ||--o{ payment_attempts : "checkout attempts"
    payment_attempts ||--o{ payment_events : "webhooks"
    pos_sales ||--o{ returns : "returned"
    orders ||--o{ returns : "returned"
    returns ||--o{ return_items : "items"
    payments ||--o{ refunds : "refunded via"
```
