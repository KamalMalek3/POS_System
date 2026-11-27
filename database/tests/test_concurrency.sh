#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MIGRATE_SCRIPT="${SCRIPT_DIR}/../scripts/migrate.sh"

PGHOST="${PGHOST:-localhost}"
PGPORT="${PGPORT:-5432}"
PGUSER="${PGUSER:-postgres}"
PGPASSWORD="${PGPASSWORD:-postgres}"
TEST_DB="${PGTESTDATABASE:-pos_system_test}"

export PGPASSWORD

psql_test() {
    psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$TEST_DB" -v ON_ERROR_STOP=1 "$@"
}

echo "Preparing concurrency test fixture in '${TEST_DB}'..."
FIXTURE_IDS="$(psql_test -At -c "
WITH u AS (
    INSERT INTO public.users (email, username, password_hash, full_name, user_type)
    VALUES ('conc.cashier@pos.local', 'conc_cashier', 'argon2id_test_hash', 'Concurrency Cashier', 'STAFF')
    RETURNING id
),
cat AS (
    INSERT INTO public.categories (code, slug, name)
    VALUES ('CONC-CAT', 'conc-cat', 'Concurrency Cat')
    RETURNING id
),
prod AS (
    INSERT INTO public.products (internal_code, slug, name, category_id, tax_class_id, default_cost, default_retail_price, status, created_by)
    SELECT 'PRD-CONC', 'prd-conc', 'Concurrency Hoodie', cat.id, tc.id, 10.00, 40.00, 'ACTIVE', u.id
      FROM cat, u, public.tax_classes tc WHERE tc.code = 'STANDARD'
    RETURNING id
),
var AS (
    INSERT INTO public.product_variants (product_id, sku, size, color, cost_price, retail_price, status)
    SELECT prod.id, 'SKU-CONC-1', 'M', 'Black', 10.00, 40.00, 'ACTIVE' FROM prod
    RETURNING id
),
op AS (
    INSERT INTO public.inventory_operations (operation_type, reference_type, idempotency_key, actor_user_id)
    SELECT 'OPENING_BALANCE', 'conc_seed', 'op-conc-open', u.id FROM u
    RETURNING id
),
bal AS (
    SELECT public.apply_inventory_movement(
        op.id, var.id, sl.id, 'OPENING_BALANCE', 1, 0, 0, 10.00, 'conc_seed', NULL, u.id, 'USER'
    ) AS mov_id, sl.id AS br2_id
      FROM op, var, u, public.stock_locations sl
     WHERE sl.code = 'BR-02'
),
cust AS (
    INSERT INTO public.customers (customer_code, first_name, last_name, primary_email)
    VALUES ('CUST-CONC-1', 'Race', 'Buyer', 'race.buyer@example.com')
    RETURNING id
),
ord AS (
    INSERT INTO public.orders (
        order_number, sales_channel_id, customer_id, status, payment_status, fulfillment_status,
        subtotal_amount, tax_amount, total_amount, shipping_address_snapshot, idempotency_key
    )
    SELECT 'ORD-CONC-1', sc.id, cust.id, 'PAYMENT_PENDING', 'PENDING', 'UNFULFILLED',
           40.00, 4.40, 44.40, '{\"city\":\"Test\"}'::jsonb, 'idem-conc-ord'
      FROM cust, public.sales_channels sc WHERE sc.code = 'ONLINE-STORE'
    RETURNING id
),
oi AS (
    INSERT INTO public.order_items (
        order_id, variant_id, sku_snapshot, product_name_snapshot, variant_label_snapshot,
        quantity, unit_price, unit_cost_snapshot, tax_rate_snapshot, tax_amount, line_total
    )
    SELECT ord.id, var.id, 'SKU-CONC-1', 'Concurrency Hoodie', 'Black / M',
           1, 40.00, 10.00, 0.1100, 4.40, 44.40
      FROM ord, var
    RETURNING id
)
SELECT u.id || '|' || var.id || '|' || bal.br2_id || '|' || ord.id || '|' || oi.id
  FROM u, var, bal, ord, oi;
