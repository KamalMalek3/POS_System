-- 005_operations_and_finance.sql
-- Branch stock transfers, physical stock counts, stock adjustments, stock receipts,
-- payments, payment attempts, webhook payment events, returns, and refunds.

-- ============================================================================
-- INVENTORY OPERATIONS (TRANSFERS, STOCKTAKES, ADJUSTMENTS, RECEIPTS)
-- ============================================================================

CREATE TABLE public.stock_transfers (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transfer_number         TEXT NOT NULL UNIQUE CHECK (btrim(transfer_number) <> ''),
    source_location_id      UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    destination_location_id UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    status                  TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN (
                                'REQUESTED',
                                'APPROVED',
                                'PICKING',
                                'DISPATCHED',
                                'IN_TRANSIT',
                                'PARTIALLY_RECEIVED',
                                'COMPLETED',
                                'CANCELLED',
                                'DISCREPANCY_REVIEW'
                            )),
    requested_by            UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    approved_by             UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    dispatched_by           UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    received_by             UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    dispatch_operation_id   UUID UNIQUE REFERENCES public.inventory_operations(id) ON DELETE RESTRICT,
    requested_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    approved_at             TIMESTAMPTZ,
    dispatched_at           TIMESTAMPTZ,
    completed_at            TIMESTAMPTZ,
    notes                   TEXT,
    idempotency_key         TEXT UNIQUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_stock_transfers_distinct_locations
        CHECK (source_location_id <> destination_location_id)
);

CREATE TRIGGER trg_stock_transfers_updated_at
    BEFORE UPDATE ON public.stock_transfers
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_stock_transfers_source_status ON public.stock_transfers (source_location_id, status);
CREATE INDEX idx_stock_transfers_dest_status ON public.stock_transfers (destination_location_id, status);

CREATE TABLE public.stock_transfer_items (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    stock_transfer_id UUID NOT NULL REFERENCES public.stock_transfers(id) ON DELETE CASCADE,
    variant_id        UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    requested_qty     INT NOT NULL CHECK (requested_qty > 0),
    approved_qty      INT CHECK (approved_qty IS NULL OR approved_qty >= 0),
    dispatched_qty    INT NOT NULL DEFAULT 0 CHECK (dispatched_qty >= 0),
    received_qty      INT NOT NULL DEFAULT 0 CHECK (received_qty >= 0),
    damaged_qty       INT NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
    discrepancy_qty   INT GENERATED ALWAYS AS (received_qty + damaged_qty - dispatched_qty) STORED,
    discrepancy_notes TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (stock_transfer_id, variant_id)
);

CREATE TRIGGER trg_stock_transfer_items_updated_at
    BEFORE UPDATE ON public.stock_transfer_items
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_stock_transfer_items_variant_id ON public.stock_transfer_items (variant_id);

CREATE TABLE public.stock_counts (
    id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    count_number                 TEXT NOT NULL UNIQUE CHECK (btrim(count_number) <> ''),
    stock_location_id            UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    scope_type                   TEXT NOT NULL CHECK (scope_type IN ('FULL_BRANCH', 'CATEGORY', 'PARTIAL')),
    category_id                  UUID REFERENCES public.categories(id) ON DELETE RESTRICT,
    concurrency_policy           TEXT NOT NULL DEFAULT 'SNAPSHOT_WITH_DELTA_RECONCILIATION'
                                     CHECK (concurrency_policy IN ('FREEZE_BRANCH', 'SNAPSHOT_WITH_DELTA_RECONCILIATION')),
    status                       TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN (
                                     'DRAFT',
                                     'IN_PROGRESS',
                                     'PENDING_REVIEW',
                                     'APPROVED',
                                     'RECONCILED',
                                     'CANCELLED'
                                 )),
    snapshot_at                  TIMESTAMPTZ,
    started_by                   UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    submitted_by                 UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    approved_by                  UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    reconciliation_operation_id  UUID UNIQUE REFERENCES public.inventory_operations(id) ON DELETE RESTRICT,
    notes                        TEXT,
    started_at                   TIMESTAMPTZ,
    completed_at                 TIMESTAMPTZ,
    created_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_stock_counts_category_scope
        CHECK (scope_type <> 'CATEGORY' OR category_id IS NOT NULL)
);

