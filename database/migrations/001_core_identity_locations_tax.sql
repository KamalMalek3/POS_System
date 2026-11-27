-- 001_core_identity_locations_tax.sql
-- Extensions, shared trigger helpers, RBAC identity, tax configuration,
-- physical stock locations, sales channels, and branch assignments.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Shared trigger helper: keep updated_at current on row modifications.
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

-- Shared trigger helper: block UPDATE and DELETE on append-only tables.
CREATE OR REPLACE FUNCTION public.prevent_append_only_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Table %.% is append-only; % is forbidden', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
        USING ERRCODE = '42501';
END;
$$;

-- ============================================================================
-- IDENTITY & RBAC
-- ============================================================================

CREATE TABLE public.users (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email               CITEXT NOT NULL UNIQUE,
    username            CITEXT UNIQUE,
    password_hash       TEXT NOT NULL,
    full_name           TEXT NOT NULL CHECK (btrim(full_name) <> ''),
    phone               TEXT,
    user_type           TEXT NOT NULL CHECK (user_type IN ('STAFF', 'CUSTOMER')),
    is_active           BOOLEAN NOT NULL DEFAULT true,
    last_login_at       TIMESTAMPTZ,
    password_changed_at TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_users_updated_at
    BEFORE UPDATE ON public.users
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_users_user_type_active ON public.users (user_type, is_active);

CREATE TABLE public.roles (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code        TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
    name        TEXT NOT NULL CHECK (btrim(name) <> ''),
    description TEXT,
    is_system   BOOLEAN NOT NULL DEFAULT true,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_roles_updated_at
    BEFORE UPDATE ON public.roles
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.permissions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code        TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9_.:-]*$'),
    module      TEXT NOT NULL CHECK (btrim(module) <> ''),
    description TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.role_permissions (
    role_id       UUID NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
    permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (role_id, permission_id)
);

CREATE INDEX idx_role_permissions_permission_id ON public.role_permissions (permission_id);

CREATE TABLE public.user_roles (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    role_id     UUID NOT NULL REFERENCES public.roles(id) ON DELETE RESTRICT,
    assigned_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at  TIMESTAMPTZ,
    CONSTRAINT chk_user_roles_revoked_after_assigned
        CHECK (revoked_at IS NULL OR revoked_at >= assigned_at)
);

CREATE UNIQUE INDEX uq_user_roles_active
    ON public.user_roles (user_id, role_id)
    WHERE revoked_at IS NULL;

CREATE INDEX idx_user_roles_role_id ON public.user_roles (role_id);

CREATE TABLE public.user_sessions (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id            UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    refresh_token_hash TEXT NOT NULL UNIQUE,
    device_info        JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address         INET,
    expires_at         TIMESTAMPTZ NOT NULL,
    revoked_at         TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_user_sessions_user_id ON public.user_sessions (user_id);
CREATE INDEX idx_user_sessions_active_expiry ON public.user_sessions (expires_at) WHERE revoked_at IS NULL;

-- ============================================================================
-- TAX & SYSTEM CONFIGURATION
-- ============================================================================

CREATE TABLE public.tax_classes (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code       TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
    name       TEXT NOT NULL CHECK (btrim(name) <> ''),
    rate       NUMERIC(6,4) NOT NULL CHECK (rate >= 0 AND rate <= 1),
    is_default BOOLEAN NOT NULL DEFAULT false,
    is_active  BOOLEAN NOT NULL DEFAULT true,
    updated_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_tax_classes_updated_at
    BEFORE UPDATE ON public.tax_classes
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX uq_tax_classes_single_default
    ON public.tax_classes (is_default)
    WHERE is_default = true;

CREATE TABLE public.tax_rate_history (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tax_class_id   UUID NOT NULL REFERENCES public.tax_classes(id) ON DELETE RESTRICT,
    previous_rate  NUMERIC(6,4) CHECK (previous_rate IS NULL OR (previous_rate >= 0 AND previous_rate <= 1)),
    new_rate       NUMERIC(6,4) NOT NULL CHECK (new_rate >= 0 AND new_rate <= 1),
    effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    changed_by     UUID REFERENCES public.users(id) ON DELETE SET NULL,
    reason         TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_tax_rate_history_class_effective
    ON public.tax_rate_history (tax_class_id, effective_from DESC);

CREATE TRIGGER trg_tax_rate_history_append_only
    BEFORE UPDATE OR DELETE ON public.tax_rate_history
    FOR EACH ROW EXECUTE FUNCTION public.prevent_append_only_mutation();

CREATE TABLE public.system_settings (
    key         TEXT PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_.-]*$'),
    value_json  JSONB NOT NULL,
    description TEXT,
    updated_by  UUID REFERENCES public.users(id) ON DELETE SET NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_system_settings_updated_at
    BEFORE UPDATE ON public.system_settings
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- STOCK LOCATIONS, SALES CHANNELS & BRANCH ASSIGNMENTS
-- ============================================================================

CREATE TABLE public.stock_locations (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code                        TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]*$'),
    name                        TEXT NOT NULL CHECK (btrim(name) <> ''),
    location_type               TEXT NOT NULL DEFAULT 'PHYSICAL_BRANCH'
                                    CHECK (location_type IN ('PHYSICAL_BRANCH', 'WAREHOUSE')),
    address_line1               TEXT,
    address_line2               TEXT,
    city                        TEXT,
    state_region                TEXT,
    postal_code                 TEXT,
    country_code                CHAR(2) NOT NULL DEFAULT 'US' CHECK (country_code ~ '^[A-Z]{2}$'),
    phone                       TEXT,
    email                       CITEXT,
    timezone                    TEXT NOT NULL DEFAULT 'UTC',
    is_active                   BOOLEAN NOT NULL DEFAULT true,
    online_fulfillment_enabled  BOOLEAN NOT NULL DEFAULT true,
    online_priority             INT NOT NULL DEFAULT 100 CHECK (online_priority >= 0),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_stock_locations_updated_at
    BEFORE UPDATE ON public.stock_locations
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_stock_locations_online_eligibility
    ON public.stock_locations (online_priority, code)
    WHERE is_active = true AND online_fulfillment_enabled = true;

-- Virtual Branch 5 (ONLINE) has NULL stock_location_id and never holds duplicated physical stock.
CREATE TABLE public.sales_channels (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code              TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]*$'),
    name              TEXT NOT NULL CHECK (btrim(name) <> ''),
    channel_type      TEXT NOT NULL CHECK (channel_type IN ('PHYSICAL_POS', 'ONLINE')),
    stock_location_id UUID UNIQUE REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    is_active         BOOLEAN NOT NULL DEFAULT true,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_sales_channel_location_rule CHECK (
        (channel_type = 'PHYSICAL_POS' AND stock_location_id IS NOT NULL)
        OR (channel_type = 'ONLINE' AND stock_location_id IS NULL)
    )
);

CREATE TRIGGER trg_sales_channels_updated_at
    BEFORE UPDATE ON public.sales_channels
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.branch_assignments (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id              UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    stock_location_id    UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    is_primary           BOOLEAN NOT NULL DEFAULT false,
    can_operate_pos      BOOLEAN NOT NULL DEFAULT true,
    can_manage_inventory BOOLEAN NOT NULL DEFAULT false,
    max_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (max_discount_percent >= 0 AND max_discount_percent <= 100),
    assigned_by          UUID REFERENCES public.users(id) ON DELETE SET NULL,
    active_from          TIMESTAMPTZ NOT NULL DEFAULT now(),
    active_until         TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_branch_assignment_dates
        CHECK (active_until IS NULL OR active_until >= active_from)
);

CREATE TRIGGER trg_branch_assignments_updated_at
    BEFORE UPDATE ON public.branch_assignments
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX uq_branch_assignments_active_pair
    ON public.branch_assignments (user_id, stock_location_id)
    WHERE active_until IS NULL;

CREATE UNIQUE INDEX uq_branch_assignments_single_primary
    ON public.branch_assignments (user_id)
    WHERE is_primary = true AND active_until IS NULL;

CREATE INDEX idx_branch_assignments_location ON public.branch_assignments (stock_location_id) WHERE active_until IS NULL;
