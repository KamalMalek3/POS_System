-- 004_pos_orders_fulfillment_and_reservations.sql
-- Cash registers, register sessions, POS sales, online orders,
-- branch allocations, stock reservations, and fulfillments.

-- ============================================================================
-- REGISTERS & REGISTER SESSIONS
-- ============================================================================

CREATE TABLE public.registers (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    stock_location_id UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    code              TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]*$'),
    name              TEXT NOT NULL CHECK (btrim(name) <> ''),
    hardware_config   JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active         BOOLEAN NOT NULL DEFAULT true,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_registers_updated_at
    BEFORE UPDATE ON public.registers
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_registers_location ON public.registers (stock_location_id);

CREATE TABLE public.register_sessions (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    register_id          UUID NOT NULL REFERENCES public.registers(id) ON DELETE RESTRICT,
    stock_location_id    UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    cashier_user_id      UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    status               TEXT NOT NULL DEFAULT 'OPEN'
                             CHECK (status IN ('OPEN', 'CLOSED', 'RECONCILED')),
    opening_cash_amount  NUMERIC(12,2) NOT NULL CHECK (opening_cash_amount >= 0),
    expected_cash_amount NUMERIC(12,2),
    closing_cash_amount  NUMERIC(12,2) CHECK (closing_cash_amount IS NULL OR closing_cash_amount >= 0),
    cash_variance_amount NUMERIC(12,2),
    opened_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at            TIMESTAMPTZ,
    closed_by_user_id    UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    reconciled_at        TIMESTAMPTZ,
    reconciled_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    notes                TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_register_sessions_dates
        CHECK (closed_at IS NULL OR closed_at >= opened_at)
);

CREATE TRIGGER trg_register_sessions_updated_at
    BEFORE UPDATE ON public.register_sessions
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX uq_register_sessions_one_open
    ON public.register_sessions (register_id)
    WHERE status = 'OPEN';

CREATE INDEX idx_register_sessions_location_opened
    ON public.register_sessions (stock_location_id, opened_at DESC);
CREATE INDEX idx_register_sessions_cashier
    ON public.register_sessions (cashier_user_id, opened_at DESC);

CREATE OR REPLACE FUNCTION public.enforce_register_session_location()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_reg_loc UUID;
BEGIN
    SELECT stock_location_id INTO v_reg_loc
      FROM public.registers
     WHERE id = NEW.register_id;

    IF v_reg_loc IS DISTINCT FROM NEW.stock_location_id THEN
        RAISE EXCEPTION 'register_session stock_location_id (%) does not match register % location (%)',
            NEW.stock_location_id, NEW.register_id, v_reg_loc
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_register_sessions_location_check
    BEFORE INSERT OR UPDATE ON public.register_sessions
    FOR EACH ROW EXECUTE FUNCTION public.enforce_register_session_location();

-- ============================================================================
-- PHYSICAL POS SALES
-- ============================================================================

CREATE TABLE public.pos_sales (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_number            TEXT NOT NULL UNIQUE CHECK (btrim(receipt_number) <> ''),
    sales_channel_id          UUID NOT NULL REFERENCES public.sales_channels(id) ON DELETE RESTRICT,
    stock_location_id         UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    register_id               UUID NOT NULL REFERENCES public.registers(id) ON DELETE RESTRICT,
    register_session_id       UUID NOT NULL REFERENCES public.register_sessions(id) ON DELETE RESTRICT,
    cashier_user_id           UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    customer_id               UUID REFERENCES public.customers(id) ON DELETE SET NULL,
    customer_contact_snapshot JSONB,
    status                    TEXT NOT NULL DEFAULT 'COMPLETED'
                                  CHECK (status IN ('COMPLETED', 'VOIDED', 'PARTIALLY_RETURNED', 'RETURNED')),
    currency_code             CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    subtotal_amount           NUMERIC(12,2) NOT NULL CHECK (subtotal_amount >= 0),
    discount_amount           NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    discount_approved_by      UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    discount_reason           TEXT,
    tax_amount                NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
    total_amount              NUMERIC(12,2) NOT NULL CHECK (total_amount >= 0),
    paid_amount               NUMERIC(12,2) NOT NULL CHECK (paid_amount >= 0),
    change_due_amount         NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (change_due_amount >= 0),
    inventory_operation_id    UUID NOT NULL UNIQUE REFERENCES public.inventory_operations(id) ON DELETE RESTRICT,
    idempotency_key           TEXT NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
    receipt_printed_count     INT NOT NULL DEFAULT 0 CHECK (receipt_printed_count >= 0),
    completed_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    voided_at                 TIMESTAMPTZ,
    voided_by                 UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    void_reason               TEXT,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_pos_sales_total_math
        CHECK (total_amount = subtotal_amount - discount_amount + tax_amount)
);

