-- 003_customers_and_inventory_ledger.sql
-- Centralized customer database, authoritative inventory balances,
-- append-only inventory ledger, idempotency, audit, and outbox tables.

-- ============================================================================
-- CENTRALIZED CUSTOMERS (OMNICHANNEL + LOYALTY-READY HOOK)
-- ============================================================================

CREATE TABLE public.customers (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_code           TEXT NOT NULL UNIQUE CHECK (btrim(customer_code) <> ''),
    user_id                 UUID UNIQUE REFERENCES public.users(id) ON DELETE SET NULL,
    first_name              TEXT NOT NULL CHECK (btrim(first_name) <> ''),
    last_name               TEXT,
    full_name               TEXT GENERATED ALWAYS AS (btrim(first_name || ' ' || COALESCE(last_name, ''))) STORED,
    primary_email           CITEXT,
    primary_phone           TEXT,
    status                  TEXT NOT NULL DEFAULT 'ACTIVE'
                                CHECK (status IN ('ACTIVE', 'MERGED', 'INACTIVE', 'DELETED')),
    merged_into_customer_id UUID REFERENCES public.customers(id) ON DELETE RESTRICT,
    merged_at               TIMESTAMPTZ,
    merged_by               UUID REFERENCES public.users(id) ON DELETE SET NULL,
    marketing_email_consent BOOLEAN NOT NULL DEFAULT false,
    marketing_sms_consent   BOOLEAN NOT NULL DEFAULT false,
    consent_updated_at      TIMESTAMPTZ,
    loyalty_external_ref    TEXT,
    metadata                JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by              UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_customers_no_self_merge
        CHECK (merged_into_customer_id IS NULL OR merged_into_customer_id <> id),
    CONSTRAINT chk_customers_merge_consistency CHECK (
        (status = 'MERGED' AND merged_into_customer_id IS NOT NULL)
        OR (status <> 'MERGED' AND merged_into_customer_id IS NULL)
    )
);

CREATE TRIGGER trg_customers_updated_at
    BEFORE UPDATE ON public.customers
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX uq_customers_active_email
    ON public.customers (primary_email)
    WHERE primary_email IS NOT NULL AND status = 'ACTIVE';

CREATE UNIQUE INDEX uq_customers_active_phone
    ON public.customers (primary_phone)
    WHERE primary_phone IS NOT NULL AND status = 'ACTIVE';

CREATE INDEX idx_customers_name_trgm ON public.customers USING gin (full_name gin_trgm_ops);

CREATE TABLE public.customer_contacts (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id      UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
    contact_type     TEXT NOT NULL CHECK (contact_type IN ('EMAIL', 'PHONE')),
    contact_value    CITEXT NOT NULL,
    normalized_value TEXT NOT NULL CHECK (btrim(normalized_value) <> ''),
    is_primary       BOOLEAN NOT NULL DEFAULT false,
    is_verified      BOOLEAN NOT NULL DEFAULT false,
    verified_at      TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (customer_id, contact_type, normalized_value)
);

CREATE TRIGGER trg_customer_contacts_updated_at
    BEFORE UPDATE ON public.customer_contacts
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_customer_contacts_lookup
    ON public.customer_contacts (contact_type, normalized_value);

