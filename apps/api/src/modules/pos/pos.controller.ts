import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AppException } from '../../common/errors/app.exception';
import { AppRequest, AuthenticatedUser } from '../../common/types/request.types';
import {
  CloseRegisterSessionDto,
  CreatePosReturnDto,
  CreatePosSaleDto,
  ListPosReturnsQueryDto,
  ListPosSalesQueryDto,
  ListRegisterSessionsQueryDto,
  OpenRegisterSessionDto,
  ReconcileRegisterSessionDto,
  VoidPosSaleDto,
} from './pos.dto';
import { PosService } from './pos.service';

@ApiTags('Physical POS')
@ApiBearerAuth()
@Controller('pos')
export class PosController {
  constructor(private readonly posService: PosService) {}

  @Get('registers')
  @RequirePermissions('pos.sale.read')
  @ApiOperation({ summary: 'List physical POS registers accessible to the current user' })
  listRegisters(@CurrentUser() actor: AuthenticatedUser) {
    return this.posService.listRegisters(actor);
  }

  @Post('register-sessions/open')
  @RequirePermissions('pos.shift.manage_own')
  @Idempotent({ required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Open a cashier register session with opening cash float' })
  openRegisterSession(
    @Body() dto: OpenRegisterSessionDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.posService.openRegisterSession(dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get('register-sessions')
  @RequirePermissions('pos.sale.read')
  @ApiOperation({ summary: 'List register sessions and live cash reconciliation summaries' })
  async listRegisterSessions(
    @Query() query: ListRegisterSessionsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const { items, total } = await this.posService.listRegisterSessions(query, actor);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Get('register-sessions/:sessionId')
  @RequirePermissions('pos.sale.read')
  @ApiOperation({ summary: 'Get register session details and live cash reconciliation' })
  getRegisterSession(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.posService.getRegisterSession(sessionId, actor);
  }

  @Post('register-sessions/:sessionId/close')
  @RequirePermissions('pos.shift.manage_own')
  @ApiOperation({ summary: 'Close a register session with counted cash and compute variance' })
  closeRegisterSession(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() dto: CloseRegisterSessionDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.posService.closeRegisterSession(sessionId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post('register-sessions/:sessionId/reconcile')
  @RequirePermissions('pos.shift.reconcile')
  @ApiOperation({ summary: 'Mark a closed register session as reconciled' })
  reconcileRegisterSession(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() dto: ReconcileRegisterSessionDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.posService.reconcileRegisterSession(sessionId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post('sales')
  @RequirePermissions('pos.sale.create')
  @Idempotent({ required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Execute atomic POS sale checkout with inventory deduction and payments' })
  createSale(
    @Body() dto: CreatePosSaleDto,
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

    return this.posService.createSale(dto, actor, idempotencyKey, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get('sales')
  @RequirePermissions('pos.sale.read')
  @ApiOperation({ summary: 'Search and paginate POS sales' })
  async listSales(
    @Query() query: ListPosSalesQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const { items, total } = await this.posService.listSales(query, actor);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Get('sales/:saleId')
  @RequirePermissions('pos.sale.read')
  @ApiOperation({ summary: 'Get POS sale receipt detail, items, and payments' })
  getSaleDetail(
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.posService.getSaleDetail(saleId, actor);
  }

  @Post('sales/:saleId/receipt/print')
  @RequirePermissions('pos.receipt.reprint')
  @ApiOperation({ summary: 'Reprint a POS sale receipt without duplicating the transaction' })
  reprintReceipt(
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.posService.reprintReceipt(saleId, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post('sales/:saleId/void')
  @RequirePermissions('pos.sale.void')
  @Idempotent({ required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Void a completed POS sale and reverse stock append-only' })
  voidSale(
    @Param('saleId', ParseUUIDPipe) saleId: string,
    @Body() dto: VoidPosSaleDto,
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

    return this.posService.voidSale(saleId, dto, actor, idempotencyKey, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post('returns')
  @RequirePermissions('pos.return.create')
  @Idempotent({ required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Process a POS return or atomic item exchange' })
  createReturn(
    @Body() dto: CreatePosReturnDto,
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

    return this.posService.createReturn(dto, actor, idempotencyKey, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get('returns')
  @RequirePermissions('pos.sale.read')
  @ApiOperation({ summary: 'List POS returns' })
  async listReturns(
    @Query() query: ListPosReturnsQueryDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    const { items, total } = await this.posService.listReturns(query, actor);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }
}
