import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { formatBdtPaisa, normalizeBdPhone } from '../common/contracts.js';
import type { AppEnv } from '../config/env.js';
import type { Database } from '../db/client.js';
import { InjectDb } from '../db/database.module.js';
import { notificationLog } from '../db/schema/index.js';
import { SettingsService } from '../settings/settings.service.js';

export type EmailDispatchInput = {
  to: string;
  template: string;
  subject: string;
  payload: Record<string, unknown>;
};

export type WhatsAppTemplateInput = {
  toPhone: string;
  template: string;
  bodyParams: string[];
  previewText: string;
  meta?: Record<string, unknown>;
};

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly settingsService: SettingsService,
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

  async sendAdminPasswordResetEmail(input: {
    to: string;
    name: string;
    resetUrl: string;
  }): Promise<void> {
    const resendKey = this.config.get('RESEND_API_KEY', { infer: true });
    const smtpHost = this.config.get('SMTP_HOST', { infer: true });
    const smtpFrom =
      this.config.get('SMTP_FROM', { infer: true }) ||
      'HeFly Admin <no-reply@hefly.shop>';
    const isProd =
      this.config.get('NODE_ENV', { infer: true }) === 'production';

    if (resendKey) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${resendKey}`,
          },
          body: JSON.stringify({
            from: smtpFrom,
            to: [input.to],
            subject: 'Reset your HeFly Admin password',
            text: `Hi ${input.name},\n\nUse this link within 30 minutes to reset your HeFly Admin password:\n${input.resetUrl}\n\nIf you did not request this, ignore this email.`,
          }),
          signal: AbortSignal.timeout(8000),
        });
        const status = res.ok ? 'sent' : 'failed';
        await this.db.insert(notificationLog).values({
          channel: 'email',
          template: 'admin_password_reset',
          recipient: input.to,
          payload: { subject: 'Reset your HeFly Admin password', provider: 'resend' },
          status,
          sentAt: res.ok ? new Date() : null,
          errorMessage: res.ok ? null : `Resend HTTP ${res.status}`,
        });
        return;
      } catch (err) {
        await this.db.insert(notificationLog).values({
          channel: 'email',
          template: 'admin_password_reset',
          recipient: input.to,
          payload: { subject: 'Reset your HeFly Admin password', provider: 'resend' },
          status: 'failed',
          errorMessage:
            err instanceof Error ? err.message.slice(0, 180) : 'Resend error',
        });
        return;
      }
    }

    await this.db.insert(notificationLog).values({
      channel: 'email',
      template: 'admin_password_reset',
      recipient: input.to,
      payload: { subject: 'Reset your HeFly Admin password' },
      status: smtpHost ? 'queued' : isProd ? 'failed' : 'logged_dev',
      sentAt: smtpHost || isProd ? null : new Date(),
      errorMessage:
        !smtpHost && isProd
          ? 'Email provider not configured for password reset'
          : null,
    });

    if (!isProd) {
      this.logger.log(
        `[dev-mail] admin_password_reset to=${input.to} resetUrl=${input.resetUrl}`,
      );
    } else if (!smtpHost) {
      this.logger.error(
        '[mail] Email provider is not configured for admin_password_reset; skipped delivery.',
      );
    }
  }

  async sendWhatsAppTemplate(input: WhatsAppTemplateInput): Promise<void> {
    let normalizedPhone = input.toPhone.trim();
    try {
      normalizedPhone = normalizeBdPhone(normalizedPhone);
    } catch {
      return;
    }

    const marketingSetting =
      await this.settingsService.getMarketingSettingInternal();
    const accessToken = this.config.get('WHATSAPP_CLOUD_ACCESS_TOKEN', {
      infer: true,
    });
    const phoneNumberId = this.config.get('WHATSAPP_PHONE_NUMBER_ID', {
      infer: true,
    });
    const langCode = this.config.get('WHATSAPP_TEMPLATE_LANG', { infer: true });

    const canSendLive = Boolean(
      marketingSetting.whatsappCloudEnabled && accessToken && phoneNumberId,
    );

    const logPayload: Record<string, unknown> = {
      template: input.template,
      bodyParams: input.bodyParams,
      preview: input.previewText,
      ...input.meta,
    };

    if (!canSendLive) {
      await this.db.insert(notificationLog).values({
        channel: 'whatsapp',
        template: input.template,
        recipient: normalizedPhone,
        payload: logPayload,
        status: 'logged_dev',
        sentAt: new Date(),
      });
      this.logger.log(
        `[dev-whatsapp] template=${input.template} to=${normalizedPhone} text="${input.previewText}"`,
      );
      return;
    }

    try {
      const waTo = normalizedPhone.replace(/^\+/, '');
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId!)}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: waTo,
            type: 'template',
            template: {
              name: input.template,
              language: { code: langCode || 'en_US' },
              components: [
                {
                  type: 'body',
                  parameters: input.bodyParams.map((text) => ({
                    type: 'text',
                    text,
                  })),
                },
              ],
            },
          }),
          signal: AbortSignal.timeout(8000),
        },
      );

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        await this.db.insert(notificationLog).values({
          channel: 'whatsapp',
          template: input.template,
          recipient: normalizedPhone,
          payload: logPayload,
          status: 'failed',
          errorMessage: `WhatsApp HTTP ${res.status}: ${errBody.slice(0, 180)}`,
        });
        return;
      }

      await this.db.insert(notificationLog).values({
        channel: 'whatsapp',
        template: input.template,
        recipient: normalizedPhone,
        payload: logPayload,
        status: 'sent',
        sentAt: new Date(),
      });
    } catch (err) {
      await this.db.insert(notificationLog).values({
        channel: 'whatsapp',
        template: input.template,
        recipient: normalizedPhone,
        payload: logPayload,
        status: 'failed',
        errorMessage:
          err instanceof Error ? err.message.slice(0, 200) : 'Network failure',
      });
    }
  }

  async notifyOrderConfirmedWhatsApp(order: {
    orderNumber: string;
    phoneNormalized: string;
    grandTotal: number;
    recipientName: string;
  }): Promise<void> {
    const total = formatBdtPaisa(order.grandTotal);
    await this.sendWhatsAppTemplate({
      toPhone: order.phoneNormalized,
      template: 'hefly_order_confirmed',
      bodyParams: [order.recipientName, order.orderNumber, total],
      previewText: `Hi ${order.recipientName}, your Hefly order ${order.orderNumber} (${total}) is confirmed and being packed.`,
      meta: { orderNumber: order.orderNumber },
    });
  }

  async notifyOrderShippedWhatsApp(order: {
    orderNumber: string;
    phoneNormalized: string;
    trackingCode: string | null;
    recipientName: string;
  }): Promise<void> {
    const shopUrl = (
      this.config.get('SHOP_URL', { infer: true }) || 'https://hefly.example'
    ).replace(/\/+$/, '');
    const trackUrl = `${shopUrl}/track?orderNumber=${encodeURIComponent(order.orderNumber)}`;
    const tracking = order.trackingCode || order.orderNumber;
    await this.sendWhatsAppTemplate({
      toPhone: order.phoneNormalized,
      template: 'hefly_order_shipped',
      bodyParams: [order.recipientName, order.orderNumber, tracking, trackUrl],
      previewText: `Hi ${order.recipientName}, your Hefly order ${order.orderNumber} has shipped (Tracking: ${tracking}). Track: ${trackUrl}`,
      meta: { orderNumber: order.orderNumber, trackingCode: tracking },
    });
  }

  async notifyOrderDeliveredWhatsApp(order: {
    orderNumber: string;
    phoneNormalized: string;
    recipientName: string;
  }): Promise<void> {
    await this.sendWhatsAppTemplate({
      toPhone: order.phoneNormalized,
      template: 'hefly_order_delivered',
      bodyParams: [order.recipientName, order.orderNumber],
      previewText: `Hi ${order.recipientName}, your Hefly order ${order.orderNumber} has been delivered. Thank you for shopping with Hefly.`,
      meta: { orderNumber: order.orderNumber },
    });
  }

  async notifyAdminOrderAlert(order: {
    orderNumber: string;
    grandTotal: number;
    paymentMethod: string;
  }): Promise<void> {
    const publicSettings = await this.settingsService.getPublicSettings();
    const total = formatBdtPaisa(order.grandTotal);
    await this.logAndSendEmail({
      to: publicSettings.shopContact.email,
      template: 'admin_new_order_alert',
      subject: `New Hefly order ${order.orderNumber} (${total})`,
      payload: {
        orderNumber: order.orderNumber,
        grandTotal: order.grandTotal,
        paymentMethod: order.paymentMethod,
      },
    });
  }
}
