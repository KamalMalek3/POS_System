import * as crypto from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AdjustmentType, MovementType } from '@pos/shared';
import { AppException } from '../../common/errors/app.exception';
import { AuthenticatedUser } from '../../common/types/request.types';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import {
  InventoryEngineService,
  InventoryOperationType,
} from './inventory-engine.service';
import {
  CreateStockAdjustmentDto,
  CreateStockReceiptDto,
  ListAdjustmentsQueryDto,
  ListBalancesQueryDto,
  ListMovementsQueryDto,
  ListReceiptsQueryDto,
  UpdateLocationOnlineConfigDto,
} from './inventory.dto';
import { InventoryRepository } from './inventory.repository';

export interface InventoryRequestCtx {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const ADJUSTMENT_MOVEMENT_MAP: Record<
  AdjustmentType,
  { operationType: InventoryOperationType; movementType: MovementType }
> = {
  MANUAL_CORRECTION: {
    operationType: 'MANUAL_ADJUSTMENT',
    movementType: 'MANUAL_ADJUSTMENT',
  },
  DAMAGED_MERCHANDISE: {
    operationType: 'DAMAGED_WRITE_OFF',
    movementType: 'DAMAGED_MERCHANDISE',
  },
  SHRINKAGE: {
    operationType: 'MANUAL_ADJUSTMENT',
    movementType: 'MANUAL_ADJUSTMENT',
  },
  FOUND_STOCK: {
    operationType: 'MANUAL_ADJUSTMENT',
    movementType: 'MANUAL_ADJUSTMENT',
  },
  QUARANTINE_IN: {
    operationType: 'QUARANTINE_MOVE',
    movementType: 'QUARANTINE_IN',
  },
  QUARANTINE_OUT: {
    operationType: 'QUARANTINE_RELEASE',
    movementType: 'QUARANTINE_OUT',
  },
  TRANSFER_DISCREPANCY_RESOLUTION: {
    operationType: 'MANUAL_ADJUSTMENT',
    movementType: 'MANUAL_ADJUSTMENT',
  },
};

function generateDocumentNumber(prefix: string): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${rand}`;
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly inventoryRepo: InventoryRepository,
    private readonly inventoryEngine: InventoryEngineService,
    private readonly db: DatabaseService,
    private readonly auditService: AuditService,
  ) {}

  private isGlobalRole(user: AuthenticatedUser): boolean {
    return user.roles.some((r) => r === 'ADMINISTRATOR' || r === 'ACCOUNTANT');
  }

  private assertBranchReadAccess(user: AuthenticatedUser, stockLocationId?: string): string[] | undefined {
    if (this.isGlobalRole(user)) {
      return undefined;
    }
    if (stockLocationId && !user.branchIds.includes(stockLocationId)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'BRANCH_ACCESS_DENIED',
        'You are not assigned to access this branch',
        { branchId: stockLocationId },
      );
    }
    return user.branchIds;
  }

  async listBalances(query: ListBalancesQueryDto, actor: AuthenticatedUser) {
    const allowedBranchIds = this.assertBranchReadAccess(actor, query.stockLocationId);
    const { rows, total } = await this.inventoryRepo.listBalances({
      allowedBranchIds,
      stockLocationId: query.stockLocationId,
      variantId: query.variantId,
      productId: query.productId,
      lowStockThreshold: query.lowStockThreshold,
      search: query.search,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async getVariantAvailabilityAcrossBranches(variantId: string) {
    const variant = await this.inventoryRepo.findVariantCostById(variantId);
    if (!variant) {
      throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Variant '${variantId}' not found`);
    }

    const branches = await this.inventoryRepo.getVariantAvailabilityAcrossBranches(variantId);
    const totals = branches.reduce(
      (acc, row) => ({
        onHandQty: acc.onHandQty + row.on_hand_qty,
        reservedQty: acc.reservedQty + row.reserved_qty,
        quarantinedQty: acc.quarantinedQty + row.quarantined_qty,
        availableQty: acc.availableQty + row.available_qty,
      }),
      { onHandQty: 0, reservedQty: 0, quarantinedQty: 0, availableQty: 0 },
    );

    return {
      variantId,
      totals,
      branches,
    };
  }

  async listMovements(query: ListMovementsQueryDto, actor: AuthenticatedUser) {
    const allowedBranchIds = this.assertBranchReadAccess(actor, query.stockLocationId);
    const { rows, total } = await this.inventoryRepo.listMovements({
      allowedBranchIds,
      stockLocationId: query.stockLocationId,
      variantId: query.variantId,
      movementType: query.movementType,
      operationId: query.operationId,
      from: query.from,
      to: query.to,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async postStockReceipt(
    dto: CreateStockReceiptDto,
    actor: AuthenticatedUser,
    idempotencyKey: string,
    ctx: InventoryRequestCtx,
  ) {
    const seenVariants = new Set<string>();
    for (const item of dto.items) {
      if (seenVariants.has(item.variantId)) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          `Duplicate variantId '${item.variantId}' in receipt items`,
        );
      }
      seenVariants.add(item.variantId);
      if ((item.damagedQty ?? 0) > item.quantity) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          `damagedQty cannot exceed quantity for variant '${item.variantId}'`,
        );
      }
    }

    return this.db.withTransaction(async (client) => {
      const location = await this.inventoryRepo.findLocationById(dto.stockLocationId, client);
      if (!location || !location.is_active) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active stock location '${dto.stockLocationId}' not found`,
        );
      }

      const receipt = await this.inventoryRepo.createReceipt(
        {
          receiptNumber: generateDocumentNumber('RCV'),
          stockLocationId: dto.stockLocationId,
          receiptType: dto.receiptType,
          supplierName: dto.supplierName ?? null,
          supplierInvoiceRef: dto.supplierInvoiceRef ?? null,
          receivedBy: actor.id,
          notes: dto.notes ?? null,
          idempotencyKey: `receipt:${idempotencyKey}`,
        },
        client,
      );

      for (const item of dto.items) {
        const variant = await this.inventoryRepo.findVariantCostById(item.variantId, client);
        if (!variant) {
          throw new AppException(
            HttpStatus.NOT_FOUND,
            'NOT_FOUND',
            `Product variant '${item.variantId}' not found`,
          );
        }

        await this.inventoryRepo.createReceiptItem(
          {
            stockReceiptId: receipt.id,
            variantId: item.variantId,
            quantity: item.quantity,
            damagedQty: item.damagedQty ?? 0,
            unitCost: item.unitCost,
            notes: item.notes ?? null,
          },
          client,
        );
      }

      const posted = await this.inventoryEngine.postOperation(
        {
          operationType: dto.receiptType,
          referenceType: 'stock_receipt',
          referenceId: receipt.id,
          idempotencyKey: `op:receipt:${idempotencyKey}`,
          actorUserId: actor.id,
          approvedByUserId: actor.id,
          reason:
            dto.receiptType === 'OPENING_BALANCE'
              ? 'Opening stock balance'
              : 'Supplier stock receiving',
          notes: dto.notes ?? null,
          lines: dto.items.map((item) => ({
            variantId: item.variantId,
            stockLocationId: dto.stockLocationId,
            movementType: dto.receiptType,
            qtyDelta: item.quantity,
            quarantinedDelta: item.damagedQty ?? 0,
            unitCost: item.unitCost,
            sourceReferenceType: 'stock_receipt',
            sourceReferenceId: receipt.id,
            reason: item.notes ?? null,
          })),
        },
        client,
      );

      await this.inventoryRepo.linkReceiptOperation(receipt.id, posted.operationId, client);

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: dto.stockLocationId,
          action: 'STOCK_RECEIPT_POSTED',
          entityType: 'stock_receipt',
          entityId: receipt.id,
          afterState: {
            receiptNumber: receipt.receipt_number,
            receiptType: dto.receiptType,
            operationId: posted.operationId,
            itemCount: dto.items.length,
          },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return {
        receipt: await this.inventoryRepo.findReceiptDetail(receipt.id, client),
        operationId: posted.operationId,
        movements: posted.movements,
      };
    });
  }

  async listReceipts(query: ListReceiptsQueryDto, actor: AuthenticatedUser) {
    const allowedBranchIds = this.assertBranchReadAccess(actor, query.stockLocationId);
    const { rows, total } = await this.inventoryRepo.listReceipts({
      allowedBranchIds,
      stockLocationId: query.stockLocationId,
      receiptType: query.receiptType,
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async getReceiptDetail(receiptId: string, actor: AuthenticatedUser) {
    const detail = await this.inventoryRepo.findReceiptDetail(receiptId);
    if (!detail) {
      throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Stock receipt '${receiptId}' not found`);
    }
    this.assertBranchReadAccess(actor, detail.stock_location_id);
    return detail;
  }

  async createStockAdjustment(
    dto: CreateStockAdjustmentDto,
    actor: AuthenticatedUser,
    idempotencyKey: string,
    ctx: InventoryRequestCtx,
  ) {
    const seenVariants = new Set<string>();
    for (const item of dto.items) {
      if (seenVariants.has(item.variantId)) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          `Duplicate variantId '${item.variantId}' in adjustment items`,
        );
      }
      seenVariants.add(item.variantId);
      if (item.qtyDelta === 0 && (item.quarantinedDelta ?? 0) === 0) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          `Adjustment line for variant '${item.variantId}' must have a non-zero delta`,
        );
      }
    }

    return this.db.withTransaction(async (client) => {
      const location = await this.inventoryRepo.findLocationById(dto.stockLocationId, client);
      if (!location || !location.is_active) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active stock location '${dto.stockLocationId}' not found`,
        );
      }

      const adjustment = await this.inventoryRepo.createAdjustment(
        {
          adjustmentNumber: generateDocumentNumber('ADJ'),
          stockLocationId: dto.stockLocationId,
          adjustmentType: dto.adjustmentType,
          reason: dto.reason,
          requestedBy: actor.id,
          idempotencyKey: `adjustment:${idempotencyKey}`,
        },
        client,
      );

      const createdItems = [];
      for (const item of dto.items) {
        const variant = await this.inventoryRepo.findVariantCostById(item.variantId, client);
        if (!variant) {
          throw new AppException(
            HttpStatus.NOT_FOUND,
            'NOT_FOUND',
            `Product variant '${item.variantId}' not found`,
          );
        }

        const insertedItem = await this.inventoryRepo.createAdjustmentItem(
          {
            stockAdjustmentId: adjustment.id,
            variantId: item.variantId,
            qtyDelta: item.qtyDelta,
            quarantinedDelta: item.quarantinedDelta ?? 0,
            unitCostSnapshot: Number(variant.cost_price),
            notes: item.notes ?? null,
          },
          client,
        );
        createdItems.push(insertedItem);
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: dto.stockLocationId,
          action: 'STOCK_ADJUSTMENT_REQUESTED',
          entityType: 'stock_adjustment',
          entityId: adjustment.id,
          afterState: { adjustment, itemCount: createdItems.length },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return { ...adjustment, items: createdItems };
    });
  }

  async listAdjustments(query: ListAdjustmentsQueryDto, actor: AuthenticatedUser) {
    const allowedBranchIds = this.assertBranchReadAccess(actor, query.stockLocationId);
    const { rows, total } = await this.inventoryRepo.listAdjustments({
      allowedBranchIds,
      stockLocationId: query.stockLocationId,
      status: query.status,
      adjustmentType: query.adjustmentType,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async approveStockAdjustment(
    adjustmentId: string,
    actor: AuthenticatedUser,
    idempotencyKey: string,
    ctx: InventoryRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const adjustment = await this.inventoryRepo.lockAdjustmentById(adjustmentId, client);
      if (!adjustment) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Stock adjustment '${adjustmentId}' not found`,
        );
      }

      if (adjustment.status !== 'PENDING_APPROVAL') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          `Stock adjustment '${adjustment.adjustment_number}' cannot be approved in status '${adjustment.status}'`,
        );
      }

      const items = await this.inventoryRepo.getAdjustmentItems(adjustmentId, client);
      if (items.length === 0) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          'Stock adjustment has no items',
        );
      }

      const mapping = ADJUSTMENT_MOVEMENT_MAP[adjustment.adjustment_type];
      const posted = await this.inventoryEngine.postOperation(
        {
          operationType: mapping.operationType,
          referenceType: 'stock_adjustment',
          referenceId: adjustment.id,
          idempotencyKey: `op:adjustment-approve:${adjustment.id}:${idempotencyKey}`,
          actorUserId: actor.id,
          approvedByUserId: actor.id,
          reason: adjustment.reason,
          lines: items.map((item) => ({
            variantId: item.variant_id,
            stockLocationId: adjustment.stock_location_id,
            movementType: mapping.movementType,
            qtyDelta: item.qty_delta,
            quarantinedDelta: item.quarantined_delta,
            unitCost: item.unit_cost_snapshot ? Number(item.unit_cost_snapshot) : null,
            sourceReferenceType: 'stock_adjustment',
            sourceReferenceId: adjustment.id,
            approvalReference: adjustment.adjustment_number,
            reason: item.notes ?? adjustment.reason,
          })),
        },
        client,
      );

      const updated = await this.inventoryRepo.markAdjustmentPosted(
        adjustment.id,
        actor.id,
        posted.operationId,
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: adjustment.stock_location_id,
          action: 'STOCK_ADJUSTMENT_POSTED',
          entityType: 'stock_adjustment',
          entityId: adjustment.id,
          beforeState: { status: adjustment.status },
          afterState: { status: 'POSTED', operationId: posted.operationId },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return {
        adjustment: updated,
        operationId: posted.operationId,
        movements: posted.movements,
      };
    });
  }

  async rejectStockAdjustment(
    adjustmentId: string,
    reason: string | undefined,
    actor: AuthenticatedUser,
    ctx: InventoryRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const adjustment = await this.inventoryRepo.lockAdjustmentById(adjustmentId, client);
      if (!adjustment) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Stock adjustment '${adjustmentId}' not found`,
        );
      }

      if (adjustment.status !== 'PENDING_APPROVAL') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          `Stock adjustment '${adjustment.adjustment_number}' cannot be rejected in status '${adjustment.status}'`,
        );
      }

      const updated = await this.inventoryRepo.markAdjustmentRejected(
        adjustment.id,
        actor.id,
        reason ?? null,
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: adjustment.stock_location_id,
          action: 'STOCK_ADJUSTMENT_REJECTED',
          entityType: 'stock_adjustment',
          entityId: adjustment.id,
          beforeState: { status: adjustment.status },
          afterState: { status: 'REJECTED', rejectionReason: reason ?? null },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return updated;
    });
  }

  async updateLocationOnlineConfig(
    locationId: string,
    dto: UpdateLocationOnlineConfigDto,
    actor: AuthenticatedUser,
    ctx: InventoryRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const existing = await this.inventoryRepo.findLocationById(locationId, client);
      if (!existing) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Stock location '${locationId}' not found`,
        );
      }

      const updated = await this.inventoryRepo.updateLocationOnlineConfig(locationId, dto, client);
      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: locationId,
          action: 'LOCATION_ONLINE_CONFIG_UPDATED',
          entityType: 'stock_location',
          entityId: locationId,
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
}
