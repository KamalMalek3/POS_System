import { Injectable } from '@nestjs/common';
import { BarcodeType, ProductStatus, VariantStatus } from '@pos/shared';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';

export interface CategoryRow {
  id: string;
  parent_id: string | null;
  code: string;
  slug: string;
  name: string;
  description: string | null;
  sort_order: number;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface ProductRow {
  id: string;
  internal_code: string;
  slug: string;
  name: string;
  description: string | null;
  category_id: string;
  category_code?: string;
  category_name?: string;
  brand: string | null;
  tax_class_id: string;
  tax_class_code?: string;
  tax_rate?: string;
  currency_code: string;
  default_cost: string;
  default_retail_price: string;
  status: ProductStatus;
  seo_title: string | null;
  seo_description: string | null;
  attributes: Record<string, unknown>;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  variant_count?: number;
}

export interface VariantRow {
  id: string;
  product_id: string;
  sku: string;
  size: string | null;
  color: string | null;
  color_hex: string | null;
  other_attributes: Record<string, unknown>;
  cost_price: string;
  retail_price: string;
  currency_code: string;
  tax_class_id: string | null;
  weight_grams: number | null;
  status: VariantStatus;
  created_at: Date;
  updated_at: Date;
  product_name?: string;
  product_internal_code?: string;
  available_qty?: number | null;
  barcodes?: BarcodeRow[];
}

export interface BarcodeRow {
  id: string;
  variant_id: string;
  barcode: string;
  barcode_type: BarcodeType;
  is_primary: boolean;
  is_active: boolean;
  created_at: Date;
}

@Injectable()
export class CatalogRepository {
  constructor(private readonly db: DatabaseService) {}

