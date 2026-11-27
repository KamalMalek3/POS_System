-- 002_catalog_and_online_publishing.sql
-- Categories, products, variants, barcodes, images, channel pricing,
-- and online publication & buffer controls.

-- ============================================================================
-- PRODUCT CATALOG
-- ============================================================================

CREATE TABLE public.categories (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_id   UUID REFERENCES public.categories(id) ON DELETE RESTRICT,
    code        TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]*$'),
    slug        TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
    name        TEXT NOT NULL CHECK (btrim(name) <> ''),
    description TEXT,
    sort_order  INT NOT NULL DEFAULT 0,
    is_active   BOOLEAN NOT NULL DEFAULT true,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_categories_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE TRIGGER trg_categories_updated_at
    BEFORE UPDATE ON public.categories
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_categories_parent_id ON public.categories (parent_id);

CREATE TABLE public.products (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    internal_code        TEXT NOT NULL UNIQUE CHECK (btrim(internal_code) <> ''),
    slug                 TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
    name                 TEXT NOT NULL CHECK (btrim(name) <> ''),
    description          TEXT,
    category_id          UUID NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
    brand                TEXT,
    tax_class_id         UUID NOT NULL REFERENCES public.tax_classes(id) ON DELETE RESTRICT,
    currency_code        CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    default_cost         NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (default_cost >= 0),
    default_retail_price NUMERIC(12,2) NOT NULL CHECK (default_retail_price >= 0),
    status               TEXT NOT NULL DEFAULT 'DRAFT'
                             CHECK (status IN ('DRAFT', 'ACTIVE', 'DISCONTINUED', 'ARCHIVED')),
    seo_title            TEXT,
    seo_description      TEXT,
    attributes           JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by           UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_products_updated_at
    BEFORE UPDATE ON public.products
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_products_category_status ON public.products (category_id, status);
CREATE INDEX idx_products_name_trgm ON public.products USING gin (name gin_trgm_ops);

CREATE TABLE public.product_variants (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id       UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
    sku              TEXT NOT NULL UNIQUE CHECK (btrim(sku) <> ''),
    size             TEXT,
    color            TEXT,
    color_hex        TEXT CHECK (color_hex IS NULL OR color_hex ~ '^#[0-9A-Fa-f]{6}$'),
    other_attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
    cost_price       NUMERIC(12,2) NOT NULL CHECK (cost_price >= 0),
    retail_price     NUMERIC(12,2) NOT NULL CHECK (retail_price >= 0),
    currency_code    CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    tax_class_id     UUID REFERENCES public.tax_classes(id) ON DELETE RESTRICT,
    weight_grams     INT CHECK (weight_grams IS NULL OR weight_grams >= 0),
    status           TEXT NOT NULL DEFAULT 'ACTIVE'
                         CHECK (status IN ('ACTIVE', 'INACTIVE', 'DISCONTINUED')),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_product_variants_updated_at
    BEFORE UPDATE ON public.product_variants
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX uq_product_variants_combo
    ON public.product_variants (
        product_id,
        COALESCE(lower(btrim(size)), ''),
        COALESCE(lower(btrim(color)), ''),
        other_attributes
    );

CREATE INDEX idx_product_variants_product_status ON public.product_variants (product_id, status);
CREATE INDEX idx_product_variants_sku_trgm ON public.product_variants USING gin (sku gin_trgm_ops);

CREATE TABLE public.variant_barcodes (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    variant_id   UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE,
    barcode      TEXT NOT NULL CHECK (btrim(barcode) <> ''),
    barcode_type TEXT NOT NULL DEFAULT 'MANUFACTURER_EAN13'
                     CHECK (barcode_type IN (
                         'MANUFACTURER_EAN13',
                         'MANUFACTURER_UPC',
                         'MANUFACTURER_CODE128',
                         'INTERNAL_CODE128',
                         'INTERNAL_EAN13',
                         'QR',
                         'OTHER'
                     )),
    is_primary   BOOLEAN NOT NULL DEFAULT false,
    is_active    BOOLEAN NOT NULL DEFAULT true,
    created_by   UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_variant_barcodes_updated_at
    BEFORE UPDATE ON public.variant_barcodes
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Prevents ambiguous active barcode assignment across variants.
CREATE UNIQUE INDEX uq_variant_barcodes_active_code
    ON public.variant_barcodes (upper(btrim(barcode)))
    WHERE is_active = true;

-- At most one active primary barcode per variant.
CREATE UNIQUE INDEX uq_variant_barcodes_primary_per_variant
    ON public.variant_barcodes (variant_id)
    WHERE is_primary = true AND is_active = true;

CREATE INDEX idx_variant_barcodes_variant_id ON public.variant_barcodes (variant_id);

CREATE TABLE public.product_images (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id  UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    variant_id  UUID REFERENCES public.product_variants(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL CHECK (btrim(storage_key) <> ''),
    url         TEXT NOT NULL CHECK (btrim(url) <> ''),
    alt_text    TEXT,
    sort_order  INT NOT NULL DEFAULT 0,
    is_primary  BOOLEAN NOT NULL DEFAULT false,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_product_images_product_id ON public.product_images (product_id, sort_order);
CREATE INDEX idx_product_images_variant_id ON public.product_images (variant_id) WHERE variant_id IS NOT NULL;

CREATE TABLE public.product_prices (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    variant_id       UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE,
    sales_channel_id UUID REFERENCES public.sales_channels(id) ON DELETE CASCADE,
    price_type       TEXT NOT NULL CHECK (price_type IN ('RETAIL', 'SALE', 'COST')),
    amount           NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
    currency_code    CHAR(3) NOT NULL DEFAULT 'USD' CHECK (currency_code ~ '^[A-Z]{3}$'),
    effective_from   TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_until  TIMESTAMPTZ,
    is_active        BOOLEAN NOT NULL DEFAULT true,
    created_by       UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_product_prices_dates
        CHECK (effective_until IS NULL OR effective_until > effective_from)
);

CREATE TRIGGER trg_product_prices_updated_at
    BEFORE UPDATE ON public.product_prices
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_product_prices_lookup
    ON public.product_prices (variant_id, sales_channel_id, price_type, effective_from DESC)
    WHERE is_active = true;

-- ============================================================================
-- ONLINE PUBLISHING & STOCK BUFFERS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.enforce_online_channel_only()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_channel_type TEXT;
BEGIN
    SELECT channel_type
      INTO v_channel_type
      FROM public.sales_channels
     WHERE id = NEW.sales_channel_id;

    IF v_channel_type IS DISTINCT FROM 'ONLINE' THEN
        RAISE EXCEPTION 'sales_channel_id % must reference a sales_channel with channel_type = ONLINE', NEW.sales_channel_id
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TABLE public.online_category_publications (
    sales_channel_id UUID NOT NULL REFERENCES public.sales_channels(id) ON DELETE CASCADE,
    category_id      UUID NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
    is_published     BOOLEAN NOT NULL DEFAULT true,
    updated_by       UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (sales_channel_id, category_id)
);

CREATE TRIGGER trg_online_category_publications_updated_at
    BEFORE UPDATE ON public.online_category_publications
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_online_category_publications_channel_check
    BEFORE INSERT OR UPDATE ON public.online_category_publications
    FOR EACH ROW EXECUTE FUNCTION public.enforce_online_channel_only();

CREATE TABLE public.online_listings (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sales_channel_id      UUID NOT NULL REFERENCES public.sales_channels(id) ON DELETE CASCADE,
    product_id            UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    variant_id            UUID REFERENCES public.product_variants(id) ON DELETE CASCADE,
    is_published          BOOLEAN NOT NULL DEFAULT true,
    published_at          TIMESTAMPTZ,
    unpublished_at        TIMESTAMPTZ,
    online_price_override NUMERIC(12,2) CHECK (online_price_override IS NULL OR online_price_override >= 0),
    updated_by            UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_online_listings_updated_at
    BEFORE UPDATE ON public.online_listings
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_online_listings_channel_check
    BEFORE INSERT OR UPDATE ON public.online_listings
    FOR EACH ROW EXECUTE FUNCTION public.enforce_online_channel_only();

CREATE OR REPLACE FUNCTION public.enforce_online_listing_variant_product()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_product_id UUID;
BEGIN
    IF NEW.variant_id IS NOT NULL THEN
        SELECT product_id INTO v_product_id
          FROM public.product_variants
         WHERE id = NEW.variant_id;

        IF v_product_id IS DISTINCT FROM NEW.product_id THEN
            RAISE EXCEPTION 'variant_id % does not belong to product_id %', NEW.variant_id, NEW.product_id
                USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_online_listings_variant_product_check
    BEFORE INSERT OR UPDATE ON public.online_listings
    FOR EACH ROW EXECUTE FUNCTION public.enforce_online_listing_variant_product();

CREATE UNIQUE INDEX uq_online_listings_product_level
    ON public.online_listings (sales_channel_id, product_id)
    WHERE variant_id IS NULL;

CREATE UNIQUE INDEX uq_online_listings_variant_level
    ON public.online_listings (sales_channel_id, variant_id)
    WHERE variant_id IS NOT NULL;

CREATE INDEX idx_online_listings_product_id ON public.online_listings (product_id);

CREATE TABLE public.online_listing_sources (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    online_listing_id   UUID NOT NULL REFERENCES public.online_listings(id) ON DELETE CASCADE,
    stock_location_id   UUID NOT NULL REFERENCES public.stock_locations(id) ON DELETE RESTRICT,
    is_enabled          BOOLEAN NOT NULL DEFAULT true,
    allocation_priority INT NOT NULL DEFAULT 100 CHECK (allocation_priority >= 0),
    updated_by          UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (online_listing_id, stock_location_id)
);

CREATE TRIGGER trg_online_listing_sources_updated_at
    BEFORE UPDATE ON public.online_listing_sources
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX idx_online_listing_sources_location ON public.online_listing_sources (stock_location_id);

CREATE TABLE public.online_stock_buffers (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sales_channel_id  UUID NOT NULL REFERENCES public.sales_channels(id) ON DELETE CASCADE,
    stock_location_id UUID REFERENCES public.stock_locations(id) ON DELETE CASCADE,
    product_id        UUID REFERENCES public.products(id) ON DELETE CASCADE,
    variant_id        UUID REFERENCES public.product_variants(id) ON DELETE CASCADE,
    buffer_qty        INT NOT NULL DEFAULT 0 CHECK (buffer_qty >= 0),
    is_active         BOOLEAN NOT NULL DEFAULT true,
    updated_by        UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_online_stock_buffers_scope
        CHECK (product_id IS NULL OR variant_id IS NULL),
    CONSTRAINT uq_online_stock_buffers_scope
        UNIQUE NULLS NOT DISTINCT (sales_channel_id, stock_location_id, product_id, variant_id)
);

CREATE TRIGGER trg_online_stock_buffers_updated_at
    BEFORE UPDATE ON public.online_stock_buffers
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_online_stock_buffers_channel_check
    BEFORE INSERT OR UPDATE ON public.online_stock_buffers
    FOR EACH ROW EXECUTE FUNCTION public.enforce_online_channel_only();
