-- 006_inventory_functions_and_views.sql
-- Concurrency-safe inventory posting functions (consistent lock ordering:
-- inventory_balances BEFORE stock_reservations) and analytical / online views.

-- ============================================================================
-- TRANSACTIONAL INVENTORY FUNCTIONS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.apply_inventory_movement(
    p_operation_id          UUID,
    p_variant_id            UUID,
    p_stock_location_id     UUID,
    p_movement_type         TEXT,
    p_qty_delta             INT,
    p_reserved_delta        INT DEFAULT 0,
    p_quarantined_delta     INT DEFAULT 0,
    p_unit_cost             NUMERIC DEFAULT NULL,
    p_source_reference_type TEXT DEFAULT NULL,
    p_source_reference_id   UUID DEFAULT NULL,
    p_actor_user_id         UUID DEFAULT NULL,
    p_actor_type            TEXT DEFAULT 'USER',
    p_approval_reference    TEXT DEFAULT NULL,
    p_reason                TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    v_bal           public.inventory_balances%ROWTYPE;
    v_new_on_hand   INT;
    v_new_reserved  INT;
    v_new_quar      INT;
    v_new_available INT;
    v_movement_id   UUID;
BEGIN
    IF p_qty_delta = 0 AND p_reserved_delta = 0 AND p_quarantined_delta = 0 THEN
        RAISE EXCEPTION 'ZERO_DELTA_MOVEMENT: At least one quantity delta must be non-zero'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.inventory_balances (variant_id, stock_location_id)
    VALUES (p_variant_id, p_stock_location_id)
    ON CONFLICT (variant_id, stock_location_id) DO NOTHING;

    SELECT *
      INTO v_bal
      FROM public.inventory_balances
     WHERE variant_id = p_variant_id
       AND stock_location_id = p_stock_location_id
       FOR UPDATE;

    v_new_on_hand   := v_bal.on_hand_qty + p_qty_delta;
    v_new_reserved  := v_bal.reserved_qty + p_reserved_delta;
    v_new_quar      := v_bal.quarantined_qty + p_quarantined_delta;
    v_new_available := v_new_on_hand - v_new_reserved - v_new_quar;

    IF v_new_on_hand < 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_ON_HAND_STOCK: variant %, location %, on_hand %, delta %',
            p_variant_id, p_stock_location_id, v_bal.on_hand_qty, p_qty_delta
            USING ERRCODE = 'P0001';
    END IF;

    IF v_new_reserved < 0 THEN
        RAISE EXCEPTION 'NEGATIVE_RESERVED_STOCK: variant %, location %, reserved %, delta %',
            p_variant_id, p_stock_location_id, v_bal.reserved_qty, p_reserved_delta
            USING ERRCODE = 'P0001';
    END IF;

    IF v_new_quar < 0 THEN
        RAISE EXCEPTION 'NEGATIVE_QUARANTINED_STOCK: variant %, location %, quarantined %, delta %',
            p_variant_id, p_stock_location_id, v_bal.quarantined_qty, p_quarantined_delta
            USING ERRCODE = 'P0001';
    END IF;

    IF v_new_available < 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_AVAILABLE_STOCK: variant %, location %, available %, resulting available %',
            p_variant_id, p_stock_location_id, v_bal.available_qty, v_new_available
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.inventory_balances
       SET on_hand_qty     = v_new_on_hand,
           reserved_qty    = v_new_reserved,
           quarantined_qty = v_new_quar,
           version         = version + 1
     WHERE id = v_bal.id;

    INSERT INTO public.inventory_movements (
        operation_id,
        variant_id,
        stock_location_id,
        movement_type,
        qty_delta,
        reserved_delta,
        quarantined_delta,
        on_hand_after,
        reserved_after,
        quarantined_after,
        available_after,
        unit_cost,
        source_reference_type,
        source_reference_id,
        actor_user_id,
        actor_type,
        approval_reference,
        reason
    )
    VALUES (
        p_operation_id,
        p_variant_id,
        p_stock_location_id,
        p_movement_type,
        p_qty_delta,
        p_reserved_delta,
        p_quarantined_delta,
        v_new_on_hand,
        v_new_reserved,
        v_new_quar,
        v_new_available,
        p_unit_cost,
        p_source_reference_type,
        p_source_reference_id,
        p_actor_user_id,
        p_actor_type,
        p_approval_reference,
        p_reason
    )
    RETURNING id INTO v_movement_id;

    RETURN v_movement_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reserve_stock(
    p_order_id            UUID,
    p_order_item_id       UUID,
    p_order_allocation_id UUID,
    p_variant_id          UUID,
    p_stock_location_id   UUID,
    p_quantity            INT,
    p_expires_at          TIMESTAMPTZ DEFAULT NULL,
    p_idempotency_key     TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    v_existing_id UUID;
    v_bal         public.inventory_balances%ROWTYPE;
    v_res_id      UUID;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'INVALID_RESERVATION_QTY: quantity must be positive'
            USING ERRCODE = '22023';
    END IF;

    IF p_idempotency_key IS NOT NULL THEN
        SELECT id INTO v_existing_id
          FROM public.stock_reservations
         WHERE idempotency_key = p_idempotency_key;

        IF v_existing_id IS NOT NULL THEN
            RETURN v_existing_id;
        END IF;
    END IF;

    INSERT INTO public.inventory_balances (variant_id, stock_location_id)
    VALUES (p_variant_id, p_stock_location_id)
    ON CONFLICT (variant_id, stock_location_id) DO NOTHING;

    SELECT *
      INTO v_bal
      FROM public.inventory_balances
     WHERE variant_id = p_variant_id
       AND stock_location_id = p_stock_location_id
       FOR UPDATE;

    IF v_bal.available_qty < p_quantity THEN
        RAISE EXCEPTION 'INSUFFICIENT_AVAILABLE_STOCK: variant %, location %, available %, requested %',
            p_variant_id, p_stock_location_id, v_bal.available_qty, p_quantity
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.inventory_balances
       SET reserved_qty = reserved_qty + p_quantity,
           version      = version + 1
     WHERE id = v_bal.id;

    INSERT INTO public.stock_reservations (
        order_id,
        order_item_id,
        order_allocation_id,
        variant_id,
        stock_location_id,
        quantity,
        status,
        expires_at,
        idempotency_key
    )
    VALUES (
        p_order_id,
        p_order_item_id,
        p_order_allocation_id,
        p_variant_id,
        p_stock_location_id,
        p_quantity,
        'ACTIVE',
        p_expires_at,
        p_idempotency_key
    )
    RETURNING id INTO v_res_id;

    RETURN v_res_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_stock_reservation(
    p_reservation_id UUID,
    p_new_status     TEXT DEFAULT 'RELEASED',
    p_reason         TEXT DEFAULT NULL
)
RETURNS INT
LANGUAGE plpgsql
AS $$
DECLARE
    v_variant_id  UUID;
    v_location_id UUID;
    v_res         public.stock_reservations%ROWTYPE;
    v_bal         public.inventory_balances%ROWTYPE;
    v_release_qty INT;
BEGIN
    IF p_new_status NOT IN ('RELEASED', 'EXPIRED') THEN
        RAISE EXCEPTION 'INVALID_RELEASE_STATUS: %', p_new_status
            USING ERRCODE = '22023';
    END IF;

    SELECT variant_id, stock_location_id
      INTO v_variant_id, v_location_id
      FROM public.stock_reservations
     WHERE id = p_reservation_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RESERVATION_NOT_FOUND: %', p_reservation_id
            USING ERRCODE = 'P0002';
    END IF;

    -- Lock inventory_balances FIRST, then stock_reservations (consistent lock order).
    SELECT *
      INTO v_bal
      FROM public.inventory_balances
     WHERE variant_id = v_variant_id
       AND stock_location_id = v_location_id
       FOR UPDATE;

    SELECT *
      INTO v_res
      FROM public.stock_reservations
     WHERE id = p_reservation_id
       FOR UPDATE;

    v_release_qty := v_res.active_qty;

    IF v_release_qty = 0 THEN
        RETURN 0;
    END IF;

    IF v_bal.reserved_qty < v_release_qty THEN
        RAISE EXCEPTION 'NEGATIVE_RESERVED_STOCK: reservation %, balance reserved %, releasing %',
            p_reservation_id, v_bal.reserved_qty, v_release_qty
            USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.inventory_balances
       SET reserved_qty = reserved_qty - v_release_qty,
           version      = version + 1
     WHERE id = v_bal.id;

    UPDATE public.stock_reservations
       SET released_qty   = released_qty + v_release_qty,
           status         = p_new_status,
           released_at    = now(),
           release_reason = COALESCE(p_reason, release_reason)
     WHERE id = v_res.id;

    RETURN v_release_qty;
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_stock_reservation(
    p_reservation_id UUID,
    p_operation_id   UUID,
    p_consume_qty    INT,
    p_fulfillment_id UUID,
    p_actor_user_id  UUID DEFAULT NULL,
    p_actor_type     TEXT DEFAULT 'USER'
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    v_variant_id  UUID;
    v_location_id UUID;
    v_res         public.stock_reservations%ROWTYPE;
    v_bal         public.inventory_balances%ROWTYPE;
    v_new_cons    INT;
    v_new_status  TEXT;
    v_movement_id UUID;
BEGIN
    IF p_consume_qty IS NULL OR p_consume_qty <= 0 THEN
        RAISE EXCEPTION 'INVALID_CONSUME_QTY: consume quantity must be positive'
            USING ERRCODE = '22023';
    END IF;

    SELECT variant_id, stock_location_id
      INTO v_variant_id, v_location_id
      FROM public.stock_reservations
     WHERE id = p_reservation_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RESERVATION_NOT_FOUND: %', p_reservation_id
            USING ERRCODE = 'P0002';
    END IF;

    -- Lock inventory_balances FIRST, then stock_reservations (consistent lock order).
    SELECT *
      INTO v_bal
      FROM public.inventory_balances
     WHERE variant_id = v_variant_id
       AND stock_location_id = v_location_id
       FOR UPDATE;

    SELECT *
      INTO v_res
      FROM public.stock_reservations
     WHERE id = p_reservation_id
       FOR UPDATE;

    IF v_res.active_qty < p_consume_qty THEN
        RAISE EXCEPTION 'INSUFFICIENT_ACTIVE_RESERVATION: reservation %, active %, requested %',
            p_reservation_id, v_res.active_qty, p_consume_qty
            USING ERRCODE = 'P0001';
    END IF;

    v_new_cons := v_res.consumed_qty + p_consume_qty;
    IF v_new_cons + v_res.released_qty = v_res.quantity THEN
        v_new_status := 'CONSUMED';
    ELSE
        v_new_status := 'PARTIALLY_CONSUMED';
    END IF;

    UPDATE public.stock_reservations
       SET consumed_qty = v_new_cons,
           status       = v_new_status,
           consumed_at  = CASE WHEN v_new_status = 'CONSUMED' THEN now() ELSE consumed_at END
     WHERE id = v_res.id;

    v_movement_id := public.apply_inventory_movement(
        p_operation_id          => p_operation_id,
        p_variant_id            => v_res.variant_id,
        p_stock_location_id     => v_res.stock_location_id,
        p_movement_type         => 'ONLINE_FULFILLMENT',
        p_qty_delta             => -p_consume_qty,
        p_reserved_delta        => -p_consume_qty,
        p_quarantined_delta     => 0,
        p_unit_cost             => NULL,
        p_source_reference_type => 'fulfillment',
        p_source_reference_id   => p_fulfillment_id,
        p_actor_user_id         => p_actor_user_id,
        p_actor_type            => p_actor_type,
        p_approval_reference    => NULL,
        p_reason                => 'Fulfillment dispatch consuming stock reservation'
    );

    RETURN v_movement_id;
END;
$$;

-- ============================================================================
-- ANALYTICAL & ONLINE AVAILABILITY VIEWS
-- ============================================================================

CREATE OR REPLACE VIEW public.v_online_branch_availability AS
WITH RECURSIVE cat_ancestors AS (
    SELECT id AS category_id, id AS ancestor_id, 0 AS depth
      FROM public.categories
    UNION ALL
    SELECT ca.category_id, c.parent_id AS ancestor_id, ca.depth + 1
      FROM cat_ancestors ca
      JOIN public.categories c ON c.id = ca.ancestor_id
     WHERE c.parent_id IS NOT NULL
),
variant_pub AS (
    SELECT
        sc.id AS sales_channel_id,
        sc.code AS sales_channel_code,
        pv.id AS variant_id,
        pv.product_id,
        pv.sku,
        p.category_id,
        COALESCE(
            ol_var.is_published,
            ol_prod.is_published,
            cat_pub.is_published,
            false
        ) AS is_published,
        CASE
            WHEN ol_var.id IS NOT NULL
                 AND EXISTS (SELECT 1 FROM public.online_listing_sources ols WHERE ols.online_listing_id = ol_var.id)
                THEN ol_var.id
            WHEN ol_prod.id IS NOT NULL
                 AND EXISTS (SELECT 1 FROM public.online_listing_sources ols WHERE ols.online_listing_id = ol_prod.id)
                THEN ol_prod.id
            ELSE NULL
        END AS source_filter_listing_id
    FROM public.sales_channels sc
    CROSS JOIN public.product_variants pv
    JOIN public.products p ON p.id = pv.product_id
    LEFT JOIN public.online_listings ol_var
        ON ol_var.sales_channel_id = sc.id
       AND ol_var.variant_id = pv.id
    LEFT JOIN public.online_listings ol_prod
        ON ol_prod.sales_channel_id = sc.id
       AND ol_prod.product_id = p.id
       AND ol_prod.variant_id IS NULL
    LEFT JOIN LATERAL (
        SELECT ocp.is_published
          FROM cat_ancestors ca
          JOIN public.online_category_publications ocp
            ON ocp.category_id = ca.ancestor_id
           AND ocp.sales_channel_id = sc.id
         WHERE ca.category_id = p.category_id
         ORDER BY ca.depth ASC
         LIMIT 1
    ) cat_pub ON true
    WHERE sc.channel_type = 'ONLINE'
      AND sc.is_active = true
      AND p.status = 'ACTIVE'
      AND pv.status = 'ACTIVE'
)
SELECT
    vp.sales_channel_id,
    vp.sales_channel_code,
    vp.variant_id,
    vp.product_id,
    vp.sku,
    sl.id AS stock_location_id,
    sl.code AS stock_location_code,
    sl.name AS stock_location_name,
    COALESCE(ols.allocation_priority, sl.online_priority) AS allocation_priority,
    COALESCE(ib.available_qty, 0) AS physical_available_qty,
    COALESCE(buf.buffer_qty, 0) AS branch_buffer_qty,
    GREATEST(COALESCE(ib.available_qty, 0) - COALESCE(buf.buffer_qty, 0), 0) AS branch_online_sellable_qty
FROM variant_pub vp
JOIN public.stock_locations sl
  ON sl.is_active = true
 AND sl.online_fulfillment_enabled = true
LEFT JOIN public.online_listing_sources ols
  ON ols.online_listing_id = vp.source_filter_listing_id
 AND ols.stock_location_id = sl.id
LEFT JOIN public.inventory_balances ib
  ON ib.variant_id = vp.variant_id
 AND ib.stock_location_id = sl.id
LEFT JOIN LATERAL (
    SELECT osb.buffer_qty
      FROM public.online_stock_buffers osb
     WHERE osb.sales_channel_id = vp.sales_channel_id
       AND osb.stock_location_id = sl.id
       AND osb.is_active = true
       AND (
           osb.variant_id = vp.variant_id
           OR (osb.product_id = vp.product_id AND osb.variant_id IS NULL)
           OR (osb.product_id IS NULL AND osb.variant_id IS NULL)
       )
     ORDER BY
         CASE
             WHEN osb.variant_id IS NOT NULL THEN 1
             WHEN osb.product_id IS NOT NULL THEN 2
             ELSE 3
         END
     LIMIT 1
) buf ON true
WHERE vp.is_published = true
  AND (vp.source_filter_listing_id IS NULL OR ols.is_enabled = true);

CREATE OR REPLACE VIEW public.v_online_variant_availability AS
WITH RECURSIVE cat_ancestors AS (
    SELECT id AS category_id, id AS ancestor_id, 0 AS depth
      FROM public.categories
    UNION ALL
    SELECT ca.category_id, c.parent_id AS ancestor_id, ca.depth + 1
      FROM cat_ancestors ca
      JOIN public.categories c ON c.id = ca.ancestor_id
     WHERE c.parent_id IS NOT NULL
),
variant_pub AS (
    SELECT
        sc.id AS sales_channel_id,
        sc.code AS sales_channel_code,
        pv.id AS variant_id,
        pv.product_id,
        pv.sku,
        COALESCE(
            ol_var.is_published,
            ol_prod.is_published,
            cat_pub.is_published,
            false
        ) AS is_published,
        COALESCE(ol_var.online_price_override, ol_prod.online_price_override, pv.retail_price) AS effective_online_price
    FROM public.sales_channels sc
    CROSS JOIN public.product_variants pv
    JOIN public.products p ON p.id = pv.product_id
    LEFT JOIN public.online_listings ol_var
        ON ol_var.sales_channel_id = sc.id
       AND ol_var.variant_id = pv.id
    LEFT JOIN public.online_listings ol_prod
        ON ol_prod.sales_channel_id = sc.id
       AND ol_prod.product_id = p.id
       AND ol_prod.variant_id IS NULL
    LEFT JOIN LATERAL (
        SELECT ocp.is_published
          FROM cat_ancestors ca
          JOIN public.online_category_publications ocp
            ON ocp.category_id = ca.ancestor_id
           AND ocp.sales_channel_id = sc.id
         WHERE ca.category_id = p.category_id
         ORDER BY ca.depth ASC
         LIMIT 1
    ) cat_pub ON true
    WHERE sc.channel_type = 'ONLINE'
      AND sc.is_active = true
      AND p.status = 'ACTIVE'
      AND pv.status = 'ACTIVE'
)
SELECT
    vp.sales_channel_id,
    vp.sales_channel_code,
    vp.variant_id,
    vp.product_id,
    vp.sku,
    vp.is_published,
    vp.effective_online_price,
    COALESCE(agg.total_branch_available_qty, 0)::INT AS total_branch_available_qty,
    COALESCE(agg_buf.buffer_qty, 0) AS aggregate_buffer_qty,
    CASE
        WHEN vp.is_published THEN GREATEST(COALESCE(agg.total_branch_available_qty, 0)::INT - COALESCE(agg_buf.buffer_qty, 0), 0)
        ELSE 0
    END AS online_sellable_qty,
    COALESCE(agg.source_branch_count, 0)::INT AS source_branch_count
FROM variant_pub vp
LEFT JOIN (
    SELECT
        sales_channel_id,
        variant_id,
        SUM(branch_online_sellable_qty) AS total_branch_available_qty,
        COUNT(*) FILTER (WHERE branch_online_sellable_qty > 0) AS source_branch_count
    FROM public.v_online_branch_availability
    GROUP BY sales_channel_id, variant_id
) agg
  ON agg.sales_channel_id = vp.sales_channel_id
 AND agg.variant_id = vp.variant_id
LEFT JOIN LATERAL (
    SELECT osb.buffer_qty
      FROM public.online_stock_buffers osb
     WHERE osb.sales_channel_id = vp.sales_channel_id
       AND osb.stock_location_id IS NULL
       AND osb.is_active = true
       AND (
           osb.variant_id = vp.variant_id
           OR (osb.product_id = vp.product_id AND osb.variant_id IS NULL)
           OR (osb.product_id IS NULL AND osb.variant_id IS NULL)
       )
     ORDER BY
         CASE
             WHEN osb.variant_id IS NOT NULL THEN 1
             WHEN osb.product_id IS NOT NULL THEN 2
             ELSE 3
         END
     LIMIT 1
) agg_buf ON true;

CREATE OR REPLACE VIEW public.v_branch_inventory_valuation AS
SELECT
    sl.id AS stock_location_id,
    sl.code AS stock_location_code,
    sl.name AS stock_location_name,
    p.id AS product_id,
    p.internal_code AS product_code,
    p.name AS product_name,
    pv.id AS variant_id,
    pv.sku,
    pv.size,
    pv.color,
    ib.on_hand_qty,
    ib.reserved_qty,
    ib.quarantined_qty,
    ib.available_qty,
    ib.incoming_qty,
    ib.outgoing_transfer_qty,
    pv.cost_price,
    pv.retail_price,
    pv.currency_code,
    (ib.on_hand_qty * pv.cost_price)::NUMERIC(14,2) AS on_hand_cost_value,
    (ib.available_qty * pv.retail_price)::NUMERIC(14,2) AS available_retail_value,
    ib.updated_at
FROM public.inventory_balances ib
JOIN public.stock_locations sl ON sl.id = ib.stock_location_id
JOIN public.product_variants pv ON pv.id = ib.variant_id
JOIN public.products p ON p.id = pv.product_id;

-- Separates sales channel (POS vs Online Branch 5) from physical stock-supplying branch.
CREATE OR REPLACE VIEW public.v_channel_revenue_summary AS
SELECT
    date_trunc('day', ps.completed_at)::date AS sale_date,
    sc.id AS sales_channel_id,
    sc.code AS sales_channel_code,
    sc.name AS sales_channel_name,
    sc.channel_type,
    sl.id AS source_location_id,
    sl.code AS source_location_code,
    sl.name AS source_location_name,
    ps.currency_code,
    COUNT(DISTINCT ps.id)::INT AS transaction_count,
    COALESCE(SUM(psi.quantity), 0)::INT AS unit_count,
    COALESCE(SUM(psi.unit_price * psi.quantity), 0)::NUMERIC(14,2) AS gross_item_revenue,
    COALESCE(SUM(psi.discount_amount), 0)::NUMERIC(14,2) AS discount_amount,
    COALESCE(SUM(psi.tax_amount), 0)::NUMERIC(14,2) AS tax_amount,
    COALESCE(SUM(psi.line_total), 0)::NUMERIC(14,2) AS net_revenue_with_tax
FROM public.pos_sales ps
JOIN public.sales_channels sc ON sc.id = ps.sales_channel_id
JOIN public.stock_locations sl ON sl.id = ps.stock_location_id
JOIN public.pos_sale_items psi ON psi.pos_sale_id = ps.id
WHERE ps.status IN ('COMPLETED', 'PARTIALLY_RETURNED')
GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9

UNION ALL

SELECT
    date_trunc('day', o.placed_at)::date AS sale_date,
    sc.id AS sales_channel_id,
    sc.code AS sales_channel_code,
    sc.name AS sales_channel_name,
    sc.channel_type,
    sl.id AS source_location_id,
    sl.code AS source_location_code,
    sl.name AS source_location_name,
    o.currency_code,
    COUNT(DISTINCT o.id)::INT AS transaction_count,
    COALESCE(SUM(COALESCE(oa.allocated_qty - oa.cancelled_qty, oi.quantity)), 0)::INT AS unit_count,
    COALESCE(SUM(
        ROUND((oi.unit_price * oi.quantity) * (COALESCE(oa.allocated_qty - oa.cancelled_qty, oi.quantity)::numeric / oi.quantity), 2)
    ), 0)::NUMERIC(14,2) AS gross_item_revenue,
    COALESCE(SUM(
        ROUND(oi.discount_amount * (COALESCE(oa.allocated_qty - oa.cancelled_qty, oi.quantity)::numeric / oi.quantity), 2)
    ), 0)::NUMERIC(14,2) AS discount_amount,
    COALESCE(SUM(
        ROUND(oi.tax_amount * (COALESCE(oa.allocated_qty - oa.cancelled_qty, oi.quantity)::numeric / oi.quantity), 2)
    ), 0)::NUMERIC(14,2) AS tax_amount,
    COALESCE(SUM(
        ROUND(oi.line_total * (COALESCE(oa.allocated_qty - oa.cancelled_qty, oi.quantity)::numeric / oi.quantity), 2)
    ), 0)::NUMERIC(14,2) AS net_revenue_with_tax
FROM public.orders o
JOIN public.sales_channels sc ON sc.id = o.sales_channel_id
JOIN public.order_items oi ON oi.order_id = o.id
LEFT JOIN public.order_allocations oa
    ON oa.order_item_id = oi.id
   AND oa.status <> 'CANCELLED'
   AND oa.allocated_qty > oa.cancelled_qty
LEFT JOIN public.stock_locations sl ON sl.id = oa.stock_location_id
WHERE o.status <> 'CANCELLED'
  AND o.payment_status IN ('PAID', 'PARTIALLY_REFUNDED')
GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9;

CREATE OR REPLACE VIEW public.v_register_session_reconciliation AS
SELECT
    rs.id AS register_session_id,
    rs.register_id,
    r.code AS register_code,
    rs.stock_location_id,
    sl.code AS stock_location_code,
    rs.cashier_user_id,
    rs.status,
    rs.opened_at,
    rs.closed_at,
    rs.opening_cash_amount,
    COALESCE(pay_agg.cash_sales_amount, 0)::NUMERIC(12,2) AS cash_sales_amount,
    COALESCE(ref_agg.cash_refunds_amount, 0)::NUMERIC(12,2) AS cash_refunds_amount,
    (rs.opening_cash_amount + COALESCE(pay_agg.cash_sales_amount, 0) - COALESCE(ref_agg.cash_refunds_amount, 0))::NUMERIC(12,2) AS calculated_expected_cash_amount,
    rs.closing_cash_amount,
    CASE
        WHEN rs.closing_cash_amount IS NULL THEN NULL
        ELSE (rs.closing_cash_amount - (rs.opening_cash_amount + COALESCE(pay_agg.cash_sales_amount, 0) - COALESCE(ref_agg.cash_refunds_amount, 0)))::NUMERIC(12,2)
    END AS calculated_variance_amount
FROM public.register_sessions rs
JOIN public.registers r ON r.id = rs.register_id
JOIN public.stock_locations sl ON sl.id = rs.stock_location_id
LEFT JOIN (
    SELECT
        register_session_id,
        SUM(amount) AS cash_sales_amount
    FROM public.payments
    WHERE payment_method = 'CASH'
      AND status IN ('CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED')
      AND register_session_id IS NOT NULL
    GROUP BY register_session_id
) pay_agg ON pay_agg.register_session_id = rs.id
LEFT JOIN (
    SELECT
        register_session_id,
        SUM(amount) AS cash_refunds_amount
    FROM public.refunds
    WHERE refund_method = 'CASH'
      AND status = 'SUCCEEDED'
      AND register_session_id IS NOT NULL
    GROUP BY register_session_id
) ref_agg ON ref_agg.register_session_id = rs.id;
