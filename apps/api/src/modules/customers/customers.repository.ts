import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';

export interface CustomerRow {
  id: string;
  customer_code: string;
  user_id: string | null;
  first_name: string;
  last_name: string | null;
  full_name: string;
  primary_email: string | null;
  primary_phone: string | null;
  status: 'ACTIVE' | 'MERGED' | 'INACTIVE' | 'DELETED';
  merged_into_customer_id: string | null;
  merged_at: Date | null;
  merged_by: string | null;
  marketing_email_consent: boolean;
  marketing_sms_consent: boolean;
  consent_updated_at: Date | null;
  loyalty_external_ref: string | null;
  metadata: Record<string, unknown>;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizePhone(phone: string): string {
  const trimmed = phone.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  return hasPlus ? `+${digits}` : digits;
}

@Injectable()
export class CustomersRepository {
  constructor(private readonly db: DatabaseService) {}

  async createCustomer(
    input: {
      customerCode: string;
      firstName: string;
      lastName?: string | null;
      primaryEmail?: string | null;
      primaryPhone?: string | null;
      marketingEmailConsent: boolean;
      marketingSmsConsent: boolean;
      metadata: Record<string, unknown>;
      createdBy: string;
    },
    client: PoolClient,
  ): Promise<CustomerRow> {
    const email = input.primaryEmail ? normalizeEmail(input.primaryEmail) : null;
    const phone = input.primaryPhone ? normalizePhone(input.primaryPhone) : null;
    const hasConsent = input.marketingEmailConsent || input.marketingSmsConsent;

    const row = await this.db.queryOne<CustomerRow>(
      `INSERT INTO public.customers (
          customer_code, first_name, last_name, primary_email, primary_phone,
          marketing_email_consent, marketing_sms_consent, consent_updated_at,
          metadata, created_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
       RETURNING *`,
      [
        input.customerCode,
        input.firstName.trim(),
        input.lastName?.trim() || null,
        email,
        phone,
        input.marketingEmailConsent,
        input.marketingSmsConsent,
        hasConsent ? new Date().toISOString() : null,
        JSON.stringify(input.metadata ?? {}),
        input.createdBy,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to create customer');
    }

    if (email) {
      await this.upsertContact(row.id, 'EMAIL', email, email, true, client);
    }
    if (phone) {
      await this.upsertContact(row.id, 'PHONE', phone, phone, true, client);
    }

    return row;
  }

  async upsertContact(
    customerId: string,
    contactType: 'EMAIL' | 'PHONE',
    contactValue: string,
    normalizedValue: string,
    isPrimary: boolean,
    client: PoolClient,
  ): Promise<void> {
    if (isPrimary) {
      await this.db.query(
        `UPDATE public.customer_contacts
            SET is_primary = false
          WHERE customer_id = $1 AND contact_type = $2 AND is_primary = true`,
        [customerId, contactType],
        client,
      );
    }

    await this.db.query(
      `INSERT INTO public.customer_contacts (
          customer_id, contact_type, contact_value, normalized_value, is_primary
       )
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (customer_id, contact_type, normalized_value) DO UPDATE
          SET contact_value = EXCLUDED.contact_value,
              is_primary    = EXCLUDED.is_primary`,
      [customerId, contactType, contactValue, normalizedValue, isPrimary],
      client,
    );
  }

  async findById(customerId: string, client?: PoolClient): Promise<CustomerRow | null> {
    return this.db.queryOne<CustomerRow>(
      `SELECT * FROM public.customers WHERE id = $1`,
      [customerId],
      client,
    );
  }

  async findDetailById(customerId: string) {
    const customer = await this.findById(customerId);
    if (!customer) {
      return null;
    }

    const [contactsRes, addressesRes, summaryRow] = await Promise.all([
      this.db.query(
        `SELECT * FROM public.customer_contacts WHERE customer_id = $1 ORDER BY is_primary DESC, created_at ASC`,
        [customerId],
      ),
      this.db.query(
        `SELECT * FROM public.customer_addresses WHERE customer_id = $1 ORDER BY is_default_shipping DESC, created_at ASC`,
        [customerId],
      ),
      this.db.queryOne<{ pos_sales_count: number; online_orders_count: number; returns_count: number }>(
        `SELECT
            (SELECT count(*)::int FROM public.pos_sales WHERE customer_id = $1) AS pos_sales_count,
            (SELECT count(*)::int FROM public.orders WHERE customer_id = $1) AS online_orders_count,
            (SELECT count(*)::int FROM public.returns WHERE customer_id = $1) AS returns_count`,
        [customerId],
      ),
    ]);

    return {
      ...customer,
      contacts: contactsRes.rows,
      addresses: addressesRes.rows,
      summary: summaryRow ?? { pos_sales_count: 0, online_orders_count: 0, returns_count: 0 },
    };
  }

  async listCustomers(filter: {
    search?: string;
    includeMerged: boolean;
    limit: number;
    offset: number;
  }): Promise<{ rows: CustomerRow[]; total: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (!filter.includeMerged) {
      conditions.push(`c.status = 'ACTIVE'`);
    }

    if (filter.search) {
      const term = filter.search.trim();
      params.push(`%${term}%`);
      const idx = params.length;
      conditions.push(
        `(c.full_name ILIKE $${idx} OR c.customer_code ILIKE $${idx} OR c.primary_email ILIKE $${idx} OR c.primary_phone ILIKE $${idx} OR EXISTS (SELECT 1 FROM public.customer_contacts cc WHERE cc.customer_id = c.id AND cc.normalized_value ILIKE $${idx}))`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.customers c ${whereClause}`,
      params,
    );

    const res = await this.db.query<CustomerRow>(
      `SELECT c.*
         FROM public.customers c
         ${whereClause}
        ORDER BY c.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async updateCustomer(
    customerId: string,
    patch: {
      firstName?: string;
      lastName?: string;
      primaryEmail?: string;
      primaryPhone?: string;
      marketingEmailConsent?: boolean;
      marketingSmsConsent?: boolean;
      metadata?: Record<string, unknown>;
    },
    client: PoolClient,
  ): Promise<CustomerRow | null> {
    const email = patch.primaryEmail ? normalizeEmail(patch.primaryEmail) : null;
    const phone = patch.primaryPhone ? normalizePhone(patch.primaryPhone) : null;
    const consentChanged =
      patch.marketingEmailConsent !== undefined || patch.marketingSmsConsent !== undefined;

    const updated = await this.db.queryOne<CustomerRow>(
      `UPDATE public.customers
          SET first_name              = COALESCE($2, first_name),
              last_name               = COALESCE($3, last_name),
              primary_email           = COALESCE($4, primary_email),
              primary_phone           = COALESCE($5, primary_phone),
              marketing_email_consent = COALESCE($6, marketing_email_consent),
              marketing_sms_consent   = COALESCE($7, marketing_sms_consent),
              consent_updated_at      = CASE WHEN $8 THEN now() ELSE consent_updated_at END,
              metadata                = COALESCE($9::jsonb, metadata)
        WHERE id = $1
        RETURNING *`,
      [
        customerId,
        patch.firstName?.trim() ?? null,
        patch.lastName?.trim() ?? null,
        email,
        phone,
        patch.marketingEmailConsent ?? null,
        patch.marketingSmsConsent ?? null,
        consentChanged,
        patch.metadata ? JSON.stringify(patch.metadata) : null,
      ],
      client,
    );

    if (updated && email) {
      await this.upsertContact(customerId, 'EMAIL', email, email, true, client);
    }
    if (updated && phone) {
      await this.upsertContact(customerId, 'PHONE', phone, phone, true, client);
    }

    return updated;
  }

  async addAddress(
    input: {
      customerId: string;
      label?: string | null;
      recipientName: string;
      phone?: string | null;
      addressLine1: string;
      addressLine2?: string | null;
      city: string;
      stateRegion?: string | null;
      postalCode?: string | null;
      countryCode: string;
      isDefaultShipping: boolean;
      isDefaultBilling: boolean;
    },
    client: PoolClient,
  ) {
    if (input.isDefaultShipping) {
      await this.db.query(
        `UPDATE public.customer_addresses SET is_default_shipping = false WHERE customer_id = $1 AND is_default_shipping = true`,
        [input.customerId],
        client,
      );
    }
    if (input.isDefaultBilling) {
      await this.db.query(
        `UPDATE public.customer_addresses SET is_default_billing = false WHERE customer_id = $1 AND is_default_billing = true`,
        [input.customerId],
        client,
      );
    }

    return this.db.queryOne(
      `INSERT INTO public.customer_addresses (
          customer_id, label, recipient_name, phone, address_line1, address_line2,
          city, state_region, postal_code, country_code, is_default_shipping, is_default_billing
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        input.customerId,
        input.label ?? null,
        input.recipientName,
        input.phone ?? null,
        input.addressLine1,
        input.addressLine2 ?? null,
        input.city,
        input.stateRegion ?? null,
        input.postalCode ?? null,
        input.countryCode,
        input.isDefaultShipping,
        input.isDefaultBilling,
      ],
      client,
    );
  }

  async listPurchases(customerId: string, limit: number, offset: number) {
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT (
          (SELECT count(*) FROM public.pos_sales WHERE customer_id = $1) +
          (SELECT count(*) FROM public.orders WHERE customer_id = $1)
       )::text AS total`,
      [customerId],
    );

    const res = await this.db.query(
      `SELECT 'POS_SALE' AS source_type,
              ps.id,
              ps.receipt_number AS reference_number,
              sc.code AS sales_channel_code,
              sl.code AS stock_location_code,
              ps.status,
              ps.currency_code,
              ps.total_amount::text,
              ps.completed_at AS transaction_at
         FROM public.pos_sales ps
         JOIN public.sales_channels sc ON sc.id = ps.sales_channel_id
         JOIN public.stock_locations sl ON sl.id = ps.stock_location_id
        WHERE ps.customer_id = $1

       UNION ALL

       SELECT 'ONLINE_ORDER' AS source_type,
              o.id,
              o.order_number AS reference_number,
              sc.code AS sales_channel_code,
              NULL AS stock_location_code,
              o.status,
              o.currency_code,
              o.total_amount::text,
              o.placed_at AS transaction_at
         FROM public.orders o
         JOIN public.sales_channels sc ON sc.id = o.sales_channel_id
        WHERE o.customer_id = $1

        ORDER BY transaction_at DESC
        LIMIT $2 OFFSET $3`,
      [customerId, limit, offset],
    );

    return {
      rows: res.rows,
      total: Number(countRow?.total ?? 0),
    };
  }

  async lockCustomersForMerge(ids: [string, string], client: PoolClient): Promise<CustomerRow[]> {
    const res = await this.db.query<CustomerRow>(
      `SELECT *
         FROM public.customers
        WHERE id = ANY($1::uuid[])
        ORDER BY id ASC
        FOR UPDATE`,
      [ids],
      client,
    );
    return res.rows;
  }

  async mergeCustomerReferences(
    sourceId: string,
    targetId: string,
    actorUserId: string,
    client: PoolClient,
  ): Promise<CustomerRow | null> {
    await this.db.query(
      `INSERT INTO public.customer_contacts (
          customer_id, contact_type, contact_value, normalized_value, is_primary, is_verified, verified_at
       )
       SELECT $2, contact_type, contact_value, normalized_value, false, is_verified, verified_at
         FROM public.customer_contacts
        WHERE customer_id = $1
       ON CONFLICT (customer_id, contact_type, normalized_value) DO NOTHING`,
      [sourceId, targetId],
      client,
    );

    await this.db.query(
      `UPDATE public.customer_addresses
          SET customer_id = $2,
              is_default_shipping = false,
              is_default_billing = false
        WHERE customer_id = $1`,
      [sourceId, targetId],
      client,
    );

    await this.db.query(
      `UPDATE public.pos_sales SET customer_id = $2 WHERE customer_id = $1`,
      [sourceId, targetId],
      client,
    );

    await this.db.query(
      `UPDATE public.orders SET customer_id = $2 WHERE customer_id = $1`,
      [sourceId, targetId],
      client,
    );

    await this.db.query(
      `UPDATE public.returns SET customer_id = $2 WHERE customer_id = $1`,
      [sourceId, targetId],
      client,
    );

    return this.db.queryOne<CustomerRow>(
      `UPDATE public.customers
          SET status = 'MERGED',
              merged_into_customer_id = $2,
              merged_at = now(),
              merged_by = $3
        WHERE id = $1
        RETURNING *`,
      [sourceId, targetId, actorUserId],
      client,
    );
  }
}
