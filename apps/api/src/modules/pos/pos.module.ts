import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module';
import { InventoryModule } from '../inventory/inventory.module';
import { PosController } from './pos.controller';
import { PosRepository } from './pos.repository';
import { PosService } from './pos.service';

@Module({
  imports: [InventoryModule, CustomersModule],
  controllers: [PosController],
  providers: [PosRepository, PosService],
  exports: [PosService],
})
export class PosModule {}
