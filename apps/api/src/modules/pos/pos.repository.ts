import { Injectable } from '@nestjs/common';
import {
  PosPaymentMethod,
  RefundMethod,
  RestockDisposition,
  ReturnCondition,
} from '@pos/shared';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';

export interface RegisterRow {
  id: string;
  stock_location_id: string;
  stock_location_code?: string;
  stock_location_name?: string;
  code: string;
  name: string;
  hardware_config: Record<string, unknown>;
  is_active: boolean;
}

export interface RegisterSessionRow {
  id: string;
  register_id: string;
  stock_location_id: string;
  cashier_user_id: string;
  status: 'OPEN' | 'CLOSED' | 'RECONCILED';
  opening_cash_amount: string;
  expected_cash_amount: string | null;
  closing_cash_amount: string | null;
  cash_variance_amount: string | null;
  opened_at: Date;
  closed_at: Date | null;
  closed_by_user_id: string | null;
  reconciled_at: Date | null;
  reconciled_by_user_id: string | null;
  notes: string | null;
}

export interface PosSaleRow {
  id: string;
  receipt_number: string;
  sales_channel_id: string;
  stock_location_id: string;
  register_id: string;
  register_session_id: string;
  cashier_user_id: string;
  customer_id: string | null;
  customer_contact_snapshot: unknown;
  status: 'COMPLETED' | 'VOIDED' | 'PARTIALLY_RETURNED' | 'RETURNED';
  currency_code: string;
  subtotal_amount: string;
  discount_amount: string;
  discount_approved_by: string | null;
  discount_reason: string | null;
  tax_amount: string;
  total_amount: string;
  paid_amount: string;
  change_due_amount: string;
  inventory_operation_id: string;
  idempotency_key: string;
  receipt_printed_count: number;
  completed_at: Date;
  voided_at: Date | null;
  voided_by: string | null;
  void_reason: string | null;
}

export interface PosSaleItemRow {
  id: string;
  pos_sale_id: string;
  variant_id: string;
  sku_snapshot: string;
  product_name_snapshot: string;
  variant_label_snapshot: string;
  scanned_barcode: string | null;
  quantity: number;
  returned_qty: number;
  unit_price: string;
  unit_cost_snapshot: string;
  discount_amount: string;
  tax_class_id: string | null;
  tax_rate_snapshot: string;
  tax_amount: string;
  line_total: string;
}

export interface PaymentRow {
  id: string;
  payment_number: string;
  pos_sale_id: string | null;
  order_id: string | null;
  register_session_id: string | null;
  payment_method: string;
  provider_name: string | null;
  status: string;
  amount: string;
  currency_code: string;
  tendered_amount: string | null;
  change_given_amount: string | null;
  card_brand: string | null;
  card_last4: string | null;
  authorization_code: string | null;
  captured_at: Date | null;
}

@Injectable()
export class PosRepository {
  constructor(private readonly db: DatabaseService) {}

  async listRegisters(allowedBranchIds?: string[]): Promise<RegisterRow[]> {
    if (allowedBranchIds) {
      if (allowedBranchIds.length === 0) {
        return [];
      }
      const res = await this.db.query<RegisterRow>(
        `SELECT r.*, sl.code AS stock_location_code, sl.name AS stock_location_name
           FROM public.registers r
           JOIN public.stock_locations sl ON sl.id = r.stock_location_id
          WHERE r.is_active = true AND r.stock_location_id = ANY($1::uuid[])
          ORDER BY sl.code ASC, r.code ASC`,
        [allowedBranchIds],
      );
      return res.rows;
    }

    const res = await this.db.query<RegisterRow>(
      `SELECT r.*, sl.code AS stock_location_code, sl.name AS stock_location_name
         FROM public.registers r
         JOIN public.stock_locations sl ON sl.id = r.stock_location_id
        WHERE r.is_active = true
        ORDER BY sl.code ASC, r.code ASC`,
    );
    return res.rows;
  }

  async findRegisterById(registerId: string, client?: PoolClient): Promise<RegisterRow | null> {
    return this.db.queryOne<RegisterRow>(
      `SELECT r.*, sl.code AS stock_location_code, sl.name AS stock_location_name
         FROM public.registers r
         JOIN public.stock_locations sl ON sl.id = r.stock_location_id
        WHERE r.id = $1`,
      [registerId],
      client,
    );
  }