CREATE TRIGGER trg_pos_sales_updated_at
    BEFORE UPDATE ON public.pos_sales
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_pos_sales_location_completed ON public.pos_sales (stock_location_id, completed_at DESC);
CREATE INDEX idx_pos_sales_session ON public.pos_sales (register_session_id);
CREATE INDEX idx_pos_sales_customer ON public.pos_sales (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX idx_pos_sales_cashier ON public.pos_sales (cashier_user_id, completed_at DESC);

CREATE OR REPLACE FUNCTION public.enforce_pos_sale_channel_location()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_channel_type TEXT;
    v_channel_loc  UUID;
    v_reg_loc      UUID;
    v_sess_loc     UUID;
    v_sess_reg     UUID;
BEGIN
    SELECT channel_type, stock_location_id
      INTO v_channel_type, v_channel_loc
      FROM public.sales_channels
     WHERE id = NEW.sales_channel_id;

    IF v_channel_type IS DISTINCT FROM 'PHYSICAL_POS' OR v_channel_loc IS DISTINCT FROM NEW.stock_location_id THEN
        RAISE EXCEPTION 'pos_sales sales_channel_id % must be PHYSICAL_POS matching stock_location_id %',
            NEW.sales_channel_id, NEW.stock_location_id
            USING ERRCODE = '23514';
    END IF;

    SELECT stock_location_id INTO v_reg_loc
      FROM public.registers
     WHERE id = NEW.register_id;

    IF v_reg_loc IS DISTINCT FROM NEW.stock_location_id THEN
        RAISE EXCEPTION 'pos_sales register_id % belongs to a different location than %',
            NEW.register_id, NEW.stock_location_id
            USING ERRCODE = '23514';
    END IF;

    SELECT stock_location_id, register_id
      INTO v_sess_loc, v_sess_reg
      FROM public.register_sessions
     WHERE id = NEW.register_session_id;

    IF v_sess_loc IS DISTINCT FROM NEW.stock_location_id OR v_sess_reg IS DISTINCT FROM NEW.register_id THEN
        RAISE EXCEPTION 'pos_sales register_session_id % does not match register % and location %',
            NEW.register_session_id, NEW.register_id, NEW.stock_location_id
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pos_sales_consistency
    BEFORE INSERT OR UPDATE ON public.pos_sales
    FOR EACH ROW EXECUTE FUNCTION public.enforce_pos_sale_channel_location();

CREATE TABLE public.pos_sale_items (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pos_sale_id            UUID NOT NULL REFERENCES public.pos_sales(id) ON DELETE CASCADE,
    variant_id             UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    sku_snapshot           TEXT NOT NULL,
    product_name_snapshot  TEXT NOT NULL,
    variant_label_snapshot TEXT NOT NULL,
    scanned_barcode        TEXT,
    quantity               INT NOT NULL CHECK (quantity > 0),
    returned_qty           INT NOT NULL DEFAULT 0 CHECK (returned_qty >= 0 AND returned_qty <= quantity),
    unit_price             NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
    unit_cost_snapshot     NUMERIC(12,2) NOT NULL CHECK (unit_cost_snapshot >= 0),
    discount_amount        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    tax_class_id           UUID REFERENCES public.tax_classes(id) ON DELETE RESTRICT,
    tax_rate_snapshot      NUMERIC(6,4) NOT NULL DEFAULT 0 CHECK (tax_rate_snapshot >= 0 AND tax_rate_snapshot <= 1),
    tax_amount             NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
    line_total             NUMERIC(12,2) NOT NULL CHECK (line_total >= 0),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_pos_sale_items_line_math
        CHECK (line_total = (unit_price * quantity) - discount_amount + tax_amount)
);

CREATE INDEX idx_pos_sale_items_sale_id ON public.pos_sale_items (pos_sale_id);
CREATE INDEX idx_pos_sale_items_variant_id ON public.pos_sale_items (variant_id);

-- ============================================================================
-- ONLINE ORDERS, ALLOCATIONS, STOCK RESERVATIONS & FULFILLMENTS
-- ============================================================================

CREATE TABLE public.orders (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_number             TEXT NOT NULL UNIQUE CHECK (btrim(order_number) <> ''),
    sales_channel_id         UUID NOT NULL REFERENCES public.sales_channels(id) ON DELETE RESTRICT,
    customer_id              UUID REFERENCES public.customers(id) ON DELETE SET NULL,
    guest_email              CITEXT,
    guest_phone              TEXT,
    status                   TEXT NOT NULL DEFAULT 'ORDER_RECEIVED' CHECK (status IN (
                                 'ORDER_RECEIVED',
                                 'PAYMENT_PENDING',
                                 'PAYMENT_CONFIRMED',
                                 'STOCK_RESERVED',
                                 'PICKING',
                                 'PACKING',
                                 'READY_FOR_DISPATCH',
                                 'PARTIALLY_DISPATCHED',
                                 'DISPATCHED',
                                 'DELIVERED',
                                 'CANCELLED',
                                 'RETURNED',
                                 'RECONCILIATION_REQUIRED'
                             )),
    payment_status           TEXT NOT NULL DEFAULT 'PENDING' CHECK (payment_status IN (
                                 'PENDING',
                                 'AUTHORIZED',
                                 'PAID',
                                 'PARTIALLY_REFUNDED',
                                 'REFUNDED',
                                 'FAILED',
                                 'RECONCILIATION_REQUIRED'
                             )),
    fulfillment_status       TEXT NOT NULL DEFAULT 'UNFULFILLED' CHECK (fulfillment_status IN (
                                 'UNFULFILLED',
                                 'ALLOCATED',
                                 'PICKING',
                                 'PACKING',
                                 'READY_FOR_DISPATCH',
                                 'PARTIALLY_DISPATCHED',
                                 'DISPATCHED',
                                 'DELIVERED',
                                 'CANCELLED'
                             )),
    currency_code            CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    subtotal_amount          NUMERIC(12,2) NOT NULL CHECK (subtotal_amount >= 0),
    discount_amount          NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    shipping_amount          NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (shipping_amount >= 0),
    tax_amount               NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
    total_amount             NUMERIC(12,2) NOT NULL CHECK (total_amount >= 0),
    shipping_address_id      UUID REFERENCES public.customer_addresses(id) ON DELETE SET NULL,
    shipping_address_snapshot JSONB NOT NULL,
    billing_address_snapshot JSONB,
    idempotency_key          TEXT NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
    placed_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    confirmed_at             TIMESTAMPTZ,
    cancelled_at             TIMESTAMPTZ,
    cancel_reason            TEXT,
    notes                    TEXT,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_orders_total_math
        CHECK (total_amount = subtotal_amount - discount_amount + shipping_amount + tax_amount),
    CONSTRAINT chk_orders_customer_or_guest
        CHECK (customer_id IS NOT NULL OR guest_email IS NOT NULL)
);

CREATE TRIGGER trg_orders_updated_at
    BEFORE UPDATE ON public.orders
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_orders_online_channel_check
    BEFORE INSERT OR UPDATE ON public.orders
    FOR EACH ROW EXECUTE FUNCTION public.enforce_online_channel_only();

CREATE INDEX idx_orders_customer_placed ON public.orders (customer_id, placed_at DESC)
    WHERE customer_id IS NOT NULL;
CREATE INDEX idx_orders_status_placed ON public.orders (status, placed_at DESC);
CREATE INDEX idx_orders_payment_status ON public.orders (payment_status);

CREATE TABLE public.order_items (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id               UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    variant_id             UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    sku_snapshot           TEXT NOT NULL,
    product_name_snapshot  TEXT NOT NULL,
    variant_label_snapshot TEXT NOT NULL,
    quantity               INT NOT NULL CHECK (quantity > 0),
    allocated_qty          INT NOT NULL DEFAULT 0 CHECK (allocated_qty >= 0 AND allocated_qty <= quantity),
    fulfilled_qty          INT NOT NULL DEFAULT 0 CHECK (fulfilled_qty >= 0),
    cancelled_qty          INT NOT NULL DEFAULT 0 CHECK (cancelled_qty >= 0),
    returned_qty           INT NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
    unit_price             NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
    unit_cost_snapshot     NUMERIC(12,2) NOT NULL CHECK (unit_cost_snapshot >= 0),
    discount_amount        NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
    tax_class_id           UUID REFERENCES public.tax_classes(id) ON DELETE RESTRICT,
    tax_rate_snapshot      NUMERIC(6,4) NOT NULL DEFAULT 0 CHECK (tax_rate_snapshot >= 0 AND tax_rate_snapshot <= 1),
    tax_amount             NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
    line_total             NUMERIC(12,2) NOT NULL CHECK (line_total >= 0),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_order_items_qty_bounds
        CHECK (fulfilled_qty + cancelled_qty <= quantity AND returned_qty <= fulfilled_qty),
    CONSTRAINT chk_order_items_line_math
        CHECK (line_total = (unit_price * quantity) - discount_amount + tax_amount)
);

CREATE TRIGGER trg_order_items_updated_at
    BEFORE UPDATE ON public.order_items
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_order_items_order_id ON public.order_items (order_id);
CREATE INDEX idx_order_items_variant_id ON public.order_items (variant_id);

CREATE TABLE public.order_allocations (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id          UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    order_item_id     UUID NOT NULL REFERENCES public.order_items(id) ON DELETE CASCADE,
    variant_id        UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    stock_location_id UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    allocated_qty     INT NOT NULL CHECK (allocated_qty > 0),
    fulfilled_qty     INT NOT NULL DEFAULT 0 CHECK (fulfilled_qty >= 0),
    cancelled_qty     INT NOT NULL DEFAULT 0 CHECK (cancelled_qty >= 0),
    status            TEXT NOT NULL DEFAULT 'ALLOCATED' CHECK (status IN (
                          'ALLOCATED',
                          'PICKING',
                          'PACKING',
                          'READY_FOR_DISPATCH',
                          'DISPATCHED',
                          'DELIVERED',
                          'CANCELLED',
                          'REALLOCATED'
                      )),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_order_allocations_qty_bounds
        CHECK (fulfilled_qty + cancelled_qty <= allocated_qty)
);

CREATE TRIGGER trg_order_allocations_updated_at
    BEFORE UPDATE ON public.order_allocations
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_order_allocations_order_loc ON public.order_allocations (order_id, stock_location_id);
CREATE INDEX idx_order_allocations_item_id ON public.order_allocations (order_item_id);
CREATE INDEX idx_order_allocations_location_status ON public.order_allocations (stock_location_id, status);

CREATE TABLE public.stock_reservations (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id            UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    order_item_id       UUID NOT NULL REFERENCES public.order_items(id) ON DELETE CASCADE,
    order_allocation_id UUID REFERENCES public.order_allocations(id) ON DELETE SET NULL,
    variant_id          UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    stock_location_id   UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    quantity            INT NOT NULL CHECK (quantity > 0),
    consumed_qty        INT NOT NULL DEFAULT 0 CHECK (consumed_qty >= 0),
    released_qty        INT NOT NULL DEFAULT 0 CHECK (released_qty >= 0),
    active_qty          INT GENERATED ALWAYS AS (quantity - consumed_qty - released_qty) STORED,
    status              TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN (
                            'ACTIVE',
                            'PARTIALLY_CONSUMED',
                            'CONSUMED',
                            'RELEASED',
                            'EXPIRED'
                        )),
    expires_at          TIMESTAMPTZ,
    confirmed_at        TIMESTAMPTZ,
    released_at         TIMESTAMPTZ,
    consumed_at         TIMESTAMPTZ,
    release_reason      TEXT,
    idempotency_key     TEXT UNIQUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_stock_reservations_qty_bounds
        CHECK (consumed_qty + released_qty <= quantity),
    CONSTRAINT chk_stock_reservations_status_consistency CHECK (
        (status = 'ACTIVE' AND consumed_qty = 0 AND released_qty = 0)
        OR (status = 'PARTIALLY_CONSUMED' AND consumed_qty > 0 AND consumed_qty + released_qty < quantity)
        OR (status = 'CONSUMED' AND consumed_qty > 0 AND consumed_qty + released_qty = quantity)
        OR (status IN ('RELEASED', 'EXPIRED') AND released_qty > 0 AND consumed_qty + released_qty = quantity)
    )
);

