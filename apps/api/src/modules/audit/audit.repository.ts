import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { normalizeClientIp } from '../../common/utils/ip.util';
import { DatabaseService } from '../../database/database.service';

export interface RecordAuditInput {
  actorUserId?: string | null;
  actorType?: 'USER' | 'SYSTEM' | 'WEBHOOK';
  stockLocationId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  beforeState?: unknown;
  afterState?: unknown;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface AuditEventRow {
  id: string;
  event_seq: string;
  actor_user_id: string | null;
  actor_type: 'USER' | 'SYSTEM' | 'WEBHOOK';
  stock_location_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before_state: unknown;
  after_state: unknown;
  metadata: Record<string, unknown>;
  ip_address: string | null;
  user_agent: string | null;
  request_id: string | null;
  created_at: Date;
}

export interface ListAuditFilter {
  entityType?: string;
  entityId?: string;
  action?: string;
  actorUserId?: string;
  stockLocationId?: string;
  limit: number;
  offset: number;
}

@Injectable()
export class AuditRepository {
  constructor(private readonly db: DatabaseService) {}

  async insert(input: RecordAuditInput, client?: PoolClient): Promise<void> {
    const safeIp = normalizeClientIp(input.ipAddress ?? undefined);
    await this.db.query(
      `INSERT INTO public.audit_events (
          actor_user_id, actor_type, stock_location_id, action,
          entity_type, entity_id, before_state, after_state,
          metadata, ip_address, user_agent, request_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::inet, $11, $12)`,
      [
        input.actorUserId ?? null,
        input.actorType ?? 'USER',
        input.stockLocationId ?? null,
        input.action,
        input.entityType,
        input.entityId ?? null,
        input.beforeState !== undefined ? JSON.stringify(input.beforeState) : null,
        input.afterState !== undefined ? JSON.stringify(input.afterState) : null,
        JSON.stringify(input.metadata ?? {}),
        safeIp,
        input.userAgent ?? null,
        input.requestId ?? null,
      ],
      client,
    );
  }

  async list(filter: ListAuditFilter): Promise<{ rows: AuditEventRow[]; total: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.entityType) {
      params.push(filter.entityType);
      conditions.push(`entity_type = $${params.length}`);
    }
    if (filter.entityId) {
      params.push(filter.entityId);
      conditions.push(`entity_id = $${params.length}::uuid`);
    }
    if (filter.action) {
      params.push(filter.action);
      conditions.push(`action = $${params.length}`);
    }
    if (filter.actorUserId) {
      params.push(filter.actorUserId);
      conditions.push(`actor_user_id = $${params.length}::uuid`);
    }
    if (filter.stockLocationId) {
      params.push(filter.stockLocationId);
      conditions.push(`stock_location_id = $${params.length}::uuid`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.audit_events ${whereClause}`,
      params,
    );

    const dataParams = [...params, filter.limit, filter.offset];
    const result = await this.db.query<AuditEventRow>(
      `SELECT id, event_seq::text, actor_user_id, actor_type, stock_location_id,
              action, entity_type, entity_id, before_state, after_state,
              metadata, ip_address::text, user_agent, request_id, created_at
         FROM public.audit_events
         ${whereClause}
        ORDER BY event_seq DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      dataParams,
    );

    return {
      rows: result.rows,
      total: Number(countRow?.total ?? 0),
    };
  }
}
