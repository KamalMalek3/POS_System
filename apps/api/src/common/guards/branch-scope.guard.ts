import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RoleCode } from '@pos/shared';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  BRANCH_ACCESS_KEY,
  BranchAccessOptions,
} from '../decorators/require-branch-access.decorator';
import { AppException } from '../errors/app.exception';
import { AppRequest } from '../types/request.types';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEFAULT_GLOBAL_ROLES: RoleCode[] = ['ADMINISTRATOR', 'ACCOUNTANT'];

@Injectable()
export class BranchScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const options = this.reflector.getAllAndOverride<BranchAccessOptions | undefined>(
      BRANCH_ACCESS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!options) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AppRequest>();
    const user = request.user;
    if (!user) {
      throw new AppException(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', 'Authentication required');
    }

    const container = request[options.source] as Record<string, unknown> | undefined;
    const rawBranchId = container?.[options.field];
    const branchId = typeof rawBranchId === 'string' ? rawBranchId.trim() : '';

    if (!branchId || !UUID_REGEX.test(branchId)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        `Invalid or missing branch identifier '${options.field}'`,
      );
    }

    const globalRoles = options.allowAllBranchesRoles ?? DEFAULT_GLOBAL_ROLES;
    const hasGlobalAccess = user.roles.some((role) => globalRoles.includes(role));
    if (hasGlobalAccess) {
      return true;
    }

    if (!user.branchIds.includes(branchId)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        'BRANCH_ACCESS_DENIED',
        'You are not assigned to access this branch',
        { branchId },
      );
    }

    return true;
  }
}
