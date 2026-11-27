import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ROLE_CODES, RoleCode } from '@pos/shared';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

export class AssignBranchDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  stockLocationId!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  canOperatePos?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  canManageInventory?: boolean;

  @ApiPropertyOptional({ default: 0, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  maxDiscountPercent?: number;
}

export class CreateStaffUserDto {
  @ApiProperty({ example: 'manager.br1@pos.local' })
  @IsEmail()
  email!: string;

  @ApiPropertyOptional({ example: 'manager_br1' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  username?: string;

  @ApiProperty({ minLength: 8, example: 'StrongPass123!' })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiProperty({ example: 'Branch One Manager' })
  @IsString()
  @MinLength(1)
  fullName!: string;

  @ApiPropertyOptional({ example: '+15550101001' })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiProperty({ enum: ROLE_CODES, isArray: true, example: ['BRANCH_MANAGER'] })
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(ROLE_CODES, { each: true })
  roleCodes!: RoleCode[];

  @ApiPropertyOptional({ type: [AssignBranchDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AssignBranchDto)
  branchAssignments?: AssignBranchDto[];
}

export class AssignRoleDto {
  @ApiProperty({ enum: ROLE_CODES })
  @IsIn(ROLE_CODES)
  roleCode!: RoleCode;
}

export class ListAuditEventsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  entityType?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  entityId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  action?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  actorUserId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  stockLocationId?: string;
}
