import * as crypto from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { AppException } from '../../common/errors/app.exception';
import { AuthenticatedUser } from '../../common/types/request.types';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { CustomersRepository } from '../customers/customers.repository';
import {
  InventoryEngineService,
  InventoryMovementLineInput,
} from '../inventory/inventory-engine.service';
import {
  calculatePosCartTotals,
  calculateProportionalReturnLine,
  fromCents,
  toCents,
} from './pos-pricing.util';
import {
  CloseRegisterSessionDto,
  CreatePosReturnDto,
  CreatePosSaleDto,
  ListPosReturnsQueryDto,
  ListPosSalesQueryDto,
  ListRegisterSessionsQueryDto,
  OpenRegisterSessionDto,
  PosPaymentInputDto,
  PosSaleItemInputDto,
  ReconcileRegisterSessionDto,
  VoidPosSaleDto,
} from './pos.dto';
import { PosRepository } from './pos.repository';

export interface PosRequestCtx {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

function generatePosDocNumber(prefix: string): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${rand}`;
}

@Injectable()
export class PosService {
  constructor(
    private readonly posRepo: PosRepository,
    private readonly customersRepo: CustomersRepository,
    private readonly inventoryEngine: InventoryEngineService,
    private readonly db: DatabaseService,
    private readonly auditService: AuditService,
  ) {}

  private isGlobalReadRole(user: AuthenticatedUser): boolean {
    return user.roles.some((r) => r === 'ADMINISTRATOR' || r === 'ACCOUNTANT');
  }

  private assertBranchAccess(
    user: AuthenticatedUser,
    stockLocationId: string,
    requirePosOp = false,
  ): void {
    if (user.roles.includes('ADMINISTRATOR')) {
      return;
    }
    if (!requirePosOp && user.roles.includes('ACCOUNTANT')) {
      return;
    }

    const assignment = user.branchAssignments.find(
      (b) => b.stockLocationId === stockLocationId,
    );
    if (!assignment || (requirePosOp && !assignment.canOperatePos)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'BRANCH_ACCESS_DENIED',
        'You are not authorized to operate POS at this branch',
        { branchId: stockLocationId },
      );
    }
  }

  private resolveReadableBranches(
    user: AuthenticatedUser,
    requestedBranchId?: string,
  ): string[] | undefined {
    if (this.isGlobalReadRole(user)) {
      return undefined;
    }
    if (requestedBranchId && !user.branchIds.includes(requestedBranchId)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'BRANCH_ACCESS_DENIED',
        'You are not assigned to access this branch',
        { branchId: requestedBranchId },
      );
    }
    return user.branchIds;
  }

  listRegisters(actor: AuthenticatedUser) {
    const allowedBranchIds = this.isGlobalReadRole(actor) ? undefined : actor.branchIds;
    return this.posRepo.listRegisters(allowedBranchIds);
  }

  async openRegisterSession(
    dto: OpenRegisterSessionDto,
    actor: AuthenticatedUser,
    ctx: PosRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const register = await this.posRepo.findRegisterById(dto.registerId, client);
      if (!register || !register.is_active) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active register '${dto.registerId}' not found`,
        );
      }

      this.assertBranchAccess(actor, register.stock_location_id, true);

      const session = await this.posRepo.createRegisterSession(
        {
          registerId: register.id,
          stockLocationId: register.stock_location_id,
          cashierUserId: actor.id,
          openingCashAmount: dto.openingCashAmount,
          notes: dto.notes ?? null,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: register.stock_location_id,
          action: 'REGISTER_SESSION_OPENED',
          entityType: 'register_session',
          entityId: session.id,
          afterState: session,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return this.posRepo.findRegisterSessionWithReconciliation(session.id, client);
    });
  }

  async listRegisterSessions(query: ListRegisterSessionsQueryDto, actor: AuthenticatedUser) {
    const allowedBranchIds = this.resolveReadableBranches(actor, query.stockLocationId);
    const { rows, total } = await this.posRepo.listRegisterSessions({
      allowedBranchIds,
      stockLocationId: query.stockLocationId,
      registerId: query.registerId,
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async getRegisterSession(sessionId: string, actor: AuthenticatedUser) {
    const recon = await this.posRepo.findRegisterSessionWithReconciliation(sessionId);
    if (!recon) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        `Register session '${sessionId}' not found`,
      );
    }
    this.resolveReadableBranches(actor, recon.stock_location_id);
    return recon;
  }

  async closeRegisterSession(
    sessionId: string,
    dto: CloseRegisterSessionDto,
    actor: AuthenticatedUser,
    ctx: PosRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const session = await this.posRepo.lockRegisterSession(sessionId, client);
      if (!session) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Register session '${sessionId}' not found`,
        );
      }

      this.assertBranchAccess(actor, session.stock_location_id, true);

      if (session.status !== 'OPEN') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'REGISTER_SESSION_CLOSED',
          `Register session '${sessionId}' is already '${session.status}'`,
        );
      }

      const recon = await this.posRepo.findRegisterSessionWithReconciliation(sessionId, client);
      const expectedCashAmount = Number(recon?.calculated_expected_cash_amount ?? session.opening_cash_amount);
      const varianceAmount = fromCents(toCents(dto.closingCashAmount) - toCents(expectedCashAmount));

      await this.posRepo.closeRegisterSession(
        {
          sessionId,
          expectedCashAmount,
          closingCashAmount: dto.closingCashAmount,
          varianceAmount,
          closedByUserId: actor.id,
          notes: dto.notes ?? null,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: session.stock_location_id,
          action: 'REGISTER_SESSION_CLOSED',
          entityType: 'register_session',
          entityId: sessionId,
          afterState: {
            expectedCashAmount,
            closingCashAmount: dto.closingCashAmount,
            cashVarianceAmount: varianceAmount,
          },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return this.posRepo.findRegisterSessionWithReconciliation(sessionId, client);
    });
  }

  async reconcileRegisterSession(
    sessionId: string,
    dto: ReconcileRegisterSessionDto,
    actor: AuthenticatedUser,
    ctx: PosRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const session = await this.posRepo.lockRegisterSession(sessionId, client);
      if (!session) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Register session '${sessionId}' not found`,
        );
      }

      this.assertBranchAccess(actor, session.stock_location_id, false);

      if (session.status !== 'CLOSED') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          `Register session must be CLOSED before reconciling (current status '${session.status}')`,
        );
      }

      await this.posRepo.reconcileRegisterSession(
        sessionId,
        actor.id,
        dto.notes ?? null,
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: session.stock_location_id,
          action: 'REGISTER_SESSION_RECONCILED',
          entityType: 'register_session',
          entityId: sessionId,
          afterState: { status: 'RECONCILED' },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return this.posRepo.findRegisterSessionWithReconciliation(sessionId, client);
    });
  }

  async createSale(
    dto: CreatePosSaleDto,
    actor: AuthenticatedUser,
    idempotencyKey: string,
    ctx: PosRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const saleId = await this.executePosSaleInTx(
        {
          registerSessionId: dto.registerSessionId,
          customerId: dto.customerId ?? null,
          customerContact: dto.customerContact ?? null,
          items: dto.items,
          orderDiscountAmount: dto.orderDiscountAmount ?? 0,
          discountReason: dto.discountReason ?? null,
          payments: dto.payments,
          idempotencyKey: `pos-sale:${idempotencyKey}`,
          actor,
          ctx,
        },
        client,
      );

      return this.posRepo.findPosSaleDetail(saleId, client);
    });
  }

  private async executePosSaleInTx(
    params: {
      registerSessionId: string;
      customerId: string | null;
      customerContact: { name?: string; email?: string; phone?: string } | null;
      items: PosSaleItemInputDto[];
      orderDiscountAmount: number;
      discountReason: string | null;
      payments: PosPaymentInputDto[];
      idempotencyKey: string;
      actor: AuthenticatedUser;
      ctx: PosRequestCtx;
      creditAppliedCents?: number;
    },
    client: PoolClient,
  ): Promise<string> {
    const session = await this.posRepo.lockRegisterSession(params.registerSessionId, client);
    if (!session) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        `Register session '${params.registerSessionId}' not found`,
      );
    }

    this.assertBranchAccess(params.actor, session.stock_location_id, true);

    if (session.status !== 'OPEN') {
      throw new AppException(
        HttpStatus.CONFLICT,
        'REGISTER_SESSION_CLOSED',
        `Register session '${session.id}' is not OPEN`,
      );
    }

    const posChannel = await this.posRepo.findPhysicalPosChannelForLocation(
      session.stock_location_id,
      client,
    );
    if (!posChannel) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        `No active PHYSICAL_POS channel configured for branch '${session.stock_location_id}'`,
      );
    }

    const allowMixed = await this.posRepo.getSystemSettingBoolean(
      'allow_mixed_pos_payments',
      true,
      client,
    );
    if (!allowMixed && params.payments.length > 1) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Mixed tender payments are disabled by system configuration',
      );
    }

    if (params.customerId) {
      const cust = await this.customersRepo.findById(params.customerId, client);
      if (!cust || cust.status !== 'ACTIVE') {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active customer '${params.customerId}' not found`,
        );
      }
    }

    const seenVariants = new Set<string>();
    const resolvedLines: Array<{
      input: PosSaleItemInputDto;
      variantId: string;
      sku: string;
      productName: string;
      variantLabel: string;
      costPrice: number;
      unitPrice: number;
      currencyCode: string;
      taxClassId: string;
      taxRate: number;
    }> = [];

    for (const item of params.items) {
      if (seenVariants.has(item.variantId)) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          `Duplicate variantId '${item.variantId}' in sale cart; combine quantities instead`,
        );
      }
      seenVariants.add(item.variantId);

      const resolved = await this.posRepo.resolveActiveVariantForPos(
        item.variantId,
        posChannel.id,
        client,
      );
      if (!resolved) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active product variant '${item.variantId}' not found`,
        );
      }

      if (item.scannedBarcode) {
        const matches = await this.posRepo.verifyActiveBarcodeMatchesVariant(
          item.scannedBarcode,
          item.variantId,
          client,
        );
        if (!matches) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
            `Scanned barcode '${item.scannedBarcode}' does not match variant '${item.variantId}'`,
          );
        }
      }

      const label = [resolved.color, resolved.size].filter(Boolean).join(' / ') || resolved.sku;
      resolvedLines.push({
        input: item,
        variantId: resolved.variant_id,
        sku: resolved.sku,
        productName: resolved.product_name,
        variantLabel: label,
        costPrice: Number(resolved.cost_price),
        unitPrice: Number(resolved.effective_retail_price),
        currencyCode: resolved.currency_code,
        taxClassId: resolved.tax_class_id,
        taxRate: Number(resolved.tax_rate),
      });
    }

    let calculated;
    try {
      calculated = calculatePosCartTotals(
        resolvedLines.map((line) => ({
          variantId: line.variantId,
          quantity: line.input.quantity,
          unitPrice: line.unitPrice,
          taxRate: line.taxRate,
          lineDiscountAmount: line.input.discountAmount ?? 0,
        })),
        params.orderDiscountAmount,
      );
    } catch (err) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        err instanceof Error ? err.message : 'Invalid POS cart calculation',
      );
    }

    // Enforce permission and branch max discount limit
    let discountApprovedBy: string | null = null;
    if (calculated.discountCents > 0) {
      const canOverride =
        params.actor.roles.includes('ADMINISTRATOR') ||
        params.actor.permissions.includes('pos.discount.override');

      if (!canOverride) {
        if (!params.actor.permissions.includes('pos.discount.apply')) {
          throw new AppException(
            HttpStatus.FORBIDDEN,
            'INSUFFICIENT_PERMISSIONS',
            'You do not have permission to apply discounts',
          );
        }
        const assignment = params.actor.branchAssignments.find(
          (b) => b.stockLocationId === session.stock_location_id,
        );
        const maxPct = assignment?.maxDiscountPercent ?? 0;
        if (calculated.effectiveDiscountPercent > maxPct + 0.0001) {
          throw new AppException(
            HttpStatus.FORBIDDEN,
            'DISCOUNT_LIMIT_EXCEEDED',
            `Discount (${calculated.effectiveDiscountPercent.toFixed(2)}%) exceeds your branch limit of ${maxPct}%`,
            {
              effectiveDiscountPercent: calculated.effectiveDiscountPercent,
              maxDiscountPercent: maxPct,
            },
          );
        }
      } else {
        discountApprovedBy = params.actor.id;
      }
    }

    // Verify payment totals match sale total
    const creditCents = params.creditAppliedCents ?? 0;
    const expectedNewPaymentCents = Math.max(calculated.totalCents - creditCents, 0);
    const providedPaymentCents = params.payments.reduce((sum, p) => sum + toCents(p.amount), 0);

    if (providedPaymentCents !== expectedNewPaymentCents) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        `Payment total (${fromCents(providedPaymentCents)}) must equal amount due (${fromCents(expectedNewPaymentCents)})`,
      );
    }

    let changeDueCents = 0;
    const normalizedPayments = params.payments.map((p) => {
      const amountCents = toCents(p.amount);
      let tenderedCents: number | null = null;
      let changeGivenCents: number | null = null;
      if (p.paymentMethod === 'CASH') {
        tenderedCents = p.tenderedAmount !== undefined ? toCents(p.tenderedAmount) : amountCents;
        if (tenderedCents < amountCents) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
            'Cash tenderedAmount cannot be less than cash payment amount',
          );
        }
        changeGivenCents = tenderedCents - amountCents;
        changeDueCents += changeGivenCents;
      }
      return {
        raw: p,
        amountCents,
        tenderedCents,
        changeGivenCents,
      };
    });

    const saleId = crypto.randomUUID();
    const saleCurrency = resolvedLines[0]?.currencyCode ?? 'USD';

    // Deduct inventory atomically inside the SAME transaction
    const postedOp = await this.inventoryEngine.postOperation(
      {
        operationType: 'POS_SALE',
        referenceType: 'pos_sale',
        referenceId: saleId,
        idempotencyKey: `op:${params.idempotencyKey}`,
        actorUserId: params.actor.id,
        reason: 'Physical POS checkout',
        lines: resolvedLines.map((line) => ({
          variantId: line.variantId,
          stockLocationId: session.stock_location_id,
          movementType: 'POS_SALE',
          qtyDelta: -line.input.quantity,
          unitCost: line.costPrice,
          sourceReferenceType: 'pos_sale',
          sourceReferenceId: saleId,
        })),
      },
      client,
    );

    const paidTotalCents = creditCents + providedPaymentCents;
    const sale = await this.posRepo.insertPosSale(
      {
        id: saleId,
        receiptNumber: generatePosDocNumber('RCP'),
        salesChannelId: posChannel.id,
        stockLocationId: session.stock_location_id,
        registerId: session.register_id,
        registerSessionId: session.id,
        cashierUserId: params.actor.id,
        customerId: params.customerId,
        customerContactSnapshot: params.customerContact,
        currencyCode: saleCurrency,
        subtotalAmount: fromCents(calculated.subtotalCents),
        discountAmount: fromCents(calculated.discountCents),
        discountApprovedBy,
        discountReason: params.discountReason,
        taxAmount: fromCents(calculated.taxCents),
        totalAmount: fromCents(calculated.totalCents),
        paidAmount: fromCents(paidTotalCents),
        changeDueAmount: fromCents(changeDueCents),
        inventoryOperationId: postedOp.operationId,
        idempotencyKey: params.idempotencyKey,
      },
      client,
    );

    for (let i = 0; i < resolvedLines.length; i += 1) {
      const meta = resolvedLines[i];
      const calcLine = calculated.lines[i];
      await this.posRepo.insertPosSaleItem(
        {
          posSaleId: sale.id,
          variantId: meta.variantId,
          skuSnapshot: meta.sku,
          productNameSnapshot: meta.productName,
          variantLabelSnapshot: meta.variantLabel,
          scannedBarcode: meta.input.scannedBarcode ?? null,
          quantity: meta.input.quantity,
          unitPrice: meta.unitPrice,
          unitCostSnapshot: meta.costPrice,
          discountAmount: fromCents(calcLine.discountCents),
          taxClassId: meta.taxClassId,
          taxRateSnapshot: meta.taxRate,
          taxAmount: fromCents(calcLine.taxCents),
          lineTotal: fromCents(calcLine.lineTotalCents),
        },
        client,
      );
    }

    let paySeq = 0;
    if (creditCents > 0) {
      await this.posRepo.insertPayment(
        {
          paymentNumber: generatePosDocNumber('PAY'),
          posSaleId: sale.id,
          registerSessionId: session.id,
          paymentMethod: 'STORE_CREDIT',
          amount: fromCents(creditCents),
          currencyCode: saleCurrency,
          idempotencyKey: `pay:${params.idempotencyKey}:credit`,
          recordedBy: params.actor.id,
        },
        client,
      );
      paySeq += 1;
    }

    for (const p of normalizedPayments) {
      await this.posRepo.insertPayment(
        {
          paymentNumber: generatePosDocNumber('PAY'),
          posSaleId: sale.id,
          registerSessionId: session.id,
          paymentMethod: p.raw.paymentMethod,
          providerName: p.raw.providerName ?? null,
          amount: fromCents(p.amountCents),
          currencyCode: saleCurrency,
          tenderedAmount: p.tenderedCents !== null ? fromCents(p.tenderedCents) : null,
          changeGivenAmount: p.changeGivenCents !== null ? fromCents(p.changeGivenCents) : null,
          cardBrand: p.raw.cardBrand ?? null,
          cardLast4: p.raw.cardLast4 ?? null,
          authorizationCode: p.raw.authorizationCode ?? null,
          idempotencyKey: `pay:${params.idempotencyKey}:${paySeq}`,
          recordedBy: params.actor.id,
        },
        client,
      );
      paySeq += 1;
    }

    await this.auditService.record(
      {
        actorUserId: params.actor.id,
        actorType: 'USER',
        stockLocationId: session.stock_location_id,
        action: 'POS_SALE_COMPLETED',
        entityType: 'pos_sale',
        entityId: sale.id,
        afterState: {
          receiptNumber: sale.receipt_number,
          totalAmount: sale.total_amount,
          operationId: postedOp.operationId,
          customerId: params.customerId,
        },
        ipAddress: params.ctx.ipAddress ?? null,
        userAgent: params.ctx.userAgent ?? null,
        requestId: params.ctx.requestId ?? null,
      },
      client,
    );

    await client.query(
      `INSERT INTO public.outbox_events (aggregate_type, aggregate_id, event_type, payload)
       VALUES ('pos_sale', $1::uuid, 'pos.sale.completed', $2::jsonb)`,
      [
        sale.id,
        JSON.stringify({
          saleId: sale.id,
          receiptNumber: sale.receipt_number,
          stockLocationId: session.stock_location_id,
          totalAmount: sale.total_amount,
        }),
      ],
    );

    return sale.id;
  }

  async listSales(query: ListPosSalesQueryDto, actor: AuthenticatedUser) {
    const allowedBranchIds = this.resolveReadableBranches(actor, query.stockLocationId);
    const { rows, total } = await this.posRepo.listPosSales({
      allowedBranchIds,
      stockLocationId: query.stockLocationId,
      registerSessionId: query.registerSessionId,
      customerId: query.customerId,
      receiptNumber: query.receiptNumber,
      status: query.status,
      from: query.from,
      to: query.to,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }

  async getSaleDetail(saleId: string, actor: AuthenticatedUser) {
    const detail = await this.posRepo.findPosSaleDetail(saleId);
    if (!detail) {
      throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `POS sale '${saleId}' not found`);
    }
    this.resolveReadableBranches(actor, detail.stock_location_id);
    return detail;
  }

  async reprintReceipt(saleId: string, actor: AuthenticatedUser, ctx: PosRequestCtx) {
    return this.db.withTransaction(async (client) => {
      const sale = await this.posRepo.lockPosSale(saleId, client);
      if (!sale) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `POS sale '${saleId}' not found`);
      }

      this.assertBranchAccess(actor, sale.stock_location_id, false);
      const count = await this.posRepo.incrementReceiptPrintCount(saleId, client);

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: sale.stock_location_id,
          action: 'POS_RECEIPT_PRINTED',
          entityType: 'pos_sale',
          entityId: saleId,
          afterState: { receiptPrintedCount: count },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return this.posRepo.findPosSaleDetail(saleId, client);
    });
  }

  async voidSale(
    saleId: string,
    dto: VoidPosSaleDto,
    actor: AuthenticatedUser,
    idempotencyKey: string,
    ctx: PosRequestCtx,
  ) {
    return this.db.withTransaction(async (client) => {
      const sale = await this.posRepo.lockPosSale(saleId, client);
      if (!sale) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `POS sale '${saleId}' not found`);
      }

      this.assertBranchAccess(actor, sale.stock_location_id, true);

      if (sale.status !== 'COMPLETED') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          `Cannot void POS sale in status '${sale.status}'`,
        );
      }

      const items = await this.posRepo.listSaleItemsForUpdate(saleId, client);
      if (items.some((i) => i.returned_qty > 0)) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          'Cannot void a sale that already has returned items',
        );
      }

      const payments = await this.posRepo.listSalePayments(saleId, client);
      const hasCashPayment = payments.some((p) => p.payment_method === 'CASH');
      let refundSessionId: string | null = dto.registerSessionId ?? sale.register_session_id;
      if (hasCashPayment) {
        const sess = await this.posRepo.lockRegisterSession(refundSessionId, client);
        if (!sess || sess.status !== 'OPEN' || sess.stock_location_id !== sale.stock_location_id) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'REGISTER_SESSION_CLOSED',
            'An OPEN register session at this branch is required to void a cash sale',
          );
        }
        refundSessionId = sess.id;
      }

      const posted = await this.inventoryEngine.postOperation(
        {
          operationType: 'MANUAL_ADJUSTMENT',
          referenceType: 'pos_sale_void',
          referenceId: sale.id,
          idempotencyKey: `op:pos-void:${sale.id}:${idempotencyKey}`,
          actorUserId: actor.id,
          approvedByUserId: actor.id,
          reason: `Void sale ${sale.receipt_number}: ${dto.reason}`,
          lines: items.map((item) => ({
            variantId: item.variant_id,
            stockLocationId: sale.stock_location_id,
            movementType: 'MANUAL_ADJUSTMENT',
            qtyDelta: item.quantity,
            unitCost: Number(item.unit_cost_snapshot),
            sourceReferenceType: 'pos_sale_void',
            sourceReferenceId: sale.id,
            reason: dto.reason,
          })),
        },
        client,
      );

      await this.posRepo.markPosSaleVoided(sale.id, actor.id, dto.reason, client);

      for (let i = 0; i < payments.length; i += 1) {
        const payment = payments[i];
        await this.posRepo.insertRefund(
          {
            refundNumber: generatePosDocNumber('RFD'),
            paymentId: payment.id,
            posSaleId: sale.id,
            registerSessionId: payment.payment_method === 'CASH' ? refundSessionId : null,
            refundMethod:
              payment.payment_method === 'CASH'
                ? 'CASH'
                : payment.payment_method === 'STORE_CREDIT'
                  ? 'STORE_CREDIT'
                  : 'CARD_TERMINAL',
            amount: Number(payment.amount),
            currencyCode: payment.currency_code,
            reason: dto.reason,
            processedBy: actor.id,
            approvedBy: actor.id,
            idempotencyKey: `rfd:void:${idempotencyKey}:${i}`,
          },
          client,
        );
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: sale.stock_location_id,
          action: 'POS_SALE_VOIDED',
          entityType: 'pos_sale',
          entityId: sale.id,
          beforeState: { status: sale.status },
          afterState: { status: 'VOIDED', reason: dto.reason, operationId: posted.operationId },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return this.posRepo.findPosSaleDetail(sale.id, client);
    });
  }

  async createReturn(
    dto: CreatePosReturnDto,
    actor: AuthenticatedUser,
    idempotencyKey: string,
    ctx: PosRequestCtx,
  ) {
    for (const item of dto.items) {
      if (item.itemCondition !== 'RESELLABLE' && item.restockDisposition === 'RESTOCK_AVAILABLE') {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          `Non-resellable item condition '${item.itemCondition}' cannot be disposed as RESTOCK_AVAILABLE`,
        );
      }
    }

    return this.db.withTransaction(async (client) => {
      const sale = await this.posRepo.lockPosSale(dto.posSaleId, client);
      if (!sale) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `POS sale '${dto.posSaleId}' not found`,
        );
      }

      this.assertBranchAccess(actor, sale.stock_location_id, true);

      if (sale.status === 'VOIDED' || sale.status === 'RETURNED') {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          `Cannot process return for sale in status '${sale.status}'`,
        );
      }

      const saleItems = await this.posRepo.listSaleItemsForUpdate(sale.id, client);
      const saleItemMap = new Map(saleItems.map((si) => [si.id, si]));
      const salePayments = await this.posRepo.listSalePayments(sale.id, client);
      if (salePayments.length === 0) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          'Original sale has no captured payment records to refund against',
        );
      }

      const seenSaleItems = new Set<string>();
      const computedReturnLines: Array<{
        posSaleItemId: string;
        variantId: string;
        quantity: number;
        unitCost: number;
        itemCondition: CreatePosReturnDto['items'][number]['itemCondition'];
        restockDisposition: CreatePosReturnDto['items'][number]['restockDisposition'];
        refundUnitAmount: number;
        refundTaxAmount: number;
        refundLineTotal: number;
        notes?: string;
      }> = [];

      for (const reqItem of dto.items) {
        if (seenSaleItems.has(reqItem.posSaleItemId)) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
            `Duplicate posSaleItemId '${reqItem.posSaleItemId}' in return items`,
          );
        }
        seenSaleItems.add(reqItem.posSaleItemId);

        const orig = saleItemMap.get(reqItem.posSaleItemId);
        if (!orig) {
          throw new AppException(
            HttpStatus.NOT_FOUND,
            'NOT_FOUND',
            `Sale item '${reqItem.posSaleItemId}' does not belong to sale '${sale.id}'`,
          );
        }

        const remainingReturnable = orig.quantity - orig.returned_qty;
        if (reqItem.quantity > remainingReturnable) {
          throw new AppException(
            HttpStatus.CONFLICT,
            'CONFLICT',
            `Cannot return ${reqItem.quantity} units of SKU '${orig.sku_snapshot}'; only ${remainingReturnable} remaining`,
          );
        }

        const amounts = calculateProportionalReturnLine(
          {
            quantity: orig.quantity,
            unitPrice: Number(orig.unit_price),
            discountAmount: Number(orig.discount_amount),
            taxAmount: Number(orig.tax_amount),
          },
          reqItem.quantity,
        );

        computedReturnLines.push({
          posSaleItemId: orig.id,
          variantId: orig.variant_id,
          quantity: reqItem.quantity,
          unitCost: Number(orig.unit_cost_snapshot),
          itemCondition: reqItem.itemCondition,
          restockDisposition: reqItem.restockDisposition,
          refundUnitAmount: amounts.refundUnitAmount,
          refundTaxAmount: amounts.refundTaxAmount,
          refundLineTotal: amounts.refundLineTotal,
          notes: reqItem.notes,
        });
      }

      const returnId = crypto.randomUUID();
      const returnCreditCents = computedReturnLines.reduce(
        (sum, line) => sum + toCents(line.refundLineTotal),
        0,
      );

      // Post return inventory movements (WRITE_OFF items do not enter sellable or quarantine stock)
      const movementLines: InventoryMovementLineInput[] = [];
      for (const line of computedReturnLines) {
        if (line.restockDisposition === 'RESTOCK_AVAILABLE') {
          movementLines.push({
            variantId: line.variantId,
            stockLocationId: sale.stock_location_id,
            movementType: 'CUSTOMER_RETURN',
            qtyDelta: line.quantity,
            quarantinedDelta: 0,
            unitCost: line.unitCost,
            sourceReferenceType: 'return',
            sourceReferenceId: returnId,
            reason: dto.reason,
          });
        } else if (line.restockDisposition === 'QUARANTINE') {
          movementLines.push({
            variantId: line.variantId,
            stockLocationId: sale.stock_location_id,
            movementType: 'CUSTOMER_RETURN',
            qtyDelta: line.quantity,
            quarantinedDelta: line.quantity,
            unitCost: line.unitCost,
            sourceReferenceType: 'return',
            sourceReferenceId: returnId,
            reason: `Quarantined return (${line.itemCondition}): ${dto.reason}`,
          });
        }
      }

      let returnOperationId: string | null = null;
      if (movementLines.length > 0) {
        const postedReturnOp = await this.inventoryEngine.postOperation(
          {
            operationType: 'CUSTOMER_RETURN',
            referenceType: 'return',
            referenceId: returnId,
            idempotencyKey: `op:return:${idempotencyKey}`,
            actorUserId: actor.id,
            reason: dto.reason,
            lines: movementLines,
          },
          client,
        );
        returnOperationId = postedReturnOp.operationId;
      }

      let exchangePosSaleId: string | null = null;
      let netRefundCents = returnCreditCents;

      if (dto.exchange) {
        const exchangeSessionId = dto.registerSessionId ?? sale.register_session_id;
        exchangePosSaleId = await this.executePosSaleInTx(
          {
            registerSessionId: exchangeSessionId,
            customerId: sale.customer_id,
            customerContact: null,
            items: dto.exchange.items,
            orderDiscountAmount: dto.exchange.orderDiscountAmount ?? 0,
            discountReason: dto.exchange.discountReason ?? null,
            payments: dto.exchange.payments ?? [],
            idempotencyKey: `pos-exchange:${idempotencyKey}`,
            actor,
            ctx,
            creditAppliedCents: returnCreditCents,
          },
          client,
        );

        const exchangeSale = await this.posRepo.findPosSaleDetail(exchangePosSaleId, client);
        const exchangeTotalCents = toCents(Number(exchangeSale?.total_amount ?? 0));
        netRefundCents = Math.max(returnCreditCents - exchangeTotalCents, 0);
      }

      let activeRegisterSessionId: string | null = null;
      if (netRefundCents > 0 && dto.refundMethod === 'CASH') {
        const targetSessId = dto.registerSessionId ?? sale.register_session_id;
        const sess = await this.posRepo.lockRegisterSession(targetSessId, client);
        if (!sess || sess.status !== 'OPEN' || sess.stock_location_id !== sale.stock_location_id) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'REGISTER_SESSION_CLOSED',
            'An OPEN register session at this branch is required for CASH refunds',
          );
        }
        activeRegisterSessionId = sess.id;
      }

      const retRow = await this.posRepo.insertReturn(
        {
          id: returnId,
          returnNumber: generatePosDocNumber('RET'),
          posSaleId: sale.id,
          customerId: sale.customer_id,
          returnLocationId: sale.stock_location_id,
          salesChannelId: sale.sales_channel_id,
          isExchange: Boolean(dto.exchange),
          exchangePosSaleId,
          reason: dto.reason,
          totalRefundAmount: fromCents(netRefundCents),
          currencyCode: sale.currency_code,
          processedBy: actor.id,
          approvedBy: actor.id,
          inventoryOperationId: returnOperationId,
          idempotencyKey: `return:${idempotencyKey}`,
        },
        client,
      );

      const insertedItems = [];
      for (const line of computedReturnLines) {
        const ri = await this.posRepo.insertReturnItem(
          {
            returnId,
            posSaleItemId: line.posSaleItemId,
            variantId: line.variantId,
            quantity: line.quantity,
            itemCondition: line.itemCondition,
            restockDisposition: line.restockDisposition,
            refundUnitAmount: line.refundUnitAmount,
            refundTaxAmount: line.refundTaxAmount,
            refundLineTotal: line.refundLineTotal,
            notes: line.notes ?? null,
          },
          client,
        );
        insertedItems.push(ri);
        await this.posRepo.incrementSaleItemReturnedQty(line.posSaleItemId, line.quantity, client);
      }

      await this.posRepo.updateSaleReturnStatus(sale.id, client);

      let refundRecord = null;
      if (netRefundCents > 0) {
        const matchingPayment =
          salePayments.find((p) => p.payment_method === dto.refundMethod) ?? salePayments[0];

        refundRecord = await this.posRepo.insertRefund(
          {
            refundNumber: generatePosDocNumber('RFD'),
            paymentId: matchingPayment.id,
            returnId,
            posSaleId: sale.id,
            registerSessionId: dto.refundMethod === 'CASH' ? activeRegisterSessionId : null,
            refundMethod: dto.refundMethod,
            amount: fromCents(netRefundCents),
            currencyCode: sale.currency_code,
            reason: dto.reason,
            processedBy: actor.id,
            approvedBy: actor.id,
            idempotencyKey: `rfd:return:${idempotencyKey}`,
          },
          client,
        );
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: sale.stock_location_id,
          action: dto.exchange ? 'POS_EXCHANGE_COMPLETED' : 'POS_RETURN_COMPLETED',
          entityType: 'return',
          entityId: returnId,
          afterState: {
            posSaleId: sale.id,
            totalRefundAmount: fromCents(netRefundCents),
            exchangePosSaleId,
            inventoryOperationId: returnOperationId,
          },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return {
        returnRecord: retRow,
        items: insertedItems,
        refund: refundRecord,
        exchangeSale: exchangePosSaleId
          ? await this.posRepo.findPosSaleDetail(exchangePosSaleId, client)
          : null,
      };
    });
  }

  async listReturns(query: ListPosReturnsQueryDto, actor: AuthenticatedUser) {
    const allowedBranchIds = this.resolveReadableBranches(actor, query.stockLocationId);
    const { rows, total } = await this.posRepo.listPosReturns({
      allowedBranchIds,
      stockLocationId: query.stockLocationId,
      posSaleId: query.posSaleId,
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    });
    return { items: rows, total };
  }
}
