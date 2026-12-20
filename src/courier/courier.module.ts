import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env.js';
import type { CourierProvider } from './courier.adapter.js';
import { SteadfastCourierAdapter } from './steadfast-courier.adapter.js';

export const COURIER_PROVIDER = Symbol('COURIER_PROVIDER');

@Module({
  providers: [
    SteadfastCourierAdapter,
    {
      provide: COURIER_PROVIDER,
      inject: [ConfigService, SteadfastCourierAdapter],
      useFactory: (
        _config: ConfigService<AppEnv, true>,
        steadfast: SteadfastCourierAdapter,
      ): CourierProvider => {
        // Adapter pattern allows swapping Pathao/RedX here later
        return steadfast;
      },
    },
  ],
  exports: [COURIER_PROVIDER, SteadfastCourierAdapter],
})
export class CourierModule {}
