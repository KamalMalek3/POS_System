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
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AppRequest, AuthenticatedUser } from '../../common/types/request.types';
import {
  AddProductImageDto,
  CreateProductDto,
  CreateVariantDto,
  CreateVariantMatrixDto,
  ListProductsQueryDto,
  UpdateProductDto,
} from './catalog.dto';
import { CatalogService } from './catalog.service';

@ApiTags('Catalog — Products')
@ApiBearerAuth()
@Controller('products')
export class ProductsController {
  constructor(private readonly catalogService: CatalogService) {}

  @Post()
  @RequirePermissions('catalog.manage')
  @Idempotent({ required: false })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Create a catalog product' })
  createProduct(
    @Body() dto: CreateProductDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.createProduct(dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get()
  @RequirePermissions('catalog.read')
  @ApiOperation({ summary: 'Search and paginate products' })
  async listProducts(@Query() query: ListProductsQueryDto) {
    const { items, total } = await this.catalogService.listProducts(query);
    return {
      items,
      pagination: query.toMeta(total),
    };
  }

  @Get(':productId')
  @RequirePermissions('catalog.read')
  @ApiOperation({ summary: 'Get product details with variants, barcodes, and images' })
  getProductDetail(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.catalogService.getProductDetail(productId);
  }

  @Patch(':productId')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Update a catalog product' })
  updateProduct(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: UpdateProductDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.updateProduct(productId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post(':productId/images')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Attach an image to a product or specific variant' })
  addProductImage(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: AddProductImageDto,
  ) {
    return this.catalogService.addProductImage(productId, dto);
  }

  @Post(':productId/variants')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Create a single product variant (with optional initial barcode)' })
  createVariant(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: CreateVariantDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.createVariant(productId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Post(':productId/variants/matrix')
  @RequirePermissions('catalog.manage')
  @Idempotent({ required: false })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Bulk-create a size x color matrix of product variants' })
  createVariantMatrix(
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: CreateVariantMatrixDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.createVariantMatrix(productId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }
}
