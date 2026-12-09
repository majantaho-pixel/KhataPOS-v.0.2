import type { ProviderReadiness, ServerConfig } from '../config.ts';
import type { OtpPurpose } from '../db/types.ts';

export interface SmsDispatchResult {
  delivery: 'twilio' | 'webhook';
  providerMessageId?: string;
}

export interface SmsProvider {
  isConfigured(): boolean;
  getReadiness(): ProviderReadiness;
  sendOtp(phoneE164: string, otp: string, purpose: OtpPurpose): Promise<SmsDispatchResult>;
}

export class ConfiguredSmsProvider implements SmsProvider {
  private readonly config: ServerConfig;

  constructor(config: ServerConfig) {
    this.config = config;
  }

  isConfigured(): boolean {
    return Boolean(this.config.twilio || this.config.smsWebhook);
  }

  getReadiness(): ProviderReadiness {
    if (this.config.twilio) {
      return {
        state: 'CONFIGURED',
        backend: 'twilio',
        detail: 'Twilio SMS API configured for OTP delivery',
      };
    }
    if (this.config.smsWebhook) {
      return {
        state: 'CONFIGURED',
        backend: 'webhook',
        detail: 'Custom SMS webhook configured for OTP delivery',
      };
    }
    return {
      state: 'INACTIVE',
      backend: 'none',
      detail: 'No SMS credentials configured; phone OTP remains safely disabled',
    };
  }

  async sendOtp(
    phoneE164: string,
    otp: string,
    purpose: OtpPurpose
  ): Promise<SmsDispatchResult> {
    const actionLabel =
      purpose === 'register'
        ? 'link your KhataPOS store'
        : purpose === 'recover'
          ? 'recover your KhataPOS account'
          : 'sign in to KhataPOS';
    const messageBody = `Your KhataPOS verification code is ${otp} to ${actionLabel}. Valid for 5 minutes. Do not share this code.`;

    if (this.config.twilio) {
      const { accountSid, authToken, fromNumber } = this.config.twilio;
      const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
      const basicAuth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
      const form = new URLSearchParams({
        To: phoneE164,
        From: fromNumber,
        Body: messageBody,
      });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basicAuth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`Twilio SMS API returned HTTP ${res.status}`);
        }
        const json = (await res.json().catch(() => ({}))) as { sid?: string };
        return {
          delivery: 'twilio',
          providerMessageId: json.sid,
        };
      } finally {
        clearTimeout(timer);
      }
    }

    if (this.config.smsWebhook) {
      const { url, token } = this.config.smsWebhook;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            to: phoneE164,
            otp,
            purpose,
            message: messageBody,
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`SMS webhook returned HTTP ${res.status}`);
        }
        return { delivery: 'webhook' };
      } finally {
        clearTimeout(timer);
      }
    }

    throw new Error('No SMS provider is configured');
  }
}
