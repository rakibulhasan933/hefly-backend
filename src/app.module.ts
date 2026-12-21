import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { createObserveModule } from '@nestjs/observe';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { AbuseModule } from './abuse/abuse.module.js';
import { AiModule } from './ai/ai.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CartModule } from './cart/cart.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { RevalidationModule } from './common/cache/revalidation.module.js';
import { GlobalHttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { HeflyThrottlerGuard } from './common/guards/hefly-throttler.guard.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { validateEnv } from './config/env.js';
import { ContentModule } from './content/content.module.js';
import { CouponsModule } from './coupons/coupons.module.js';
import { CourierModule } from './courier/courier.module.js';
import { CronModule } from './cron/cron.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { DatabaseModule } from './db/database.module.js';
import { HealthModule } from './health/health.module.js';
import { MarketingModule } from './marketing/marketing.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { ReturnsModule } from './returns/returns.module.js';
import { ReviewsModule } from './reviews/reviews.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { UploadsModule } from './uploads/uploads.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ObserveModule.forRoot({
      enabled: process.env.NODE_ENV === 'production',
      appKey: process.env.OBSERVE_APP_KEY ?? '',
      appSecret: process.env.OBSERVE_APP_SECRET ?? '',
      serviceId: 'backend',
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: validateEnv,
    }),
    ...(process.env.VERCEL === '1' ? [] : [ScheduleModule.forRoot()]),
    DatabaseModule,
    RevalidationModule,
    ThrottlerModule.forRoot({
      throttlers: [
        {
          ttl: 60_000,
          limit: 120,
        },
      ],
    }),
    HealthModule,
    SettingsModule,
    AbuseModule,
    NotificationsModule,
    AuthModule,
    CatalogModule,
    ContentModule,
    UploadsModule,
    CartModule,
    CouponsModule,
    CourierModule,
    OrdersModule,
    CustomersModule,
    ReviewsModule,
    ReturnsModule,
    ReportsModule,
    AiModule,
    MarketingModule,
    CronModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: HeflyThrottlerGuard,
    },
    {
      provide: APP_FILTER,
      useClass: GlobalHttpExceptionFilter,
    },
  ],
})
export class AppModule {}
