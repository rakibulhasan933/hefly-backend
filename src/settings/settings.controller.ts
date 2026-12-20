import { Body, Controller, Get, Header, Patch } from '@nestjs/common';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import {
  RequireAdminRoles,
  RequireUserType,
} from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  updateSettingsSchema,
  type UpdateSettingsDto,
} from './settings.schemas.js';
import { SettingsService } from './settings.service.js';

@Controller()
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Public()
  @Get('settings/public')
  @Header('Cache-Control', 'public, max-age=30, stale-while-revalidate=60')
  getPublicSettings() {
    return this.settingsService.getPublicSettings();
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Get('admin/settings')
  getAdminSettings() {
    return this.settingsService.getAllSettings();
  }

  @RequireUserType('admin')
  @RequireAdminRoles('owner', 'manager')
  @Patch('admin/settings')
  updateAdminSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateSettingsSchema)) body: UpdateSettingsDto,
  ) {
    return this.settingsService.updateSettings(user.id, body);
  }
}
