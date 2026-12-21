import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { RequireUserType } from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  loginSchema,
  logoutSchema,
  refreshTokenSchema,
  type LoginDto,
  type LogoutDto,
  type RefreshTokenDto,
} from './auth.schemas.js';
import { AuthService } from './auth.service.js';

@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('login')
  @HttpCode(200)
  login(@Body(new ZodValidationPipe(loginSchema)) body: LoginDto) {
    return this.authService.loginAdmin(body);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(
    @Body(new ZodValidationPipe(refreshTokenSchema)) body: RefreshTokenDto,
  ) {
    return this.authService.refresh(body, 'admin');
  }

  @RequireUserType('admin')
  @Post('logout')
  @HttpCode(200)
  logout(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(logoutSchema)) body: LogoutDto,
  ) {
    return this.authService.logout({
      userId: user.id,
      userType: 'admin',
      refreshToken: body.refreshToken,
    });
  }

  @RequireUserType('admin')
  @Get('me')
  me(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }
}
