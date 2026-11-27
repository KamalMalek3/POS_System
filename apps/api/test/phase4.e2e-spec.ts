import * as crypto from 'node:crypto';
import request from 'supertest';
import { InventoryEngineService } from '../src/modules/inventory/inventory-engine.service';
import { TestContext, createTestApp, resetTestAuthData } from './test-app.helper';

describe('Phase 4 Customers & Physical POS Backend (e2e)', () => {
  let ctx: TestContext;
  let adminToken: string;
  let cashierBr1Token: string;
  let cashierBr2Token: string;
  let managerBr1Token: string;
  let br1Id: string;
  let br2Id: string;
  let regBr1Id: string;
  let regBr2Id: string;
  let varMId: string;
  let varLId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetTestAuthData(ctx);

    const br1 = await ctx.db.queryOne<{ id: string }>(
      `SELECT id FROM public.stock_locations WHERE code = 'BR-01'`,
    );
    const br2 = await ctx.db.queryOne<{ id: string }>(
      `SELECT id FROM public.stock_locations WHERE code = 'BR-02'`,
    );
    const regBr1 = await ctx.db.queryOne<{ id: string }>(
      `SELECT id FROM public.registers WHERE code = 'REG-BR01-01'`,
    );
    const regBr2 = await ctx.db.queryOne<{ id: string }>(
      `SELECT id FROM public.registers WHERE code = 'REG-BR02-01'`,
    );
    if (!br1 || !br2 || !regBr1 || !regBr2) {
      throw new Error('Seeded branches and registers must exist in pos_system_test');
    }
    br1Id = br1.id;
    br2Id = br2.id;
    regBr1Id = regBr1.id;
    regBr2Id = regBr2.id;

    const adminLogin = await request(ctx.app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: ctx.adminEmail, password: ctx.adminPassword })
      .expect(200);
    adminToken = adminLogin.body.data.accessToken;

    // Create BR-01 Cashier (max discount 10%), BR-01 Manager, and BR-02 Cashier
    await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'p4.cashier.br1@pos.local',
        password: 'Password123!',
        fullName: 'P4 Cashier BR1',
        roleCodes: ['CASHIER'],
        branchAssignments: [{ stockLocationId: br1Id, isPrimary: true, maxDiscountPercent: 10 }],
      })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'p4.cashier.br2@pos.local',
        password: 'Password123!',
        fullName: 'P4 Cashier BR2',
        roleCodes: ['CASHIER'],
        branchAssignments: [{ stockLocationId: br2Id, isPrimary: true, maxDiscountPercent: 10 }],
      })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'p4.manager.br1@pos.local',
        password: 'Password123!',
        fullName: 'P4 Manager BR1',
        roleCodes: ['BRANCH_MANAGER'],
        branchAssignments: [
          { stockLocationId: br1Id, isPrimary: true, canManageInventory: true, maxDiscountPercent: 50 },
        ],
      })
      .expect(201);

    const [c1, c2, bm] = await Promise.all([
      request(ctx.app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: 'p4.cashier.br1@pos.local', password: 'Password123!' }),
      request(ctx.app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: 'p4.cashier.br2@pos.local', password: 'Password123!' }),
      request(ctx.app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: 'p4.manager.br1@pos.local', password: 'Password123!' }),
    ]);

    cashierBr1Token = c1.body.data.accessToken;
    cashierBr2Token = c2.body.data.accessToken;
    managerBr1Token = bm.body.data.accessToken;

    // Create test product & two variants (M and L) priced at $50.00 (11% tax)
    const cat = await request(ctx.app.getHttpServer())
      .post('/v1/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'P4-HOODIES', name: 'Phase 4 Hoodies' })
      .expect(201);

    const prod = await request(ctx.app.getHttpServer())
      .post('/v1/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        internalCode: 'P4-HD-01',
        name: 'Fleece Hoodie',
        categoryId: cat.body.data.id,
        defaultCost: 20.0,
        defaultRetailPrice: 50.0,
      })
      .expect(201);

    const varMRes = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prod.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sku: 'P4-HD-BLK-M',
        size: 'M',
        color: 'Black',
        barcode: '5901234123457',
      })
      .expect(201);
    varMId = varMRes.body.data.id;

    const varLRes = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prod.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sku: 'P4-HD-BLK-L',
        size: 'L',
        color: 'Black',
        barcode: '5901234123464',
      })
      .expect(201);
    varLId = varLRes.body.data.id;

    // Seed BR-01 with 10 M and 5 L
    await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `p4-open-br1-${crypto.randomUUID()}`)
      .send({
        stockLocationId: br1Id,
        receiptType: 'OPENING_BALANCE',
        items: [
          { variantId: varMId, quantity: 10, unitCost: 20.0 },
          { variantId: varLId, quantity: 5, unitCost: 20.0 },
        ],
      })
      .expect(201);
  });

  afterAll(async () => {
    await resetTestAuthData(ctx);
    await ctx.app.close();
  });

  it('exposes Phase 4 endpoints in OpenAPI /docs-json', async () => {
    const res = await request(ctx.app.getHttpServer()).get('/docs-json').expect(200);
    expect(res.body.paths['/v1/customers']).toBeDefined();
    expect(res.body.paths['/v1/customers/merge']).toBeDefined();
    expect(res.body.paths['/v1/pos/register-sessions/open']).toBeDefined();
    expect(res.body.paths['/v1/pos/sales']).toBeDefined();
    expect(res.body.paths['/v1/pos/returns']).toBeDefined();
  });

  it('supports full POS shift lifecycle, atomic checkout, mixed payments, discounts, idempotency, rollback, returns, exchanges & customer merge', async () => {
    // 1. Create two customer profiles for attachment + merge testing
    const cust1Res = await request(ctx.app.getHttpServer())
      .post('/v1/customers')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .send({
        firstName: 'Sam',
        lastName: 'Taylor',
        primaryEmail: 'sam.taylor@example.com',
        primaryPhone: '+15551112222',
        marketingEmailConsent: true,
      })
      .expect(201);
    const cust1Id = cust1Res.body.data.id as string;

    const cust2Res = await request(ctx.app.getHttpServer())
      .post('/v1/customers')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .send({
        firstName: 'Samuel',
        lastName: 'Taylor',
        primaryPhone: '+15553334444',
      })
      .expect(201);
    const cust2Id = cust2Res.body.data.id as string;

    await request(ctx.app.getHttpServer())
      .post(`/v1/customers/${cust2Id}/addresses`)
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .send({
        label: 'Home',
        recipientName: 'Samuel Taylor',
        addressLine1: '100 Main St',
        city: 'Austin',
        countryCode: 'US',
        isDefaultShipping: true,
      })
      .expect(201);

    // 2. Cashier BR-01 cannot open BR-02 register -> 403 BRANCH_ACCESS_DENIED
    await request(ctx.app.getHttpServer())
      .post('/v1/pos/register-sessions/open')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', `open-cross-${crypto.randomUUID()}`)
      .send({ registerId: regBr2Id, openingCashAmount: 100 })
      .expect(403);

    // Open REG-BR01-01 with $200.00 float
    const openRes = await request(ctx.app.getHttpServer())
      .post('/v1/pos/register-sessions/open')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', `open-br1-${crypto.randomUUID()}`)
      .send({ registerId: regBr1Id, openingCashAmount: 200 })
      .expect(201);
    const sessionId = openRes.body.data.register_session_id as string;

    // Duplicate open on REG-BR01-01 fails with 409 CONFLICT
    await request(ctx.app.getHttpServer())
      .post('/v1/pos/register-sessions/open')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', `open-dup-${crypto.randomUUID()}`)
      .send({ registerId: regBr1Id, openingCashAmount: 200 })
      .expect(409);

    // 3. Atomic POS cash sale (2 x $50 + 11% tax = $111.00, tendered $120.00, change $9.00)
    const saleKey = `sale-1-${crypto.randomUUID()}`;
    const salePayload = {
      registerSessionId: sessionId,
      customerId: cust2Id,
      items: [{ variantId: varMId, quantity: 2, scannedBarcode: '5901234123457' }],
      payments: [{ paymentMethod: 'CASH', amount: 111.0, tenderedAmount: 120.0 }],
    };

    const sale1Res = await request(ctx.app.getHttpServer())
      .post('/v1/pos/sales')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', saleKey)
      .send(salePayload)
      .expect(201);

    const sale1Id = sale1Res.body.data.id as string;
    const sale1ItemMId = sale1Res.body.data.items[0].id as string;
    expect(Number(sale1Res.body.data.subtotal_amount)).toBe(100.0);
    expect(Number(sale1Res.body.data.tax_amount)).toBe(11.0);
    expect(Number(sale1Res.body.data.total_amount)).toBe(111.0);
    expect(Number(sale1Res.body.data.change_due_amount)).toBe(9.0);
    expect(sale1Res.body.data.inventory_operation_id).toBeDefined();

    // Retry with same Idempotency-Key replays cached 201 and does NOT deduct again
    const sale1Replay = await request(ctx.app.getHttpServer())
      .post('/v1/pos/sales')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', saleKey)
      .send(salePayload)
      .expect(201);
    expect(sale1Replay.headers['idempotency-replayed']).toBe('true');
    expect(sale1Replay.body.data.id).toBe(sale1Id);

    // Verify BR-01 varM available dropped from 10 -> 8
    const availAfterSale1 = await request(ctx.app.getHttpServer())
      .get(`/v1/inventory/variants/${varMId}/availability`)
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .expect(200);
    expect(availAfterSale1.body.data.totals.availableQty).toBe(8);

    // 4. Receipt reprint increments receipt_printed_count without creating duplicate sale
    const reprintRes = await request(ctx.app.getHttpServer())
      .post(`/v1/pos/sales/${sale1Id}/receipt/print`)
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .expect(201);
    expect(reprintRes.body.data.receipt_printed_count).toBe(1);

    // 5. Discount permission control: Cashier (limit 10%) blocked at 25%, Manager allowed
    const discountBlocked = await request(ctx.app.getHttpServer())
      .post('/v1/pos/sales')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', `disc-fail-${crypto.randomUUID()}`)
      .send({
        registerSessionId: sessionId,
        items: [{ variantId: varLId, quantity: 1 }],
        orderDiscountAmount: 12.5, // 25% of $50
        discountReason: 'Unauthorized VIP discount',
        payments: [{ paymentMethod: 'CASH', amount: 41.63 }],
      })
      .expect(403);
    expect(discountBlocked.body.error.code).toBe('DISCOUNT_LIMIT_EXCEEDED');

    // Mixed payment sale by Manager with 20% discount ($50 - $10 = $40 + $4.40 tax = $44.40)
    const mixedSaleRes = await request(ctx.app.getHttpServer())
      .post('/v1/pos/sales')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', `mixed-${crypto.randomUUID()}`)
      .send({
        registerSessionId: sessionId,
        items: [{ variantId: varLId, quantity: 1 }],
        orderDiscountAmount: 10.0,
        discountReason: 'Manager approved promo',
        payments: [
          { paymentMethod: 'CASH', amount: 20.0, tenderedAmount: 20.0 },
          {
            paymentMethod: 'CARD_TERMINAL',
            amount: 24.4,
            cardBrand: 'VISA',
            cardLast4: '4242',
            authorizationCode: 'AUTH99',
          },
        ],
      })
      .expect(201);
    expect(mixedSaleRes.body.data.payments).toHaveLength(2);
    expect(Number(mixedSaleRes.body.data.total_amount)).toBe(44.4);
    // Expected BR-01 balance now: varM = 8, varL = 4

    // 6. Transaction rollback on partial failure (varM=1 ok, varL=99 exceeds 4)
    await request(ctx.app.getHttpServer())
      .post('/v1/pos/sales')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', `rollback-${crypto.randomUUID()}`)
      .send({
        registerSessionId: sessionId,
        items: [
          { variantId: varMId, quantity: 1 },
          { variantId: varLId, quantity: 99 },
        ],
        payments: [{ paymentMethod: 'CASH', amount: 5550.0 }],
      })
      .expect(409);

    const availAfterRollback = await request(ctx.app.getHttpServer())
      .get(`/v1/inventory/variants/${varMId}/availability`)
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .expect(200);
    expect(availAfterRollback.body.data.totals.availableQty).toBe(8);

    // 7. Damaged return with RESTOCK_AVAILABLE must be rejected (400)
    await request(ctx.app.getHttpServer())
      .post('/v1/pos/returns')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', `bad-ret-${crypto.randomUUID()}`)
      .send({
        posSaleId: sale1Id,
        registerSessionId: sessionId,
        reason: 'Zipper broken',
        refundMethod: 'CASH',
        items: [
          {
            posSaleItemId: sale1ItemMId,
            quantity: 1,
            itemCondition: 'DAMAGED',
            restockDisposition: 'RESTOCK_AVAILABLE',
          },
        ],
      })
      .expect(400);

    // Damaged return with QUARANTINE refunds $55.50 cash, adds +1 on_hand & +1 quarantined -> available remains 8!
    const quarReturnRes = await request(ctx.app.getHttpServer())
      .post('/v1/pos/returns')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', `quar-ret-${crypto.randomUUID()}`)
      .send({
        posSaleId: sale1Id,
        registerSessionId: sessionId,
        reason: 'Broken zipper',
        refundMethod: 'CASH',
        items: [
          {
            posSaleItemId: sale1ItemMId,
            quantity: 1,
            itemCondition: 'DAMAGED',
            restockDisposition: 'QUARANTINE',
          },
        ],
      })
      .expect(201);
    expect(Number(quarReturnRes.body.data.refund.amount)).toBe(55.5);

    const balAfterQuar = await request(ctx.app.getHttpServer())
      .get(`/v1/inventory/variants/${varMId}/availability`)
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .expect(200);
    expect(balAfterQuar.body.data.totals.onHandQty).toBe(9);
    expect(balAfterQuar.body.data.totals.quarantinedQty).toBe(1);
    expect(balAfterQuar.body.data.totals.availableQty).toBe(8);

    // 8. Atomic Exchange: return remaining 1 unit of M (RESELLABLE -> available 9) for 1 unit of L (4 -> 3)
    const exchangeRes = await request(ctx.app.getHttpServer())
      .post('/v1/pos/returns')
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .set('Idempotency-Key', `exch-${crypto.randomUUID()}`)
      .send({
        posSaleId: sale1Id,
        registerSessionId: sessionId,
        reason: 'Size swap M -> L',
        refundMethod: 'STORE_CREDIT',
        items: [
          {
            posSaleItemId: sale1ItemMId,
            quantity: 1,
            itemCondition: 'RESELLABLE',
            restockDisposition: 'RESTOCK_AVAILABLE',
          },
        ],
        exchange: {
          items: [{ variantId: varLId, quantity: 1 }],
        },
      })
      .expect(201);
    expect(exchangeRes.body.data.returnRecord.is_exchange).toBe(true);
    expect(exchangeRes.body.data.exchangeSale).toBeDefined();

    // 9. Customer merge requires customers.merge (Administrator): manager gets 403, admin merges cust2 -> cust1
    await request(ctx.app.getHttpServer())
      .post('/v1/customers/merge')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', `merge-unauth-${crypto.randomUUID()}`)
      .send({
        sourceCustomerId: cust2Id,
        targetCustomerId: cust1Id,
        reason: 'Confirmed same shopper',
      })
      .expect(403);

    const mergeRes = await request(ctx.app.getHttpServer())
      .post('/v1/customers/merge')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `merge-${crypto.randomUUID()}`)
      .send({
        sourceCustomerId: cust2Id,
        targetCustomerId: cust1Id,
        reason: 'Confirmed same shopper',
      })
      .expect(201);
    expect(mergeRes.body.data.mergedSource.status).toBe('MERGED');

    const purchasesRes = await request(ctx.app.getHttpServer())
      .get(`/v1/customers/${cust1Id}/purchases`)
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .expect(200);
    expect(purchasesRes.body.data.length).toBeGreaterThanOrEqual(2);

    // 10. Close & reconcile register session:
    // Opening = 200.00, Cash sales = 111.00 + 20.00 = 131.00, Cash refunds = 55.50
    // Expected cash = 200.00 + 131.00 - 55.50 = 275.50
    const closeRes = await request(ctx.app.getHttpServer())
      .post(`/v1/pos/register-sessions/${sessionId}/close`)
      .set('Authorization', `Bearer ${cashierBr1Token}`)
      .send({ closingCashAmount: 275.5 })
      .expect(201);
    expect(Number(closeRes.body.data.calculated_expected_cash_amount)).toBe(275.5);
    expect(Number(closeRes.body.data.calculated_variance_amount)).toBe(0);

    const reconcileRes = await request(ctx.app.getHttpServer())
      .post(`/v1/pos/register-sessions/${sessionId}/reconcile`)
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .send({ notes: 'Drawer balanced to the cent' })
      .expect(201);
    expect(reconcileRes.body.data.status).toBe('RECONCILED');
  });

  it('prevents overselling when POS checkout and online reservation race for the final unit at BR-02', async () => {
    const engine = ctx.app.get(InventoryEngineService);

    // Seed exactly 1 unit of varM at BR-02
    await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `br2-one-${crypto.randomUUID()}`)
      .send({
        stockLocationId: br2Id,
        receiptType: 'OPENING_BALANCE',
        items: [{ variantId: varMId, quantity: 1, unitCost: 20.0 }],
      })
      .expect(201);

    const openBr2 = await request(ctx.app.getHttpServer())
      .post('/v1/pos/register-sessions/open')
      .set('Authorization', `Bearer ${cashierBr2Token}`)
      .set('Idempotency-Key', `open-br2-${crypto.randomUUID()}`)
      .send({ registerId: regBr2Id, openingCashAmount: 100 })
      .expect(201);
    const br2SessionId = openBr2.body.data.register_session_id as string;

    const fixture = await ctx.db.queryOne<{ order_id: string; order_item_id: string }>(
      `WITH cust AS (
         INSERT INTO public.customers (customer_code, first_name, last_name, primary_email)
         VALUES ('CUST-P4-RACE', 'Online', 'Shopper', 'p4race@example.com')
         RETURNING id
       ),
       ord AS (
         INSERT INTO public.orders (
           order_number, sales_channel_id, customer_id, status, payment_status, fulfillment_status,
           subtotal_amount, tax_amount, total_amount, shipping_address_snapshot, idempotency_key
         )
         SELECT 'ORD-P4-RACE', sc.id, cust.id, 'PAYMENT_PENDING', 'PENDING', 'UNFULFILLED',
                50.00, 5.50, 55.50, '{"city":"Chicago"}'::jsonb, 'idem-p4-race-ord'
           FROM cust, public.sales_channels sc WHERE sc.code = 'ONLINE-STORE'
         RETURNING id
       ),
       oi AS (
         INSERT INTO public.order_items (
           order_id, variant_id, sku_snapshot, product_name_snapshot, variant_label_snapshot,
           quantity, unit_price, unit_cost_snapshot, tax_rate_snapshot, tax_amount, line_total
         )
         SELECT ord.id, $1::uuid, 'P4-HD-BLK-M', 'Fleece Hoodie', 'Black / M',
                1, 50.00, 20.00, 0.1100, 5.50, 55.50
           FROM ord
         RETURNING id, order_id
       )
       SELECT order_id, id AS order_item_id FROM oi`,
      [varMId],
    );

    const [posHttpOutcome, onlineReserveOutcome] = await Promise.allSettled([
      request(ctx.app.getHttpServer())
        .post('/v1/pos/sales')
        .set('Authorization', `Bearer ${cashierBr2Token}`)
        .set('Idempotency-Key', `race-pos-http-${crypto.randomUUID()}`)
        .send({
          registerSessionId: br2SessionId,
          items: [{ variantId: varMId, quantity: 1 }],
          payments: [{ paymentMethod: 'CASH', amount: 55.5 }],
        }),
      engine.reserveStock({
        orderId: fixture!.order_id,
        orderItemId: fixture!.order_item_id,
        variantId: varMId,
        stockLocationId: br2Id,
        quantity: 1,
        idempotencyKey: `race-online-res-${crypto.randomUUID()}`,
      }),
    ]);

    const posWon =
      posHttpOutcome.status === 'fulfilled' && posHttpOutcome.value.status === 201;
    const onlineWon = onlineReserveOutcome.status === 'fulfilled';

    expect(Number(posWon) + Number(onlineWon)).toBe(1);

    const finalBal = await ctx.db.queryOne<{
      on_hand_qty: number;
      reserved_qty: number;
      available_qty: number;
    }>(
      `SELECT on_hand_qty, reserved_qty, available_qty
         FROM public.inventory_balances
        WHERE variant_id = $1 AND stock_location_id = $2`,
      [varMId, br2Id],
    );
    expect(finalBal?.available_qty).toBe(0);
    expect(
      (finalBal?.on_hand_qty === 0 && finalBal?.reserved_qty === 0) ||
        (finalBal?.on_hand_qty === 1 && finalBal?.reserved_qty === 1),
    ).toBe(true);
  });
});