CREATE TABLE public.customer_addresses (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id         UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
    label               TEXT,
    recipient_name      TEXT NOT NULL CHECK (btrim(recipient_name) <> ''),
    phone               TEXT,
    address_line1       TEXT NOT NULL CHECK (btrim(address_line1) <> ''),
    address_line2       TEXT,
    city                TEXT NOT NULL CHECK (btrim(city) <> ''),
    state_region        TEXT,
    postal_code         TEXT,
    country_code        CHAR(2) NOT NULL DEFAULT 'US' CHECK (country_code ~ '^[A-Z]{2}$'),
    is_default_shipping BOOLEAN NOT NULL DEFAULT false,
    is_default_billing  BOOLEAN NOT NULL DEFAULT false,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_customer_addresses_updated_at
    BEFORE UPDATE ON public.customer_addresses
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_customer_addresses_customer_id ON public.customer_addresses (customer_id);

-- ============================================================================
-- CENTRAL INVENTORY ENGINE (BALANCES & APPEND-ONLY LEDGER)
-- ============================================================================

CREATE TABLE public.inventory_balances (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    variant_id            UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    stock_location_id     UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    on_hand_qty           INT NOT NULL DEFAULT 0 CHECK (on_hand_qty >= 0),
    reserved_qty          INT NOT NULL DEFAULT 0 CHECK (reserved_qty >= 0),
    quarantined_qty       INT NOT NULL DEFAULT 0 CHECK (quarantined_qty >= 0),
    incoming_qty          INT NOT NULL DEFAULT 0 CHECK (incoming_qty >= 0),
    outgoing_transfer_qty INT NOT NULL DEFAULT 0 CHECK (outgoing_transfer_qty >= 0),
    available_qty         INT GENERATED ALWAYS AS (on_hand_qty - reserved_qty - quarantined_qty) STORED,
    version               BIGINT NOT NULL DEFAULT 1,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (variant_id, stock_location_id),
    CONSTRAINT chk_inventory_balances_available_non_negative
        CHECK (on_hand_qty >= reserved_qty + quarantined_qty)
);

CREATE TRIGGER trg_inventory_balances_updated_at
    BEFORE UPDATE ON public.inventory_balances
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_inventory_balances_location_variant
    ON public.inventory_balances (stock_location_id, variant_id);

CREATE TABLE public.inventory_operations (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    operation_type      TEXT NOT NULL CHECK (operation_type IN (
                            'OPENING_BALANCE',
                            'POS_SALE',
                            'ONLINE_FULFILLMENT',
                            'CUSTOMER_RETURN',
                            'SUPPLIER_RECEIPT',
                            'TRANSFER_DISPATCH',
                            'TRANSFER_RECEIPT',
                            'MANUAL_ADJUSTMENT',
                            'DAMAGED_WRITE_OFF',
                            'QUARANTINE_MOVE',
                            'QUARANTINE_RELEASE',
                            'STOCKTAKE_CORRECTION'
                        )),
    reference_type      TEXT NOT NULL CHECK (btrim(reference_type) <> ''),
    reference_id        UUID,
    idempotency_key     TEXT UNIQUE,
    actor_user_id       UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    approved_by_user_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    reason              TEXT,
    notes               TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_inventory_operations_ref
    ON public.inventory_operations (reference_type, reference_id);

CREATE TRIGGER trg_inventory_operations_append_only
    BEFORE UPDATE OR DELETE ON public.inventory_operations
    FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

CREATE TABLE public.inventory_movements (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ledger_seq            BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
    operation_id          UUID NOT NULL REFERENCES public.inventory_operations(id) ON DELETE RESTRICT,
    variant_id            UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
    stock_location_id     UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    movement_type         TEXT NOT NULL CHECK (movement_type IN (
                              'OPENING_BALANCE',
                              'POS_SALE',
                              'ONLINE_FULFILLMENT',
                              'CUSTOMER_RETURN',
                              'SUPPLIER_RECEIPT',
                              'TRANSFER_DISPATCH',
                              'TRANSFER_RECEIPT',
                              'MANUAL_ADJUSTMENT',
                              'DAMAGED_MERCHANDISE',
                              'STOCKTAKE_CORRECTION',
                              'QUARANTINE_IN',
                              'QUARANTINE_OUT'
                          )),
    qty_delta             INT NOT NULL,
    reserved_delta        INT NOT NULL DEFAULT 0,
    quarantined_delta     INT NOT NULL DEFAULT 0,
    on_hand_after         INT NOT NULL CHECK (on_hand_after >= 0),
    reserved_after        INT NOT NULL CHECK (reserved_after >= 0),
    quarantined_after     INT NOT NULL CHECK (quarantined_after >= 0),
    available_after       INT NOT NULL CHECK (available_after >= 0),
    unit_cost             NUMERIC(12,2) CHECK (unit_cost IS NULL OR unit_cost >= 0),
    source_reference_type TEXT,
    source_reference_id   UUID,
    actor_user_id         UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    actor_type            TEXT NOT NULL DEFAULT 'USER' CHECK (actor_type IN ('USER', 'SYSTEM')),
    approval_reference    TEXT,
    reason                TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_inventory_movements_nonzero_delta
        CHECK (qty_delta <> 0 OR reserved_delta <> 0 OR quarantined_delta <> 0),
    CONSTRAINT chk_inventory_movements_balance_math
        CHECK (available_after = on_hand_after - reserved_after - quarantined_after),
    CONSTRAINT chk_inventory_movements_actor
        CHECK (actor_type = 'SYSTEM' OR actor_user_id IS NOT NULL)
);

CREATE INDEX idx_inventory_movements_variant_loc_time
    ON public.inventory_movements (variant_id, stock_location_id, ledger_seq DESC);
CREATE INDEX idx_inventory_movements_operation_id
    ON public.inventory_movements (operation_id);
CREATE INDEX idx_inventory_movements_source_ref
    ON public.inventory_movements (source_reference_type, source_reference_id)
    WHERE source_reference_id IS NOT NULL;

CREATE TRIGGER trg_inventory_movements_append_only
    BEFORE UPDATE OR DELETE ON public.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

-- ============================================================================
-- RELIABILITY: IDEMPOTENCY, AUDIT EVENTS & OUTBOX
-- ============================================================================

CREATE TABLE public.idempotency_records (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope                TEXT NOT NULL CHECK (btrim(scope) <> ''),
    idempotency_key      TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
    actor_user_id        UUID REFERENCES public.users(id) ON DELETE SET NULL,
    request_hash         TEXT NOT NULL CHECK (btrim(request_hash) <> ''),
    status               TEXT NOT NULL DEFAULT 'IN_PROGRESS'
                             CHECK (status IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')),
    response_status_code INT,
    response_body        JSONB,
    resource_type        TEXT,
    resource_id          UUID,
    locked_until         TIMESTAMPTZ,
    expires_at           TIMESTAMPTZ NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (scope, idempotency_key)
);

CREATE TRIGGER trg_idempotency_records_updated_at
    BEFORE UPDATE ON public.idempotency_records
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_idempotency_records_expires_at ON public.idempotency_records (expires_at);

CREATE TABLE public.audit_events (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_seq         BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
    actor_user_id     UUID REFERENCES public.users(id) ON DELETE SET NULL,
    actor_type        TEXT NOT NULL DEFAULT 'USER' CHECK (actor_type IN ('USER', 'SYSTEM', 'WEBHOOK')),
    stock_location_id UUID REFERENCES public.stock_locations(id) ON DELETE SET NULL,
    action            TEXT NOT NULL CHECK (btrim(action) <> ''),
    entity_type       TEXT NOT NULL CHECK (btrim(entity_type) <> ''),
    entity_id         UUID,
    before_state      JSONB,
    after_state       JSONB,
    metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address        INET,
    user_agent        TEXT,
    request_id        TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_events_entity ON public.audit_events (entity_type, entity_id, event_seq DESC);
CREATE INDEX idx_audit_events_actor_time ON public.audit_events (actor_user_id, created_at DESC);
CREATE INDEX idx_audit_events_location_time ON public.audit_events (stock_location_id, created_at DESC)
    WHERE stock_location_id IS NOT NULL;

CREATE TRIGGER trg_audit_events_append_only
    BEFORE UPDATE OR DELETE ON public.audit_events
    FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

CREATE TABLE public.outbox_events (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_seq       BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
    aggregate_type  TEXT NOT NULL CHECK (btrim(aggregate_type) <> ''),
    aggregate_id    UUID NOT NULL,
    event_type      TEXT NOT NULL CHECK (btrim(event_type) <> ''),
    payload         JSONB NOT NULL,
    status          TEXT NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED', 'DEAD_LETTER')),
    attempts        INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    max_attempts    INT NOT NULL DEFAULT 10 CHECK (max_attempts > 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_error      TEXT,
    published_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_outbox_events_pending
    ON public.outbox_events (next_attempt_at, event_seq)
    WHERE status IN ('PENDING', 'FAILED');
CREATE INDEX idx_outbox_events_aggregate
    ON public.outbox_events (aggregate_type, aggregate_id);
