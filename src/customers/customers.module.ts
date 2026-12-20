import { Module } from '@nestjs/common';
import { CartModule } from '../cart/cart.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import {
  AccountController,
  AdminCustomersController,
} from './customers.controller.js';
import { CustomersService } from './customers.service.js';

@Module({
  imports: [CartModule, CatalogModule],
  controllers: [AccountController, AdminCustomersController],
  providers: [CustomersService],
  exports: [CustomersService],
})
export class CustomersModule {}
