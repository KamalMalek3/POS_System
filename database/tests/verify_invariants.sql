-- verify_invariants.sql
-- Comprehensive database-level invariant verification suite.
-- Executed inside a single rolled-back transaction so pos_system_test remains clean.

BEGIN;

DO $$
DECLARE
    v_admin_id      UUID;
    v_cashier_id    UUID;
    v_customer_id   UUID;
    v_br1_id        UUID;
    v_br2_id        UUID;
    v_br3_id        UUID;
    v_br4_id        UUID;
    v_pos_br1_id    UUID;
    v_pos_br3_id    UUID;
    v_online_ch_id  UUID;
    v_reg_br1_id    UUID;
    v_reg_sess_id   UUID;
    v_tax_id        UUID;
    v_cat_id        UUID;
    v_prod_id       UUID;
    v_var_m_id      UUID;
    v_var_l_id      UUID;
    v_listing_id    UUID;
    v_op_id         UUID;
    v_op_id_2       UUID;
    v_order_id      UUID;
    v_oi_id         UUID;
    v_alloc_br1_id  UUID;
    v_res_br1_id    UUID;
    v_fulfill_id    UUID;
    v_pos_sale_id   UUID;
    v_pos_item_id   UUID;
    v_return_id     UUID;
    v_mov_id        UUID;
    v_rel_qty       INT;
    v_online_qty    INT;
    v_avail_qty     INT;
    v_on_hand_qty   INT;
    v_reserved_qty  INT;
    v_quar_qty      INT;
    v_pos_br3_rev   NUMERIC(14,2);
    v_online_br3_rev NUMERIC(14,2);
