import { HttpStatus, Injectable } from '@nestjs/common';
import { BarcodeType } from '@pos/shared';
import { PoolClient } from 'pg';
import { AppException } from '../../common/errors/app.exception';
import { AuthenticatedUser } from '../../common/types/request.types';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { generateInternalCode128, generateInternalEan13, slugify } from './barcode.util';
import {
  AddProductImageDto,
  AssignBarcodeDto,
  CreateCategoryDto,
  CreateProductDto,
  CreateVariantDto,
  CreateVariantMatrixDto,
  CreateVariantPriceDto,
  GenerateBarcodeDto,
  ListProductsQueryDto,
  ListVariantsQueryDto,
  UpdateCategoryDto,
  UpdateProductDto,
  UpdateVariantDto,
} from './catalog.dto';
import { BarcodeRow, CatalogRepository } from './catalog.repository';

export interface CatalogRequestCtx {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class CatalogService {
  constructor(
    private readonly catalogRepo: CatalogRepository,
    private readonly db: DatabaseService,
    private readonly auditService: AuditService,
  ) {}

  async createCategory(dto: CreateCategoryDto, actor: AuthenticatedUser, ctx: CatalogRequestCtx) {
    return this.db.withTransaction(async (client) => {
      if (dto.parentId) {
        const parent = await this.catalogRepo.findCategoryById(dto.parentId, client);
        if (!parent) {
          throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Parent category '${dto.parentId}' not found`);
        }
      }

      const created = await this.catalogRepo.createCategory(
        {
          parentId: dto.parentId ?? null,
          code: dto.code,
          slug: dto.slug ?? slugify(dto.name),
          name: dto.name,
          description: dto.description ?? null,
          sortOrder: dto.sortOrder ?? 0,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'CATEGORY_CREATED',
          entityType: 'category',
          entityId: created.id,
          afterState: created,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return created;
    });
  }

  listCategories(includeInactive = false) {
    return this.catalogRepo.listCategories(includeInactive);
  }

  async updateCategory(
    categoryId: string,
    dto: UpdateCategoryDto,
    actor: AuthenticatedUser,
    ctx: CatalogRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const existing = await this.catalogRepo.findCategoryById(categoryId, client);
      if (!existing) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Category '${categoryId}' not found`);
      }

      const hasParentId = dto.parentId !== undefined;
      const nextParentId = dto.parentId;
      if (typeof nextParentId === 'string') {
        if (nextParentId === categoryId) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
            'Category cannot be its own parent',
          );
        }
        const parent = await this.catalogRepo.findCategoryById(nextParentId, client);
        if (!parent) {
          throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Parent category '${nextParentId}' not found`);
        }
        const cycle = await this.catalogRepo.wouldCreateCategoryCycle(categoryId, nextParentId, client);
        if (cycle) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
            'Circular category hierarchy is not allowed',
          );
        }
      }

      const updated = await this.catalogRepo.updateCategory(
        categoryId,
        {
          hasParentId,
          parentId: dto.parentId,
          name: dto.name,
          description: dto.description,
          sortOrder: dto.sortOrder,
          isActive: dto.isActive,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'CATEGORY_UPDATED',
          entityType: 'category',
          entityId: categoryId,
          beforeState: existing,
          afterState: updated,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return updated;
    });
  }

  async createProduct(dto: CreateProductDto, actor: AuthenticatedUser, ctx: CatalogRequestCtx) {
    return this.db.withTransaction(async (client) => {
      const category = await this.catalogRepo.findCategoryById(dto.categoryId, client);
      if (!category || !category.is_active) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Active category '${dto.categoryId}' not found`);
      }

      const taxClass = await this.catalogRepo.resolveTaxClassId(dto.taxClassId, client);
      if (!taxClass) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          'Requested or default tax class was not found',
        );
      }

