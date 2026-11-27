import * as crypto from 'node:crypto';
import request from 'supertest';
import { TestContext, createTestApp, resetTestAuthData } from './test-app.helper';

describe('Phase 2 Engineering Foundation (e2e)', () => {
  let ctx: TestContext;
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
      throw new Error('Seeded branches BR-01 and BR-02 must exist in pos_system_test');
    }
    br1Id = br1.id;
    br2Id = br2.id;
  });

  afterAll(async () => {
    await resetTestAuthData(ctx);
    await ctx.app.close();
  });

  it('GET /v1/health confirms PostgreSQL connectivity and envelope structure', async () => {
    const res = await request(ctx.app.getHttpServer()).get('/v1/health').expect(200);

    expect(res.headers['x-request-id']).toBeDefined();
    expect(res.body.data.status).toBe('ok');
    expect(res.body.data.database.ok).toBe(true);
    expect(res.body.data.database.database).toBe('pos_system_test');
    expect(res.body.meta.requestId).toBe(res.headers['x-request-id']);
  });

  it('GET /docs-json serves OpenAPI 3 specification', async () => {
    const res = await request(ctx.app.getHttpServer()).get('/docs-json').expect(200);

    expect(res.body.openapi).toMatch(/^3\./);
    expect(res.body.paths['/v1/auth/login']).toBeDefined();
    expect(res.body.paths['/v1/admin/users']).toBeDefined();
  });

  it('rejects unauthenticated access to protected endpoints with structured error', async () => {
    const res = await request(ctx.app.getHttpServer()).get('/v1/auth/me').expect(401);

    expect(res.body.error).toMatchObject({
      code: 'UNAUTHORIZED',
      path: '/v1/auth/me',
    });
    expect(res.body.error.requestId).toBeDefined();
    expect(res.body.error.timestamp).toBeDefined();
  });

  it('validates DTO payloads and rejects unknown fields', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: '', password: '', unexpectedField: true })
      .expect(400);

    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('supports login, refresh token rotation, and immediate session revocation on logout', async () => {
    await request(ctx.app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: ctx.adminEmail, password: 'WrongPassword!' })
      .expect(401);

    const loginRes = await request(ctx.app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: ctx.adminEmail, password: ctx.adminPassword })
      .expect(200);

    const { accessToken, refreshToken, user } = loginRes.body.data;
    expect(accessToken).toBeDefined();
    expect(refreshToken).toBeDefined();
    expect(user.roles).toContain('ADMINISTRATOR');

    const meRes = await request(ctx.app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(meRes.body.data.email).toBe(ctx.adminEmail);

    // Rotate refresh token
    const refreshRes = await request(ctx.app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken })
      .expect(200);

    const nextAccessToken = refreshRes.body.data.accessToken;
    const nextRefreshToken = refreshRes.body.data.refreshToken;
    expect(nextRefreshToken).not.toBe(refreshToken);

    // Reusing old refresh token must fail
    await request(ctx.app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken })
      .expect(401);

    // Logout revokes the server-side session immediately
    await request(ctx.app.getHttpServer())
      .post('/v1/auth/logout')
      .set('Authorization', `Bearer ${nextAccessToken}`)
      .expect(200);

    const afterLogout = await request(ctx.app.getHttpServer())
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${nextAccessToken}`)
      .expect(401);

    expect(afterLogout.body.error.code).toBe('SESSION_REVOKED');
  });

  it('enforces RBAC, branch-scoped authorization, idempotency, and audit logging', async () => {
    const adminLogin = await request(ctx.app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: ctx.adminEmail, password: ctx.adminPassword })
      .expect(200);
    const adminToken = adminLogin.body.data.accessToken as string;

    // 1. Idempotent staff creation (Branch Manager assigned ONLY to BR-01)
    const idemKey = `create-bm-${crypto.randomUUID()}`;
    const managerPayload = {
      email: 'manager.br1@pos.local',
      username: 'manager_br1',
      password: 'ManagerPassword123!',
      fullName: 'Branch 1 Manager',
      roleCodes: ['BRANCH_MANAGER'],
      branchAssignments: [
        {
          stockLocationId: br1Id,
          isPrimary: true,
          canOperatePos: true,
          canManageInventory: true,
          maxDiscountPercent: 15,
        },
      ],
    };

    const createRes1 = await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', idemKey)
      .send(managerPayload)
      .expect(201);

    expect(createRes1.body.data.email).toBe('manager.br1@pos.local');
    expect(createRes1.headers['idempotency-replayed']).toBeUndefined();

    // Exact retry replays cached 201 without creating a duplicate user
    const createRes2 = await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', idemKey)
      .send(managerPayload)
      .expect(201);

    expect(createRes2.headers['idempotency-replayed']).toBe('true');
    expect(createRes2.body.data.id).toBe(createRes1.body.data.id);

    // Same Idempotency-Key with altered payload returns 409 conflict
    const mismatchRes = await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Idempotency-Key', idemKey)
      .send({ ...managerPayload, email: 'other.manager@pos.local' })
      .expect(409);

    expect(mismatchRes.body.error.code).toBe('IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');

    // Create Cashier for RBAC check
    await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        email: 'cashier.br1@pos.local',
        username: 'cashier_br1',
        password: 'CashierPassword123!',
        fullName: 'Branch 1 Cashier',
        roleCodes: ['CASHIER'],
        branchAssignments: [{ stockLocationId: br1Id, isPrimary: true }],
      })
      .expect(201);

    const cashierLogin = await request(ctx.app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: 'cashier_br1', password: 'CashierPassword123!' })
      .expect(200);
    const cashierToken = cashierLogin.body.data.accessToken as string;

    // 2. Cashier cannot access admin user creation or audit logs
    const forbiddenCreate = await request(ctx.app.getHttpServer())
      .post('/v1/admin/users')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({
        email: 'unauthorized@pos.local',
        password: 'Password123!',
        fullName: 'Unauthorized',
        roleCodes: ['CASHIER'],
      })
      .expect(403);
    expect(forbiddenCreate.body.error.code).toBe('INSUFFICIENT_PERMISSIONS');

    const forbiddenAudit = await request(ctx.app.getHttpServer())
      .get('/v1/admin/audit-events')
      .set('Authorization', `Bearer ${cashierToken}`)
      .expect(403);
    expect(forbiddenAudit.body.error.code).toBe('INSUFFICIENT_PERMISSIONS');

    // 3. Branch Manager assigned only to BR-01 can read BR-01, is blocked from BR-02
    const bmLogin = await request(ctx.app.getHttpServer())
      .post('/v1/auth/login')
      .send({ identifier: 'manager.br1@pos.local', password: 'ManagerPassword123!' })
      .expect(200);
    const bmToken = bmLogin.body.data.accessToken as string;

    const bmBranches = await request(ctx.app.getHttpServer())
      .get('/v1/admin/branches')
      .set('Authorization', `Bearer ${bmToken}`)
      .expect(200);
    expect(bmBranches.body.data).toHaveLength(1);
    expect(bmBranches.body.data[0].code).toBe('BR-01');

    const br1Overview = await request(ctx.app.getHttpServer())
      .get(`/v1/admin/branches/${br1Id}/overview`)
      .set('Authorization', `Bearer ${bmToken}`)
      .expect(200);
    expect(br1Overview.body.data.branch.code).toBe('BR-01');

    const br2Blocked = await request(ctx.app.getHttpServer())
      .get(`/v1/admin/branches/${br2Id}/overview`)
      .set('Authorization', `Bearer ${bmToken}`)
      .expect(403);
    expect(br2Blocked.body.error.code).toBe('BRANCH_ACCESS_DENIED');

    // Administrator accesses all 4 branches and BR-02 overview
    const adminBranches = await request(ctx.app.getHttpServer())
      .get('/v1/admin/branches')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(adminBranches.body.data).toHaveLength(4);

    await request(ctx.app.getHttpServer())
      .get(`/v1/admin/branches/${br2Id}/overview`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // 4. Audit events recorded for login and staff user creation
    const auditRes = await request(ctx.app.getHttpServer())
      .get('/v1/admin/audit-events?action=STAFF_USER_CREATED')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(auditRes.body.data.length).toBeGreaterThanOrEqual(2);
    expect(auditRes.body.meta.pagination.total).toBeGreaterThanOrEqual(2);
  });
});
