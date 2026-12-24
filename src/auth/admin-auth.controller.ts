import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { RequireUserType } from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  adminChangePasswordSchema,
  adminForgotPasswordSchema,
  adminResetPasswordSchema,
  adminResetPasswordVerifyQuerySchema,
  loginSchema,
  logoutSchema,
  refreshTokenSchema,
  type AdminChangePasswordDto,
  type AdminForgotPasswordDto,
  type AdminResetPasswordDto,
  type AdminResetPasswordVerifyQueryDto,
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
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('forgot-password')
  @HttpCode(200)
  forgotPassword(
    @Body(new ZodValidationPipe(adminForgotPasswordSchema))
    body: AdminForgotPasswordDto,
  ) {
    return this.authService.requestAdminPasswordReset(body);
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  @Get('reset-password/verify')
  verifyResetToken(
    @Query(new ZodValidationPipe(adminResetPasswordVerifyQuerySchema))
    query: AdminResetPasswordVerifyQueryDto,
  ) {
    return this.authService.verifyAdminResetToken(query.token);
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('reset-password')
  @HttpCode(200)
  resetPassword(
    @Body(new ZodValidationPipe(adminResetPasswordSchema))
    body: AdminResetPasswordDto,
  ) {
    return this.authService.resetAdminPassword(body);
  }

  @RequireUserType('admin')
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('change-password')
  @HttpCode(200)
  changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(adminChangePasswordSchema))
    body: AdminChangePasswordDto,
  ) {
    return this.authService.changeAdminPassword(user.id, body);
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