      const created = await this.catalogRepo.createProduct(
        {
          internalCode: dto.internalCode,
          slug: dto.slug ?? slugify(`${dto.name}-${dto.internalCode}`),
          name: dto.name,
          description: dto.description ?? null,
          categoryId: dto.categoryId,
          brand: dto.brand ?? null,
          taxClassId: taxClass.id,
          currencyCode: dto.currencyCode ?? 'USD',
          defaultCost: dto.defaultCost,
          defaultRetailPrice: dto.defaultRetailPrice,
          status: dto.status ?? 'ACTIVE',
          seoTitle: dto.seoTitle ?? null,
          seoDescription: dto.seoDescription ?? null,
          attributes: dto.attributes ?? {},
          createdBy: actor.id,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'PRODUCT_CREATED',
          entityType: 'product',
          entityId: created.id,
          afterState: created,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return this.catalogRepo.findProductById(created.id, client);
    });
  }

  async listProducts(query: ListProductsQueryDto) {
    const { rows, total } = await this.catalogRepo.listProducts({
      search: query.search,
      categoryId: query.categoryId,
      status: query.status,
      brand: query.brand,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async getProductDetail(productId: string) {
    const product = await this.catalogRepo.findProductById(productId);
    if (!product) {
      throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Product '${productId}' not found`);
    }
    const [variants, images] = await Promise.all([
      this.catalogRepo.listVariantsByProduct(productId),
      this.catalogRepo.listProductImages(productId),
    ]);

    return {
      ...product,
      variants,
      images,
    };
  }

  async updateProduct(
    productId: string,
    dto: UpdateProductDto,
    actor: AuthenticatedUser,
    ctx: CatalogRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const existing = await this.catalogRepo.findProductById(productId, client);
      if (!existing) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Product '${productId}' not found`);
      }

      if (dto.categoryId) {
        const category = await this.catalogRepo.findCategoryById(dto.categoryId, client);
        if (!category) {
          throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Category '${dto.categoryId}' not found`);
        }
      }

      if (dto.taxClassId) {
        const taxClass = await this.catalogRepo.resolveTaxClassId(dto.taxClassId, client);
        if (!taxClass) {
          throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Tax class '${dto.taxClassId}' not found`);
        }
      }

      const updated = await this.catalogRepo.updateProduct(productId, dto, client);

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'PRODUCT_UPDATED',
          entityType: 'product',
          entityId: productId,
          beforeState: existing,
          afterState: updated,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return this.catalogRepo.findProductById(productId, client);
    });
  }

  async addProductImage(productId: string, dto: AddProductImageDto) {
    return this.db.withTransaction(async (client) => {
      const product = await this.catalogRepo.findProductById(productId, client);
      if (!product) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Product '${productId}' not found`);
      }
      if (dto.variantId) {
        const variant = await this.catalogRepo.findVariantById(dto.variantId, client);
        if (!variant || variant.product_id !== productId) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
            'variantId does not belong to this product',
          );
        }
      }

      return this.catalogRepo.addProductImage(
        {
          productId,
          variantId: dto.variantId ?? null,
          storageKey: dto.storageKey,
          url: dto.url,
          altText: dto.altText ?? null,
          sortOrder: dto.sortOrder ?? 0,
          isPrimary: dto.isPrimary ?? false,
        },
        client,
      );
    });
  }

  async createVariant(
    productId: string,
    dto: CreateVariantDto,
    actor: AuthenticatedUser,
    ctx: CatalogRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const product = await this.catalogRepo.findProductById(productId, client);
      if (!product) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Product '${productId}' not found`);
      }

      const variant = await this.catalogRepo.createVariant(
        {
          productId,
          sku: dto.sku,
          size: dto.size ?? null,
          color: dto.color ?? null,
          colorHex: dto.colorHex ?? null,
          otherAttributes: dto.otherAttributes ?? {},
          costPrice: dto.costPrice ?? Number(product.default_cost),
          retailPrice: dto.retailPrice ?? Number(product.default_retail_price),
          currencyCode: dto.currencyCode ?? product.currency_code,
          taxClassId: dto.taxClassId ?? null,
          weightGrams: dto.weightGrams ?? null,
          status: dto.status ?? 'ACTIVE',
        },
        client,
      );

      let initialBarcode: BarcodeRow | null = null;
      if (dto.barcode) {
        initialBarcode = await this.catalogRepo.insertBarcode(
          {
            variantId: variant.id,
            barcode: dto.barcode,
            barcodeType: dto.barcodeType ?? 'MANUFACTURER_EAN13',
            isPrimary: true,
            createdBy: actor.id,
          },
          client,
        );
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'VARIANT_CREATED',
          entityType: 'product_variant',
          entityId: variant.id,
          afterState: { ...variant, barcode: initialBarcode?.barcode ?? null },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return {
        ...variant,
        barcodes: initialBarcode ? [initialBarcode] : [],
      };
    });
  }

  async createVariantMatrix(
    productId: string,
    dto: CreateVariantMatrixDto,
    actor: AuthenticatedUser,
    ctx: CatalogRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const product = await this.catalogRepo.findProductById(productId, client);
      if (!product) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Product '${productId}' not found`);
      }

      const costPrice = dto.costPrice ?? Number(product.default_cost);
      const retailPrice = dto.retailPrice ?? Number(product.default_retail_price);
      const shouldGenBarcodes = dto.generateBarcodes ?? true;

      const createdVariants: Array<Record<string, unknown>> = [];

      for (const color of dto.colors) {
        const colorCode = (color.code ?? color.name)
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '')
          .slice(0, 6);

        for (const size of dto.sizes) {
          const sizeCode = size
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, '');
          const sku = `${dto.skuPrefix.toUpperCase()}-${colorCode}-${sizeCode}`;

          const variant = await this.catalogRepo.createVariant(
            {
              productId,
              sku,
              size,
              color: color.name,
              colorHex: color.hex ?? null,
              otherAttributes: {},
              costPrice,
              retailPrice,
              currencyCode: product.currency_code,
              taxClassId: null,
              weightGrams: null,
              status: 'ACTIVE',
            },
            client,
          );

          let barcodeRow: BarcodeRow | null = null;
          if (shouldGenBarcodes) {
            barcodeRow = await this.insertGeneratedBarcodeWithRetry(
              variant.id,
              variant.sku,
              'INTERNAL_EAN13',
              true,
              actor.id,
              client,
            );
          }

          createdVariants.push({
            ...variant,
            barcodes: barcodeRow ? [barcodeRow] : [],
          });
        }
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'VARIANT_MATRIX_CREATED',
          entityType: 'product',
          entityId: productId,
          afterState: { count: createdVariants.length, skus: createdVariants.map((v) => v.sku) },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return createdVariants;
    });
  }

  async listVariants(query: ListVariantsQueryDto) {
    const { rows, total } = await this.catalogRepo.listVariants({
      productId: query.productId,
      search: query.search,
      status: query.status,
      stockLocationId: query.stockLocationId,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async getVariantDetail(variantId: string) {
    const variant = await this.catalogRepo.findVariantById(variantId);
    if (!variant) {
      throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Variant '${variantId}' not found`);
    }
    const barcodes = await this.db.query<BarcodeRow>(
      `SELECT id, variant_id, barcode, barcode_type, is_primary, is_active, created_at
         FROM public.variant_barcodes
        WHERE variant_id = $1
        ORDER BY is_active DESC, is_primary DESC, created_at ASC`,
      [variantId],
    );
    return { ...variant, barcodes: barcodes.rows };
  }

  async updateVariant(
    variantId: string,
    dto: UpdateVariantDto,
    actor: AuthenticatedUser,
    ctx: CatalogRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const existing = await this.catalogRepo.findVariantById(variantId, client);
      if (!existing) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Variant '${variantId}' not found`);
      }

      const updated = await this.catalogRepo.updateVariant(variantId, dto, client);
      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'VARIANT_UPDATED',
          entityType: 'product_variant',
          entityId: variantId,
          beforeState: existing,
          afterState: updated,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );
      return updated;
    });
  }

  async createVariantPrice(
    variantId: string,
    dto: CreateVariantPriceDto,
    actor: AuthenticatedUser,
  ) {
    return this.db.withTransaction(async (client) => {
      const variant = await this.catalogRepo.findVariantById(variantId, client);
      if (!variant) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Variant '${variantId}' not found`);
      }

      return this.catalogRepo.createVariantPrice(
        {
          variantId,
          salesChannelId: dto.salesChannelId ?? null,
          priceType: dto.priceType,
          amount: dto.amount,
          currencyCode: dto.currencyCode ?? variant.currency_code,
          effectiveFrom: dto.effectiveFrom,
          effectiveUntil: dto.effectiveUntil ?? null,
          createdBy: actor.id,
        },
        client,
      );
    });
  }

  async assignBarcode(dto: AssignBarcodeDto, actor: AuthenticatedUser, ctx: CatalogRequestCtx) {
    return this.db.withTransaction(async (client) => {
      const variant = await this.catalogRepo.findVariantById(dto.variantId, client);
      if (!variant) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Variant '${dto.variantId}' not found`);
      }

      const created = await this.catalogRepo.insertBarcode(
        {
          variantId: dto.variantId,
          barcode: dto.barcode,
          barcodeType: dto.barcodeType ?? 'MANUFACTURER_EAN13',
          isPrimary: dto.isPrimary ?? false,
          createdBy: actor.id,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'BARCODE_ASSIGNED',
          entityType: 'variant_barcode',
          entityId: created.id,
          afterState: created,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return created;
    });
  }

  async generateBarcode(dto: GenerateBarcodeDto, actor: AuthenticatedUser, ctx: CatalogRequestCtx) {
    return this.db.withTransaction(async (client) => {
      const variant = await this.catalogRepo.findVariantById(dto.variantId, client);
      if (!variant) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Variant '${dto.variantId}' not found`);
      }

      const barcodeType = dto.barcodeType ?? 'INTERNAL_EAN13';
      const created = await this.insertGeneratedBarcodeWithRetry(
        variant.id,
        variant.sku,
        barcodeType,
        dto.isPrimary ?? false,
        actor.id,
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'BARCODE_GENERATED',
          entityType: 'variant_barcode',
          entityId: created.id,
          afterState: created,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return created;
    });
  }

  async lookupBarcode(code: string, stockLocationId?: string) {
    const trimmed = code.trim();
    if (!trimmed) {
      throw new AppException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Barcode must not be empty');
    }

    const match = await this.catalogRepo.lookupBarcodeExact(trimmed, stockLocationId);
    if (!match) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        `No active product variant found for barcode '${trimmed}'`,
      );
    }
    return match;
  }

  async getBarcodeLabels(variantIdsParam: string) {
    const variantIds = variantIdsParam
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (variantIds.length === 0 || variantIds.some((id) => !UUID_REGEX.test(id))) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'variantIds must be a non-empty comma-separated list of valid UUIDs',
      );
    }

    return this.catalogRepo.listLabelsForVariants(variantIds);
  }

  async deactivateBarcode(barcodeId: string, actor: AuthenticatedUser, ctx: CatalogRequestCtx) {
    return this.db.withTransaction(async (client) => {
      const deactivated = await this.catalogRepo.deactivateBarcode(barcodeId, client);
      if (!deactivated) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active barcode '${barcodeId}' not found`,
        );
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'BARCODE_DEACTIVATED',
          entityType: 'variant_barcode',
          entityId: barcodeId,
          beforeState: { isActive: true },
          afterState: { isActive: false },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return deactivated;
    });
  }

  private async insertGeneratedBarcodeWithRetry(
    variantId: string,
    sku: string,
    barcodeType: Extract<BarcodeType, 'INTERNAL_EAN13' | 'INTERNAL_CODE128'>,
    isPrimary: boolean,
    actorId: string,
    client: PoolClient,
  ): Promise<BarcodeRow> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate =
        barcodeType === 'INTERNAL_EAN13'
          ? generateInternalEan13()
          : generateInternalCode128(sku);

      const spName = `sp_barcode_${attempt}`;
      await client.query(`SAVEPOINT ${spName}`);
      try {
        const row = await this.catalogRepo.insertBarcode(
          {
            variantId,
            barcode: candidate,
            barcodeType,
            isPrimary,
            createdBy: actorId,
          },
          client,
        );
        await client.query(`RELEASE SAVEPOINT ${spName}`);
        return row;
      } catch (err: unknown) {
        await client.query(`ROLLBACK TO SAVEPOINT ${spName}`);
        const pgCode = (err as { code?: string })?.code;
        if (pgCode === '23505' && attempt < 4) {
          continue;
        }
        throw err;
      }
    }
    throw new AppException(
      HttpStatus.CONFLICT,
      'CONFLICT',
      'Unable to generate a unique internal barcode after retries',
    );
  }
}
