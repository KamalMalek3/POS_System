import { SetMetadata } from '@nestjs/common';
import { RoleCode } from '@pos/shared';

export interface BranchAccessOptions {
  source: 'params' | 'body' | 'query';
  field: string;
  allowAllBranchesRoles?: RoleCode[];
}

export const BRANCH_ACCESS_KEY = 'branchAccessOptions';
export const RequireBranchAccess = (options: BranchAccessOptions) =>
  SetMetadata(BRANCH_ACCESS_KEY, options);
