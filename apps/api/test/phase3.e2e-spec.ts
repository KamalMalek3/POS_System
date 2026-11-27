import * as crypto from 'node:crypto';
import request from 'supertest';
import { InventoryEngineService } from '../src/modules/inventory/inventory-engine.service';
import { TestContext, createTestApp, resetTestAuthData } from './test-app.helper';

describe('Phase 3 Catalog & Inventory Engine (e2e)', () => {
  let ctx: TestContext;
  let adminToken: string;
  let managerBr1Token: string;
  let accountantToken: string;
  let cashierToken: string;
  let br1Id: string;
  let br2Id: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetTestAuthData(ctx);

    const br1 = await ctx.db.queryOne<{ id: string }>(
      `SELECT id FROM public.stock_locations WHERE code = 'BR-01'`,
    );
    const br2 = await ctx.db.queryOne<{ id: string }>(
      `SELECT id FROM public.stock_locations WHERE code = 'BR-02'`,
    );
    if (!br1 || !br2) {
      throw new Error('Seeded branches BR-01 and BR-02 must exist');
    }
    br1Id = br1.id;
    br2Id = br2.id;

    const adminLogin = await request(ctx.app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: ctx.adminEmail, password: ctx.adminPassword })
      .expect(200);
    adminToken = adminLogin.body.data.accessToken;

    // Create Branch Manager (BR-01 only), Accountant, and Cashier (BR-01 only)
    await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'p3.manager.br1@pos.local',
        password: 'Password123!',
        fullName: 'P3 Manager BR1',
        roleCodes: ['BRANCH_MANAGER'],
        branchAssignments: [{ stockLocationId: br1Id, isPrimary: true, canManageInventory: true }],
      })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'p3.accountant@pos.local',
        password: 'Password123!',
        fullName: 'P3 Accountant',
        roleCodes: ['ACCOUNTANT'],
      })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'p3.cashier@pos.local',
        password: 'Password123!',
        fullName: 'P3 Cashier',
        roleCodes: ['CASHIER'],
        branchAssignments: [{ stockLocationId: br1Id, isPrimary: true }],
      })
      .expect(201);

    const [bmRes, accRes, cashRes] = await Promise.all([
      request(ctx.app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: 'p3.manager.br1@pos.local', password: 'Password123!' }),
      request(ctx.app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: 'p3.accountant@pos.local', password: 'Password123!' }),
      request(ctx.app.getHttpServer())
        .post('/v1/auth/login')
        .send({ identifier: 'p3.cashier@pos.local', password: 'Password123!' }),
    ]);

    managerBr1Token = bmRes.body.data.accessToken;
    accountantToken = accRes.body.data.accessToken;
    cashierToken = cashRes.body.data.accessToken;
  });

  afterAll(async () => {
    await resetTestAuthData(ctx);
    await ctx.app.close();
  });

  it('exposes Phase 3 catalog and inventory endpoints in OpenAPI /docs-json', async () => {
    const res = await request(ctx.app.getHttpServer()).get('/docs-json').expect(200);
    expect(res.body.paths['/v1/categories']).toBeDefined();
    expect(res.body.paths['/v1/products']).toBeDefined();
    expect(res.body.paths['/v1/variants']).toBeDefined();
    expect(res.body.paths['/v1/barcodes/lookup/{code}']).toBeDefined();
    expect(res.body.paths['/v1/inventory/balances']).toBeDefined();
    expect(res.body.paths['/v1/inventory/receipts']).toBeDefined();
    expect(res.body.paths['/v1/inventory/adjustments']).toBeDefined();
    expect(res.body.paths['/v1/inventory/movements']).toBeDefined();
  });

  it('supports categories, products, variant matrix creation, and prevents hierarchy cycles & duplicate variants', async () => {
    const parentCat = await request(ctx.app.getHttpServer())
      .post('/v1/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'APPAREL', name: 'Apparel' })
      .expect(201);

    const subCat = await request(ctx.app.getHttpServer())
      .post('/v1/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'TSHIRTS', name: 'T-Shirts', parentId: parentCat.body.data.id })
      .expect(201);

    // Cycle check: setting parentCat's parent to subCat must fail with 400
    await request(ctx.app.getHttpServer())
      .patch(`/v1/categories/${parentCat.body.data.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ parentId: subCat.body.data.id })
      .expect(400);

    // Create product (inherits default 11% STANDARD tax class)
    const prodRes = await request(ctx.app.getHttpServer())
      .post('/v1/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        internalCode: 'TEE-CLASSIC',
        name: 'Classic Cotton T-Shirt',
        categoryId: subCat.body.data.id,
        brand: 'HouseBrand',
        defaultCost: 9.0,
        defaultRetailPrice: 25.0,
      })
      .expect(201);

    expect(prodRes.body.data.tax_class_code).toBe('STANDARD');
    expect(Number(prodRes.body.data.tax_rate)).toBeCloseTo(0.11, 4);

    // Matrix creation: 2 sizes x 2 colors = 4 variants with generated EAN-13 barcodes
    const matrixRes = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prodRes.body.data.id}/variants/matrix`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        skuPrefix: 'TEE-CLS',
        sizes: ['S', 'M'],
        colors: [
          { name: 'Black', code: 'BLK', hex: '#000000' },
          { name: 'White', code: 'WHT', hex: '#FFFFFF' },
        ],
        generateBarcodes: true,
      })
      .expect(201);

    expect(matrixRes.body.data).toHaveLength(4);
    expect(matrixRes.body.data[0].barcodes).toHaveLength(1);

    // Duplicate variant combination (Black / M) must be rejected with 409 CONFLICT
    await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prodRes.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sku: 'TEE-CLS-DUPLICATE',
        size: ' m ',
        color: 'black',
      })
      .expect(409);

    // Search products by name
    const searchRes = await request(ctx.app.getHttpServer())
      .get('/v1/products?search=Classic+Cotton')
      .set('Authorization', `Bearer ${cashierToken}`)
      .expect(200);
    expect(searchRes.body.data).toHaveLength(1);
    expect(searchRes.body.data[0].variant_count).toBe(4);
  });

  it('enforces multi-barcode per variant, rejects ambiguous barcodes, and returns exact lookups & labels', async () => {
    const cat = await request(ctx.app.getHttpServer())
      .post('/v1/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'HOODIES', name: 'Hoodies' })
      .expect(201);

    // Two distinct products sharing the exact same retail price ($49.99)
    const prodA = await request(ctx.app.getHttpServer())
      .post('/v1/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        internalCode: 'HD-A',
        name: 'Pullover Hoodie A',
        categoryId: cat.body.data.id,
        defaultCost: 18.0,
        defaultRetailPrice: 49.99,
      })
      .expect(201);

    const prodB = await request(ctx.app.getHttpServer())
      .post('/v1/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        internalCode: 'HD-B',
        name: 'Zip Hoodie B',
        categoryId: cat.body.data.id,
        defaultCost: 18.0,
        defaultRetailPrice: 49.99,
      })
      .expect(201);

    const varA = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prodA.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sku: 'HD-A-BLK-M',
        size: 'M',
        color: 'Black',
        barcode: '5901234123457',
        barcodeType: 'MANUFACTURER_EAN13',
      })
      .expect(201);

    const varB = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prodB.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sku: 'HD-B-NVY-M',
        size: 'M',
        color: 'Navy',
      })
      .expect(201);

    // Assign second valid internal barcode to varA
    const genBarcode = await request(ctx.app.getHttpServer())
      .post('/v1/barcodes/generate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ variantId: varA.body.data.id, barcodeType: 'INTERNAL_EAN13', isPrimary: false })
      .expect(201);
    expect(genBarcode.body.data.barcode).toMatch(/^200\d{10}$/);

    // Assigning varA's active barcode to varB must fail with 409
    await request(ctx.app.getHttpServer())
      .post('/v1/barcodes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        variantId: varB.body.data.id,
        barcode: ' 5901234123457 ',
        barcodeType: 'MANUFACTURER_EAN13',
      })
      .expect(409);

    // Both barcodes resolve deterministically to varA (and never confuse with prodB sharing $49.99)
    const lookup1 = await request(ctx.app.getHttpServer())
      .get('/v1/barcodes/lookup/5901234123457')
      .set('Authorization', `Bearer ${cashierToken}`)
      .expect(200);
    expect(lookup1.body.data.variant_id).toBe(varA.body.data.id);

    const lookup2 = await request(ctx.app.getHttpServer())
      .get(`/v1/barcodes/lookup/${genBarcode.body.data.barcode}`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .expect(200);
    expect(lookup2.body.data.variant_id).toBe(varA.body.data.id);

    // Unknown barcode returns 404 (never falls back to price match)
    await request(ctx.app.getHttpServer())
      .get('/v1/barcodes/lookup/9999999999999')
      .set('Authorization', `Bearer ${cashierToken}`)
      .expect(404);

    // Printable label payload
    const labelsRes = await request(ctx.app.getHttpServer())
      .get(`/v1/barcodes/labels?variantIds=${varA.body.data.id}`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .expect(200);
    expect(labelsRes.body.data).toHaveLength(1);
    expect(labelsRes.body.data[0].barcode).toBe('5901234123457');
  });

  it('posts opening balances and supplier receipts, isolates branches, preserves idempotency, and rolls back on failure', async () => {
    const cat = await request(ctx.app.getHttpServer())
      .post('/v1/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'JEANS', name: 'Jeans' })
      .expect(201);

    const prod = await request(ctx.app.getHttpServer())
      .post('/v1/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        internalCode: 'JN-SLIM',
        name: 'Slim Denim Jeans',
        categoryId: cat.body.data.id,
        defaultCost: 22.0,
        defaultRetailPrice: 65.0,
      })
      .expect(201);

    const varRes = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prod.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sku: 'JN-SLIM-IND-32', size: '32', color: 'Indigo' })
      .expect(201);
    const variantId = varRes.body.data.id as string;

    // Missing Idempotency-Key -> 400 IDEMPOTENCY_KEY_REQUIRED
    const missingIdem = await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .send({
        stockLocationId: br1Id,
        receiptType: 'OPENING_BALANCE',
        items: [{ variantId, quantity: 5, unitCost: 22.0 }],
      })
      .expect(400);
    expect(missingIdem.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    // BR-01 Manager cannot receive into BR-02 -> 403 BRANCH_ACCESS_DENIED
    const crossBranch = await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', `cross-${crypto.randomUUID()}`)
      .send({
        stockLocationId: br2Id,
        receiptType: 'OPENING_BALANCE',
        items: [{ variantId, quantity: 5, unitCost: 22.0 }],
      })
      .expect(403);
    expect(crossBranch.body.error.code).toBe('BRANCH_ACCESS_DENIED');

    // Valid supplier receipt with 10 total units and 2 damaged -> available = 8
    const receiptKey = `rcv-${crypto.randomUUID()}`;
    const receiptPayload = {
      stockLocationId: br1Id,
      receiptType: 'SUPPLIER_RECEIPT',
      supplierName: 'DenimCo',
      supplierInvoiceRef: 'INV-2026-001',
      items: [{ variantId, quantity: 10, damagedQty: 2, unitCost: 22.0 }],
    };

    const rcv1 = await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', receiptKey)
      .send(receiptPayload)
      .expect(201);

    expect(rcv1.body.data.movements[0]).toMatchObject({
      onHandAfter: 10,
      quarantinedAfter: 2,
      availableAfter: 8,
    });

    // Exact retry with same Idempotency-Key replays cached 201 and does NOT double-credit
    const rcv2 = await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', receiptKey)
      .send(receiptPayload)
      .expect(201);
    expect(rcv2.headers['idempotency-replayed']).toBe('true');

    // Transaction rollback test: line 1 valid, line 2 unknown variantId -> 404 and NO change to balance
    await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', `rcv-fail-${crypto.randomUUID()}`)
      .send({
        stockLocationId: br1Id,
        receiptType: 'SUPPLIER_RECEIPT',
        items: [
          { variantId, quantity: 5, unitCost: 22.0 },
          { variantId: crypto.randomUUID(), quantity: 5, unitCost: 22.0 },
        ],
      })
      .expect(404);

    const balAfterFail = await request(ctx.app.getHttpServer())
      .get(`/v1/inventory/variants/${variantId}/availability`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .expect(200);
    expect(balAfterFail.body.data.totals.onHandQty).toBe(10);
    expect(balAfterFail.body.data.totals.availableQty).toBe(8);
  });

  it('enforces two-step stock adjustment approval, rollback on insufficient stock, and append-only ledger', async () => {
    const cat = await request(ctx.app.getHttpServer())
      .post('/v1/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'JACKETS', name: 'Jackets' })
      .expect(201);

    const prod = await request(ctx.app.getHttpServer())
      .post('/v1/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        internalCode: 'JKT-DENIM',
        name: 'Denim Jacket',
        categoryId: cat.body.data.id,
        defaultCost: 35.0,
        defaultRetailPrice: 95.0,
      })
      .expect(201);

    const varRes = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prod.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sku: 'JKT-DENIM-L', size: 'L', color: 'Blue' })
      .expect(201);
    const variantId = varRes.body.data.id as string;

    // Seed 4 units at BR-01
    await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', `jkt-open-${crypto.randomUUID()}`)
      .send({
        stockLocationId: br1Id,
        receiptType: 'OPENING_BALANCE',
        items: [{ variantId, quantity: 4, unitCost: 35.0 }],
      })
      .expect(201);

    // Manager requests -1 shrinkage adjustment -> status PENDING_APPROVAL (balance still 4)
    const adjReq = await request(ctx.app.getHttpServer())
      .post('/v1/inventory/adjustments')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', `adj-req-${crypto.randomUUID()}`)
      .send({
        stockLocationId: br1Id,
        adjustmentType: 'SHRINKAGE',
        reason: 'Missing 1 unit on rack',
        items: [{ variantId, qtyDelta: -1 }],
      })
      .expect(201);
    expect(adjReq.body.data.status).toBe('PENDING_APPROVAL');

    // Cashier cannot approve -> 403
    await request(ctx.app.getHttpServer())
      .post(`/v1/inventory/adjustments/${adjReq.body.data.id}/approve`)
      .set('Authorization', `Bearer ${cashierToken}`)
      .set('Idempotency-Key', `adj-cash-fail-${crypto.randomUUID()}`)
      .expect(403);

    // Accountant approves -> status POSTED, available drops to 3
    const adjApproved = await request(ctx.app.getHttpServer())
      .post(`/v1/inventory/adjustments/${adjReq.body.data.id}/approve`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .set('Idempotency-Key', `adj-app-${crypto.randomUUID()}`)
      .expect(201);
    expect(adjApproved.body.data.adjustment.status).toBe('POSTED');
    expect(adjApproved.body.data.movements[0].availableAfter).toBe(3);

    // Re-approving with a new idempotency key fails with 409
    await request(ctx.app.getHttpServer())
      .post(`/v1/inventory/adjustments/${adjReq.body.data.id}/approve`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .set('Idempotency-Key', `adj-reapp-${crypto.randomUUID()}`)
      .expect(409);

    // Request an invalid adjustment (-10 on 3 available) -> approving fails with 409 DOMAIN_RULE_VIOLATION
    const overAdj = await request(ctx.app.getHttpServer())
      .post('/v1/inventory/adjustments')
      .set('Authorization', `Bearer ${managerBr1Token}`)
      .set('Idempotency-Key', `adj-over-${crypto.randomUUID()}`)
      .send({
        stockLocationId: br1Id,
        adjustmentType: 'MANUAL_CORRECTION',
        reason: 'Over-deduction rollback test',
        items: [{ variantId, qtyDelta: -10 }],
      })
      .expect(201);

    const overApp = await request(ctx.app.getHttpServer())
      .post(`/v1/inventory/adjustments/${overAdj.body.data.id}/approve`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .set('Idempotency-Key', `adj-over-app-${crypto.randomUUID()}`)
      .expect(409);
    expect(overApp.body.error.code).toBe('DOMAIN_RULE_VIOLATION');
    expect(overApp.body.error.details.domainCode).toBe('INSUFFICIENT_ON_HAND_STOCK');

    // Verify movement ledger recorded opening (+4) and shrinkage (-1)
    const movRes = await request(ctx.app.getHttpServer())
      .get(`/v1/inventory/movements?variantId=${variantId}`)
      .set('Authorization', `Bearer ${accountantToken}`)
      .expect(200);
    expect(movRes.body.data).toHaveLength(2);
    expect(movRes.body.data[0].available_after).toBe(3);
  });

  it('protects against concurrent final-unit overselling and multi-line deadlocks', async () => {
    const engine = ctx.app.get(InventoryEngineService);

    const cat = await request(ctx.app.getHttpServer())
      .post('/v1/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ code: 'CONC-ITEMS', name: 'Concurrency Items' })
      .expect(201);

    const prod = await request(ctx.app.getHttpServer())
      .post('/v1/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        internalCode: 'PRD-RACE',
        name: 'Limited Edition Coat',
        categoryId: cat.body.data.id,
        defaultCost: 50.0,
        defaultRetailPrice: 150.0,
      })
      .expect(201);

    const varARes = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prod.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sku: 'COAT-A-M', size: 'M', color: 'Camel' })
      .expect(201);

    const varBRes = await request(ctx.app.getHttpServer())
      .post(`/v1/products/${prod.body.data.id}/variants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sku: 'COAT-B-L', size: 'L', color: 'Camel' })
      .expect(201);

    const varAId = varARes.body.data.id as string;
    const varBId = varBRes.body.data.id as string;

    // Seed 1 unit of varA at BR-02
    await request(ctx.app.getHttpServer())
      .post('/v1/inventory/receipts')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', `conc-open-${crypto.randomUUID()}`)
      .send({
        stockLocationId: br2Id,
        receiptType: 'OPENING_BALANCE',
        items: [{ variantId: varAId, quantity: 1, unitCost: 50.0 }],
      })
      .expect(201);

    // Prepare order & order_item fixture for concurrent reserveStock vs POS deduction
    const fixture = await ctx.db.queryOne<{ order_id: string; order_item_id: string }>(
      `WITH cust AS (
         INSERT INTO public.customers (customer_code, first_name, last_name, primary_email)
         VALUES ('CUST-P3-RACE', 'Race', 'Customer', 'p3race@example.com')
         RETURNING id
       ),
       ord AS (
         INSERT INTO public.orders (
           order_number, sales_channel_id, customer_id, status, payment_status, fulfillment_status,
           subtotal_amount, tax_amount, total_amount, shipping_address_snapshot, idempotency_key
         )
         SELECT 'ORD-P3-RACE', sc.id, cust.id, 'PAYMENT_PENDING', 'PENDING', 'UNFULFILLED',
                150.00, 16.50, 166.50, '{"city":"NYC"}'::jsonb, 'idem-p3-race-ord'
           FROM cust, public.sales_channels sc WHERE sc.code = 'ONLINE-STORE'
         RETURNING id
       ),
       oi AS (
         INSERT INTO public.order_items (
           order_id, variant_id, sku_snapshot, product_name_snapshot, variant_label_snapshot,
           quantity, unit_price, unit_cost_snapshot, tax_rate_snapshot, tax_amount, line_total
         )
         SELECT ord.id, $1::uuid, 'COAT-A-M', 'Limited Edition Coat', 'Camel / M',
                1, 150.00, 50.00, 0.1100, 16.50, 166.50
           FROM ord
         RETURNING id, order_id
       )
       SELECT order_id, id AS order_item_id FROM oi`,
      [varAId],
    );

    if (!fixture) {
      throw new Error('Failed to create concurrency test order fixture');
    }

    const adminRow = await ctx.db.queryOne<{ id: string }>(
      `SELECT id FROM public.users WHERE email = $1`,
      [ctx.adminEmail],
    );
    const adminId = adminRow!.id;

    // Race 1: Simultaneous POS sale deduction vs Online reservation on the final 1 unit
    const [posOutcome, reserveOutcome] = await Promise.allSettled([
      engine.postOperation({
        operationType: 'POS_SALE',
        referenceType: 'pos_sale_test',
        idempotencyKey: `race-pos-${crypto.randomUUID()}`,
        actorUserId: adminId,
        lines: [
          {
            variantId: varAId,
            stockLocationId: br2Id,
            movementType: 'POS_SALE',
            qtyDelta: -1,
          },
        ],
      }),
      engine.reserveStock({
        orderId: fixture.order_id,
        orderItemId: fixture.order_item_id,
        variantId: varAId,
        stockLocationId: br2Id,
        quantity: 1,
        idempotencyKey: `race-res-${crypto.randomUUID()}`,
      }),
    ]);

    const fulfilledCount = [posOutcome, reserveOutcome].filter((r) => r.status === 'fulfilled').length;
    const rejectedList = [posOutcome, reserveOutcome].filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(fulfilledCount).toBe(1);
    expect(rejectedList).toHaveLength(1);
    expect(String(rejectedList[0].reason)).toContain('INSUFFICIENT_AVAILABLE_STOCK');

    const finalBr2 = await ctx.db.queryOne<{ available_qty: number }>(
      `SELECT available_qty FROM public.inventory_balances WHERE variant_id = $1 AND stock_location_id = $2`,
      [varAId, br2Id],
    );
    expect(finalBr2?.available_qty).toBe(0);

    // Race 2: Multi-line deadlock resistance (reverse line orders concurrently)
    const [op1, op2] = await Promise.all([
      engine.postOperation({
        operationType: 'OPENING_BALANCE',
        referenceType: 'deadlock_test_1',
        idempotencyKey: `dl-1-${crypto.randomUUID()}`,
        actorUserId: adminId,
        lines: [
          { variantId: varAId, stockLocationId: br1Id, movementType: 'OPENING_BALANCE', qtyDelta: 5 },
          { variantId: varBId, stockLocationId: br1Id, movementType: 'OPENING_BALANCE', qtyDelta: 5 },
        ],
      }),
      engine.postOperation({
        operationType: 'SUPPLIER_RECEIPT',
        referenceType: 'deadlock_test_2',
        idempotencyKey: `dl-2-${crypto.randomUUID()}`,
        actorUserId: adminId,
        lines: [
          { variantId: varBId, stockLocationId: br1Id, movementType: 'SUPPLIER_RECEIPT', qtyDelta: 3 },
          { variantId: varAId, stockLocationId: br1Id, movementType: 'SUPPLIER_RECEIPT', qtyDelta: 3 },
        ],
      }),
    ]);

    expect(op1.operationId).toBeDefined();
    expect(op2.operationId).toBeDefined();

    const br1Balances = await ctx.db.query<{ variant_id: string; available_qty: number }>(
      `SELECT variant_id, available_qty
         FROM public.inventory_balances
        WHERE stock_location_id = $1 AND variant_id = ANY($2::uuid[])`,
      [br1Id, [varAId, varBId]],
    );
    for (const row of br1Balances.rows) {
      expect(row.available_qty).toBe(8);
    }
  });
});
