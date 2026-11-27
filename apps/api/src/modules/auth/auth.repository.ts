import { Injectable } from '@nestjs/common';
import { PermissionCode, RoleCode, UserType } from '@pos/shared';
import { PoolClient } from 'pg';
import { AuthenticatedBranchAssignment } from '../../common/types/request.types';
import { DatabaseService } from '../../database/database.service';

export interface UserCredentialRow {
  id: string;
  email: string;
  username: string | null;
  password_hash: string;
  full_name: string;
  user_type: UserType;
  is_active: boolean;
}

export interface SessionWithUserRow {
  session_id: string;
  user_id: string;
  refresh_token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  email: string;
  username: string | null;
  full_name: string;
  user_type: UserType;
  user_is_active: boolean;
}

@Injectable()
export class AuthRepository {
  constructor(private readonly db: DatabaseService) {}

  async findUserByIdentifier(identifier: string): Promise<UserCredentialRow | null> {
    const trimmed = identifier.trim();
    return this.db.queryOne<UserCredentialRow>(
      `SELECT id, email, username, password_hash, full_name, user_type, is_active
         FROM public.users
        WHERE email = $1 OR username = $1
        LIMIT 1`,
      [trimmed],
    );
  }

  async createSession(
    input: {
      userId: string;
      refreshTokenHash: string;
      deviceInfo?: Record<string, unknown>;
      ipAddress?: string | null;
      expiresAt: Date;
    },
    client?: PoolClient,
  ): Promise<{ id: string }> {
    const row = await this.db.queryOne<{ id: string }>(
      `INSERT INTO public.user_sessions (
          user_id, refresh_token_hash, device_info, ip_address, expires_at
       )
       VALUES ($1, $2, $3::jsonb, $4::inet, $5)
       RETURNING id`,
      [
        input.userId,
        input.refreshTokenHash,
        JSON.stringify(input.deviceInfo ?? {}),
        input.ipAddress ?? null,
        input.expiresAt.toISOString(),
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to create user session');
    }
    return row;
  }

  async touchLastLogin(userId: string, client?: PoolClient): Promise<void> {
    await this.db.query(
      `UPDATE public.users SET last_login_at = now() WHERE id = $1`,
      [userId],
      client,
    );
  }

  async findSessionForValidation(sessionId: string, userId: string): Promise<SessionWithUserRow | null> {
    return this.db.queryOne<SessionWithUserRow>(
      `SELECT s.id AS session_id,
              s.user_id,
              s.refresh_token_hash,
              s.expires_at,
              s.revoked_at,
              u.email,
              u.username,
              u.full_name,
              u.user_type,
              u.is_active AS user_is_active
         FROM public.user_sessions s
         JOIN public.users u ON u.id = s.user_id
        WHERE s.id = $1 AND s.user_id = $2`,
      [sessionId, userId],
    );
  }

  async lockSessionByRefreshHash(
    refreshTokenHash: string,
    client: PoolClient,
  ): Promise<SessionWithUserRow | null> {
    return this.db.queryOne<SessionWithUserRow>(
      `SELECT s.id AS session_id,
              s.user_id,
              s.refresh_token_hash,
              s.expires_at,
              s.revoked_at,
              u.email,
              u.username,
              u.full_name,
              u.user_type,
              u.is_active AS user_is_active
         FROM public.user_sessions s
         JOIN public.users u ON u.id = s.user_id
        WHERE s.refresh_token_hash = $1
          FOR UPDATE OF s`,
      [refreshTokenHash],
      client,
    );
  }

  async revokeSession(sessionId: string, client?: PoolClient): Promise<void> {
    await this.db.query(
      `UPDATE public.user_sessions
          SET revoked_at = COALESCE(revoked_at, now())
        WHERE id = $1`,
      [sessionId],
      client,
    );
  }

  async revokeAllUserSessions(userId: string): Promise<number> {
    const res = await this.db.query(
      `UPDATE public.user_sessions
          SET revoked_at = now()
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
    return res.rowCount ?? 0;
  }

  async getUserRolesAndPermissions(
    userId: string,
    client?: PoolClient,
  ): Promise<{ roles: RoleCode[]; permissions: PermissionCode[] }> {
    const roleRows = await this.db.query<{ code: RoleCode }>(
      `SELECT r.code
         FROM public.user_roles ur
         JOIN public.roles r ON r.id = ur.role_id
        WHERE ur.user_id = $1
          AND ur.revoked_at IS NULL
        ORDER BY r.code`,
      [userId],
      client,
    );

    const permRows = await this.db.query<{ code: PermissionCode }>(
      `SELECT DISTINCT p.code
         FROM public.user_roles ur
         JOIN public.role_permissions rp ON rp.role_id = ur.role_id
         JOIN public.permissions p ON p.id = rp.permission_id
        WHERE ur.user_id = $1
          AND ur.revoked_at IS NULL
        ORDER BY p.code`,
      [userId],
      client,
    );

    return {
      roles: roleRows.rows.map((r) => r.code),
      permissions: permRows.rows.map((p) => p.code),
    };
  }

  async getUserBranchAssignments(
    userId: string,
    client?: PoolClient,
  ): Promise<AuthenticatedBranchAssignment[]> {
    const rows = await this.db.query<{
      stock_location_id: string;
      code: string;
      name: string;
      is_primary: boolean;
      can_operate_pos: boolean;
      can_manage_inventory: boolean;
      max_discount_percent: string;
    }>(
      `SELECT ba.stock_location_id,
              sl.code,
              sl.name,
              ba.is_primary,
              ba.can_operate_pos,
              ba.can_manage_inventory,
              ba.max_discount_percent::text
         FROM public.branch_assignments ba
         JOIN public.stock_locations sl ON sl.id = ba.stock_location_id
        WHERE ba.user_id = $1
          AND ba.active_until IS NULL
          AND sl.is_active = true
        ORDER BY ba.is_primary DESC, sl.code ASC`,
      [userId],
      client,
    );

    return rows.rows.map((row) => ({
      stockLocationId: row.stock_location_id,
      code: row.code,
      name: row.name,
      isPrimary: row.is_primary,
      canOperatePos: row.can_operate_pos,
      canManageInventory: row.can_manage_inventory,
      maxDiscountPercent: Number(row.max_discount_percent),
    }));
  }
}
