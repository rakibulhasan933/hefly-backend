import { Module } from '@nestjs/common';
import { HomeCacheService } from '../common/cache/home-cache.service.js';
import { AdminCatalogController } from './admin-catalog.controller.js';
import { CatalogController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';

@Module({
  controllers: [CatalogController, AdminCatalogController],
  providers: [CatalogService, HomeCacheService],
  exports: [CatalogService, HomeCacheService],
})
export class CatalogModule {}
