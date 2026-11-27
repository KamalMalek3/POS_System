import { Module } from '@nestjs/common';
import { BarcodesController } from './barcodes.controller';
import { CatalogRepository } from './catalog.repository';
import { CatalogService } from './catalog.service';
import { CategoriesController } from './categories.controller';
import { ProductsController } from './products.controller';
import { VariantsController } from './variants.controller';

@Module({
  controllers: [
    CategoriesController,
    ProductsController,
    VariantsController,
    BarcodesController,
  ],
  providers: [CatalogRepository, CatalogService],
  exports: [CatalogRepository, CatalogService],
})
export class CatalogModule {}
