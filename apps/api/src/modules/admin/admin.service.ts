import { HttpStatus, Injectable } from '@nestjs/common';
import { RoleCode } from '@pos/shared';
import { AppException } from '../../common/errors/app.exception';
import { AuthenticatedUser } from '../../common/types/request.types';
import { hashPassword } from '../../common/utils/password.util';
import { DatabaseService } from '../../database/database.service';
import { AuditService } from '../audit/audit.service';
import { AssignBranchDto, CreateStaffUserDto, ListAuditEventsQueryDto } from './admin.dto';
import { AdminRepository } from './admin.repository';

export interface AdminRequestContext {
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly adminRepo: AdminRepository,
    private readonly db: DatabaseService,
    private readonly auditService: AuditService,
  ) {}

  async createStaffUser(
    dto: CreateStaffUserDto,
    actor: AuthenticatedUser,
    ctx: AdminRequestContext,
  ) {
    const uniqueRoles = Array.from(new Set(dto.roleCodes));
    if (uniqueRoles.includes('ONLINE_CUSTOMER')) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'ONLINE_CUSTOMER role cannot be assigned when creating a staff user',
      );
    }

    const assignments = dto.branchAssignments ?? [];
    const primaryCount = assignments.filter((a) => a.isPrimary).length;
    if (primaryCount > 1) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'At most one branch assignment can be marked as primary',
      );
    }

    const passwordHash = await hashPassword(dto.password);

    return this.db.withTransaction(async (client) => {
      const created = await this.adminRepo.createUser(
        {
          email: dto.email,
          username: dto.username,
          passwordHash,
          fullName: dto.fullName,
          phone: dto.phone,
        },
        client,
      );

      for (const roleCode of uniqueRoles) {
        const role = await this.adminRepo.findRoleByCode(roleCode, client);
        if (!role) {
          throw new AppException(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
            `Unknown role code '${roleCode}'`,
          );
        }
        await this.adminRepo.assignRole(created.id, role.id, actor.id, client);
      }

      for (const assignment of assignments) {
        const branch = await this.adminRepo.findBranchById(assignment.stockLocationId, client);
        if (!branch || !branch.is_active) {
          throw new AppException(
            HttpStatus.NOT_FOUND,
            'NOT_FOUND',
            `Active stock location '${assignment.stockLocationId}' not found`,
          );
        }

        await this.adminRepo.assignBranch(
          {
            userId: created.id,
            stockLocationId: assignment.stockLocationId,
            isPrimary: assignment.isPrimary ?? false,
            canOperatePos: assignment.canOperatePos ?? true,
            canManageInventory: assignment.canManageInventory ?? false,
            maxDiscountPercent: assignment.maxDiscountPercent ?? 0,
            assignedBy: actor.id,
          },
          client,
        );
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'STAFF_USER_CREATED',
          entityType: 'user',
          entityId: created.id,
          afterState: {
            email: created.email,
            username: created.username,
            fullName: created.full_name,
            roles: uniqueRoles,
            branchIds: assignments.map((b) => b.stockLocationId),
          },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return {
        id: created.id,
        email: created.email,
        username: created.username,
        fullName: created.full_name,
        roles: uniqueRoles,
        branchIds: assignments.map((b) => b.stockLocationId),
      };
    });
  }

  async listStaffUsers(limit: number, offset: number) {
    const { rows, total } = await this.adminRepo.listStaffUsers(limit, offset);
    return { items: rows, total };
  }

  async assignRoleToUser(
    userId: string,
    roleCode: RoleCode,
    actor: AuthenticatedUser,
    ctx: AdminRequestContext,
  ) {
    return this.db.withTransaction(async (client) => {
      const targetUser = await this.adminRepo.findUserById(userId, client);
      if (!targetUser) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `User '${userId}' not found`);
      }
      const role = await this.adminRepo.findRoleByCode(roleCode, client);
      if (!role) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Role '${roleCode}' not found`);
      }

      await this.adminRepo.assignRole(userId, role.id, actor.id, client);
      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'USER_ROLE_ASSIGNED',
          entityType: 'user',
          entityId: userId,
          afterState: { roleCode },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return { userId, roleCode, assigned: true };
    });
  }

  async revokeRoleFromUser(
    userId: string,
    roleCode: RoleCode,
    actor: AuthenticatedUser,
    ctx: AdminRequestContext,
  ) {
    return this.db.withTransaction(async (client) => {
      const revoked = await this.adminRepo.revokeRole(userId, roleCode, client);
      if (!revoked) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active role '${roleCode}' not found for user '${userId}'`,
        );
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          action: 'USER_ROLE_REVOKED',
          entityType: 'user',
          entityId: userId,
          beforeState: { roleCode },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return { userId, roleCode, revoked: true };
    });
  }

  async assignBranchToUser(
    userId: string,
    dto: AssignBranchDto,
    actor: AuthenticatedUser,
    ctx: AdminRequestContext,
  ) {
    return this.db.withTransaction(async (client) => {
      const targetUser = await this.adminRepo.findUserById(userId, client);
      if (!targetUser) {
        throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `User '${userId}' not found`);
      }

      const branch = await this.adminRepo.findBranchById(dto.stockLocationId, client);
      if (!branch || !branch.is_active) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active stock location '${dto.stockLocationId}' not found`,
        );
      }

      await this.adminRepo.assignBranch(
        {
          userId,
          stockLocationId: dto.stockLocationId,
          isPrimary: dto.isPrimary ?? false,
          canOperatePos: dto.canOperatePos ?? true,
          canManageInventory: dto.canManageInventory ?? false,
          maxDiscountPercent: dto.maxDiscountPercent ?? 0,
          assignedBy: actor.id,
        },
        client,
      );

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: dto.stockLocationId,
          action: 'USER_BRANCH_ASSIGNED',
          entityType: 'user',
          entityId: userId,
          afterState: dto,
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return { userId, stockLocationId: dto.stockLocationId, assigned: true };
    });
  }

  async revokeBranchFromUser(
    userId: string,
    branchId: string,
    actor: AuthenticatedUser,
    ctx: AdminRequestContext,
  ) {
    return this.db.withTransaction(async (client) => {
      const revoked = await this.adminRepo.revokeBranchAssignment(userId, branchId, client);
      if (!revoked) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          `Active branch assignment '${branchId}' not found for user '${userId}'`,
        );
      }

      await this.auditService.record(
        {
          actorUserId: actor.id,
          actorType: 'USER',
          stockLocationId: branchId,
          action: 'USER_BRANCH_REVOKED',
          entityType: 'user',
          entityId: userId,
          beforeState: { stockLocationId: branchId },
          ipAddress: ctx.ipAddress ?? null,
          userAgent: ctx.userAgent ?? null,
          requestId: ctx.requestId ?? null,
        },
        client,
      );

      return { userId, stockLocationId: branchId, revoked: true };
    });
  }

  listRoles() {
    return this.adminRepo.listRoles();
  }

  listBranches(actor: AuthenticatedUser) {
    const hasGlobalAccess = actor.roles.some((r) => r === 'ADMINISTRATOR' || r === 'ACCOUNTANT');
    return this.adminRepo.listBranches(hasGlobalAccess ? undefined : actor.branchIds);
  }

  async getBranchOverview(branchId: string) {
    const overview = await this.adminRepo.getBranchOverview(branchId);
    if (!overview) {
      throw new AppException(HttpStatus.NOT_FOUND, 'NOT_FOUND', `Branch '${branchId}' not found`);
    }
    return overview;
  }

  listAuditEvents(query: ListAuditEventsQueryDto) {
    return this.auditService.list({
      entityType: query.entityType,
      entityId: query.entityId,
      action: query.action,
      actorUserId: query.actorUserId,
      stockLocationId: query.stockLocationId,
      limit: query.limit,
      offset: query.offset,
    });
  }
}