  async createRegisterSession(
    input: {
      registerId: string;
      stockLocationId: string;
      cashierUserId: string;
      openingCashAmount: number;
      notes?: string | null;
    },
    client: PoolClient,
  ): Promise<RegisterSessionRow> {
    const row = await this.db.queryOne<RegisterSessionRow>(
      `INSERT INTO public.register_sessions (
          register_id, stock_location_id, cashier_user_id, opening_cash_amount, notes
       )
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        input.registerId,
        input.stockLocationId,
        input.cashierUserId,
        input.openingCashAmount,
        input.notes ?? null,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to open register session');
    }
    return row;
  }

  async lockRegisterSession(sessionId: string, client: PoolClient): Promise<RegisterSessionRow | null> {
    return this.db.queryOne<RegisterSessionRow>(
      `SELECT * FROM public.register_sessions WHERE id = $1 FOR UPDATE`,
      [sessionId],
      client,
    );
  }

  async findRegisterSessionWithReconciliation(sessionId: string, client?: PoolClient) {
    return this.db.queryOne<{
      register_session_id: string;
      register_id: string;
      register_code: string;
      stock_location_id: string;
      stock_location_code: string;
      cashier_user_id: string;
      status: 'OPEN' | 'CLOSED' | 'RECONCILED';
      opened_at: Date;
      closed_at: Date | null;
      opening_cash_amount: string;
      cash_sales_amount: string;
      cash_refunds_amount: string;
      calculated_expected_cash_amount: string;
      closing_cash_amount: string | null;
      calculated_variance_amount: string | null;
    }>(
      `SELECT * FROM public.v_register_session_reconciliation WHERE register_session_id = $1`,
      [sessionId],
      client,
    );
  }

  async listRegisterSessions(filter: {
    allowedBranchIds?: string[];
    stockLocationId?: string;
    registerId?: string;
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
      conditions.push(`stock_location_id = ANY($${params.length}::uuid[])`);
    }
    if (filter.stockLocationId) {
      params.push(filter.stockLocationId);
      conditions.push(`stock_location_id = $${params.length}::uuid`);
    }
    if (filter.registerId) {
      params.push(filter.registerId);
      conditions.push(`register_id = $${params.length}::uuid`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`status = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.v_register_session_reconciliation ${whereClause}`,
      params,
    );

    const res = await this.db.query(
      `SELECT *
         FROM public.v_register_session_reconciliation
         ${whereClause}
        ORDER BY opened_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async closeRegisterSession(
    input: {
      sessionId: string;
      expectedCashAmount: number;
      closingCashAmount: number;
      varianceAmount: number;
      closedByUserId: string;
      notes?: string | null;
    },
    client: PoolClient,
  ): Promise<RegisterSessionRow | null> {
    return this.db.queryOne<RegisterSessionRow>(
      `UPDATE public.register_sessions
          SET status               = 'CLOSED',
              expected_cash_amount = $2,
              closing_cash_amount  = $3,
              cash_variance_amount = $4,
              closed_at            = now(),
              closed_by_user_id    = $5,
              notes                = COALESCE($6, notes)
        WHERE id = $1
        RETURNING *`,
      [
        input.sessionId,
        input.expectedCashAmount,
        input.closingCashAmount,
        input.varianceAmount,
        input.closedByUserId,
        input.notes ?? null,
      ],
      client,
    );
  }

  async reconcileRegisterSession(
    sessionId: string,
    reconciledByUserId: string,
    notes: string | null,
    client: PoolClient,
  ): Promise<RegisterSessionRow | null> {
    return this.db.queryOne<RegisterSessionRow>(
      `UPDATE public.register_sessions
          SET status                = 'RECONCILED',
              reconciled_at         = now(),
              reconciled_by_user_id = $2,
              notes                 = COALESCE($3, notes)
        WHERE id = $1
        RETURNING *`,
      [sessionId, reconciledByUserId, notes],
      client,
    );
  }

  async findPhysicalPosChannelForLocation(stockLocationId: string, client?: PoolClient) {
    return this.db.queryOne<{ id: string; code: string }>(
      `SELECT id, code
         FROM public.sales_channels
        WHERE stock_location_id = $1 AND channel_type = 'PHYSICAL_POS' AND is_active = true`,
      [stockLocationId],
      client,
    );
  }

  async getSystemSettingBoolean(key: string, fallback: boolean, client?: PoolClient): Promise<boolean> {
    const row = await this.db.queryOne<{ value_json: unknown }>(
      `SELECT value_json FROM public.system_settings WHERE key = $1`,
      [key],
      client,
    );
    if (!row || typeof row.value_json !== 'boolean') {
      return fallback;
    }
    return row.value_json;
  }

  async resolveActiveVariantForPos(
    variantId: string,
    salesChannelId: string,
    client: PoolClient,
  ) {
    return this.db.queryOne<{
      variant_id: string;
      sku: string;
      size: string | null;
      color: string | null;
      cost_price: string;
      effective_retail_price: string;
      currency_code: string;
      product_id: string;
      product_name: string;
      tax_class_id: string;
      tax_rate: string;
    }>(
      `SELECT pv.id AS variant_id,
              pv.sku,
              pv.size,
              pv.color,
              pv.cost_price::text,
              COALESCE(pp.amount, pv.retail_price)::text AS effective_retail_price,
              pv.currency_code,
              p.id AS product_id,
              p.name AS product_name,
              tc.id AS tax_class_id,
              tc.rate::text AS tax_rate
         FROM public.product_variants pv
         JOIN public.products p ON p.id = pv.product_id
         JOIN public.tax_classes tc ON tc.id = COALESCE(pv.tax_class_id, p.tax_class_id)
         LEFT JOIN LATERAL (
             SELECT amount
               FROM public.product_prices
              WHERE variant_id = pv.id
                AND is_active = true
                AND price_type IN ('SALE', 'RETAIL')
                AND (sales_channel_id = $2 OR sales_channel_id IS NULL)
                AND effective_from <= now()
                AND (effective_until IS NULL OR effective_until > now())
              ORDER BY (sales_channel_id IS NOT NULL) DESC,
                       (price_type = 'SALE') DESC,
                       effective_from DESC
              LIMIT 1
         ) pp ON true
        WHERE pv.id = $1
          AND pv.status = 'ACTIVE'
          AND p.status = 'ACTIVE'`,
      [variantId, salesChannelId],
      client,
    );
  }

  async verifyActiveBarcodeMatchesVariant(
    barcode: string,
    variantId: string,
    client: PoolClient,
  ): Promise<boolean> {
    const row = await this.db.queryOne<{ variant_id: string }>(
      `SELECT variant_id
         FROM public.variant_barcodes
        WHERE upper(btrim(barcode)) = upper(btrim($1))
          AND is_active = true
        LIMIT 1`,
      [barcode],
      client,
    );
    return row?.variant_id === variantId;
  }

  async insertPosSale(
    input: {
      id: string;
      receiptNumber: string;
      salesChannelId: string;
      stockLocationId: string;
      registerId: string;
      registerSessionId: string;
      cashierUserId: string;
      customerId?: string | null;
      customerContactSnapshot?: unknown;
      currencyCode: string;
      subtotalAmount: number;
      discountAmount: number;
      discountApprovedBy?: string | null;
      discountReason?: string | null;
      taxAmount: number;
      totalAmount: number;
      paidAmount: number;
      changeDueAmount: number;
      inventoryOperationId: string;
      idempotencyKey: string;
    },
    client: PoolClient,
  ): Promise<PosSaleRow> {
    const row = await this.db.queryOne<PosSaleRow>(
      `INSERT INTO public.pos_sales (
          id, receipt_number, sales_channel_id, stock_location_id, register_id,
          register_session_id, cashier_user_id, customer_id, customer_contact_snapshot,
          status, currency_code, subtotal_amount, discount_amount, discount_approved_by,
          discount_reason, tax_amount, total_amount, paid_amount, change_due_amount,
          inventory_operation_id, idempotency_key
       )
       VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb,
          'COMPLETED', $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20
       )
       RETURNING *`,
      [
        input.id,
        input.receiptNumber,
        input.salesChannelId,
        input.stockLocationId,
        input.registerId,
        input.registerSessionId,
        input.cashierUserId,
        input.customerId ?? null,
        input.customerContactSnapshot ? JSON.stringify(input.customerContactSnapshot) : null,
        input.currencyCode,
        input.subtotalAmount,
        input.discountAmount,
        input.discountApprovedBy ?? null,
        input.discountReason ?? null,
        input.taxAmount,
        input.totalAmount,
        input.paidAmount,
        input.changeDueAmount,
        input.inventoryOperationId,
        input.idempotencyKey,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to insert POS sale');
    }
    return row;
  }

  async insertPosSaleItem(
    input: {
      posSaleId: string;
      variantId: string;
      skuSnapshot: string;
      productNameSnapshot: string;
      variantLabelSnapshot: string;
      scannedBarcode?: string | null;
      quantity: number;
      unitPrice: number;
      unitCostSnapshot: number;
      discountAmount: number;
      taxClassId?: string | null;
      taxRateSnapshot: number;
      taxAmount: number;
      lineTotal: number;
    },
    client: PoolClient,
  ): Promise<PosSaleItemRow> {
    const row = await this.db.queryOne<PosSaleItemRow>(
      `INSERT INTO public.pos_sale_items (
          pos_sale_id, variant_id, sku_snapshot, product_name_snapshot, variant_label_snapshot,
          scanned_barcode, quantity, unit_price, unit_cost_snapshot, discount_amount,
          tax_class_id, tax_rate_snapshot, tax_amount, line_total
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        input.posSaleId,
        input.variantId,
        input.skuSnapshot,
        input.productNameSnapshot,
        input.variantLabelSnapshot,
        input.scannedBarcode ?? null,
        input.quantity,
        input.unitPrice,
        input.unitCostSnapshot,
        input.discountAmount,
        input.taxClassId ?? null,
        input.taxRateSnapshot,
        input.taxAmount,
        input.lineTotal,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to insert POS sale item');
    }
    return row;
  }

  async insertPayment(
    input: {
      paymentNumber: string;
      posSaleId: string;
      registerSessionId: string | null;
      paymentMethod: PosPaymentMethod;
      providerName?: string | null;
      amount: number;
      currencyCode: string;
      tenderedAmount?: number | null;
      changeGivenAmount?: number | null;
      cardBrand?: string | null;
      cardLast4?: string | null;
      authorizationCode?: string | null;
      idempotencyKey: string;
      recordedBy: string;
    },
    client: PoolClient,
  ): Promise<PaymentRow> {
    const row = await this.db.queryOne<PaymentRow>(
      `INSERT INTO public.payments (
          payment_number, pos_sale_id, register_session_id, payment_method,
          provider_name, status, amount, currency_code, tendered_amount,
          change_given_amount, card_brand, card_last4, authorization_code,
          idempotency_key, captured_at, recorded_by
       )
       VALUES (
          $1, $2, $3, $4, $5, 'CAPTURED', $6, $7, $8, $9, $10, $11, $12, $13, now(), $14
       )
       RETURNING *`,
      [
        input.paymentNumber,
        input.posSaleId,
        input.registerSessionId,
        input.paymentMethod,
        input.providerName ?? null,
        input.amount,
        input.currencyCode,
        input.tenderedAmount ?? null,
        input.changeGivenAmount ?? null,
        input.cardBrand ?? null,
        input.cardLast4 ?? null,
        input.authorizationCode ?? null,
        input.idempotencyKey,
        input.recordedBy,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to insert payment');
    }
    return row;
  }

  async listPosSales(filter: {
    allowedBranchIds?: string[];
    stockLocationId?: string;
    registerSessionId?: string;
    customerId?: string;
    receiptNumber?: string;
    status?: string;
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
      conditions.push(`ps.stock_location_id = ANY($${params.length}::uuid[])`);
    }
    if (filter.stockLocationId) {
      params.push(filter.stockLocationId);
      conditions.push(`ps.stock_location_id = $${params.length}::uuid`);
    }
    if (filter.registerSessionId) {
      params.push(filter.registerSessionId);
      conditions.push(`ps.register_session_id = $${params.length}::uuid`);
    }
    if (filter.customerId) {
      params.push(filter.customerId);
      conditions.push(`ps.customer_id = $${params.length}::uuid`);
    }
    if (filter.receiptNumber) {
      params.push(`%${filter.receiptNumber.trim()}%`);
      conditions.push(`ps.receipt_number ILIKE $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`ps.status = $${params.length}`);
    }
    if (filter.from) {
      params.push(filter.from);
      conditions.push(`ps.completed_at >= $${params.length}::timestamptz`);
    }
    if (filter.to) {
      params.push(filter.to);
      conditions.push(`ps.completed_at <= $${params.length}::timestamptz`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.pos_sales ps ${whereClause}`,
      params,
    );

    const res = await this.db.query(
      `SELECT ps.*,
              sl.code AS stock_location_code,
              sl.name AS stock_location_name,
              r.code AS register_code,
              u.full_name AS cashier_name
         FROM public.pos_sales ps
         JOIN public.stock_locations sl ON sl.id = ps.stock_location_id
         JOIN public.registers r ON r.id = ps.register_id
         JOIN public.users u ON u.id = ps.cashier_user_id
         ${whereClause}
        ORDER BY ps.completed_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async findPosSaleDetail(saleId: string, client?: PoolClient) {
    const sale = await this.db.queryOne<
      PosSaleRow & {
        stock_location_code: string;
        stock_location_name: string;
        register_code: string;
        cashier_name: string;
      }
    >(
      `SELECT ps.*,
              sl.code AS stock_location_code,
              sl.name AS stock_location_name,
              r.code AS register_code,
              u.full_name AS cashier_name
         FROM public.pos_sales ps
         JOIN public.stock_locations sl ON sl.id = ps.stock_location_id
         JOIN public.registers r ON r.id = ps.register_id
         JOIN public.users u ON u.id = ps.cashier_user_id
        WHERE ps.id = $1`,
      [saleId],
      client,
    );
    if (!sale) {
      return null;
    }

    const [itemsRes, paymentsRes] = await Promise.all([
      this.db.query<PosSaleItemRow>(
        `SELECT * FROM public.pos_sale_items WHERE pos_sale_id = $1 ORDER BY created_at ASC`,
        [saleId],
        client,
      ),
      this.db.query<PaymentRow>(
        `SELECT * FROM public.payments WHERE pos_sale_id = $1 ORDER BY created_at ASC`,
        [saleId],
        client,
      ),
    ]);

    return {
      ...sale,
      items: itemsRes.rows,
      payments: paymentsRes.rows,
    };
  }

  async incrementReceiptPrintCount(saleId: string, client: PoolClient): Promise<number> {
    const row = await this.db.queryOne<{ receipt_printed_count: number }>(
      `UPDATE public.pos_sales
          SET receipt_printed_count = receipt_printed_count + 1
        WHERE id = $1
        RETURNING receipt_printed_count`,
      [saleId],
      client,
    );
    return row?.receipt_printed_count ?? 0;
  }

  async lockPosSale(saleId: string, client: PoolClient): Promise<PosSaleRow | null> {
    return this.db.queryOne<PosSaleRow>(
      `SELECT * FROM public.pos_sales WHERE id = $1 FOR UPDATE`,
      [saleId],
      client,
    );
  }

  async listSaleItemsForUpdate(saleId: string, client: PoolClient): Promise<PosSaleItemRow[]> {
    const res = await this.db.query<PosSaleItemRow>(
      `SELECT * FROM public.pos_sale_items WHERE pos_sale_id = $1 ORDER BY id ASC FOR UPDATE`,
      [saleId],
      client,
    );
    return res.rows;
  }

  async listSalePayments(saleId: string, client: PoolClient): Promise<PaymentRow[]> {
    const res = await this.db.query<PaymentRow>(
      `SELECT * FROM public.payments WHERE pos_sale_id = $1 ORDER BY created_at ASC`,
      [saleId],
      client,
    );
    return res.rows;
  }

  async markPosSaleVoided(
    saleId: string,
    voidedBy: string,
    reason: string,
    client: PoolClient,
  ): Promise<void> {
    await this.db.query(
      `UPDATE public.pos_sales
          SET status      = 'VOIDED',
              voided_at   = now(),
              voided_by   = $2,
              void_reason = $3
        WHERE id = $1`,
      [saleId, voidedBy, reason],
      client,
    );
  }

  async insertReturn(
    input: {
      id: string;
      returnNumber: string;
      posSaleId: string;
      customerId: string | null;
      returnLocationId: string;
      salesChannelId: string;
      isExchange: boolean;
      exchangePosSaleId: string | null;
      reason: string;
      totalRefundAmount: number;
      currencyCode: string;
      processedBy: string;
      approvedBy: string | null;
      inventoryOperationId: string | null;
      idempotencyKey: string;
    },
    client: PoolClient,
  ) {
    const row = await this.db.queryOne(
      `INSERT INTO public.returns (
          id, return_number, pos_sale_id, customer_id, return_location_id,
          sales_channel_id, is_exchange, exchange_pos_sale_id, status, reason,
          total_refund_amount, currency_code, processed_by, approved_by,
          inventory_operation_id, idempotency_key, completed_at
       )
       VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, 'COMPLETED', $9,
          $10, $11, $12, $13, $14, $15, now()
       )
       RETURNING *`,
      [
        input.id,
        input.returnNumber,
        input.posSaleId,
        input.customerId,
        input.returnLocationId,
        input.salesChannelId,
        input.isExchange,
        input.exchangePosSaleId,
        input.reason,
        input.totalRefundAmount,
        input.currencyCode,
        input.processedBy,
        input.approvedBy,
        input.inventoryOperationId,
        input.idempotencyKey,
      ],
      client,
    );
    return row;
  }

  async insertReturnItem(
    input: {
      returnId: string;
      posSaleItemId: string;
      variantId: string;
      quantity: number;
      itemCondition: ReturnCondition;
      restockDisposition: RestockDisposition;
      refundUnitAmount: number;
      refundTaxAmount: number;
      refundLineTotal: number;
      notes?: string | null;
    },
    client: PoolClient,
  ) {
    return this.db.queryOne(
      `INSERT INTO public.return_items (
          return_id, pos_sale_item_id, variant_id, quantity, item_condition,
          restock_disposition, refund_unit_amount, refund_tax_amount, refund_line_total, notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.returnId,
        input.posSaleItemId,
        input.variantId,
        input.quantity,
        input.itemCondition,
        input.restockDisposition,
        input.refundUnitAmount,
        input.refundTaxAmount,
        input.refundLineTotal,
        input.notes ?? null,
      ],
      client,
    );
  }

  async incrementSaleItemReturnedQty(
    posSaleItemId: string,
    qty: number,
    client: PoolClient,
  ): Promise<void> {
    await this.db.query(
      `UPDATE public.pos_sale_items
          SET returned_qty = returned_qty + $2
        WHERE id = $1`,
      [posSaleItemId, qty],
      client,
    );
  }

  async updateSaleReturnStatus(saleId: string, client: PoolClient): Promise<void> {
    const agg = await this.db.queryOne<{ total_qty: string; total_returned: string }>(
      `SELECT COALESCE(SUM(quantity), 0)::text AS total_qty,
              COALESCE(SUM(returned_qty), 0)::text AS total_returned
         FROM public.pos_sale_items
        WHERE pos_sale_id = $1`,
      [saleId],
      client,
    );
    const totalQty = Number(agg?.total_qty ?? 0);
    const totalReturned = Number(agg?.total_returned ?? 0);

    const nextStatus =
      totalReturned >= totalQty ? 'RETURNED' : totalReturned > 0 ? 'PARTIALLY_RETURNED' : 'COMPLETED';

    await this.db.query(
      `UPDATE public.pos_sales SET status = $2 WHERE id = $1`,
      [saleId, nextStatus],
      client,
    );
  }

  async insertRefund(
    input: {
      refundNumber: string;
      paymentId: string;
      returnId?: string | null;
      posSaleId: string;
      registerSessionId: string | null;
      refundMethod: RefundMethod;
      amount: number;
      currencyCode: string;
      reason: string;
      processedBy: string;
      approvedBy?: string | null;
      idempotencyKey: string;
    },
    client: PoolClient,
  ) {
    return this.db.queryOne(
      `INSERT INTO public.refunds (
          refund_number, payment_id, return_id, pos_sale_id, register_session_id,
          refund_method, status, amount, currency_code, reason, processed_by,
          approved_by, idempotency_key, completed_at
       )
       VALUES (
          $1, $2, $3, $4, $5, $6, 'SUCCEEDED', $7, $8, $9, $10, $11, $12, now()
       )
       RETURNING *`,
      [
        input.refundNumber,
        input.paymentId,
        input.returnId ?? null,
        input.posSaleId,
        input.registerSessionId,
        input.refundMethod,
        input.amount,
        input.currencyCode,
        input.reason,
        input.processedBy,
        input.approvedBy ?? null,
        input.idempotencyKey,
      ],
      client,
    );
  }

  async listPosReturns(filter: {
    allowedBranchIds?: string[];
    stockLocationId?: string;
    posSaleId?: string;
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
      conditions.push(`r.return_location_id = ANY($${params.length}::uuid[])`);
    }
    if (filter.stockLocationId) {
      params.push(filter.stockLocationId);
      conditions.push(`r.return_location_id = $${params.length}::uuid`);
    }
    if (filter.posSaleId) {
      params.push(filter.posSaleId);
      conditions.push(`r.pos_sale_id = $${params.length}::uuid`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`r.status = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.returns r ${whereClause}`,
      params,
    );

    const res = await this.db.query(
      `SELECT r.*, sl.code AS return_location_code, ps.receipt_number
         FROM public.returns r
         JOIN public.stock_locations sl ON sl.id = r.return_location_id
         LEFT JOIN public.pos_sales ps ON ps.id = r.pos_sale_id
         ${whereClause}
        ORDER BY r.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }
}
