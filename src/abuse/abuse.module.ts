import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { AbuseController } from './abuse.controller.js';
import { AbuseService } from './abuse.service.js';
import { AdminBlocklistController } from './admin-blocklist.controller.js';

@Module({
  imports: [SettingsModule],
  controllers: [AbuseController, AdminBlocklistController],
  providers: [AbuseService],
  exports: [AbuseService],
})
export class AbuseModule {}
