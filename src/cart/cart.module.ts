import { Module } from '@nestjs/common';
import { AbuseModule } from '../abuse/abuse.module.js';
import { MarketingModule } from '../marketing/marketing.module.js';
import { CartController } from './cart.controller.js';
import { CartService } from './cart.service.js';

@Module({
  imports: [AbuseModule, MarketingModule],
  controllers: [CartController],
  providers: [CartService],
  exports: [CartService],
})
export class CartModule {}
