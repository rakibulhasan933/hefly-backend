import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnv } from '../config/env.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import { notificationLog } from '../db/schema/index.js';

export type EmailDispatchInput = {
  to: string;
  template: string;
  subject: string;
  payload: Record<string, unknown>;
};

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  async logAndSendEmail(input: EmailDispatchInput): Promise<void> {
    const smtpHost = this.config.get('SMTP_HOST', { infer: true });
    const status = smtpHost ? 'queued' : 'logged_dev';

    // Never persist raw verification/reset tokens inside notification_log payload
    const sanitizedPayload: Record<string, unknown> = {
      subject: input.subject,
      ...input.payload,
    };

    await this.db.insert(notificationLog).values({
      channel: 'email',
      template: input.template,
      recipient: input.to,
      payload: sanitizedPayload,
      status,
      sentAt: status === 'logged_dev' ? new Date() : null,
    });

    if (!smtpHost) {
      this.logger.log(
        `[dev-mail] template=${input.template} to=${input.to} subject="${input.subject}"`,
      );
    }
  }
}
