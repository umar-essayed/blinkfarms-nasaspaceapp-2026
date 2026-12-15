// Transactional mail for password reset (r13). Server-only, no new
// dependency: Resend over its HTTPS API via fetch, or a minimal SMTP
// client on node:net/node:tls (EHLO, STARTTLS, AUTH LOGIN, DATA).
//
// Configuration (all server-only env, see .env.example):
//   Resend:  RESEND_API_KEY + MAIL_FROM
//   SMTP:    SMTP_HOST + MAIL_FROM (+ SMTP_PORT, SMTP_USER, SMTP_PASS,
//            SMTP_SECURE=1 for implicit TLS, default port 587 STARTTLS)
// Resend wins when both are set. With neither, mailerConfigured() is
// false and sendPasswordResetEmail reports that explicitly — callers
// must never claim a message was sent. No key is ever invented here.

import { connect as netConnect, type Socket } from 'net';
import { connect as tlsConnect } from 'tls';

export type MailProvider = 'resend' | 'smtp';

export interface MailerConfig {
  provider: MailProvider;
  from: string;
  resendApiKey?: string;
  smtp?: {
    host: string;
    port: number;
    user?: string;
    pass?: string;
    secure: boolean;
    /** STARTTLS upgrade on submission ports; SMTP_STARTTLS=0 opts out
     *  for a trusted local relay only. */
    starttls: boolean;
  };
}

type Env = Record<string, string | undefined>;

export function mailerConfig(env: Env = process.env): MailerConfig | null {
  const from = (env.MAIL_FROM || '').trim();
  if (!from) return null;
  const resendApiKey = (env.RESEND_API_KEY || '').trim();
  if (resendApiKey) return { provider: 'resend', from, resendApiKey };
  const host = (env.SMTP_HOST || '').trim();
  if (host) {
    const secure = env.SMTP_SECURE === '1' || env.SMTP_SECURE === 'true';
    const portRaw = Number(env.SMTP_PORT || (secure ? 465 : 587));
    return {
      provider: 'smtp',
      from,
      smtp: {
        host,
        port: Number.isFinite(portRaw) && portRaw > 0 ? portRaw : secure ? 465 : 587,
        user: (env.SMTP_USER || '').trim() || undefined,
        pass: env.SMTP_PASS || undefined,
        secure,
        starttls: env.SMTP_STARTTLS !== '0',
      },
    };
  }
  return null;
}

export function mailerConfigured(env: Env = process.env): boolean {
  return mailerConfig(env) !== null;
}

export interface ResetMailResult {
  /** A provider is configured at all (false = nothing can be sent). */
  configured: boolean;
  /** The provider accepted the message. */
  sent: boolean;
  provider?: MailProvider;
  /** Short machine-readable failure reason for the server log only. */
  error?: string;
}

export function resetEmailContent(url: string, lang: 'ar' | 'en'): { subject: string; text: string } {
  if (lang === 'en') {
    return {
      subject: 'BlinkFarms — reset your password',
      text: [
        'You asked to reset your BlinkFarms password.',
        '',
        `Set a new password (link valid for 30 minutes, usable once):`,
        url,
        '',
        'If you did not ask for this, ignore this email — your password stays unchanged.',
      ].join('\n'),
    };
  }
  return {
    subject: 'BlinkFarms — تعيين كلمة مرور جديدة',
    text: [
      'طلبت تعيين كلمة مرور جديدة لحسابك في BlinkFarms.',
      '',
      'افتح الرابط ده لتعيين كلمة مرور جديدة (صالح 30 دقيقة ويُستخدم مرة واحدة):',
      url,
      '',
      'لو ما طلبتش ده، تجاهل الرسالة — كلمة مرورك زي ما هي.',
    ].join('\n'),
  };
}

async function sendViaResend(
  config: MailerConfig, to: string, subject: string, text: string
): Promise<ResetMailResult> {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: config.from, to: [to], subject, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { configured: true, sent: false, provider: 'resend', error: `resend_http_${res.status}` };
    }
    return { configured: true, sent: true, provider: 'resend' };
  } catch (err) {
    return {
      configured: true, sent: false, provider: 'resend',
      error: err instanceof Error ? err.name : 'resend_fetch_failed',
    };
  }
}

// --- minimal SMTP ------------------------------------------------------------
// One message, one connection. Replies are read line-wise; multi-line
// replies ("250-...") are consumed until the final "250 ..." line.

class SmtpSession {
  private buffer = '';
  private waiters: Array<{ resolve: (line: string) => void; reject: (err: Error) => void }> = [];
  private lines: string[] = [];

