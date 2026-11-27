import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ROLE_CODES, RoleCode } from '@pos/shared';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequireBranchAccess } from '../../common/decorators/require-branch-access.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { AppException } from '../../common/errors/app.exception';
import { AppRequest, AuthenticatedUser } from '../../common/types/request.types';
import {
  AssignBranchDto,
  AssignRoleDto,
  CreateStaffUserDto,
  ListAuditEventsQueryDto,
} from './admin.dto';
import { AdminService } from './admin.service';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Post('users')
  @RequirePermissions('users.manage')
  @Idempotent({ required: false })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Optional idempotency key for safe retries',
  })
  @ApiOperation({ summary: 'Create a staff user with initial roles and branch assignments' })
  createStaffUser(
    @Body() dto: CreateStaffUserDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.adminService.createStaffUser(dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get('users')
  @RequirePermissions('users.manage')
  @ApiOperation({ summary: 'List staff users with roles and branch assignments' })
  async listStaffUsers(@Query() query: PaginationQueryDto) {
    const { items, total } = await this.adminService.listStaffUsers(query.limit, query.offset);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Post('users/:userId/roles')
  @RequirePermissions('users.manage')
  @ApiOperation({ summary: 'Assign a role to a user' })
  assignRole(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AssignRoleDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.adminService.assignRoleToUser(userId, dto.roleCode, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Delete('users/:userId/roles/:roleCode')
  @RequirePermissions('users.manage')
  @ApiOperation({ summary: 'Revoke an active role from a user' })
  revokeRole(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('roleCode') roleCode: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    if (!ROLE_CODES.includes(roleCode as RoleCode)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        `Invalid role code '${roleCode}'`,
      );
    }

    return this.adminService.revokeRoleFromUser(userId, roleCode as RoleCode, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post('users/:userId/branches')
  @RequirePermissions('users.manage')
  @ApiOperation({ summary: 'Assign an employee to a physical branch' })
  assignBranch(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AssignBranchDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.adminService.assignBranchToUser(userId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Delete('users/:userId/branches/:branchId')
  @RequirePermissions('users.manage')
  @ApiOperation({ summary: 'Deactivate a branch assignment for an employee' })
  revokeBranch(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.adminService.revokeBranchFromUser(userId, branchId, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get('roles')
  @RequirePermissions('users.manage')
  @ApiOperation({ summary: 'List system roles and assigned permissions' })
  listRoles() {
    return this.adminService.listRoles();
  }

  @Get('branches')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'List physical branches accessible to the current user' })
  listBranches(@CurrentUser() actor: AuthenticatedUser) {
    return this.adminService.listBranches(actor);
  }

  @Get('branches/:branchId/overview')
  @RequirePermissions('reports.branch.read')
  @RequireBranchAccess({ source: 'params', field: 'branchId' })
  @ApiOperation({ summary: 'Get branch overview and registers (branch-scoped authorization)' })
  getBranchOverview(@Param('branchId', ParseUUIDPipe) branchId: string) {
    return this.adminService.getBranchOverview(branchId);
  }

  @Get('audit-events')
  @RequirePermissions('audit.read')
  @ApiOperation({ summary: 'Query immutable audit trail events' })
  async listAuditEvents(@Query() query: ListAuditEventsQueryDto) {
    const { items, total } = await this.adminService.listAuditEvents(query);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }
}
