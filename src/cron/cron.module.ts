import { Module } from '@nestjs/common';
import { AbuseModule } from '../abuse/abuse.module.js';
import { MarketingModule } from '../marketing/marketing.module.js';
import { CronController } from './cron.controller.js';

@Module({
  imports: [AbuseModule, MarketingModule],
  controllers: [CronController],
})
export class CronModule {}
