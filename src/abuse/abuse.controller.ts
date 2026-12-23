import { Controller, Get } from '@nestjs/common';
import { Throttle } from '../common/guards/hefly-throttler.guard.js';
import { Public } from '../common/decorators/public.decorator.js';
import { signCheckoutToken } from '../common/utils/security.js';
import { AbuseService } from './abuse.service.js';

@Controller('abuse')
export class AbuseController {
  constructor(private readonly abuseService: AbuseService) {}

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('checkout-token')
  issueCheckoutToken() {
    const issuedAt = Date.now();
    const formToken = signCheckoutToken(
      this.abuseService.getFormSecret(),
      issuedAt,
    );
    return { formToken, issuedAt };
  }
}