CREATE TRIGGER trg_stock_counts_updated_at
    BEFORE UPDATE ON public.stock_counts
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_stock_counts_location_status ON public.stock_counts (stock_location_id, status);

CREATE TABLE public.stock_count_items (
    id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    stock_count_id             UUID NOT NULL REFERENCES public.stock_counts(id) ON DELETE CASCADE,
    variant_id                 UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    expected_qty               INT NOT NULL CHECK (expected_qty >= 0),
    counted_qty                INT CHECK (counted_qty IS NULL OR counted_qty >= 0),
    movement_delta_during_count INT NOT NULL DEFAULT 0,
    variance_qty               INT GENERATED ALWAYS AS (
                                   CASE
                                       WHEN counted_qty IS NULL THEN NULL
                                       ELSE counted_qty - (expected_qty + movement_delta_during_count)
                                   END
                               ) STORED,
    investigation_notes        TEXT,
    counted_by                 UUID REFERENCES public.users(id) ON DELETE SET NULL,
    counted_at                 TIMESTAMPTZ,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (stock_count_id, variant_id)
);

CREATE TRIGGER trg_stock_count_items_updated_at
    BEFORE UPDATE ON public.stock_count_items
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_stock_count_items_variant_id ON public.stock_count_items (variant_id);

CREATE TABLE public.stock_adjustments (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    adjustment_number      TEXT NOT NULL UNIQUE CHECK (btrim(adjustment_number) <> ''),
    stock_location_id      UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    adjustment_type        TEXT NOT NULL CHECK (adjustment_type IN (
                               'MANUAL_CORRECTION',
                               'DAMAGED_MERCHANDISE',
                               'SHRINKAGE',
                               'FOUND_STOCK',
                               'QUARANTINE_IN',
                               'QUARANTINE_OUT',
                               'TRANSFER_DISCREPANCY_RESOLUTION'
                           )),
    status                 TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN (
                               'DRAFT',
                               'PENDING_APPROVAL',
                               'APPROVED',
                               'POSTED',
                               'REJECTED'
                           )),
    reason                 TEXT NOT NULL CHECK (btrim(reason) <> ''),
    requested_by           UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    approved_by            UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    posted_at              TIMESTAMPTZ,
    inventory_operation_id UUID UNIQUE REFERENCES public.inventory_operations(id) ON DELETE RESTRICT,
    idempotency_key        TEXT UNIQUE,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_stock_adjustments_updated_at
    BEFORE UPDATE ON public.stock_adjustments
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_stock_adjustments_location_status ON public.stock_adjustments (stock_location_id, status);

CREATE TABLE public.stock_adjustment_items (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    stock_adjustment_id UUID NOT NULL REFERENCES public.stock_adjustments(id) ON DELETE CASCADE,
    variant_id          UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    qty_delta           INT NOT NULL,
    quarantined_delta   INT NOT NULL DEFAULT 0,
    unit_cost_snapshot  NUMERIC(12,2) CHECK (unit_cost_snapshot IS NULL OR unit_cost_snapshot >= 0),
    notes               TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_stock_adjustment_items_nonzero
        CHECK (qty_delta <> 0 OR quarantined_delta <> 0),
    UNIQUE (stock_adjustment_id, variant_id)
);

CREATE TABLE public.stock_receipts (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_number         TEXT NOT NULL UNIQUE CHECK (btrim(receipt_number) <> ''),
    stock_location_id      UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    receipt_type           TEXT NOT NULL CHECK (receipt_type IN (
                               'SUPPLIER_RECEIPT',
                               'OPENING_BALANCE',
                               'TRANSFER_RECEIPT'
                           )),
    supplier_name          TEXT,
    supplier_invoice_ref   TEXT,
    stock_transfer_id      UUID REFERENCES public.stock_transfers(id) ON DELETE RESTRICT,
    status                 TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'CANCELLED')),
    received_by            UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    approved_by            UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    inventory_operation_id UUID UNIQUE REFERENCES public.inventory_operations(id) ON DELETE RESTRICT,
    received_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    notes                  TEXT,
    idempotency_key        TEXT UNIQUE,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_stock_receipts_transfer_link
        CHECK (receipt_type <> 'TRANSFER_RECEIPT' OR stock_transfer_id IS NOT NULL)
);