  async createCategory(
    input: {
      parentId?: string | null;
      code: string;
      slug: string;
      name: string;
      description?: string | null;
      sortOrder: number;
    },
    client: PoolClient,
  ): Promise<CategoryRow> {
    const row = await this.db.queryOne<CategoryRow>(
      `INSERT INTO public.categories (parent_id, code, slug, name, description, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        input.parentId ?? null,
        input.code.trim(),
        input.slug.trim(),
        input.name.trim(),
        input.description ?? null,
        input.sortOrder,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to create category');
    }
    return row;
  }

  async findCategoryById(id: string, client?: PoolClient): Promise<CategoryRow | null> {
    return this.db.queryOne<CategoryRow>(
      `SELECT * FROM public.categories WHERE id = $1`,
      [id],
      client,
    );
  }

  async wouldCreateCategoryCycle(
    categoryId: string,
    proposedParentId: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const row = await this.db.queryOne<{ found: boolean }>(
      `WITH RECURSIVE ancestors AS (
          SELECT id, parent_id
            FROM public.categories
           WHERE id = $1
          UNION ALL
          SELECT c.id, c.parent_id
            FROM public.categories c
            JOIN ancestors a ON c.id = a.parent_id
       )
       SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = $2) AS found`,
      [proposedParentId, categoryId],
      client,
    );
    return Boolean(row?.found);
  }

  async updateCategory(
    id: string,
    patch: {
      parentId?: string | null;
      hasParentId?: boolean;
      name?: string;
      description?: string | null;
      sortOrder?: number;
      isActive?: boolean;
    },
    client: PoolClient,
  ): Promise<CategoryRow | null> {
    return this.db.queryOne<CategoryRow>(
      `UPDATE public.categories
          SET parent_id   = CASE WHEN $2 THEN $3 ELSE parent_id END,
              name        = COALESCE($4, name),
              description = COALESCE($5, description),
              sort_order  = COALESCE($6, sort_order),
              is_active   = COALESCE($7, is_active)
        WHERE id = $1
        RETURNING *`,
      [
        id,
        Boolean(patch.hasParentId),
        patch.parentId ?? null,
        patch.name ?? null,
        patch.description ?? null,
        patch.sortOrder ?? null,
        patch.isActive ?? null,
      ],
      client,
    );
  }

  async listCategories(includeInactive: boolean): Promise<CategoryRow[]> {
    const res = await this.db.query<CategoryRow>(
      `SELECT *
         FROM public.categories
        WHERE ($1::boolean = true OR is_active = true)
        ORDER BY sort_order ASC, name ASC`,
      [includeInactive],
    );
    return res.rows;
  }

  async resolveTaxClassId(taxClassId?: string, client?: PoolClient): Promise<{ id: string; rate: string } | null> {
    if (taxClassId) {
      return this.db.queryOne<{ id: string; rate: string }>(
        `SELECT id, rate::text FROM public.tax_classes WHERE id = $1 AND is_active = true`,
        [taxClassId],
        client,
      );
    }
    return this.db.queryOne<{ id: string; rate: string }>(
      `SELECT id, rate::text FROM public.tax_classes WHERE is_default = true AND is_active = true LIMIT 1`,
      [],
      client,
    );
  }

  async createProduct(
    input: {
      internalCode: string;
      slug: string;
      name: string;
      description?: string | null;
      categoryId: string;
      brand?: string | null;
      taxClassId: string;
      currencyCode: string;
      defaultCost: number;
      defaultRetailPrice: number;
      status: ProductStatus;
      seoTitle?: string | null;
      seoDescription?: string | null;
      attributes: Record<string, unknown>;
      createdBy: string;
    },
    client: PoolClient,
  ): Promise<ProductRow> {
    const row = await this.db.queryOne<ProductRow>(
      `INSERT INTO public.products (
          internal_code, slug, name, description, category_id, brand,
          tax_class_id, currency_code, default_cost, default_retail_price,
          status, seo_title, seo_description, attributes, created_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15)
       RETURNING *`,
      [
        input.internalCode.trim(),
        input.slug.trim(),
        input.name.trim(),
        input.description ?? null,
        input.categoryId,
        input.brand?.trim() ?? null,
        input.taxClassId,
        input.currencyCode,
        input.defaultCost,
        input.defaultRetailPrice,
        input.status,
        input.seoTitle ?? null,
        input.seoDescription ?? null,
        JSON.stringify(input.attributes ?? {}),
        input.createdBy,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to create product');
    }
    return row;
  }

  async findProductById(id: string, client?: PoolClient): Promise<ProductRow | null> {
    return this.db.queryOne<ProductRow>(
      `SELECT p.*,
              c.code AS category_code,
              c.name AS category_name,
              tc.code AS tax_class_code,
              tc.rate::text AS tax_rate
         FROM public.products p
         JOIN public.categories c ON c.id = p.category_id
         JOIN public.tax_classes tc ON tc.id = p.tax_class_id
        WHERE p.id = $1`,
      [id],
      client,
    );
  }

  async listProducts(filter: {
    search?: string;
    categoryId?: string;
    status?: ProductStatus;
    brand?: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: ProductRow[]; total: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.search) {
      params.push(`%${filter.search.trim()}%`);
      const idx = params.length;
      conditions.push(
        `(p.name ILIKE $${idx} OR p.internal_code ILIKE $${idx} OR EXISTS (SELECT 1 FROM public.product_variants pv WHERE pv.product_id = p.id AND pv.sku ILIKE $${idx}))`,
      );
    }
    if (filter.categoryId) {
      params.push(filter.categoryId);
      conditions.push(`p.category_id = $${params.length}::uuid`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`p.status = $${params.length}`);
    }
    if (filter.brand) {
      params.push(filter.brand.trim());
      conditions.push(`p.brand ILIKE $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.products p ${whereClause}`,
      params,
    );

    const res = await this.db.query<ProductRow>(
      `SELECT p.*,
              c.code AS category_code,
              c.name AS category_name,
              tc.code AS tax_class_code,
              tc.rate::text AS tax_rate,
              (SELECT count(*)::int FROM public.product_variants pv WHERE pv.product_id = p.id) AS variant_count
         FROM public.products p
         JOIN public.categories c ON c.id = p.category_id
         JOIN public.tax_classes tc ON tc.id = p.tax_class_id
         ${whereClause}
        ORDER BY p.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async updateProduct(
    id: string,
    patch: {
      name?: string;
      description?: string;
      categoryId?: string;
      brand?: string;
      taxClassId?: string;
      defaultCost?: number;
      defaultRetailPrice?: number;
      status?: ProductStatus;
      seoTitle?: string;
      seoDescription?: string;
      attributes?: Record<string, unknown>;
    },
    client: PoolClient,
  ): Promise<ProductRow | null> {
    return this.db.queryOne<ProductRow>(
      `UPDATE public.products
          SET name                 = COALESCE($2, name),
              description          = COALESCE($3, description),
              category_id          = COALESCE($4, category_id),
              brand                = COALESCE($5, brand),
              tax_class_id         = COALESCE($6, tax_class_id),
              default_cost         = COALESCE($7, default_cost),
              default_retail_price = COALESCE($8, default_retail_price),
              status               = COALESCE($9, status),
              seo_title            = COALESCE($10, seo_title),
              seo_description      = COALESCE($11, seo_description),
              attributes           = COALESCE($12::jsonb, attributes)
        WHERE id = $1
        RETURNING *`,
      [
        id,
        patch.name ?? null,
        patch.description ?? null,
        patch.categoryId ?? null,
        patch.brand ?? null,
        patch.taxClassId ?? null,
        patch.defaultCost ?? null,
        patch.defaultRetailPrice ?? null,
        patch.status ?? null,
        patch.seoTitle ?? null,
        patch.seoDescription ?? null,
        patch.attributes ? JSON.stringify(patch.attributes) : null,
      ],
      client,
    );
  }

  async addProductImage(
    input: {
      productId: string;
      variantId?: string | null;
      storageKey: string;
      url: string;
      altText?: string | null;
      sortOrder: number;
      isPrimary: boolean;
    },
    client: PoolClient,
  ) {
    if (input.isPrimary) {
      await this.db.query(
        `UPDATE public.product_images
            SET is_primary = false
          WHERE product_id = $1 AND is_primary = true`,
        [input.productId],
        client,
      );
    }

    const row = await this.db.queryOne(
      `INSERT INTO public.product_images (
          product_id, variant_id, storage_key, url, alt_text, sort_order, is_primary
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        input.productId,
        input.variantId ?? null,
        input.storageKey,
        input.url,
        input.altText ?? null,
        input.sortOrder,
        input.isPrimary,
      ],
      client,
    );
    return row;
  }

  async listProductImages(productId: string) {
    const res = await this.db.query(
      `SELECT * FROM public.product_images WHERE product_id = $1 ORDER BY is_primary DESC, sort_order ASC, created_at ASC`,
      [productId],
    );
    return res.rows;
  }

  async createVariant(
    input: {
      productId: string;
      sku: string;
      size?: string | null;
      color?: string | null;
      colorHex?: string | null;
      otherAttributes: Record<string, unknown>;
      costPrice: number;
      retailPrice: number;
      currencyCode: string;
      taxClassId?: string | null;
      weightGrams?: number | null;
      status: VariantStatus;
    },
    client: PoolClient,
  ): Promise<VariantRow> {
    const row = await this.db.queryOne<VariantRow>(
      `INSERT INTO public.product_variants (
          product_id, sku, size, color, color_hex, other_attributes,
          cost_price, retail_price, currency_code, tax_class_id, weight_grams, status
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        input.productId,
        input.sku.trim(),
        input.size?.trim() ?? null,
        input.color?.trim() ?? null,
        input.colorHex ?? null,
        JSON.stringify(input.otherAttributes ?? {}),
        input.costPrice,
        input.retailPrice,
        input.currencyCode,
        input.taxClassId ?? null,
        input.weightGrams ?? null,
        input.status,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to create variant');
    }
    return row;
  }

  async findVariantById(id: string, client?: PoolClient): Promise<VariantRow | null> {
    return this.db.queryOne<VariantRow>(
      `SELECT pv.*, p.name AS product_name, p.internal_code AS product_internal_code
         FROM public.product_variants pv
         JOIN public.products p ON p.id = pv.product_id
        WHERE pv.id = $1`,
      [id],
      client,
    );
  }

  async listVariantsByProduct(productId: string): Promise<VariantRow[]> {
    const res = await this.db.query<VariantRow>(
      `SELECT pv.*,
              COALESCE((
                SELECT json_agg(
                  json_build_object(
                    'id', vb.id,
                    'variant_id', vb.variant_id,
                    'barcode', vb.barcode,
                    'barcode_type', vb.barcode_type,
                    'is_primary', vb.is_primary,
                    'is_active', vb.is_active,
                    'created_at', vb.created_at
                  )
                  ORDER BY vb.is_primary DESC, vb.created_at ASC
                )
                  FROM public.variant_barcodes vb
                 WHERE vb.variant_id = pv.id AND vb.is_active = true
              ), '[]'::json) AS barcodes
         FROM public.product_variants pv
        WHERE pv.product_id = $1
        ORDER BY pv.color ASC NULLS LAST, pv.size ASC NULLS LAST, pv.sku ASC`,
      [productId],
    );
    return res.rows;
  }

  async listVariants(filter: {
    productId?: string;
    search?: string;
    status?: VariantStatus;
    stockLocationId?: string;
    limit: number;
    offset: number;
  }): Promise<{ rows: VariantRow[]; total: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.productId) {
      params.push(filter.productId);
      conditions.push(`pv.product_id = $${params.length}::uuid`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`pv.status = $${params.length}`);
    }
    if (filter.search) {
      params.push(`%${filter.search.trim()}%`);
      const idx = params.length;
      conditions.push(
        `(pv.sku ILIKE $${idx} OR p.name ILIKE $${idx} OR EXISTS (SELECT 1 FROM public.variant_barcodes vb WHERE vb.variant_id = pv.id AND vb.is_active = true AND vb.barcode ILIKE $${idx}))`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total
         FROM public.product_variants pv
         JOIN public.products p ON p.id = pv.product_id
         ${whereClause}`,
      params,
    );

    const locIdx = params.length + 1;
    const limitIdx = params.length + 2;
    const offsetIdx = params.length + 3;

    const res = await this.db.query<VariantRow>(
      `SELECT pv.*,
              p.name AS product_name,
              p.internal_code AS product_internal_code,
              CASE
                WHEN $${locIdx}::uuid IS NULL THEN NULL
                ELSE COALESCE(ib.available_qty, 0)
              END AS available_qty
         FROM public.product_variants pv
         JOIN public.products p ON p.id = pv.product_id
         LEFT JOIN public.inventory_balances ib
           ON ib.variant_id = pv.id
          AND ib.stock_location_id = $${locIdx}::uuid
         ${whereClause}
        ORDER BY pv.created_at DESC
        LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      [...params, filter.stockLocationId ?? null, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async updateVariant(
    id: string,
    patch: {
      costPrice?: number;
      retailPrice?: number;
      taxClassId?: string;
      weightGrams?: number;
      status?: VariantStatus;
    },
    client: PoolClient,
  ): Promise<VariantRow | null> {
    return this.db.queryOne<VariantRow>(
      `UPDATE public.product_variants
          SET cost_price   = COALESCE($2, cost_price),
              retail_price = COALESCE($3, retail_price),
              tax_class_id = COALESCE($4, tax_class_id),
              weight_grams = COALESCE($5, weight_grams),
              status       = COALESCE($6, status)
        WHERE id = $1
        RETURNING *`,
      [
        id,
        patch.costPrice ?? null,
        patch.retailPrice ?? null,
        patch.taxClassId ?? null,
        patch.weightGrams ?? null,
        patch.status ?? null,
      ],
      client,
    );
  }

  async createVariantPrice(
    input: {
      variantId: string;
      salesChannelId?: string | null;
      priceType: 'RETAIL' | 'SALE' | 'COST';
      amount: number;
      currencyCode: string;
      effectiveFrom?: string;
      effectiveUntil?: string | null;
      createdBy: string;
    },
    client: PoolClient,
  ) {
    return this.db.queryOne(
      `INSERT INTO public.product_prices (
          variant_id, sales_channel_id, price_type, amount, currency_code,
          effective_from, effective_until, created_by
       )
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()), $7::timestamptz, $8)
       RETURNING *`,
      [
        input.variantId,
        input.salesChannelId ?? null,
        input.priceType,
        input.amount,
        input.currencyCode,
        input.effectiveFrom ?? null,
        input.effectiveUntil ?? null,
        input.createdBy,
      ],
      client,
    );
  }

  async insertBarcode(
    input: {
      variantId: string;
      barcode: string;
      barcodeType: BarcodeType;
      isPrimary: boolean;
      createdBy: string;
    },
    client: PoolClient,
  ): Promise<BarcodeRow> {
    if (input.isPrimary) {
      await this.db.query(
        `UPDATE public.variant_barcodes
            SET is_primary = false
          WHERE variant_id = $1 AND is_primary = true AND is_active = true`,
        [input.variantId],
        client,
      );
    }

    const row = await this.db.queryOne<BarcodeRow>(
      `INSERT INTO public.variant_barcodes (
          variant_id, barcode, barcode_type, is_primary, is_active, created_by
       )
       VALUES ($1, $2, $3, $4, true, $5)
       RETURNING id, variant_id, barcode, barcode_type, is_primary, is_active, created_at`,
      [input.variantId, input.barcode.trim(), input.barcodeType, input.isPrimary, input.createdBy],
      client,
    );
    if (!row) {
      throw new Error('Failed to insert barcode');
    }
    return row;
  }

  async deactivateBarcode(barcodeId: string, client: PoolClient): Promise<BarcodeRow | null> {
    return this.db.queryOne<BarcodeRow>(
      `UPDATE public.variant_barcodes
          SET is_active = false,
              is_primary = false
        WHERE id = $1 AND is_active = true
        RETURNING id, variant_id, barcode, barcode_type, is_primary, is_active, created_at`,
      [barcodeId],
      client,
    );
  }

  async lookupBarcodeExact(code: string, stockLocationId?: string) {
    return this.db.queryOne<{
      barcode_id: string;
      barcode: string;
      barcode_type: BarcodeType;
      is_primary: boolean;
      variant_id: string;
      sku: string;
      size: string | null;
      color: string | null;
      retail_price: string;
      cost_price: string;
      currency_code: string;
      variant_status: VariantStatus;
      product_id: string;
      product_name: string;
      product_internal_code: string;
      product_status: ProductStatus;
      tax_class_id: string;
      tax_class_code: string;
      tax_rate: string;
      stock_location_id: string | null;
      on_hand_qty: number | null;
      reserved_qty: number | null;
      quarantined_qty: number | null;
      available_qty: number | null;
    }>(
      `SELECT vb.id AS barcode_id,
              vb.barcode,
              vb.barcode_type,
              vb.is_primary,
              pv.id AS variant_id,
              pv.sku,
              pv.size,
              pv.color,
              pv.retail_price::text,
              pv.cost_price::text,
              pv.currency_code,
              pv.status AS variant_status,
              p.id AS product_id,
              p.name AS product_name,
              p.internal_code AS product_internal_code,
              p.status AS product_status,
              tc.id AS tax_class_id,
              tc.code AS tax_class_code,
              tc.rate::text AS tax_rate,
              $2::uuid AS stock_location_id,
              CASE WHEN $2::uuid IS NULL THEN NULL ELSE COALESCE(ib.on_hand_qty, 0) END AS on_hand_qty,
              CASE WHEN $2::uuid IS NULL THEN NULL ELSE COALESCE(ib.reserved_qty, 0) END AS reserved_qty,
              CASE WHEN $2::uuid IS NULL THEN NULL ELSE COALESCE(ib.quarantined_qty, 0) END AS quarantined_qty,
              CASE WHEN $2::uuid IS NULL THEN NULL ELSE COALESCE(ib.available_qty, 0) END AS available_qty
         FROM public.variant_barcodes vb
         JOIN public.product_variants pv ON pv.id = vb.variant_id
         JOIN public.products p ON p.id = pv.product_id
         JOIN public.tax_classes tc ON tc.id = COALESCE(pv.tax_class_id, p.tax_class_id)
         LEFT JOIN public.inventory_balances ib
           ON ib.variant_id = pv.id
          AND ib.stock_location_id = $2::uuid
        WHERE upper(btrim(vb.barcode)) = upper(btrim($1))
          AND vb.is_active = true
        LIMIT 1`,
      [code, stockLocationId ?? null],
    );
  }

  async listLabelsForVariants(variantIds: string[]) {
    const res = await this.db.query<{
      variant_id: string;
      sku: string;
      product_name: string;
      size: string | null;
      color: string | null;
      retail_price: string;
      currency_code: string;
      barcode: string | null;
      barcode_type: BarcodeType | null;
    }>(
      `SELECT pv.id AS variant_id,
              pv.sku,
              p.name AS product_name,
              pv.size,
              pv.color,
              pv.retail_price::text,
              pv.currency_code,
              vb.barcode,
              vb.barcode_type
         FROM public.product_variants pv
         JOIN public.products p ON p.id = pv.product_id
         LEFT JOIN LATERAL (
             SELECT b.barcode, b.barcode_type
               FROM public.variant_barcodes b
              WHERE b.variant_id = pv.id AND b.is_active = true
              ORDER BY b.is_primary DESC, b.created_at ASC
              LIMIT 1
         ) vb ON true
        WHERE pv.id = ANY($1::uuid[])
        ORDER BY p.name ASC, pv.sku ASC`,
      [variantIds],
    );
    return res.rows;
  }
}