BEGIN
    -- Look up seeded locations, channels, registers, tax class
    SELECT id INTO v_br1_id FROM public.stock_locations WHERE code = 'BR-01';
    SELECT id INTO v_br2_id FROM public.stock_locations WHERE code = 'BR-02';
    SELECT id INTO v_br3_id FROM public.stock_locations WHERE code = 'BR-03';
    SELECT id INTO v_br4_id FROM public.stock_locations WHERE code = 'BR-04';
    SELECT id INTO v_pos_br1_id FROM public.sales_channels WHERE code = 'POS-BR-01';
    SELECT id INTO v_pos_br3_id FROM public.sales_channels WHERE code = 'POS-BR-03';
    SELECT id INTO v_online_ch_id FROM public.sales_channels WHERE code = 'ONLINE-STORE';
    SELECT id INTO v_reg_br1_id FROM public.registers WHERE code = 'REG-BR01-01';
    SELECT id INTO v_tax_id FROM public.tax_classes WHERE code = 'STANDARD';

    -- Fixture actors, category, product, two variants
    INSERT INTO public.users (email, username, password_hash, full_name, user_type)
    VALUES ('admin.test@pos.local', 'admin_test', 'argon2id$test', 'Test Admin', 'STAFF')
    RETURNING id INTO v_admin_id;

    INSERT INTO public.users (email, username, password_hash, full_name, user_type)
    VALUES ('cashier.test@pos.local', 'cashier_test', 'argon2id$test', 'Test Cashier', 'STAFF')
    RETURNING id INTO v_cashier_id;

    INSERT INTO public.customers (customer_code, first_name, last_name, primary_email, primary_phone, created_by)
    VALUES ('CUST-TEST-001', 'Jane', 'Doe', 'jane.test@example.com', '+15550001111', v_cashier_id)
    RETURNING id INTO v_customer_id;

    INSERT INTO public.categories (code, slug, name)
    VALUES ('HOODIES-TEST', 'hoodies-test', 'Hoodies Test')
    RETURNING id INTO v_cat_id;

    INSERT INTO public.products (internal_code, slug, name, category_id, brand, tax_class_id, default_cost, default_retail_price, status, created_by)
    VALUES ('PRD-HOODIE-BLK', 'black-hoodie-test', 'Black Hoodie', v_cat_id, 'BrandX', v_tax_id, 20.00, 50.00, 'ACTIVE', v_admin_id)
    RETURNING id INTO v_prod_id;

    INSERT INTO public.product_variants (product_id, sku, size, color, cost_price, retail_price, status)
    VALUES (v_prod_id, 'SKU-HD-BLK-M', 'M', 'Black', 20.00, 50.00, 'ACTIVE')
    RETURNING id INTO v_var_m_id;

    INSERT INTO public.product_variants (product_id, sku, size, color, cost_price, retail_price, status)
    VALUES (v_prod_id, 'SKU-HD-BLK-L', 'L', 'Black', 20.00, 50.00, 'ACTIVE')
    RETURNING id INTO v_var_l_id;

    -- =========================================================================
    -- 1. Virtual Branch 5 cannot have a physical stock_location_id
    -- =========================================================================
    BEGIN
        INSERT INTO public.sales_channels (code, name, channel_type, stock_location_id)
        VALUES ('BAD-ONLINE', 'Invalid Online', 'ONLINE', v_br1_id);
        RAISE EXCEPTION 'Expected CHECK failure when assigning stock_location_id to ONLINE channel';
    EXCEPTION
        WHEN check_violation THEN NULL;
    END;

    -- =========================================================================
    -- 2. Negative stock / overselling rejected
    -- =========================================================================
    INSERT INTO public.inventory_operations (operation_type, reference_type, idempotency_key, actor_user_id)
    VALUES ('OPENING_BALANCE', 'seed_test', 'op-open-br1', v_admin_id)
    RETURNING id INTO v_op_id;

    -- Open balances matching README Section 4 example: BR1=5, BR2=3, BR3=2, BR4=7
    PERFORM public.apply_inventory_movement(v_op_id, v_var_m_id, v_br1_id, 'OPENING_BALANCE', 5, 0, 0, 20.00, 'opening', NULL, v_admin_id, 'USER');
    PERFORM public.apply_inventory_movement(v_op_id, v_var_m_id, v_br2_id, 'OPENING_BALANCE', 3, 0, 0, 20.00, 'opening', NULL, v_admin_id, 'USER');
    PERFORM public.apply_inventory_movement(v_op_id, v_var_m_id, v_br3_id, 'OPENING_BALANCE', 2, 0, 0, 20.00, 'opening', NULL, v_admin_id, 'USER');
    PERFORM public.apply_inventory_movement(v_op_id, v_var_m_id, v_br4_id, 'OPENING_BALANCE', 7, 0, 0, 20.00, 'opening', NULL, v_admin_id, 'USER');

    BEGIN
        PERFORM public.apply_inventory_movement(v_op_id, v_var_m_id, v_br3_id, 'POS_SALE', -3, 0, 0, NULL, 'pos_sale', NULL, v_cashier_id, 'USER');
        RAISE EXCEPTION 'Expected INSUFFICIENT_ON_HAND_STOCK / oversell failure';
    EXCEPTION
        WHEN raise_exception THEN
            IF SQLERRM NOT LIKE '%INSUFFICIENT_ON_HAND_STOCK%' THEN
                RAISE;
            END IF;
    END;

    -- =========================================================================
    -- 3. Append-only inventory_movements & audit_events forbid UPDATE & DELETE
    -- =========================================================================
    SELECT id INTO v_mov_id FROM public.inventory_movements LIMIT 1;

    BEGIN
        UPDATE public.inventory_movements SET qty_delta = 999 WHERE id = v_mov_id;
        RAISE EXCEPTION 'Expected append-only failure on inventory_movements UPDATE';
    EXCEPTION
        WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        DELETE FROM public.inventory_movements WHERE id = v_mov_id;
        RAISE EXCEPTION 'Expected append-only failure on inventory_movements DELETE';
    EXCEPTION
        WHEN insufficient_privilege THEN NULL;
    END;

    INSERT INTO public.audit_events (actor_user_id, action, entity_type, entity_id)
    VALUES (v_admin_id, 'TEST_EVENT', 'product', v_prod_id);

    BEGIN
        DELETE FROM public.audit_events WHERE entity_id = v_prod_id;
        RAISE EXCEPTION 'Expected append-only failure on audit_events DELETE';
    EXCEPTION
        WHEN insufficient_privilege THEN NULL;
    END;

    -- =========================================================================
    -- 4. Ambiguous barcode across variants fails; multiple barcodes on same variant succeed
    -- =========================================================================
    INSERT INTO public.variant_barcodes (variant_id, barcode, barcode_type, is_primary, created_by)
    VALUES
        (v_var_m_id, '1234567890123', 'MANUFACTURER_EAN13', true, v_admin_id),
        (v_var_m_id, 'INT-HD-BLK-M',  'INTERNAL_CODE128',   false, v_admin_id);

    BEGIN
        INSERT INTO public.variant_barcodes (variant_id, barcode, barcode_type, is_primary, created_by)
        VALUES (v_var_l_id, ' 1234567890123 ', 'MANUFACTURER_EAN13', true, v_admin_id);
        RAISE EXCEPTION 'Expected unique_violation for ambiguous active barcode across variants';
    EXCEPTION
        WHEN unique_violation THEN NULL;
    END;

    -- =========================================================================
    -- 5. Online publishing, branch source control, buffers & disabling branch preserves allocations
    -- =========================================================================
    INSERT INTO public.online_listings (sales_channel_id, product_id, variant_id, is_published, published_at, updated_by)
    VALUES (v_online_ch_id, v_prod_id, NULL, true, now(), v_admin_id)
    RETURNING id INTO v_listing_id;

    SELECT online_sellable_qty INTO v_online_qty
      FROM public.v_online_variant_availability
     WHERE sales_channel_id = v_online_ch_id AND variant_id = v_var_m_id;

    IF v_online_qty <> 17 THEN
        RAISE EXCEPTION 'Expected 17 sellable units across all 4 branches, got %', v_online_qty;
    END IF;

    -- Restrict online sources to BR-01 (5) + BR-03 (2) = 7
    INSERT INTO public.online_listing_sources (online_listing_id, stock_location_id, is_enabled, updated_by)
    VALUES
        (v_listing_id, v_br1_id, true, v_admin_id),
        (v_listing_id, v_br3_id, true, v_admin_id);

    SELECT online_sellable_qty INTO v_online_qty
      FROM public.v_online_variant_availability
     WHERE sales_channel_id = v_online_ch_id AND variant_id = v_var_m_id;

    IF v_online_qty <> 7 THEN
        RAISE EXCEPTION 'Expected 7 sellable units from BR-01 and BR-03, got %', v_online_qty;
    END IF;

    -- Add aggregate buffer of 2 -> 7 - 2 = 5
    INSERT INTO public.online_stock_buffers (sales_channel_id, stock_location_id, product_id, variant_id, buffer_qty, updated_by)
    VALUES (v_online_ch_id, NULL, v_prod_id, NULL, 2, v_admin_id);

    SELECT online_sellable_qty INTO v_online_qty
      FROM public.v_online_variant_availability
     WHERE sales_channel_id = v_online_ch_id AND variant_id = v_var_m_id;

    IF v_online_qty <> 5 THEN
        RAISE EXCEPTION 'Expected 5 sellable units after buffer=2, got %', v_online_qty;
    END IF;

    -- =========================================================================
    -- 6. Online reservation, branch disable keeps existing reservation, release,
    --    fulfillment consumption, and double-consumption rejection
    -- =========================================================================
    INSERT INTO public.orders (
        order_number, sales_channel_id, customer_id, status, payment_status, fulfillment_status,
        subtotal_amount, tax_amount, total_amount, shipping_address_snapshot, idempotency_key
    )
    VALUES (
        'ORD-TEST-001', v_online_ch_id, v_customer_id, 'PAYMENT_CONFIRMED', 'PAID', 'ALLOCATED',
        100.00, 11.00, 111.00, '{"city":"New York"}'::jsonb, 'idem-ord-001'
    )
    RETURNING id INTO v_order_id;

    INSERT INTO public.order_items (
        order_id, variant_id, sku_snapshot, product_name_snapshot, variant_label_snapshot,
        quantity, allocated_qty, unit_price, unit_cost_snapshot, tax_class_id, tax_rate_snapshot, tax_amount, line_total
    )
    VALUES (
        v_order_id, v_var_m_id, 'SKU-HD-BLK-M', 'Black Hoodie', 'Black / M',
        2, 2, 50.00, 20.00, v_tax_id, 0.1100, 11.00, 111.00
    )
    RETURNING id INTO v_oi_id;

    INSERT INTO public.order_allocations (order_id, order_item_id, variant_id, stock_location_id, allocated_qty, status)
    VALUES (v_order_id, v_oi_id, v_var_m_id, v_br1_id, 2, 'ALLOCATED')
    RETURNING id INTO v_alloc_br1_id;

    v_res_br1_id := public.reserve_stock(v_order_id, v_oi_id, v_alloc_br1_id, v_var_m_id, v_br1_id, 2, now() + interval '15 min', 'idem-res-001');

    -- Verify BR-01 available dropped from 5 to 3 immediately
    SELECT available_qty, reserved_qty INTO v_avail_qty, v_reserved_qty
      FROM public.inventory_balances
     WHERE variant_id = v_var_m_id AND stock_location_id = v_br1_id;

    IF v_avail_qty <> 3 OR v_reserved_qty <> 2 THEN
        RAISE EXCEPTION 'Expected BR-01 available=3, reserved=2 after reservation, got available=%, reserved=%', v_avail_qty, v_reserved_qty;
    END IF;

    -- Disable BR-01 as an online source; existing allocation & reservation must remain intact!
    UPDATE public.online_listing_sources
       SET is_enabled = false
     WHERE online_listing_id = v_listing_id AND stock_location_id = v_br1_id;

    IF NOT EXISTS (
        SELECT 1 FROM public.stock_reservations WHERE id = v_res_br1_id AND active_qty = 2 AND status = 'ACTIVE'
    ) THEN
        RAISE EXCEPTION 'Disabling branch online source unexpectedly erased existing reservation';
    END IF;

    -- Test release + idempotent re-release on a temporary 1-unit reservation at BR-03
    DECLARE
        v_temp_res_id UUID;
    BEGIN
        v_temp_res_id := public.reserve_stock(v_order_id, v_oi_id, NULL, v_var_m_id, v_br3_id, 1, now() + interval '15 min', 'idem-res-temp');
        v_rel_qty := public.release_stock_reservation(v_temp_res_id, 'RELEASED', 'Timeout test');
        IF v_rel_qty <> 1 THEN
            RAISE EXCEPTION 'Expected 1 released unit, got %', v_rel_qty;
        END IF;
        -- Second release must cleanly return 0
        v_rel_qty := public.release_stock_reservation(v_temp_res_id, 'RELEASED', 'Duplicate release');
        IF v_rel_qty <> 0 THEN
            RAISE EXCEPTION 'Expected idempotent 0 on duplicate release, got %', v_rel_qty;
        END IF;
    END;

    -- Fulfill BR-01 allocation atomically
    INSERT INTO public.inventory_operations (operation_type, reference_type, idempotency_key, actor_user_id)
    VALUES ('ONLINE_FULFILLMENT', 'fulfillment', 'op-fulfill-001', v_admin_id)
    RETURNING id INTO v_op_id_2;

    -- Fulfillments must NOT allow DISPATCHED without inventory_operation_id
    BEGIN
        INSERT INTO public.fulfillments (fulfillment_number, order_id, stock_location_id, status, inventory_operation_id)
        VALUES ('FUL-BAD', v_order_id, v_br1_id, 'DISPATCHED', NULL);
        RAISE EXCEPTION 'Expected CHECK failure on DISPATCHED fulfillment without inventory_operation_id';
    EXCEPTION
        WHEN check_violation THEN NULL;
    END;

    INSERT INTO public.fulfillments (fulfillment_number, order_id, stock_location_id, status, inventory_operation_id, dispatched_at)
    VALUES ('FUL-TEST-001', v_order_id, v_br1_id, 'DISPATCHED', v_op_id_2, now())
    RETURNING id INTO v_fulfill_id;

    PERFORM public.consume_stock_reservation(v_res_br1_id, v_op_id_2, 2, v_fulfill_id, v_admin_id, 'USER');

    SELECT on_hand_qty, reserved_qty, available_qty INTO v_on_hand_qty, v_reserved_qty, v_avail_qty
      FROM public.inventory_balances
     WHERE variant_id = v_var_m_id AND stock_location_id = v_br1_id;

    IF v_on_hand_qty <> 3 OR v_reserved_qty <> 0 OR v_avail_qty <> 3 THEN
        RAISE EXCEPTION 'Expected BR-01 on_hand=3, reserved=0, available=3 after fulfillment, got %/%/%', v_on_hand_qty, v_reserved_qty, v_avail_qty;
    END IF;

    -- Attempting to consume the same reservation twice must fail
    BEGIN
        PERFORM public.consume_stock_reservation(v_res_br1_id, v_op_id_2, 1, v_fulfill_id, v_admin_id, 'USER');
        RAISE EXCEPTION 'Expected double-consumption rejection on already-consumed reservation';
    EXCEPTION
        WHEN raise_exception THEN
            IF SQLERRM NOT LIKE '%INSUFFICIENT_ACTIVE_RESERVATION%' THEN
                RAISE;
            END IF;
    END;

    -- =========================================================================
    -- 7. POS sale invariants & damaged return quarantine rules
    -- =========================================================================
    INSERT INTO public.register_sessions (register_id, stock_location_id, cashier_user_id, opening_cash_amount)
    VALUES (v_reg_br1_id, v_br1_id, v_cashier_id, 200.00)
    RETURNING id INTO v_reg_sess_id;

    -- Missing inventory_operation_id fails NOT NULL
    BEGIN
        INSERT INTO public.pos_sales (
            receipt_number, sales_channel_id, stock_location_id, register_id, register_session_id,
            cashier_user_id, subtotal_amount, tax_amount, total_amount, paid_amount, inventory_operation_id, idempotency_key
        )
        VALUES ('RCP-BAD', v_pos_br1_id, v_br1_id, v_reg_br1_id, v_reg_sess_id, v_cashier_id, 50.00, 5.50, 55.50, 55.50, NULL, 'idem-bad');
        RAISE EXCEPTION 'Expected not_null_violation when pos_sales.inventory_operation_id is NULL';
    EXCEPTION
        WHEN not_null_violation THEN NULL;
    END;

    INSERT INTO public.inventory_operations (operation_type, reference_type, idempotency_key, actor_user_id)
    VALUES ('POS_SALE', 'pos_sale', 'op-pos-001', v_cashier_id)
    RETURNING id INTO v_op_id;

    PERFORM public.apply_inventory_movement(v_op_id, v_var_m_id, v_br1_id, 'POS_SALE', -1, 0, 0, NULL, 'pos_sale', NULL, v_cashier_id, 'USER');

    INSERT INTO public.pos_sales (
        receipt_number, sales_channel_id, stock_location_id, register_id, register_session_id,
        cashier_user_id, customer_id, subtotal_amount, tax_amount, total_amount, paid_amount, inventory_operation_id, idempotency_key
    )
    VALUES (
        'RCP-TEST-001', v_pos_br1_id, v_br1_id, v_reg_br1_id, v_reg_sess_id,
        v_cashier_id, v_customer_id, 50.00, 5.50, 55.50, 55.50, v_op_id, 'idem-pos-001'
    )
    RETURNING id INTO v_pos_sale_id;

    -- Duplicate idempotency_key rejected
    BEGIN
        INSERT INTO public.pos_sales (
            receipt_number, sales_channel_id, stock_location_id, register_id, register_session_id,
            cashier_user_id, subtotal_amount, tax_amount, total_amount, paid_amount, inventory_operation_id, idempotency_key
        )
        VALUES ('RCP-DUP', v_pos_br1_id, v_br1_id, v_reg_br1_id, v_reg_sess_id, v_cashier_id, 50.00, 5.50, 55.50, 55.50, v_op_id_2, 'idem-pos-001');
        RAISE EXCEPTION 'Expected unique_violation on duplicate pos_sales idempotency_key';
    EXCEPTION
        WHEN unique_violation THEN NULL;
    END;

    INSERT INTO public.pos_sale_items (
        pos_sale_id, variant_id, sku_snapshot, product_name_snapshot, variant_label_snapshot,
        quantity, unit_price, unit_cost_snapshot, tax_class_id, tax_rate_snapshot, tax_amount, line_total
    )
    VALUES (
        v_pos_sale_id, v_var_m_id, 'SKU-HD-BLK-M', 'Black Hoodie', 'Black / M',
        1, 50.00, 20.00, v_tax_id, 0.1100, 5.50, 55.50
    )
    RETURNING id INTO v_pos_item_id;

    -- Damaged return cannot be RESTOCK_AVAILABLE
    INSERT INTO public.inventory_operations (operation_type, reference_type, idempotency_key, actor_user_id)
    VALUES ('CUSTOMER_RETURN', 'return', 'op-ret-001', v_cashier_id)
    RETURNING id INTO v_op_id_2;

    INSERT INTO public.returns (
        return_number, pos_sale_id, customer_id, return_location_id, sales_channel_id,
        status, reason, total_refund_amount, processed_by, inventory_operation_id, idempotency_key, completed_at
    )
    VALUES (
        'RET-TEST-001', v_pos_sale_id, v_customer_id, v_br1_id, v_pos_br1_id,
        'COMPLETED', 'Torn seam', 55.50, v_cashier_id, v_op_id_2, 'idem-ret-001', now()
    )
    RETURNING id INTO v_return_id;

    BEGIN
        INSERT INTO public.return_items (
            return_id, pos_sale_item_id, variant_id, quantity, item_condition, restock_disposition,
            refund_unit_amount, refund_tax_amount, refund_line_total
        )
        VALUES (v_return_id, v_pos_item_id, v_var_m_id, 1, 'DAMAGED', 'RESTOCK_AVAILABLE', 50.00, 5.50, 55.50);
        RAISE EXCEPTION 'Expected CHECK failure for DAMAGED return item with RESTOCK_AVAILABLE';
    EXCEPTION
        WHEN check_violation THEN NULL;
    END;

    INSERT INTO public.return_items (
        return_id, pos_sale_item_id, variant_id, quantity, item_condition, restock_disposition,
        refund_unit_amount, refund_tax_amount, refund_line_total
    )
    VALUES (v_return_id, v_pos_item_id, v_var_m_id, 1, 'DAMAGED', 'QUARANTINE', 50.00, 5.50, 55.50);

    -- Quarantined return adds +1 on_hand and +1 quarantined -> available_qty stays unchanged at 2!
    PERFORM public.apply_inventory_movement(v_op_id_2, v_var_m_id, v_br1_id, 'CUSTOMER_RETURN', 1, 0, 1, NULL, 'return', v_return_id, v_cashier_id, 'USER');

    SELECT on_hand_qty, quarantined_qty, available_qty INTO v_on_hand_qty, v_quar_qty, v_avail_qty
      FROM public.inventory_balances
     WHERE variant_id = v_var_m_id AND stock_location_id = v_br1_id;

    IF v_on_hand_qty <> 3 OR v_quar_qty <> 1 OR v_avail_qty <> 2 THEN
        RAISE EXCEPTION 'Expected BR-01 on_hand=3, quarantined=1, available=2 after quarantined return, got %/%/%', v_on_hand_qty, v_quar_qty, v_avail_qty;
    END IF;

    -- =========================================================================
    -- 8. Payment webhook deduplication & immutability
    -- =========================================================================
    INSERT INTO public.payment_events (provider_name, provider_event_id, event_type, order_id, signature_verified, processing_status, payload)
    VALUES ('stripe', 'evt_12345', 'payment_intent.succeeded', v_order_id, true, 'PROCESSED', '{"amount":11100}'::jsonb);

    BEGIN
        INSERT INTO public.payment_events (provider_name, provider_event_id, event_type, order_id, signature_verified, processing_status, payload)
        VALUES ('stripe', 'evt_12345', 'payment_intent.succeeded', v_order_id, true, 'RECEIVED', '{"amount":11100}'::jsonb);
        RAISE EXCEPTION 'Expected unique_violation on duplicate payment webhook event';
    EXCEPTION
        WHEN unique_violation THEN NULL;
    END;

    BEGIN
        UPDATE public.payment_events SET payload = '{"tampered":true}'::jsonb WHERE provider_event_id = 'evt_12345';
        RAISE EXCEPTION 'Expected immutability failure on payment_events.payload';
    EXCEPTION
        WHEN insufficient_privilege THEN NULL;
    END;

    -- =========================================================================
    -- 9. Channel revenue vs. stock-supplying branch attribution
    -- =========================================================================
    -- Create an online order fulfilled by BR-03; BR-03 POS revenue must remain 0/NULL while ONLINE-STORE shows BR-03 as source.
    INSERT INTO public.orders (
        order_number, sales_channel_id, customer_id, status, payment_status, fulfillment_status,
        subtotal_amount, tax_amount, total_amount, shipping_address_snapshot, idempotency_key
    )
    VALUES (
        'ORD-TEST-BR3', v_online_ch_id, v_customer_id, 'DISPATCHED', 'PAID', 'DISPATCHED',
        50.00, 5.50, 55.50, '{"city":"Boston"}'::jsonb, 'idem-ord-br3'
    )
    RETURNING id INTO v_order_id;

    INSERT INTO public.order_items (
        order_id, variant_id, sku_snapshot, product_name_snapshot, variant_label_snapshot,
        quantity, allocated_qty, fulfilled_qty, unit_price, unit_cost_snapshot, tax_class_id, tax_rate_snapshot, tax_amount, line_total
    )
    VALUES (
        v_order_id, v_var_m_id, 'SKU-HD-BLK-M', 'Black Hoodie', 'Black / M',
        1, 1, 1, 50.00, 20.00, v_tax_id, 0.1100, 5.50, 55.50
    )
    RETURNING id INTO v_oi_id;

    INSERT INTO public.order_allocations (order_id, order_item_id, variant_id, stock_location_id, allocated_qty, fulfilled_qty, status)
    VALUES (v_order_id, v_oi_id, v_var_m_id, v_br3_id, 1, 1, 'DISPATCHED');

    SELECT COALESCE(SUM(net_revenue_with_tax), 0) INTO v_pos_br3_rev
      FROM public.v_channel_revenue_summary
     WHERE sales_channel_id = v_pos_br3_id;

    SELECT COALESCE(SUM(net_revenue_with_tax), 0) INTO v_online_br3_rev
      FROM public.v_channel_revenue_summary
     WHERE sales_channel_id = v_online_ch_id AND source_location_id = v_br3_id;

    IF v_pos_br3_rev <> 0.00 OR v_online_br3_rev <> 55.50 THEN
        RAISE EXCEPTION 'Channel/branch revenue attribution mismatch: POS-BR-03=%, ONLINE/BR-03=%', v_pos_br3_rev, v_online_br3_rev;
    END IF;

    RAISE NOTICE 'ALL DATABASE INVARIANTS VERIFIED';
END $$;

ROLLBACK;