CREATE TRIGGER trg_stock_receipts_updated_at
    BEFORE UPDATE ON public.stock_receipts
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_stock_receipts_location_status ON public.stock_receipts (stock_location_id, status);
CREATE INDEX idx_stock_receipts_transfer_id ON public.stock_receipts (stock_transfer_id)
    WHERE stock_transfer_id IS NOT NULL;

CREATE TABLE public.stock_receipt_items (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    stock_receipt_id UUID NOT NULL REFERENCES public.stock_receipts(id) ON DELETE CASCADE,
    variant_id       UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    quantity         INT NOT NULL CHECK (quantity > 0),
    damaged_qty      INT NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0 AND damaged_qty <= quantity),
    unit_cost        NUMERIC(12,2) NOT NULL CHECK (unit_cost >= 0),
    notes            TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (stock_receipt_id, variant_id)
);

-- ============================================================================
-- FINANCE: PAYMENTS, ATTEMPTS, WEBHOOK EVENTS, RETURNS & REFUNDS
-- ============================================================================

CREATE TABLE public.payments (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_number      TEXT NOT NULL UNIQUE CHECK (btrim(payment_number) <> ''),
    pos_sale_id         UUID REFERENCES public.pos_sales(id) ON DELETE RESTRICT,
    order_id            UUID REFERENCES public.orders(id) ON DELETE RESTRICT,
    register_session_id UUID REFERENCES public.register_sessions(id) ON DELETE RESTRICT,
    payment_method      TEXT NOT NULL CHECK (payment_method IN (
                            'CASH',
                            'CARD_TERMINAL',
                            'ONLINE_CARD',
                            'ONLINE_WALLET',
                            'BANK_TRANSFER',
                            'STORE_CREDIT'
                        )),
    provider_name       TEXT,
    provider_payment_id TEXT,
    status              TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN (
                            'PENDING',
                            'AUTHORIZED',
                            'CAPTURED',
                            'FAILED',
                            'CANCELLED',
                            'PARTIALLY_REFUNDED',
                            'REFUNDED',
                            'RECONCILIATION_REQUIRED'
                        )),
    amount              NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    currency_code       CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    tendered_amount     NUMERIC(12,2) CHECK (tendered_amount IS NULL OR tendered_amount >= 0),
    change_given_amount NUMERIC(12,2) CHECK (change_given_amount IS NULL OR change_given_amount >= 0),
    card_brand          TEXT,
    card_last4          CHAR(4) CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
    authorization_code  TEXT,
    idempotency_key     TEXT NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
    captured_at         TIMESTAMPTZ,
    recorded_by         UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_payments_single_source
        CHECK (((pos_sale_id IS NOT NULL)::int + (order_id IS NOT NULL)::int) = 1)
);

CREATE TRIGGER trg_payments_updated_at
    BEFORE UPDATE ON public.payments
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX uq_payments_provider_id
    ON public.payments (provider_name, provider_payment_id)
    WHERE provider_payment_id IS NOT NULL;

