import { Module } from '@nestjs/common';
import { AbuseModule } from '../abuse/abuse.module.js';
import { CourierModule } from '../courier/courier.module.js';
import { CouponsModule } from '../coupons/coupons.module.js';
import { MarketingModule } from '../marketing/marketing.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { AdminFulfillmentController } from './admin-fulfillment.controller.js';
import { AdminOrdersController } from './admin-orders.controller.js';
import { CourierWebhookController } from './courier-webhook.controller.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';

@Module({
  imports: [
    AbuseModule,
    SettingsModule,
    CouponsModule,
    CourierModule,
    MarketingModule,
    NotificationsModule,
  ],
  controllers: [
    OrdersController,
    AdminOrdersController,
    AdminFulfillmentController,
    CourierWebhookController,
  ],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
