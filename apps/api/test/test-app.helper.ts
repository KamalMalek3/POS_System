import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { configureApp } from '../src/app.bootstrap';
import { AppModule } from '../src/app.module';
import { hashPassword } from '../src/common/utils/password.util';
import { APP_CONFIG } from '../src/config/config.module';
import { AppConfig } from '../src/config/env.schema';
import { DatabaseService } from '../src/database/database.service';

export interface TestContext {
  app: INestApplication;
  db: DatabaseService;
  config: AppConfig;
  adminEmail: string;
  adminPassword: string;
}

export async function createTestApp(): Promise<TestContext> {
  process.env.NODE_ENV = 'test';
  process.env.THROTTLE_LIMIT = '1000';

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleRef.createNestApplication();
  const config = app.get<AppConfig>(APP_CONFIG);
  const db = app.get(DatabaseService);

  const health = await db.healthCheck();
  if (!health.database.endsWith('_test')) {
    await app.close();
    throw new Error(
      `Refusing to run integration tests against non-test database '${health.database}'`,
    );
  }

  configureApp(app, config);
  await app.init();

  return {
    app,
    db,
    config,
    adminEmail: config.defaultAdminEmail,
    adminPassword: config.defaultAdminPassword,
  };
}

export async function resetTestAuthData(ctx: TestContext): Promise<void> {
  await ctx.db.query(`
    TRUNCATE TABLE
      public.outbox_events,
      public.audit_events,
      public.idempotency_records,
      public.refunds,
      public.return_items,
      public.returns,
      public.payment_events,
      public.payment_attempts,
      public.payments,
      public.pos_sale_items,
      public.pos_sales,
      public.register_sessions,
      public.inventory_movements,
      public.inventory_operations,
      public.inventory_balances,
      public.stock_receipt_items,
      public.stock_receipts,
      public.stock_adjustment_items,
      public.stock_adjustments,
      public.stock_reservations,
      public.order_allocations,
      public.order_items,
      public.orders,
      public.customer_addresses,
      public.customer_contacts,
      public.customers,
      public.variant_barcodes,
      public.product_prices,
      public.product_images,
      public.product_variants,
      public.products,
      public.categories,
      public.user_sessions,
      public.branch_assignments,
      public.user_roles
    RESTART IDENTITY CASCADE
  `);

  await ctx.db.query(`DELETE FROM public.users`);

  const passwordHash = await hashPassword(ctx.adminPassword);
  const userRow = await ctx.db.queryOne<{ id: string }>(
    `INSERT INTO public.users (email, username, password_hash, full_name, user_type)
     VALUES ($1, 'admin', $2, $3, 'STAFF')
     RETURNING id`,
    [ctx.adminEmail, passwordHash, ctx.config.defaultAdminName],
  );
  const roleRow = await ctx.db.queryOne<{ id: string }>(
    `SELECT id FROM public.roles WHERE code = 'ADMINISTRATOR'`,
  );
  if (!userRow || !roleRow) {
    throw new Error('Failed to seed test admin user');
  }
  await ctx.db.query(
    `INSERT INTO public.user_roles (user_id, role_id, assigned_by) VALUES ($1, $2, $1)`,
    [userRow.id, roleRow.id],
  );
}