CREATE INDEX idx_payments_pos_sale_id ON public.payments (pos_sale_id) WHERE pos_sale_id IS NOT NULL;
CREATE INDEX idx_payments_order_id ON public.payments (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_payments_register_session ON public.payments (register_session_id) WHERE register_session_id IS NOT NULL;

CREATE TABLE public.payment_attempts (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id            UUID REFERENCES public.orders(id) ON DELETE CASCADE,
    pos_sale_id         UUID REFERENCES public.pos_sales(id) ON DELETE CASCADE,
    payment_id          UUID REFERENCES public.payments(id) ON DELETE SET NULL,
    provider_name       TEXT NOT NULL CHECK (btrim(provider_name) <> ''),
    provider_intent_id  TEXT,
    checkout_session_id TEXT,
    status              TEXT NOT NULL DEFAULT 'INITIATED' CHECK (status IN (
                            'INITIATED',
                            'REDIRECTED',
                            'PROCESSING',
                            'SUCCEEDED',
                            'FAILED',
                            'EXPIRED',
                            'ABANDONED',
                            'RECONCILIATION_REQUIRED'
                        )),
    amount              NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    currency_code       CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    failure_code        TEXT,
    failure_message     TEXT,
    expires_at          TIMESTAMPTZ,
    idempotency_key     TEXT NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_payment_attempts_single_source
        CHECK (((order_id IS NOT NULL)::int + (pos_sale_id IS NOT NULL)::int) = 1)
);

CREATE TRIGGER trg_payment_attempts_updated_at
    BEFORE UPDATE ON public.payment_attempts
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX uq_payment_attempts_provider_intent
    ON public.payment_attempts (provider_name, provider_intent_id)
    WHERE provider_intent_id IS NOT NULL;

CREATE INDEX idx_payment_attempts_order_id ON public.payment_attempts (order_id) WHERE order_id IS NOT NULL;

CREATE TABLE public.payment_events (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_name      TEXT NOT NULL CHECK (btrim(provider_name) <> ''),
    provider_event_id  TEXT NOT NULL CHECK (btrim(provider_event_id) <> ''),
    event_type         TEXT NOT NULL CHECK (btrim(event_type) <> ''),
    payment_attempt_id UUID REFERENCES public.payment_attempts(id) ON DELETE SET NULL,
    payment_id         UUID REFERENCES public.payments(id) ON DELETE SET NULL,
    order_id           UUID REFERENCES public.orders(id) ON DELETE SET NULL,
    signature_verified BOOLEAN NOT NULL,
    processing_status  TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (processing_status IN (
                           'RECEIVED',
                           'PROCESSED',
                           'IGNORED_DUPLICATE',
                           'RECONCILIATION_REQUIRED',
                           'FAILED'
                       )),
    payload            JSONB NOT NULL,
    error_message      TEXT,
    received_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at       TIMESTAMPTZ,
    UNIQUE (provider_name, provider_event_id)
);

CREATE INDEX idx_payment_events_status_received ON public.payment_events (processing_status, received_at);
CREATE INDEX idx_payment_events_order_id ON public.payment_events (order_id) WHERE order_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.prevent_payment_event_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'payment_events records cannot be deleted'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.provider_name IS DISTINCT FROM OLD.provider_name
       OR NEW.provider_event_id IS DISTINCT FROM OLD.provider_event_id
       OR NEW.event_type IS DISTINCT FROM OLD.event_type
       OR NEW.signature_verified IS DISTINCT FROM OLD.signature_verified
       OR NEW.payload IS DISTINCT FROM OLD.payload
       OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN
        RAISE EXCEPTION 'Immutable columns on payment_events cannot be modified after ingestion'
            USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_payment_events_immutable
    BEFORE UPDATE OR DELETE ON public.payment_events
    FOR EACH ROW EXECUTE FUNCTION public.prevent_payment_event_tampering();

CREATE TABLE public.returns (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    return_number          TEXT NOT NULL UNIQUE CHECK (btrim(return_number) <> ''),
    pos_sale_id            UUID REFERENCES public.pos_sales(id) ON DELETE RESTRICT,
    order_id               UUID REFERENCES public.orders(id) ON DELETE RESTRICT,
    customer_id            UUID REFERENCES public.customers(id) ON DELETE SET NULL,
    return_location_id     UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    sales_channel_id       UUID NOT NULL REFERENCES public.sales_channels(id) ON DELETE RESTRICT,
    is_exchange            BOOLEAN NOT NULL DEFAULT false,
    exchange_pos_sale_id   UUID REFERENCES public.pos_sales(id) ON DELETE RESTRICT,
    status                 TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN (
                               'REQUESTED',
                               'APPROVED',
                               'RECEIVED',
                               'COMPLETED',
                               'REJECTED'
                           )),
    reason                 TEXT NOT NULL CHECK (btrim(reason) <> ''),
    total_refund_amount    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_refund_amount >= 0),
    currency_code          CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    processed_by           UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    approved_by            UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    inventory_operation_id UUID UNIQUE REFERENCES public.inventory_operations(id) ON DELETE RESTRICT,
    idempotency_key        TEXT NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
    completed_at           TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_returns_single_source
        CHECK (((pos_sale_id IS NOT NULL)::int + (order_id IS NOT NULL)::int) = 1)
);

