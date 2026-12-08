import { config } from '../lib/config.js';

export type NotificationMessage = {
  to: string;
  subject: string;
  text: string;
};

export interface EmailProvider {
  send(message: NotificationMessage): Promise<void>;
}

export interface SmsProvider {
  send(phone: string, message: string): Promise<void>;
}

// Bounds how long a single email request may hold a connection. Without it, a hung provider
// would hold the calling request open indefinitely.
const EMAIL_TIMEOUT_MS = 5_000;

class ResendEmailProvider implements EmailProvider {
  async send(message: NotificationMessage) {
    if (!config.RESEND_API_KEY || !config.RESEND_FROM_EMAIL) {
      // Logged as not sent, so nobody reads "queued" and assumes delivery. The recipient address is
      // deliberately omitted from logs.
      console.warn(`[email] Not sent because Resend is not configured: "${message.subject}".`);
      return;
    }

    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.RESEND_FROM_EMAIL,
        to: [message.to],
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Resend request failed (${response.status}): ${body.slice(0, 300)}`);
    }
  }
}

class UnconfiguredSmsProvider implements SmsProvider {
  async send(_phone: string, _message: string) {
    console.info('[sms:demo] SMS provider is not configured.');
  }
}

export const emailProvider: EmailProvider = new ResendEmailProvider();

// Email is a side effect of a request, not part of it. Sending in the background means a slow or
// failing provider can never delay or fail checkout, registration, or a status update.
export function sendEmailInBackground(message: NotificationMessage, context: string) {
  void emailProvider.send(message).catch((error: unknown) => {
    console.error(`Email failed (${context}):`, error);
  });
}
export const smsProvider: SmsProvider = new UnconfiguredSmsProvider();
