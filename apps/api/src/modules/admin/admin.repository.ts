import { Injectable } from '@nestjs/common';
import { RoleCode } from '@pos/shared';
import { PoolClient } from 'pg';
import { DatabaseService } from '../../database/database.service';

export interface StaffUserListItem {
  id: string;
  email: string;
  username: string | null;
  fullName: string;
  phone: string | null;
  userType: 'STAFF' | 'CUSTOMER';
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  roles: RoleCode[];
  branches: Array<{
    stockLocationId: string;
    code: string;
    name: string;
    isPrimary: boolean;
    canOperatePos: boolean;
    canManageInventory: boolean;
    maxDiscountPercent: number;
  }>;
}

export interface BranchRow {
  id: string;
  code: string;
  name: string;
  location_type: string;
  is_active: boolean;
  online_fulfillment_enabled: boolean;
  online_priority: number;
  timezone: string;
}

@Injectable()
export class AdminRepository {
  constructor(private readonly db: DatabaseService) {}

  async createUser(
    input: {
      email: string;
      username?: string | null;
      passwordHash: string;
      fullName: string;
      phone?: string | null;
    },
    client: PoolClient,
  ): Promise<{ id: string; email: string; username: string | null; full_name: string }> {
    const row = await this.db.queryOne<{
      id: string;
      email: string;
      username: string | null;
      full_name: string;
    }>(
      `INSERT INTO public.users (email, username, password_hash, full_name, phone, user_type)
       VALUES ($1, $2, $3, $4, $5, 'STAFF')
       RETURNING id, email, username, full_name`,
      [
        input.email.trim(),
        input.username?.trim() || null,
        input.passwordHash,
        input.fullName.trim(),
        input.phone?.trim() || null,
      ],
      client,
    );
    if (!row) {
      throw new Error('Failed to create staff user');
    }
    return row;
  }

  async findUserById(userId: string, client?: PoolClient): Promise<{ id: string; email: string } | null> {
    return this.db.queryOne<{ id: string; email: string }>(
      `SELECT id, email FROM public.users WHERE id = $1`,
      [userId],
      client,
    );
  }

  async findRoleByCode(roleCode: RoleCode, client?: PoolClient): Promise<{ id: string; code: RoleCode } | null> {
    return this.db.queryOne<{ id: string; code: RoleCode }>(
      `SELECT id, code FROM public.roles WHERE code = $1`,
      [roleCode],
      client,
    );
  }