  constructor(private socket: Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('\r\n')) >= 0) {
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 2);
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(line);
        else this.lines.push(line);
      }
    });
    socket.once('error', (err) => {
      for (const waiter of this.waiters.splice(0)) waiter.reject(err);
    });
  }

  private nextLine(): Promise<string> {
    const queued = this.lines.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('smtp_timeout')), 10_000);
      this.waiters.push({
        resolve: (line) => { clearTimeout(timer); resolve(line); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
    });
  }

  /** Read a full (possibly multi-line) reply; returns its status code. */
  async reply(): Promise<number> {
    for (;;) {
      const line = await this.nextLine();
      const match = /^(\d{3})([ -])/.exec(line);
      if (!match) throw new Error('smtp_bad_reply');
      if (match[2] === ' ') return Number(match[1]);
    }
  }

  async command(line: string, expect: number[]): Promise<void> {
    this.socket.write(line + '\r\n');
    const code = await this.reply();
    if (!expect.includes(code)) throw new Error(`smtp_unexpected_${code}`);
  }

  writeRaw(data: string): void {
    this.socket.write(data);
  }
}

function connectSocket(host: string, port: number, secure: boolean): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tlsConnect({ host, port, servername: host })
      : netConnect({ host, port });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('smtp_connect_timeout')); }, 10_000);
    socket.once('error', (err) => { clearTimeout(timer); reject(err); });
    socket.once(secure ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(socket); });
  });
}

const b64 = (v: string) => Buffer.from(v, 'utf8').toString('base64');
/** RFC 2047 encoded-word so Arabic subjects survive plain SMTP. */
const encodeHeader = (v: string) =>
  /^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${b64(v)}?=`;
/** Bare address out of a possibly "Name <addr>" MAIL_FROM value. */
const bareAddress = (v: string) => {
  const match = /<([^>]+)>/.exec(v);
  return (match ? match[1] : v).trim();
};

async function sendViaSmtp(
  config: MailerConfig, to: string, subject: string, text: string
): Promise<ResetMailResult> {
  const smtp = config.smtp!;
  let socket: Socket | null = null;
  try {
    socket = await connectSocket(smtp.host, smtp.port, smtp.secure);
    let session = new SmtpSession(socket);
    if ((await session.reply()) !== 220) throw new Error('smtp_no_greeting');
    await session.command('EHLO blinkfarms.local', [250]);
    if (!smtp.secure && smtp.starttls && smtp.port !== 25) {
      // Submission ports expect STARTTLS before AUTH. A server that
      // refuses it fails here explicitly instead of leaking credentials
      // in clear text. Port 25 / SMTP_STARTTLS=0 (trusted local relay)
      // are the declared exceptions.
      await session.command('STARTTLS', [220]);
      const plain = socket;
      plain.removeAllListeners('data');
      socket = await new Promise<Socket>((resolve, reject) => {
        const upgraded = tlsConnect({ socket: plain, servername: smtp.host });
        upgraded.once('error', reject);
        upgraded.once('secureConnect', () => resolve(upgraded));
      });
      session = new SmtpSession(socket);
      await session.command('EHLO blinkfarms.local', [250]);
    }
    if (smtp.user && smtp.pass) {
      await session.command('AUTH LOGIN', [334]);
      await session.command(b64(smtp.user), [334]);
      await session.command(b64(smtp.pass), [235]);
    }
    await session.command(`MAIL FROM:<${bareAddress(config.from)}>`, [250]);
    await session.command(`RCPT TO:<${to}>`, [250, 251]);
    await session.command('DATA', [354]);
    const body = b64(text).replace(/(.{76})/g, '$1\r\n');
    session.writeRaw(
      [
        `From: ${config.from}`,
        `To: ${to}`,
        `Subject: ${encodeHeader(subject)}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        body,
        '.',
        '',
      ].join('\r\n')
    );
    if ((await session.reply()) !== 250) throw new Error('smtp_data_rejected');
    await session.command('QUIT', [221]).catch(() => undefined);
    return { configured: true, sent: true, provider: 'smtp' };
  } catch (err) {
    return {
      configured: true, sent: false, provider: 'smtp',
      error: err instanceof Error ? err.message : 'smtp_failed',
    };
  } finally {
    socket?.destroy();
  }
}

export async function sendPasswordResetEmail(
  to: string,
  url: string,
  lang: 'ar' | 'en',
  env: Env = process.env
): Promise<ResetMailResult> {
  const config = mailerConfig(env);
  if (!config) return { configured: false, sent: false, error: 'mail_not_configured' };
  const { subject, text } = resetEmailContent(url, lang);
  return config.provider === 'resend'
    ? sendViaResend(config, to, subject, text)
    : sendViaSmtp(config, to, subject, text);
}