CREATE TRIGGER trg_stock_reservations_updated_at
    BEFORE UPDATE ON public.stock_reservations
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_stock_reservations_variant_loc_active
    ON public.stock_reservations (variant_id, stock_location_id)
    WHERE status IN ('ACTIVE', 'PARTIALLY_CONSUMED');
CREATE INDEX idx_stock_reservations_expiry
    ON public.stock_reservations (expires_at)
    WHERE status IN ('ACTIVE', 'PARTIALLY_CONSUMED') AND expires_at IS NOT NULL;
CREATE INDEX idx_stock_reservations_order_id ON public.stock_reservations (order_id);

CREATE TABLE public.fulfillments (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fulfillment_number     TEXT NOT NULL UNIQUE CHECK (btrim(fulfillment_number) <> ''),
    order_id               UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    stock_location_id      UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    status                 TEXT NOT NULL DEFAULT 'PICKING' CHECK (status IN (
                               'PICKING',
                               'PACKING',
                               'READY_FOR_DISPATCH',
                               'DISPATCHED',
                               'DELIVERED',
                               'CANCELLED'
                           )),
    fulfillment_method     TEXT NOT NULL DEFAULT 'SHIPPING' CHECK (fulfillment_method IN (
                               'SHIPPING',
                               'BRANCH_PICKUP',
                               'CONSOLIDATION'
                           )),
    carrier_name           TEXT,
    tracking_number        TEXT,
    tracking_url           TEXT,
    inventory_operation_id UUID UNIQUE REFERENCES public.inventory_operations(id) ON DELETE RESTRICT,
    idempotency_key        TEXT UNIQUE,
    assigned_to_user_id    UUID REFERENCES public.users(id) ON DELETE SET NULL,
    picked_at              TIMESTAMPTZ,
    packed_at              TIMESTAMPTZ,
    dispatched_at          TIMESTAMPTZ,
    delivered_at           TIMESTAMPTZ,
    notes                  TEXT,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_fulfillments_dispatch_requires_operation CHECK (
        status NOT IN ('DISPATCHED', 'DELIVERED') OR inventory_operation_id IS NOT NULL
    )
);

CREATE TRIGGER trg_fulfillments_updated_at
    BEFORE UPDATE ON public.fulfillments
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_fulfillments_order_id ON public.fulfillments (order_id);
CREATE INDEX idx_fulfillments_location_status ON public.fulfillments (stock_location_id, status);

CREATE TABLE public.fulfillment_items (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fulfillment_id       UUID NOT NULL REFERENCES public.fulfillments(id) ON DELETE CASCADE,
    order_item_id        UUID NOT NULL REFERENCES public.order_items(id) ON DELETE RESTRICT,
    order_allocation_id  UUID NOT NULL REFERENCES public.order_allocations(id) ON DELETE RESTRICT,
    stock_reservation_id UUID REFERENCES public.stock_reservations(id) ON DELETE RESTRICT,
    variant_id           UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    quantity             INT NOT NULL CHECK (quantity > 0),
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_fulfillment_items_fulfillment_id ON public.fulfillment_items (fulfillment_id);
CREATE INDEX idx_fulfillment_items_reservation_id ON public.fulfillment_items (stock_reservation_id)
    WHERE stock_reservation_id IS NOT NULL;