")"

IFS='|' read -r USER_ID VARIANT_ID BR2_ID ORDER_ID ORDER_ITEM_ID <<< "$FIXTURE_IDS"

TMP_A="$(mktemp)"
TMP_B="$(mktemp)"
trap 'rm -f "$TMP_A" "$TMP_B"' EXIT

echo "Launching simultaneous POS sale deduction and Online reservation against 1 final unit at BR-02..."

set +e
(
    psql_test -c "
        BEGIN;
        SELECT pg_sleep(0.05);
        WITH op AS (
            INSERT INTO public.inventory_operations (operation_type, reference_type, idempotency_key, actor_user_id)
            VALUES ('POS_SALE', 'pos_sale', 'op-conc-pos', '${USER_ID}')
            RETURNING id
        )
        SELECT public.apply_inventory_movement(
            op.id, '${VARIANT_ID}', '${BR2_ID}', 'POS_SALE', -1, 0, 0, NULL, 'pos_sale', NULL, '${USER_ID}', 'USER'
        ) FROM op;
        COMMIT;
    " >"$TMP_A" 2>&1
) &
PID_A=$!

(
    psql_test -c "
        BEGIN;
        SELECT pg_sleep(0.05);
        SELECT public.reserve_stock(
            '${ORDER_ID}', '${ORDER_ITEM_ID}', NULL, '${VARIANT_ID}', '${BR2_ID}', 1, now() + interval '15 min', 'idem-conc-res'
        );
        COMMIT;
    " >"$TMP_B" 2>&1
) &
PID_B=$!

wait "$PID_A"
RC_A=$?
wait "$PID_B"
RC_B=$?
set -e

echo "  Session A (POS sale) exit=${RC_A}"
echo "  Session B (Online reserve) exit=${RC_B}"

if ! { [[ "$RC_A" -eq 0 && "$RC_B" -ne 0 ]] || [[ "$RC_A" -ne 0 && "$RC_B" -eq 0 ]]; }; then
    echo "CONCURRENCY TEST FAILED: expected exactly 1 winner and 1 loser!" >&2
    echo "--- Session A output ---" >&2
    cat "$TMP_A" >&2
    echo "--- Session B output ---" >&2
    cat "$TMP_B" >&2
    exit 1
fi

if [[ "$RC_A" -ne 0 ]] && ! grep -q "INSUFFICIENT_AVAILABLE_STOCK" "$TMP_A"; then
    echo "Session A failed with unexpected error:" >&2
    cat "$TMP_A" >&2
    exit 1
fi
if [[ "$RC_B" -ne 0 ]] && ! grep -q "INSUFFICIENT_AVAILABLE_STOCK" "$TMP_B"; then
    echo "Session B failed with unexpected error:" >&2
    cat "$TMP_B" >&2
    exit 1
fi

FINAL_BAL="$(psql_test -At -c "
SELECT on_hand_qty || '|' || reserved_qty || '|' || available_qty
  FROM public.inventory_balances
 WHERE variant_id = '${VARIANT_ID}' AND stock_location_id = '${BR2_ID}';
")"

IFS='|' read -r ON_HAND RESERVED AVAILABLE <<< "$FINAL_BAL"
echo "  Final balance: on_hand=${ON_HAND}, reserved=${RESERVED}, available=${AVAILABLE}"

if [[ "$AVAILABLE" -ne 0 ]] || ! { [[ "$ON_HAND" -eq 0 && "$RESERVED" -eq 0 ]] || [[ "$ON_HAND" -eq 1 && "$RESERVED" -eq 1 ]]; }; then
    echo "CONCURRENCY TEST FAILED: invalid final inventory state ${FINAL_BAL}" >&2
    exit 1
fi

echo "Resetting '${TEST_DB}' to clean migrated & seeded state..."
psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -q -c "DROP DATABASE \"${TEST_DB}\";"
"$MIGRATE_SCRIPT" --create-db --db "$TEST_DB" --seed >/dev/null

echo "CONCURRENCY TEST PASSED"