CREATE TRIGGER trg_returns_updated_at
    BEFORE UPDATE ON public.returns
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_returns_pos_sale_id ON public.returns (pos_sale_id) WHERE pos_sale_id IS NOT NULL;
CREATE INDEX idx_returns_order_id ON public.returns (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_returns_location_status ON public.returns (return_location_id, status);

CREATE TABLE public.return_items (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    return_id           UUID NOT NULL REFERENCES public.returns(id) ON DELETE CASCADE,
    pos_sale_item_id    UUID REFERENCES public.pos_sale_items(id) ON DELETE RESTRICT,
    order_item_id       UUID REFERENCES public.order_items(id) ON DELETE RESTRICT,
    variant_id          UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    quantity            INT NOT NULL CHECK (quantity > 0),
    item_condition      TEXT NOT NULL CHECK (item_condition IN (
                            'RESELLABLE',
                            'DAMAGED',
                            'DEFECTIVE',
                            'OPENED_INSPECTION'
                        )),
    restock_disposition TEXT NOT NULL CHECK (restock_disposition IN (
                            'RESTOCK_AVAILABLE',
                            'QUARANTINE',
                            'WRITE_OFF'
                        )),
    refund_unit_amount  NUMERIC(12,2) NOT NULL CHECK (refund_unit_amount >= 0),
    refund_tax_amount   NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (refund_tax_amount >= 0),
    refund_line_total   NUMERIC(12,2) NOT NULL CHECK (refund_line_total >= 0),
    notes               TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_return_items_single_source
        CHECK (((pos_sale_item_id IS NOT NULL)::int + (order_item_id IS NOT NULL)::int) = 1),
    -- Non-resellable merchandise can never automatically enter sellable stock.
    CONSTRAINT chk_return_items_damaged_cannot_restock
        CHECK (item_condition = 'RESELLABLE' OR restock_disposition <> 'RESTOCK_AVAILABLE')
);

CREATE INDEX idx_return_items_return_id ON public.return_items (return_id);

CREATE TABLE public.refunds (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    refund_number       TEXT NOT NULL UNIQUE CHECK (btrim(refund_number) <> ''),
    payment_id          UUID NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
    return_id           UUID REFERENCES public.returns(id) ON DELETE RESTRICT,
    order_id            UUID REFERENCES public.orders(id) ON DELETE RESTRICT,
    pos_sale_id         UUID REFERENCES public.pos_sales(id) ON DELETE RESTRICT,
    register_session_id UUID REFERENCES public.register_sessions(id) ON DELETE RESTRICT,
    refund_method       TEXT NOT NULL CHECK (refund_method IN (
                            'CASH',
                            'ORIGINAL_PAYMENT_METHOD',
                            'CARD_TERMINAL',
                            'BANK_TRANSFER',
                            'STORE_CREDIT'
                        )),
    provider_refund_id  TEXT,
    status              TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN (
                            'PENDING',
                            'SUCCEEDED',
                            'FAILED',
                            'RECONCILIATION_REQUIRED'
                        )),
    amount              NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    currency_code       CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    reason              TEXT,
    processed_by        UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    approved_by         UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    idempotency_key     TEXT NOT NULL UNIQUE CHECK (btrim(idempotency_key) <> ''),
    completed_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_refunds_updated_at
    BEFORE UPDATE ON public.refunds
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_refunds_payment_id ON public.refunds (payment_id);
CREATE INDEX idx_refunds_return_id ON public.refunds (return_id) WHERE return_id IS NOT NULL;
CREATE INDEX idx_refunds_register_session ON public.refunds (register_session_id) WHERE register_session_id IS NOT NULL;
