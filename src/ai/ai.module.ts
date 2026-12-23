import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { AdminAiController } from './admin-ai.controller.js';
import { AdminAiService } from './admin-ai.service.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';

@Module({
  imports: [CatalogModule, SettingsModule],
  controllers: [AiController, AdminAiController],
  providers: [AiService, AdminAiService],
  exports: [AiService, AdminAiService],
})
export class AiModule {}
