import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AppRequest, AuthenticatedUser } from '../../common/types/request.types';
import {
  CreateVariantPriceDto,
  ListVariantsQueryDto,
  UpdateVariantDto,
} from './catalog.dto';
import { CatalogService } from './catalog.service';

@ApiTags('Catalog — Variants')
@ApiBearerAuth()
@Controller('variants')
export class VariantsController {
  constructor(private readonly catalogService: CatalogService) {}

  @Get()
  @RequirePermissions('catalog.read')
  @ApiOperation({ summary: 'Search variants with optional branch available quantity' })
  async listVariants(@Query() query: ListVariantsQueryDto) {
    const { items, total } = await this.catalogService.listVariants(query);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Get(':variantId')
  @RequirePermissions('catalog.read')
  @ApiOperation({ summary: 'Get variant details and barcodes' })
  getVariantDetail(@Param('variantId', ParseUUIDPipe) variantId: string) {
    return this.catalogService.getVariantDetail(variantId);
  }

  @Patch(':variantId')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Update variant pricing, tax override, or status' })
  updateVariant(
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: UpdateVariantDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.updateVariant(variantId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post(':variantId/prices')
  @RequirePermissions('pricing.manage')
  @ApiOperation({ summary: 'Create a channel-specific or scheduled price entry for a variant' })
  createVariantPrice(
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: CreateVariantPriceDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.catalogService.createVariantPrice(variantId, dto, actor);
  }
}
