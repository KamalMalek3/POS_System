import { Injectable } from '@nestjs/common';
import { AdjustmentStatus, AdjustmentType, MovementType } from '@pos/shared';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';

export interface StockReceiptRow {
  id: string;
  receipt_number: string;
  stock_location_id: string;
  receipt_type: 'OPENING_BALANCE' | 'SUPPLIER_RECEIPT' | 'TRANSFER_RECEIPT';
  supplier_name: string | null;
  supplier_invoice_ref: string | null;
  status: 'DRAFT' | 'POSTED' | 'CANCELLED';
  received_by: string;
  approved_by: string | null;
  inventory_operation_id: string | null;
  received_at: Date;
  notes: string | null;
  idempotency_key: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface StockAdjustmentRow {
  id: string;
  adjustment_number: string;
  stock_location_id: string;
  adjustment_type: AdjustmentType;
  status: AdjustmentStatus;
  reason: string;
  requested_by: string;
  approved_by: string | null;
  posted_at: Date | null;
  inventory_operation_id: string | null;
  idempotency_key: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface StockAdjustmentItemRow {
  id: string;
  stock_adjustment_id: string;
  variant_id: string;
  qty_delta: number;
  quarantined_delta: number;
  unit_cost_snapshot: string | null;
  notes: string | null;
}

@Injectable()
export class InventoryRepository {
  constructor(private readonly db: DatabaseService) {}

  async findLocationById(locationId: string, client?: PoolClient) {
    return this.db.queryOne<{
      id: string;
      code: string;
      name: string;
      is_active: boolean;
      online_fulfillment_enabled: boolean;
      online_priority: number;
    }>(
      `SELECT id, code, name, is_active, online_fulfillment_enabled, online_priority
         FROM public.stock_locations
        WHERE id = $1`,
      [locationId],
      client,
    );
  }

  async findVariantCostById(variantId: string, client?: PoolClient) {
    return this.db.queryOne<{ id: string; cost_price: string }>(
      `SELECT id, cost_price::text FROM public.product_variants WHERE id = $1`,
      [variantId],
      client,
    );
  }

  async listBalances(filter: {
    allowedBranchIds?: string[];
    stockLocationId?: string;
    variantId?: string;
    productId?: string;
    lowStockThreshold?: number;
    search?: string;
    limit: number;
    offset: number;
  }) {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.allowedBranchIds) {
      if (filter.allowedBranchIds.length === 0) {
        return { rows: [], total: 0 };
      }
      params.push(filter.allowedBranchIds);
      conditions.push(`stock_location_id = ANY($${params.length}::uuid[])`);
    }
    if (filter.stockLocationId) {
      params.push(filter.stockLocationId);
      conditions.push(`stock_location_id = $${params.length}::uuid`);
    }
    if (filter.variantId) {
      params.push(filter.variantId);
      conditions.push(`variant_id = $${params.length}::uuid`);
    }
    if (filter.productId) {
      params.push(filter.productId);
      conditions.push(`product_id = $${params.length}::uuid`);
    }
    if (filter.lowStockThreshold !== undefined) {
      params.push(filter.lowStockThreshold);
      conditions.push(`available_qty <= $${params.length}`);
    }
    if (filter.search) {
      params.push(`%${filter.search.trim()}%`);
      const idx = params.length;
      conditions.push(`(sku ILIKE $${idx} OR product_name ILIKE $${idx} OR product_code ILIKE $${idx})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.v_branch_inventory_valuation ${whereClause}`,
      params,
    );

    const res = await this.db.query(
      `SELECT *
         FROM public.v_branch_inventory_valuation
         ${whereClause}
        ORDER BY stock_location_code ASC, sku ASC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async getVariantAvailabilityAcrossBranches(variantId: string) {
    const res = await this.db.query<{
      stock_location_id: string;
      stock_location_code: string;
      stock_location_name: string;
      on_hand_qty: number;
      reserved_qty: number;
      quarantined_qty: number;
      available_qty: number;
      incoming_qty: number;
      outgoing_transfer_qty: number;
    }>(
      `SELECT sl.id AS stock_location_id,
              sl.code AS stock_location_code,
              sl.name AS stock_location_name,
              COALESCE(ib.on_hand_qty, 0) AS on_hand_qty,
              COALESCE(ib.reserved_qty, 0) AS reserved_qty,
              COALESCE(ib.quarantined_qty, 0) AS quarantined_qty,
              COALESCE(ib.available_qty, 0) AS available_qty,
              COALESCE(ib.incoming_qty, 0) AS incoming_qty,
              COALESCE(ib.outgoing_transfer_qty, 0) AS outgoing_transfer_qty
         FROM public.stock_locations sl
         LEFT JOIN public.inventory_balances ib
           ON ib.stock_location_id = sl.id
          AND ib.variant_id = $1
        WHERE sl.is_active = true
        ORDER BY sl.code ASC`,
      [variantId],
    );
    return res.rows;
  }

  async listMovements(filter: {
    allowedBranchIds?: string[];
    stockLocationId?: string;
    variantId?: string;
    movementType?: MovementType;
    operationId?: string;
    from?: string;
    to?: string;
    limit: number;
    offset: number;
  }) {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.allowedBranchIds) {
      if (filter.allowedBranchIds.length === 0) {
        return { rows: [], total: 0 };
      }
      params.push(filter.allowedBranchIds);
      conditions.push(`im.stock_location_id = ANY($${params.length}::uuid[])`);
    }
    if (filter.stockLocationId) {
      params.push(filter.stockLocationId);
      conditions.push(`im.stock_location_id = $${params.length}::uuid`);
    }
    if (filter.variantId) {
      params.push(filter.variantId);
      conditions.push(`im.variant_id = $${params.length}::uuid`);
    }
    if (filter.movementType) {
      params.push(filter.movementType);
      conditions.push(`im.movement_type = $${params.length}`);
    }
    if (filter.operationId) {
      params.push(filter.operationId);
      conditions.push(`im.operation_id = $${params.length}::uuid`);
    }
    if (filter.from) {
      params.push(filter.from);
      conditions.push(`im.created_at >= $${params.length}::timestamptz`);
    }
    if (filter.to) {
      params.push(filter.to);
      conditions.push(`im.created_at <= $${params.length}::timestamptz`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.inventory_movements im ${whereClause}`,
      params,
    );

    const res = await this.db.query(
      `SELECT im.id,
              im.ledger_seq::text,
              im.operation_id,
              im.variant_id,
              pv.sku,
              p.name AS product_name,
              im.stock_location_id,
              sl.code AS stock_location_code,
              im.movement_type,
              im.qty_delta,
              im.reserved_delta,
              im.quarantined_delta,
              im.on_hand_after,
              im.reserved_after,
              im.quarantined_after,
              im.available_after,
              im.unit_cost::text,
              im.source_reference_type,
              im.source_reference_id,
              im.actor_user_id,
              u.full_name AS actor_name,
              im.actor_type,
              im.approval_reference,
              im.reason,
              im.created_at
         FROM public.inventory_movements im
         JOIN public.product_variants pv ON pv.id = im.variant_id
         JOIN public.products p ON p.id = pv.product_id
         JOIN public.stock_locations sl ON sl.id = im.stock_location_id
         LEFT JOIN public.users u ON u.id = im.actor_user_id
         ${whereClause}
        ORDER BY im.ledger_seq DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async createReceipt(
    input: {
      receiptNumber: string;
      stockLocationId: string;
      receiptType: 'OPENING_BALANCE' | 'SUPPLIER_RECEIPT';
      supplierName?: string | null;
      supplierInvoiceRef?: string | null;
      receivedBy: string;
      notes?: string | null;
      idempotencyKey: string;
    },
    client: PoolClient,
  ): Promise<StockReceiptRow> {
    const row = await this.db.queryOne<StockReceiptRow>(
      `INSERT INTO public.stock_receipts (
          receipt_number, stock_location_id, receipt_type, supplier_name,
          supplier_invoice_ref, status, received_by, approved_by,
          notes, idempotency_key
       )
       VALUES ($1, $2, $3, $4, $5, 'POSTED', $6, $6, $7, $8)
       RETURNING *`,
      [
        input.receiptNumber,
        input.stockLocationId,
        input.receiptType,
        input.supplierName ?? null,
        input.supplierInvoiceRef ?? null,
        input.receivedBy,
        input.notes ?? null,
        input.idempotencyKey,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to create stock receipt');
    }
    return row;
  }

  async createReceiptItem(
    input: {
      stockReceiptId: string;
      variantId: string;
      quantity: number;
      damagedQty: number;
      unitCost: number;
      notes?: string | null;
    },
    client: PoolClient,
  ) {
    return this.db.queryOne(
      `INSERT INTO public.stock_receipt_items (
          stock_receipt_id, variant_id, quantity, damaged_qty, unit_cost, notes
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        input.stockReceiptId,
        input.variantId,
        input.quantity,
        input.damagedQty,
        input.unitCost,
        input.notes ?? null,
      ],
      client,
    );
  }

  async linkReceiptOperation(receiptId: string, operationId: string, client: PoolClient): Promise<void> {
    await this.db.query(
      `UPDATE public.stock_receipts SET inventory_operation_id = $2 WHERE id = $1`,
      [receiptId, operationId],
      client,
    );
  }

  async listReceipts(filter: {
    allowedBranchIds?: string[];
    stockLocationId?: string;
    receiptType?: string;
    status?: string;
    limit: number;
    offset: number;
  }) {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.allowedBranchIds) {
      if (filter.allowedBranchIds.length === 0) {
        return { rows: [], total: 0 };
      }
      params.push(filter.allowedBranchIds);
      conditions.push(`sr.stock_location_id = ANY($${params.length}::uuid[])`);
    }
    if (filter.stockLocationId) {
      params.push(filter.stockLocationId);
      conditions.push(`sr.stock_location_id = $${params.length}::uuid`);
    }
    if (filter.receiptType) {
      params.push(filter.receiptType);
      conditions.push(`sr.receipt_type = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`sr.status = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.stock_receipts sr ${whereClause}`,
      params,
    );

    const res = await this.db.query(
      `SELECT sr.*, sl.code AS stock_location_code, sl.name AS stock_location_name
         FROM public.stock_receipts sr
         JOIN public.stock_locations sl ON sl.id = sr.stock_location_id
         ${whereClause}
        ORDER BY sr.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async findReceiptDetail(receiptId: string, client?: PoolClient) {
    const receipt = await this.db.queryOne<StockReceiptRow & { stock_location_code: string }>(
      `SELECT sr.*, sl.code AS stock_location_code
         FROM public.stock_receipts sr
         JOIN public.stock_locations sl ON sl.id = sr.stock_location_id
        WHERE sr.id = $1`,
      [receiptId],
      client,
    );
    if (!receipt) {
      return null;
    }

    const items = await this.db.query(
      `SELECT sri.*, pv.sku, p.name AS product_name
         FROM public.stock_receipt_items sri
         JOIN public.product_variants pv ON pv.id = sri.variant_id
         JOIN public.products p ON p.id = pv.product_id
        WHERE sri.stock_receipt_id = $1
        ORDER BY pv.sku ASC`,
      [receiptId],
      client,
    );

    return { ...receipt, items: items.rows };
  }

  async createAdjustment(
    input: {
      adjustmentNumber: string;
      stockLocationId: string;
      adjustmentType: AdjustmentType;
      reason: string;
      requestedBy: string;
      idempotencyKey: string;
    },
    client: PoolClient,
  ): Promise<StockAdjustmentRow> {
    const row = await this.db.queryOne<StockAdjustmentRow>(
      `INSERT INTO public.stock_adjustments (
          adjustment_number, stock_location_id, adjustment_type, status,
          reason, requested_by, idempotency_key
       )
       VALUES ($1, $2, $3, 'PENDING_APPROVAL', $4, $5, $6)
       RETURNING *`,
      [
        input.adjustmentNumber,
        input.stockLocationId,
        input.adjustmentType,
        input.reason,
        input.requestedBy,
        input.idempotencyKey,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to create stock adjustment');
    }
    return row;
  }

  async createAdjustmentItem(
    input: {
      stockAdjustmentId: string;
      variantId: string;
      qtyDelta: number;
      quarantinedDelta: number;
      unitCostSnapshot: number;
      notes?: string | null;
    },
    client: PoolClient,
  ): Promise<StockAdjustmentItemRow | null> {
    return this.db.queryOne<StockAdjustmentItemRow>(
      `INSERT INTO public.stock_adjustment_items (
          stock_adjustment_id, variant_id, qty_delta, quarantined_delta, unit_cost_snapshot, notes
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        input.stockAdjustmentId,
        input.variantId,
        input.qtyDelta,
        input.quarantinedDelta,
        input.unitCostSnapshot,
        input.notes ?? null,
      ],
      client,
    );
  }

  async lockAdjustmentById(adjustmentId: string, client: PoolClient): Promise<StockAdjustmentRow | null> {
    return this.db.queryOne<StockAdjustmentRow>(
      `SELECT * FROM public.stock_adjustments WHERE id = $1 FOR UPDATE`,
      [adjustmentId],
      client,
    );
  }

  async getAdjustmentItems(adjustmentId: string, client?: PoolClient): Promise<StockAdjustmentItemRow[]> {
    const res = await this.db.query<StockAdjustmentItemRow>(
      `SELECT * FROM public.stock_adjustment_items WHERE stock_adjustment_id = $1`,
      [adjustmentId],
      client,
    );
    return res.rows;
  }

  async markAdjustmentPosted(
    adjustmentId: string,
    approvedBy: string,
    operationId: string,
    client: PoolClient,
  ): Promise<StockAdjustmentRow | null> {
    return this.db.queryOne<StockAdjustmentRow>(
      `UPDATE public.stock_adjustments
          SET status = 'POSTED',
              approved_by = $2,
              posted_at = now(),
              inventory_operation_id = $3
        WHERE id = $1
        RETURNING *`,
      [adjustmentId, approvedBy, operationId],
      client,
    );
  }

  async markAdjustmentRejected(
    adjustmentId: string,
    approvedBy: string,
    reasonSuffix: string | null,
    client: PoolClient,
  ): Promise<StockAdjustmentRow | null> {
    return this.db.queryOne<StockAdjustmentRow>(
      `UPDATE public.stock_adjustments
          SET status = 'REJECTED',
              approved_by = $2,
              reason = CASE
                  WHEN $3::text IS NULL OR btrim($3::text) = '' THEN reason
                  ELSE reason || ' | Rejected: ' || $3::text
              END
        WHERE id = $1
        RETURNING *`,
      [adjustmentId, approvedBy, reasonSuffix],
      client,
    );
  }

  async listAdjustments(filter: {
    allowedBranchIds?: string[];
    stockLocationId?: string;
    status?: AdjustmentStatus;
    adjustmentType?: AdjustmentType;
    limit: number;
    offset: number;
  }) {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.allowedBranchIds) {
      if (filter.allowedBranchIds.length === 0) {
        return { rows: [], total: 0 };
      }
      params.push(filter.allowedBranchIds);
      conditions.push(`sa.stock_location_id = ANY($${params.length}::uuid[])`);
    }
    if (filter.stockLocationId) {
      params.push(filter.stockLocationId);
      conditions.push(`sa.stock_location_id = $${params.length}::uuid`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`sa.status = $${params.length}`);
    }
    if (filter.adjustmentType) {
      params.push(filter.adjustmentType);
      conditions.push(`sa.adjustment_type = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.stock_adjustments sa ${whereClause}`,
      params,
    );

    const res = await this.db.query(
      `SELECT sa.*, sl.code AS stock_location_code, sl.name AS stock_location_name
         FROM public.stock_adjustments sa
         JOIN public.stock_locations sl ON sl.id = sa.stock_location_id
         ${whereClause}
        ORDER BY sa.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async updateLocationOnlineConfig(
    locationId: string,
    patch: {
      onlineFulfillmentEnabled?: boolean;
      onlinePriority?: number;
      isActive?: boolean;
    },
    client: PoolClient,
  ) {
    return this.db.queryOne(
      `UPDATE public.stock_locations
          SET online_fulfillment_enabled = COALESCE($2, online_fulfillment_enabled),
              online_priority            = COALESCE($3, online_priority),
              is_active                  = COALESCE($4, is_active)
        WHERE id = $1
        RETURNING *`,
      [
        locationId,
        patch.onlineFulfillmentEnabled ?? null,
        patch.onlinePriority ?? null,
        patch.isActive ?? null,
      ],
      client,
    );
  }
}
