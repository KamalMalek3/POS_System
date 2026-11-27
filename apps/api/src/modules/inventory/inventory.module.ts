import { Module } from '@nestjs/common';
import { InventoryEngineService } from './inventory-engine.service';
import { InventoryController } from './inventory.controller';
import { InventoryRepository } from './inventory.repository';
import { InventoryService } from './inventory.service';

@Module({
  controllers: [InventoryController],
  providers: [InventoryEngineService, InventoryRepository, InventoryService],
  exports: [InventoryEngineService, InventoryRepository, InventoryService],
})
export class InventoryModule {}
