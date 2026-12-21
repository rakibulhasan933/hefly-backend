import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import type { Request, Response } from 'express';
import { AbuseService } from '../abuse/abuse.service.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { RequireUserType } from '../common/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { getClientIp, signFormTimestamp } from '../common/utils/security.js';
import type { AppEnv } from '../config/env.js';
import {
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshTokenSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  type ForgotPasswordDto,
  type LoginDto,
  type LogoutDto,
  type RefreshTokenDto,
  type RegisterDto,
  type ResendVerificationDto,
  type ResetPasswordDto,
  type VerifyEmailDto,
} from './auth.schemas.js';
import { AuthService } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly abuseService: AbuseService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  @Public()
  @Get('form-token')
  getFormToken() {
    const secret =
      this.config.get('FORM_TOKEN_SECRET', { infer: true }) ||
      'dev-ephemeral-form-token-secret';
    return { formToken: signFormTimestamp(secret) };
  }

  @Public()
  @Throttle({ default: { ttl: 3_600_000, limit: 10 } })
  @Post('register')
  @HttpCode(200)
  async register(
    @Body(new ZodValidationPipe(registerSchema)) body: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ip = getClientIp(
      req,
      this.config.get('SHOP_PROXY_SHARED_SECRET', { infer: true }),
    );
    await this.abuseService.consumeRateBucket({
      key: `auth:register:email:${body.email}`,
      limit: 3,
      windowMs: 3_600_000,
      route: '/api/v1/auth/register',
      res,
    });
    return this.authService.registerCustomer(body, ip);
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('verify-email')
  @HttpCode(200)
  verifyEmail(
    @Body(new ZodValidationPipe(verifyEmailSchema)) body: VerifyEmailDto,
  ) {
    return this.authService.verifyCustomerEmail(body);
  }

  @Public()
  @Throttle({ default: { ttl: 3_600_000, limit: 10 } })
  @Post('resend-verification')
  @HttpCode(200)
  async resendVerification(
    @Body(new ZodValidationPipe(resendVerificationSchema))
    body: ResendVerificationDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.abuseService.consumeRateBucket({
      key: `auth:resend:email:${body.email}`,
      limit: 3,
      windowMs: 3_600_000,
      route: '/api/v1/auth/resend-verification',
      res,
    });
    return this.authService.resendVerification(body);
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('login')
  @HttpCode(200)
  login(@Body(new ZodValidationPipe(loginSchema)) body: LoginDto) {
    return this.authService.loginCustomer(body);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(
    @Body(new ZodValidationPipe(refreshTokenSchema)) body: RefreshTokenDto,
  ) {
    return this.authService.refresh(body, 'customer');
  }

  @RequireUserType('customer')
  @Post('logout')
  @HttpCode(200)
  logout(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(logoutSchema)) body: LogoutDto,
  ) {
    return this.authService.logout({
      userId: user.id,
      userType: 'customer',
      refreshToken: body.refreshToken,
    });
  }

  @Public()
  @Throttle({ default: { ttl: 3_600_000, limit: 10 } })
  @Post('forgot-password')
  @HttpCode(200)
  async forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordSchema)) body: ForgotPasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.abuseService.consumeRateBucket({
      key: `auth:forgot:email:${body.email}`,
      limit: 3,
      windowMs: 3_600_000,
      route: '/api/v1/auth/forgot-password',
      res,
    });
    return this.authService.forgotPassword(body);
  }

  @Public()
  @Throttle({ default: { ttl: 3_600_000, limit: 10 } })
  @Post('reset-password')
  @HttpCode(200)
  resetPassword(
    @Body(new ZodValidationPipe(resetPasswordSchema)) body: ResetPasswordDto,
  ) {
    return this.authService.resetPassword(body);
  }
}
