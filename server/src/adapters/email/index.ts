import nodemailer from "nodemailer";
import { config } from "../../config.js";
import { log } from "../../lib/logger.js";
import { maskEmail } from "../../lib/redact.js";

export type EmailMessage = { to: string; subject: string; text: string; html: string };

export interface EmailProvider {
  readonly name: string;
  send(msg: EmailMessage): Promise<void>;
}

/** Logs the subject (address masked) instead of sending. Development only; config.ts refuses it in production. */
class LogEmail implements EmailProvider {
  readonly name = "log";
  async send(msg: EmailMessage) {
    log.info({ to: maskEmail(msg.to) }, `E-mail (not sent, EMAIL_PROVIDER=log): ${msg.subject}`);
  }
}

/** Any SMTP server; configured for Gmail (smtp.gmail.com, 465 SSL or 587 STARTTLS, app password). */
class SmtpEmail implements EmailProvider {
  readonly name = "smtp";
  private transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE ?? config.SMTP_PORT === 465,
    requireTLS: true, // on 587, refuse to send if STARTTLS isn't offered
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS?.replace(/\s+/g, "") }, // Gmail shows app passwords in groups of 4
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  async send(msg: EmailMessage) {
    await this.transport.sendMail({ from: config.EMAIL_FROM ?? `Walashy <${config.SMTP_USER}>`, ...msg });
  }
}

export const emailProvider: EmailProvider = config.EMAIL_PROVIDER === "smtp" ? new SmtpEmail() : new LogEmail();
