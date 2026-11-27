import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AppRequest, AuthenticatedUser } from '../../common/types/request.types';
import {
  AssignBarcodeDto,
  BarcodeLabelsQueryDto,
  BarcodeLookupQueryDto,
  GenerateBarcodeDto,
} from './catalog.dto';
import { CatalogService } from './catalog.service';

@ApiTags('Catalog — Barcodes')
@ApiBearerAuth()
@Controller('barcodes')
export class BarcodesController {
  constructor(private readonly catalogService: CatalogService) {}

  @Post()
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Assign an existing manufacturer or internal barcode to a variant' })
  assignBarcode(
    @Body() dto: AssignBarcodeDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.assignBarcode(dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post('generate')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Generate and assign a unique internal barcode (EAN-13 or Code128)' })
  generateBarcode(
    @Body() dto: GenerateBarcodeDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.generateBarcode(dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get('lookup/:code')
  @RequirePermissions('catalog.read')
  @ApiOperation({ summary: 'Exact-match barcode lookup returning variant, tax rate, and optional branch stock' })
  lookupBarcode(
    @Param('code') code: string,
    @Query() query: BarcodeLookupQueryDto,
  ) {
    return this.catalogService.lookupBarcode(code, query.stockLocationId);
  }

  @Get('labels')
  @RequirePermissions('catalog.read')
  @ApiOperation({ summary: 'Get printable barcode label payloads for a list of variants' })
  getBarcodeLabels(@Query() query: BarcodeLabelsQueryDto) {
    return this.catalogService.getBarcodeLabels(query.variantIds);
  }

  @Delete(':barcodeId')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Deactivate an active variant barcode' })
  deactivateBarcode(
    @Param('barcodeId', ParseUUIDPipe) barcodeId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.deactivateBarcode(barcodeId, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }
}
