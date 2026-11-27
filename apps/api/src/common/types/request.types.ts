import { PermissionCode, RoleCode, UserType } from '@pos/shared';
import { Request } from 'express';

export interface AuthenticatedBranchAssignment {
  stockLocationId: string;
  code: string;
  name: string;
  isPrimary: boolean;
  canOperatePos: boolean;
  canManageInventory: boolean;
  maxDiscountPercent: number;
}

export interface AuthenticatedUser {
  id: string;
  sessionId: string;
  email: string;
  username: string | null;
  fullName: string;
  userType: UserType;
  roles: RoleCode[];
  permissions: PermissionCode[];
  branchIds: string[];
  branchAssignments: AuthenticatedBranchAssignment[];
}

export interface AppRequest extends Request {
  requestId: string;
  user?: AuthenticatedUser;
}
