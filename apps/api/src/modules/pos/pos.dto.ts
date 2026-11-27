import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  POS_PAYMENT_METHODS,
  PosPaymentMethod,
  REFUND_METHODS,
  RESTOCK_DISPOSITIONS,
  RETURN_CONDITIONS,
  RefundMethod,
  RestockDisposition,
  ReturnCondition,
} from '@pos/shared';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

export class OpenRegisterSessionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  registerId!: string;

  @ApiProperty({ minimum: 0, example: 200.0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  openingCashAmount!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

export class CloseRegisterSessionDto {
  @ApiProperty({ minimum: 0, example: 311.0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  closingCashAmount!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

export class ReconcileRegisterSessionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

export class ListRegisterSessionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  stockLocationId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  registerId?: string;

  @ApiPropertyOptional({ enum: ['OPEN', 'CLOSED', 'RECONCILED'] })
  @IsOptional()
  @IsIn(['OPEN', 'CLOSED', 'RECONCILED'])
  status?: 'OPEN' | 'CLOSED' | 'RECONCILED';
}

export class PosSaleItemInputDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  variantId!: string;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  scannedBarcode?: string;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  discountAmount?: number;
}

export class PosPaymentInputDto {
  @ApiProperty({ enum: POS_PAYMENT_METHODS })
  @IsIn(POS_PAYMENT_METHODS)
  paymentMethod!: PosPaymentMethod;

  @ApiProperty({ minimum: 0.01 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  amount!: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  tenderedAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  providerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cardBrand?: string;

  @ApiPropertyOptional({ example: '4242' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}$/)
  cardLast4?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  authorizationCode?: string;
}

export class PosCustomerContactDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  phone?: string;
}

export class CreatePosSaleDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  registerSessionId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ type: PosCustomerContactDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PosCustomerContactDto)
  customerContact?: PosCustomerContactDto;

  @ApiProperty({ type: [PosSaleItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PosSaleItemInputDto)
  items!: PosSaleItemInputDto[];

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  orderDiscountAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  discountReason?: string;

  @ApiProperty({ type: [PosPaymentInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PosPaymentInputDto)
  payments!: PosPaymentInputDto[];
}

export class ListPosSalesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  stockLocationId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  registerSessionId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  receiptNumber?: string;

  @ApiPropertyOptional({ enum: ['COMPLETED', 'VOIDED', 'PARTIALLY_RETURNED', 'RETURNED'] })
  @IsOptional()
  @IsIn(['COMPLETED', 'VOIDED', 'PARTIALLY_RETURNED', 'RETURNED'])
  status?: 'COMPLETED' | 'VOIDED' | 'PARTIALLY_RETURNED' | 'RETURNED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  to?: string;
}

export class VoidPosSaleDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  reason!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  registerSessionId?: string;
}

export class PosReturnItemInputDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  posSaleItemId!: string;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiProperty({ enum: RETURN_CONDITIONS })
  @IsIn(RETURN_CONDITIONS)
  itemCondition!: ReturnCondition;

  @ApiProperty({ enum: RESTOCK_DISPOSITIONS })
  @IsIn(RESTOCK_DISPOSITIONS)
  restockDisposition!: RestockDisposition;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

export class PosExchangeInputDto {
  @ApiProperty({ type: [PosSaleItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PosSaleItemInputDto)
  items!: PosSaleItemInputDto[];

  @ApiPropertyOptional({ type: [PosPaymentInputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PosPaymentInputDto)
  payments?: PosPaymentInputDto[];

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  orderDiscountAmount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  discountReason?: string;
}

export class CreatePosReturnDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  posSaleId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  registerSessionId?: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  reason!: string;

  @ApiProperty({ enum: REFUND_METHODS })
  @IsIn(REFUND_METHODS)
  refundMethod!: RefundMethod;

  @ApiProperty({ type: [PosReturnItemInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PosReturnItemInputDto)
  items!: PosReturnItemInputDto[];

  @ApiPropertyOptional({ type: PosExchangeInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PosExchangeInputDto)
  exchange?: PosExchangeInputDto;
}

export class ListPosReturnsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  stockLocationId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  posSaleId?: string;

  @ApiPropertyOptional({ enum: ['REQUESTED', 'APPROVED', 'RECEIVED', 'COMPLETED', 'REJECTED'] })
  @IsOptional()
  @IsIn(['REQUESTED', 'APPROVED', 'RECEIVED', 'COMPLETED', 'REJECTED'])
  status?: string;
}
