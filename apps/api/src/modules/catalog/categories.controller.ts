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
  CreateCategoryDto,
  ListCategoriesQueryDto,
  UpdateCategoryDto,
} from './catalog.dto';
import { CatalogService } from './catalog.service';

@ApiTags('Catalog — Categories')
@ApiBearerAuth()
@Controller('categories')
export class CategoriesController {
  constructor(private readonly catalogService: CatalogService) {}

  @Post()
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Create a product category or subcategory' })
  createCategory(
    @Body() dto: CreateCategoryDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.createCategory(dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }

  @Get()
  @RequirePermissions('catalog.read')
  @ApiOperation({ summary: 'List product categories' })
  listCategories(@Query() query: ListCategoriesQueryDto) {
    return this.catalogService.listCategories(query.includeInactive ?? false);
  }

  @Patch(':categoryId')
  @RequirePermissions('catalog.manage')
  @ApiOperation({ summary: 'Update a product category' })
  updateCategory(
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
    @Body() dto: UpdateCategoryDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AppRequest,
  ) {
    return this.catalogService.updateCategory(categoryId, dto, actor, {
      ipAddress: req.ip,
      userAgent: req.header('user-agent'),
      requestId: req.requestId,
    });
  }
}
