import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { NotificationsService } from './notifications.service.js';

@Module({
  imports: [SettingsModule],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
