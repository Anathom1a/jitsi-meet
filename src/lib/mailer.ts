import type { AppConfig } from "./config";
import { getConfig } from "./config";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /**
   * Приглашение iCalendar (text/calendar): Яндекс Почта, Gmail и Outlook показывают его
   * как приглашение с кнопками ответа и добавляют встречу в календарь получателя.
   */
  icalEvent?: { method: "REQUEST" | "CANCEL" | "PUBLISH"; content: string; filename?: string };
}

export interface Mailer {
  readonly kind: "smtp" | "dev";
  send(mail: Mail): Promise<void>;
}

export class SmtpMailer implements Mailer {
  readonly kind = "smtp" as const;

  constructor(private readonly config: AppConfig) {}

  async send(mail: Mail): Promise<void> {
    const nodemailer = await import("nodemailer");
    const transport = nodemailer.createTransport({
      host: this.config.smtpHost,
      port: this.config.smtpPort,
      secure: this.config.smtpSecure,
      auth: this.config.smtpUser ? { user: this.config.smtpUser, pass: this.config.smtpPass } : undefined,
    });

    const { icalEvent, ...rest } = mail;

    await transport.sendMail({
      from: this.config.mailFrom,
      ...rest,
      ...(icalEvent
        ? { icalEvent: { method: icalEvent.method, content: icalEvent.content, filename: icalEvent.filename ?? "invite.ics" } }
        : {}),
    });
  }
}

export interface SentMail extends Mail {
  sentAt: Date;
}

/** Тестовый ящик: письма хранятся в памяти и видны на /dev/mail. */
export class DevMailer implements Mailer {
  readonly kind = "dev" as const;
  readonly outbox: SentMail[] = [];

  async send(mail: Mail): Promise<void> {
    this.outbox.unshift({ ...mail, sentAt: new Date() });
    this.outbox.splice(50);
    console.info(`[dev mail] to=${mail.to} subject=${mail.subject}`);
  }
}

const globalForMailer = globalThis as unknown as { chusoftMailer?: Mailer };

export function getMailer(): Mailer {
  if (!globalForMailer.chusoftMailer) {
    const config = getConfig();

    if (config.smtpHost) {
      globalForMailer.chusoftMailer = new SmtpMailer(config);
    } else if (config.isProduction) {
      throw new Error("SMTP_HOST обязателен в продакшене");
    } else {
      globalForMailer.chusoftMailer = new DevMailer();
    }
  }

  return globalForMailer.chusoftMailer;
}

/** Для уведомлений: неправильная настройка почты не должна мешать обработке платежей. */
export function tryGetMailer(): Mailer | undefined {
  try {
    return getMailer();
  } catch (error) {
    console.error("mailer is not configured", error);

    return undefined;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
