import { config } from '../config.js';
import { logger } from '../logger.js';
import { maskPhone } from '../lib/phone.js';

export interface SmsProvider {
  readonly name: string;
  /** Resolves when the gateway accepted the message; rejects on any failure (caller retries). */
  send(toE164: string, text: string): Promise<void>;
}

const TIMEOUT_MS = 10_000;

async function postWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

/** Messages captured by the console provider — lets tests read OTPs. Never populated in production. */
export const devSmsLog: Array<{ to: string; text: string }> = [];

/** Development only: prints the message instead of sending it. Refused in production by config.ts. */
class ConsoleSms implements SmsProvider {
  readonly name = 'console';
  async send(to: string, text: string) {
    devSmsLog.push({ to, text });
    if (devSmsLog.length > 200) devSmsLog.shift();
    logger.info({ to: maskPhone(to), smsText: text }, '[DEV SMS]');
  }
}

/** Twilio Programmable Messaging via a Messaging Service (handles sender ID / number pool). */
class TwilioSms implements SmsProvider {
  readonly name = 'twilio';
  async send(to: string, text: string) {
    const sid = config.TWILIO_ACCOUNT_SID!;
    const body = new URLSearchParams({ To: to, MessagingServiceSid: config.TWILIO_MESSAGING_SERVICE_SID!, Body: text });
    const res = await postWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${config.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });
    if (!res.ok) throw new Error(`Twilio HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

/**
 * Generic JSON gateway for Pakistani SMS aggregators / operator corporate APIs.
 * Sends: POST SMS_HTTP_URL  { to: "923001234567", text, sender }  with Bearer auth.
 * If your aggregator expects different field names, change only this class.
 */
class HttpSms implements SmsProvider {
  readonly name = 'http';
  async send(to: string, text: string) {
    const res = await postWithTimeout(config.SMS_HTTP_URL!, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.SMS_HTTP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: to.replace(/^\+/, ''), text, sender: config.SMS_SENDER_ID }),
    });
    if (!res.ok) throw new Error(`SMS gateway HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

export const sms: SmsProvider =
  config.SMS_PROVIDER === 'twilio' ? new TwilioSms() : config.SMS_PROVIDER === 'http' ? new HttpSms() : new ConsoleSms();