  async assignRole(
    userId: string,
    roleId: string,
    assignedBy: string,
    client: PoolClient,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO public.user_roles (user_id, role_id, assigned_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, role_id) WHERE revoked_at IS NULL DO NOTHING`,
      [userId, roleId, assignedBy],
      client,
    );
  }

  async revokeRole(userId: string, roleCode: RoleCode, client: PoolClient): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE public.user_roles ur
          SET revoked_at = now()
         FROM public.roles r
        WHERE ur.role_id = r.id
          AND ur.user_id = $1
          AND r.code = $2
          AND ur.revoked_at IS NULL`,
      [userId, roleCode],
      client,
    );
    return (res.rowCount ?? 0) > 0;
  }

  async findBranchById(branchId: string, client?: PoolClient): Promise<BranchRow | null> {
    return this.db.queryOne<BranchRow>(
      `SELECT id, code, name, location_type, is_active, online_fulfillment_enabled, online_priority, timezone
         FROM public.stock_locations
        WHERE id = $1`,
      [branchId],
      client,
    );
  }

  async assignBranch(
    input: {
      userId: string;
      stockLocationId: string;
      isPrimary: boolean;
      canOperatePos: boolean;
      canManageInventory: boolean;
      maxDiscountPercent: number;
      assignedBy: string;
    },
    client: PoolClient,
  ): Promise<void> {
    if (input.isPrimary) {
      await this.db.query(
        `UPDATE public.branch_assignments
            SET is_primary = false
          WHERE user_id = $1
            AND active_until IS NULL
            AND is_primary = true
            AND stock_location_id <> $2`,
        [input.userId, input.stockLocationId],
        client,
      );
    }

    const updated = await this.db.query(
      `UPDATE public.branch_assignments
          SET is_primary = $3,
              can_operate_pos = $4,
              can_manage_inventory = $5,
              max_discount_percent = $6,
              assigned_by = $7
        WHERE user_id = $1
          AND stock_location_id = $2
          AND active_until IS NULL`,
      [
        input.userId,
        input.stockLocationId,
        input.isPrimary,
        input.canOperatePos,
        input.canManageInventory,
        input.maxDiscountPercent,
        input.assignedBy,
      ],
      client,
    );

    if ((updated.rowCount ?? 0) === 0) {
      await this.db.query(
        `INSERT INTO public.branch_assignments (
            user_id, stock_location_id, is_primary, can_operate_pos,
            can_manage_inventory, max_discount_percent, assigned_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.userId,
          input.stockLocationId,
          input.isPrimary,
          input.canOperatePos,
          input.canManageInventory,
          input.maxDiscountPercent,
          input.assignedBy,
        ],
        client,
      );
    }
  }

  async revokeBranchAssignment(
    userId: string,
    branchId: string,
    client: PoolClient,
  ): Promise<boolean> {
    const res = await this.db.query(
      `UPDATE public.branch_assignments
          SET active_until = now()
        WHERE user_id = $1
          AND stock_location_id = $2
          AND active_until IS NULL`,
      [userId, branchId],
      client,
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listStaffUsers(limit: number, offset: number): Promise<{ rows: StaffUserListItem[]; total: number }> {
    const countRow = await this.db.queryOne<{ total: string }>(
      `SELECT count(*)::text AS total FROM public.users WHERE user_type = 'STAFF'`,
    );

    const res = await this.db.query<{
      id: string;
      email: string;
      username: string | null;
      full_name: string;
      phone: string | null;
      user_type: 'STAFF' | 'CUSTOMER';
      is_active: boolean;
      last_login_at: Date | null;
      created_at: Date;
      roles: RoleCode[];
      branches: StaffUserListItem['branches'];
    }>(
      `SELECT u.id,
              u.email,
              u.username,
              u.full_name,
              u.phone,
              u.user_type,
              u.is_active,
              u.last_login_at,
              u.created_at,
              COALESCE((
                SELECT array_agg(r.code ORDER BY r.code)
                  FROM public.user_roles ur
                  JOIN public.roles r ON r.id = ur.role_id
                 WHERE ur.user_id = u.id AND ur.revoked_at IS NULL
              ), ARRAY[]::text[]) AS roles,
              COALESCE((
                SELECT json_agg(
                  json_build_object(
                    'stockLocationId', sl.id,
                    'code', sl.code,
                    'name', sl.name,
                    'isPrimary', ba.is_primary,
                    'canOperatePos', ba.can_operate_pos,
                    'canManageInventory', ba.can_manage_inventory,
                    'maxDiscountPercent', ba.max_discount_percent::float8
                  )
                  ORDER BY ba.is_primary DESC, sl.code ASC
                )
                  FROM public.branch_assignments ba
                  JOIN public.stock_locations sl ON sl.id = ba.stock_location_id
                 WHERE ba.user_id = u.id AND ba.active_until IS NULL
              ), '[]'::json) AS branches
         FROM public.users u
        WHERE u.user_type = 'STAFF'
        ORDER BY u.created_at DESC
        LIMIT $1 OFFSET $2`,
      [limit, offset],
    );

    return {
      rows: res.rows.map((r) => ({
        id: r.id,
        email: r.email,
        username: r.username,
        fullName: r.full_name,
        phone: r.phone,
        userType: r.user_type,
        isActive: r.is_active,
        lastLoginAt: r.last_login_at,
        createdAt: r.created_at,
        roles: r.roles,
        branches: r.branches,
      })),
      total: Number(countRow?.total ?? 0),
    };
  }

  async listRoles() {
    const res = await this.db.query<{
      id: string;
      code: RoleCode;
      name: string;
      description: string | null;
      permissions: string[];
    }>(
      `SELECT r.id,
              r.code,
              r.name,
              r.description,
              COALESCE(array_agg(p.code ORDER BY p.code) FILTER (WHERE p.code IS NOT NULL), ARRAY[]::text[]) AS permissions
         FROM public.roles r
         LEFT JOIN public.role_permissions rp ON rp.role_id = r.id
         LEFT JOIN public.permissions p ON p.id = rp.permission_id
        GROUP BY r.id
        ORDER BY r.code ASC`,
    );
    return res.rows;
  }

  async listBranches(allowedBranchIds?: string[]): Promise<BranchRow[]> {
    if (allowedBranchIds) {
      if (allowedBranchIds.length === 0) {
        return [];
      }
      const res = await this.db.query<BranchRow>(
        `SELECT id, code, name, location_type, is_active, online_fulfillment_enabled, online_priority, timezone
           FROM public.stock_locations
          WHERE is_active = true AND id = ANY($1::uuid[])
          ORDER BY code ASC`,
        [allowedBranchIds],
      );
      return res.rows;
    }

    const res = await this.db.query<BranchRow>(
      `SELECT id, code, name, location_type, is_active, online_fulfillment_enabled, online_priority, timezone
         FROM public.stock_locations
        WHERE is_active = true
        ORDER BY code ASC`,
    );
    return res.rows;
  }

  async getBranchOverview(branchId: string) {
    const branch = await this.findBranchById(branchId);
    if (!branch) {
      return null;
    }

    const [registersRes, staffCountRow] = await Promise.all([
      this.db.query<{ id: string; code: string; name: string; is_active: boolean }>(
        `SELECT id, code, name, is_active
           FROM public.registers
          WHERE stock_location_id = $1
          ORDER BY code ASC`,
        [branchId],
      ),
      this.db.queryOne<{ total: string }>(
        `SELECT count(*)::text AS total
           FROM public.branch_assignments
          WHERE stock_location_id = $1 AND active_until IS NULL`,
        [branchId],
      ),
    ]);

    return {
      branch,
      registers: registersRes.rows,
      activeAssignedStaffCount: Number(staffCountRow?.total ?? 0),
    };
  }
}
