import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequireBranchAccess } from '../../common/decorators/require-branch-access.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AppException } from '../../common/errors/app.exception';
import { AppRequest, AuthenticatedUser } from '../../common/types/request.types';
import {
  CreateStockAdjustmentDto,
  CreateStockReceiptDto,
  ListAdjustmentsQueryDto,
  ListBalancesQueryDto,
  ListMovementsQueryDto,
  ListReceiptsQueryDto,
  RejectStockAdjustmentDto,
  UpdateLocationOnlineConfigDto,
} from './inventory.dto';
import { InventoryService } from './inventory.service';

@ApiTags('Inventory Engine')
@ApiBearerAuth()
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get('balances')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'Query branch-level variant inventory balances and valuation' })
  async listBalances(
    @Query() query: ListBalancesQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const { items, total } = await this.inventoryService.listBalances(query, actor);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Get('variants/:variantId/availability')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'Cross-branch stock lookup for a single product variant' })
  getVariantAvailability(@Param('variantId', ParseUUIDPipe) variantId: string) {
    return this.inventoryService.getVariantAvailabilityAcrossBranches(variantId);
  }

  @Get('movements')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'Query the append-only inventory movement ledger' })
  async listMovements(
    @Query() query: ListMovementsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const { items, total } = await this.inventoryService.listMovements(query, actor);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Post('receipts')
  @RequirePermissions('inventory.receive')
  @RequireBranchAccess({ source: 'body', field: 'stockLocationId' })
  @Idempotent({ required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Post opening balance or supplier receiving into branch inventory' })
  postReceipt(
    @Body() dto: CreateStockReceiptDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    const idempotencyKey = req.header('idempotency-key')?.trim();
    if (!idempotencyKey) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header is required',
      );
    }
    return this.inventoryService.postStockReceipt(dto, actor, idempotencyKey, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get('receipts')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'List stock receipts' })
  async listReceipts(
    @Query() query: ListReceiptsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const { items, total } = await this.inventoryService.listReceipts(query, actor);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Get('receipts/:receiptId')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'Get stock receipt detail with line items' })
  getReceiptDetail(
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.inventoryService.getReceiptDetail(receiptId, actor);
  }

  @Post('adjustments')
  @RequirePermissions('inventory.adjust.request')
  @RequireBranchAccess({ source: 'body', field: 'stockLocationId' })
  @Idempotent({ required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Request a manual or damaged stock adjustment (pending approval)' })
  createAdjustment(
    @Body() dto: CreateStockAdjustmentDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    const idempotencyKey = req.header('idempotency-key')?.trim();
    if (!idempotencyKey) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header is required',
      );
    }
    return this.inventoryService.createStockAdjustment(dto, actor, idempotencyKey, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get('adjustments')
  @RequirePermissions('inventory.read')
  @ApiOperation({ summary: 'List stock adjustment requests' })
  async listAdjustments(
    @Query() query: ListAdjustmentsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const { items, total } = await this.inventoryService.listAdjustments(query, actor);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Post('adjustments/:adjustmentId/approve')
  @RequirePermissions('inventory.adjust.approve')
  @Idempotent({ required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Approve and atomically post a pending stock adjustment' })
  approveAdjustment(
    @Param('adjustmentId', ParseUUIDPipe) adjustmentId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    const idempotencyKey = req.header('idempotency-key')?.trim();
    if (!idempotencyKey) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key header is required',
      );
    }
    return this.inventoryService.approveStockAdjustment(adjustmentId, actor, idempotencyKey, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post('adjustments/:adjustmentId/reject')
  @RequirePermissions('inventory.adjust.approve')
  @ApiOperation({ summary: 'Reject a pending stock adjustment' })
  rejectAdjustment(
    @Param('adjustmentId', ParseUUIDPipe) adjustmentId: string,
    @Body() dto: RejectStockAdjustmentDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.inventoryService.rejectStockAdjustment(adjustmentId, dto.reason, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Patch('locations/:locationId')
  @RequirePermissions('online_publishing.manage')
  @ApiOperation({ summary: 'Configure branch online fulfillment eligibility and allocation priority' })
  updateLocationOnlineConfig(
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @Body() dto: UpdateLocationOnlineConfigDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.inventoryService.updateLocationOnlineConfig(locationId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }
}
