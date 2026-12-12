import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { prisma } from "../../lib/prisma";
import { MAIL_REV, NOTIFICATION_TEMPLATES } from "./templates";

const MAX_ATTEMPTS = 3;
const BACKOFF_MINUTES = [5, 15, 45];
const LOGO =
  "https://res.cloudinary.com/dcf3mojai/image/upload/v1745574199/dream_drive-removebg-preview_x7duqr.png";

const FALLBACK = Object.fromEntries(
  NOTIFICATION_TEMPLATES.map((t) => [t.key, t])
) as Record<string, { subject: string; body: string; channel: string }>;

type SendInput = {
  template: string;
  to?: string;
  toUserId?: string;
  data?: Record<string, string>;
  ref?: string;
  channel?: string;
};

@Injectable()
export class NotifyEngine {
  async send(input: SendInput) {
    let to = input.to?.trim();
    if (!to && input.toUserId) {
      const user = await prisma.user.findUnique({ where: { id: input.toUserId } });
      to = user?.email ?? undefined;
    }
    if (!to) return { ok: false, error: "no recipient" };

    const tpl = await prisma.notificationTemplate.findUnique({
      where: { key: input.template },
    });
    const fallback = FALLBACK[input.template];
    const channel = (input.channel || tpl?.channel || fallback?.channel || "email").toLowerCase();
    const data = stringifyData(input.data ?? {});
    const subject = this.render(tpl?.subject ?? fallback?.subject ?? input.template, data);
    let body = this.render(tpl?.body ?? fallback?.body ?? JSON.stringify(data), data);
    const otpCode = data.code?.trim();
    if (input.template === "otp" && otpCode && !body.includes(otpCode)) {
      const safeFallback = fallback?.body ?? NOTIFICATION_TEMPLATES.find((t) => t.key === "otp")?.body;
      if (safeFallback) {
        body = this.render(safeFallback, data);
      }
    }

    const sent = await this.deliver(to, subject, body, channel, input.template);
    const attempts = 1;
    await prisma.notificationLog.create({
      data: {
        template: input.template,
        channel,
        to,
        subject,
        body,
        ref: input.ref,
        status: sent.ok ? "sent" : sent.skipped ? "skipped" : "failed",
        attempts,
        lastError: sent.error?.slice(0, 500),
        nextRetryAt: sent.ok || sent.skipped ? null : this.nextRetry(attempts),
      },
    });
    return sent;
  }

  async logs() {
    const rows = await prisma.notificationLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return rows.map((row) => this.presentLog(row));
  }

  upsertTemplate(key: string, body: { channel?: string; subject?: string; body: string }) {
    const clean = key.trim();
    if (!clean) throw new BadRequestException("Template key required");
    return prisma.notificationTemplate.upsert({
      where: { key: clean },
      create: {
        key: clean,
        channel: body.channel ?? "email",
        subject: body.subject,
        body: body.body,
      },
      update: {
        channel: body.channel ?? "email",
        subject: body.subject,
        body: body.body,
      },
    });
  }

  templates() {
    return prisma.notificationTemplate.findMany({ orderBy: { key: "asc" } });
  }

  async retryFailed() {
    const failed = await prisma.notificationLog.findMany({
      where: {
        status: "failed",
        attempts: { lt: MAX_ATTEMPTS },
        OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: new Date() } }],
      },
      take: 5,
      orderBy: { createdAt: "asc" },
    });
    let retried = 0;
    for (const row of failed) {
      const again = await this.deliver(row.to, row.subject || row.template, row.body || row.template, row.channel, row.template);
      const attempts = row.attempts + 1;
      const dead = !again.ok && !again.skipped && attempts >= MAX_ATTEMPTS;
      await prisma.notificationLog.update({
        where: { id: row.id },
        data: {
          attempts,
          status: again.ok ? "sent" : again.skipped ? "skipped" : dead ? "dead" : "failed",
          lastError: again.error?.slice(0, 500) ?? null,
          nextRetryAt: again.ok || again.skipped || dead ? null : this.nextRetry(attempts),
        },
      });
      if (again.ok) retried += 1;
    }
    return { retried, scanned: failed.length };
  }

  async resend(id: string) {
    const row = await prisma.notificationLog.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("Notification log not found");
    const sent = await this.deliver(row.to, row.subject || row.template, row.body || row.template, row.channel, row.template);
    await prisma.notificationLog.create({
      data: {
        template: row.template,
        channel: row.channel,
        to: row.to,
        subject: row.subject,
        body: row.body,
        ref: row.ref,
        status: sent.ok ? "sent" : sent.skipped ? "skipped" : "failed",
        attempts: 1,
        lastError: sent.error?.slice(0, 500),
        nextRetryAt: sent.ok || sent.skipped ? null : this.nextRetry(1),
      },
    });
    return sent;
  }

  async sendTripReminders() {
    const now = Date.now();
    const from = new Date(now + 20 * 3_600_000);
    const to = new Date(now + 28 * 3_600_000);
    const bookings = await prisma.booking.findMany({
      where: { status: "CONFIRMED", startsAt: { gte: from, lte: to } },
      include: {
        user: true,
        pickupBranch: { include: { city: true } },
      },
    });
    let sent = 0;
    const web = siteUrl();
    for (const booking of bookings) {
      const already = await prisma.notificationLog.findFirst({
        where: { template: "trip_reminder", ref: booking.publicId },
      });
      if (already) continue;
      const car = await prisma.carModel.findUnique({ where: { id: booking.carModelId } });
      const result = await this.send({
        template: "trip_reminder",
        toUserId: booking.userId,
        ref: booking.publicId,
        data: {
          publicId: booking.publicId,
          carName: car?.name || "",
          rentalType: labelRental(booking.rentalType),
          startsAt: formatIst(booking.startsAt),
          branch: booking.pickupBranch?.name || "",
          city: booking.pickupBranch?.city?.name || "",
          trackUrl: `${web}/track/${booking.publicId}`,
        },
      });
      if (result.ok) sent += 1;
    }
    return { sent, scanned: bookings.length };
  }

  async sendLeadReminders() {
    const now = new Date();
    const leads = await prisma.lead.findMany({
      where: {
        remindAt: { lte: now },
        remindedAt: null,
        assignedToId: { not: null },
        status: { notIn: ["BOOKED", "LOST"] },
      },
      include: {
        assignedTo: { select: { id: true, email: true } },
      },
      take: 50,
    });
    let sent = 0;
    for (const lead of leads) {
      const result = await this.send({
        template: "lead_reminder",
        toUserId: lead.assignedToId || undefined,
        to: lead.assignedTo?.email,
        ref: lead.id,
        data: {
          name: lead.name,
          phone: lead.phone || "—",
          email: lead.email || "—",
          city: lead.city || "—",
          source: lead.source,
          status: lead.status,
        },
      });
      if (result.ok || result.skipped) {
        await prisma.lead.update({
          where: { id: lead.id },
          data: { remindedAt: now },
        });
      }
      if (result.ok) sent += 1;
    }
    return { sent, scanned: leads.length };
  }

  private presentLog(row: {
    id: string;
    template: string;
    channel: string;
    to: string;
    subject: string;
    body: string;
    status: string;
    attempts: number;
    lastError: string | null;
    nextRetryAt: Date | null;
    ref: string | null;
    createdAt: Date;
  }) {
    return {
      ...row,
      to: maskRecipient(row.to),
      body: redactBody(row.template, row.body),
      lastError: row.lastError ? redactBody(row.template, row.lastError) : null,
    };
  }

  private render(text: string, data: Record<string, string>) {
    return Object.entries(data).reduce(
      (acc, [k, v]) => acc.replaceAll(`{{${k}}}`, v ?? ""),
      text
    );
  }

  private nextRetry(attempts: number) {
    const minutes = BACKOFF_MINUTES[Math.min(attempts, BACKOFF_MINUTES.length) - 1] ?? 45;
    return new Date(Date.now() + minutes * 60_000);
  }

  private async deliver(
    to: string,
    subject: string,
    body: string,
    channel: string,
    template = ""
  ): Promise<{ ok: boolean; mocked?: boolean; skipped?: boolean; error?: string }> {
    if (channel === "sms" || channel === "whatsapp") {
      console.log(`[notify:${channel}:skipped] to=${maskRecipient(to)} subject=${subject}`);
      return { ok: false, skipped: true, error: `${channel} channel not configured` };
    }
    const mailbox = mailboxFor(template);
    const hasResend = Boolean(process.env.RESEND_API_KEY?.trim());
    const mail = mailTransport(mailbox);
    if (!mail && !hasResend) {
      console.log(`[notify:dev] to=${to} subject=${subject} body=${body.slice(0, 500)}`);
      return { ok: true, mocked: true };
    }
    const html = looksLikeHtml(body) ? body : wrapPlain(body);
    const text = stripTags(body);

    let smtpError: string | undefined;
    if (mail) {
      const primary =
        "error" in mail
          ? { ok: false, error: mail.error }
          : await sendViaSmtp(mailbox, mail, { from: mail.from, to, subject, html, text });
      if (primary.ok) return { ok: true };
      smtpError = primary.error;
      if (!hasResend) {
        console.error("notify failed", smtpError);
        return { ok: false, error: smtpError };
      }
      console.warn(`[notify] smtp failed, falling back to resend: ${smtpError}`);
    }

    const fallback = await sendViaResend(mailbox, to, subject, html, text);
    if (fallback.ok) return { ok: true };
    const error = smtpError ? `smtp: ${smtpError} | ${fallback.error}` : fallback.error;
    console.error("notify failed", error);
    return { ok: false, error };
  }
}

async function sendViaSmtp(
  mailbox: Mailbox,
  mail: { from: string; transport: Record<string, unknown> },
  payload: { from: string; to: string; subject: string; html: string; text: string }
): Promise<{ ok: boolean; error?: string }> {
  try {
    await smtpPool(mailbox, mail).sendMail(payload);
    return { ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    dropSmtp(mailbox);
    if (!isSmtpTimeout(error) || Number(process.env.SMTP_PORT || 465) !== 465 || !process.env.SMTP_HOST) {
      return { ok: false, error };
    }
    try {
      await smtpStartTls(mailbox, mail).sendMail(payload);
      return { ok: true };
    } catch (err2) {
      dropSmtp(mailbox);
      return { ok: false, error: err2 instanceof Error ? err2.message : String(err2) };
    }
  }
}

type Mailbox = "noreply" | "support" | "info";

/** Automated mail from no-reply. Customer trip mail from support. Enquiries from info. */
const TEMPLATE_MAILBOX: Record<string, Mailbox> = {
  otp: "noreply",
  booking_confirmed: "support",
  payment_receipt: "support",
  kyc_decision: "support",
  leegality_invite: "support",
  trip_reminder: "support",
  booking_cancelled: "support",
  vehicle_doc_expiry: "support",
  ops_booking_task: "support",
  lead_reminder: "info",
};

const MAILBOX_DEFAULTS: Record<Mailbox, { user: string; passKey: string; fromName: string }> = {
  noreply: {
    user: "no-reply@dream-drive.co.in",
    passKey: "SMTP_NOREPLY_PASS",
    fromName: "Dream Drive",
  },
  support: {
    user: "support@dream-drive.co.in",
    passKey: "SMTP_SUPPORT_PASS",
    fromName: "Dream Drive Support",
  },
  info: {
    user: "info@dream-drive.co.in",
    passKey: "SMTP_INFO_PASS",
    fromName: "Dream Drive",
  },
};

function mailboxFor(template: string): Mailbox {
  return TEMPLATE_MAILBOX[template] ?? "support";
}

function hostingerFrom(mailbox: Mailbox) {
  const spec = MAILBOX_DEFAULTS[mailbox];
  const user = process.env[`SMTP_${mailbox.toUpperCase()}_USER`]?.trim() || spec.user;
  return { user, from: `${spec.fromName} <${user}>` };
}

/** Fallback over HTTPS: Railway Free/Trial/Hobby block outbound SMTP. Sends as the same Hostinger mailbox. */
async function sendViaResend(
  mailbox: Mailbox,
  to: string,
  subject: string,
  html: string,
  text: string
): Promise<{ ok: boolean; error?: string }> {
  const { from } = hostingerFrom(mailbox);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        html,
        text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return { ok: true };
    return { ok: false, error: `resend ${res.status}: ${(await res.text()).slice(0, 300)}` };
  } catch (err) {
    return { ok: false, error: `resend: ${err instanceof Error ? err.message : String(err)}` };
  }
}

type SmtpClient = { sendMail: (opts: unknown) => Promise<unknown>; close?: () => void };
const smtpClients = new Map<Mailbox, SmtpClient>();

function isSmtpTimeout(error: string) {
  return /timeout|etimedout|econnreset|connection closed|socket hang up|connect e/i.test(error);
}

function dropSmtp(mailbox: Mailbox) {
  const existing = smtpClients.get(mailbox);
  smtpClients.delete(mailbox);
  try {
    existing?.close?.();
  } catch {
    // ignore
  }
}

function smtpOptions(mail: { transport: Record<string, unknown> }, extra: Record<string, unknown> = {}) {
  return {
    ...mail.transport,
    pool: true,
    maxConnections: 1,
    maxMessages: 40,
    family: 4,
    connectionTimeout: 4_000,
    greetingTimeout: 4_000,
    socketTimeout: 8_000,
    ...extra,
  };
}

function smtpPool(
  mailbox: Mailbox,
  mail: { from: string; transport: Record<string, unknown> }
): SmtpClient {
  const existing = smtpClients.get(mailbox);
  if (existing) return existing;
  const nodemailer = require("nodemailer") as {
    createTransport: (opts: unknown) => SmtpClient;
  };
  const client = nodemailer.createTransport(smtpOptions(mail));
  smtpClients.set(mailbox, client);
  return client;
}

/** Hostinger/Railway often times out on 465/IPv6; retry STARTTLS on 587. */
function smtpStartTls(
  mailbox: Mailbox,
  mail: { from: string; transport: Record<string, unknown> }
): SmtpClient {
  dropSmtp(mailbox);
  const nodemailer = require("nodemailer") as {
    createTransport: (opts: unknown) => SmtpClient;
  };
  const client = nodemailer.createTransport(
    smtpOptions(mail, { port: 587, secure: false, requireTLS: true })
  );
  smtpClients.set(mailbox, client);
  return client;
}

export async function syncMailTemplates() {
  for (const tpl of NOTIFICATION_TEMPLATES) {
    const existing = await prisma.notificationTemplate.findUnique({
      where: { key: tpl.key },
      select: { body: true },
    });
    if (existing?.body.includes(MAIL_REV)) continue;
    await prisma.notificationTemplate.upsert({
      where: { key: tpl.key },
      create: tpl,
      update: { channel: tpl.channel, subject: tpl.subject, body: tpl.body },
    });
  }
}

/** Hostinger SMTP for the mailbox that owns this message; otherwise Gmail. */
function mailTransport(mailbox: Mailbox):
  | { from: string; transport: Record<string, unknown> }
  | { error: string }
  | null {
  const host = process.env.SMTP_HOST?.trim();
  if (host) {
    const spec = MAILBOX_DEFAULTS[mailbox];
    const { user, from } = hostingerFrom(mailbox);
    const pass = process.env[spec.passKey]?.trim();
    if (!pass) {
      return { error: `${spec.passKey} is required to send from ${user}` };
    }
    const port = Number(process.env.SMTP_PORT || 465);
    const secure = process.env.SMTP_SECURE
      ? process.env.SMTP_SECURE !== "false"
      : port === 465;
    return {
      from,
      transport: {
        host,
        port,
        secure,
        auth: { user, pass },
      },
    };
  }

  const gmailUser = process.env.GMAIL_USER?.trim();
  if (!gmailUser) return null;
  return {
    from: `Dream Drive <${gmailUser}>`,
    transport: {
      service: "gmail",
      auth: process.env.GMAIL_REFRESH_TOKEN
        ? {
            type: "OAuth2",
            user: gmailUser,
            clientId: process.env.GMAIL_CLIENT_ID,
            clientSecret: process.env.GMAIL_CLIENT_SECRET,
            refreshToken: process.env.GMAIL_REFRESH_TOKEN,
          }
        : { user: gmailUser, pass: process.env.GMAIL_APP_PASSWORD },
    },
  };
}

function stringifyData(data: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) out[k] = v == null ? "" : String(v);
  return out;
}

function looksLikeHtml(body: string) {
  return /<\/?[a-z][\s\S]*>/i.test(body);
}

function wrapPlain(text: string) {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\n", "<br/>");
  return `<div style="max-width:600px;margin:0 auto;font-family:Arial,sans-serif;border:1px solid #ddd;border-radius:10px;padding:24px;">
  <div style="text-align:center;margin-bottom:16px;"><img src="${LOGO}" alt="Dream Drive" style="height:56px;" /></div>
  <div>${escaped}</div>
</div>`;
}

function stripTags(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function maskRecipient(to: string) {
  const email = to.trim();
  const at = email.indexOf("@");
  if (at > 0) {
    const user = email.slice(0, at);
    const domain = email.slice(at + 1);
    const keep = user.slice(0, 1);
    return `${keep}***@${domain}`;
  }
  const digits = email.replace(/\D/g, "");
  if (digits.length >= 8) return `${email.slice(0, 2)}******${email.slice(-2)}`;
  return "***";
}

function redactBody(template: string, body: string) {
  let text = body;
  if (template === "otp") text = text.replace(/\d{4,8}/g, "******");
  return text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, (m) => maskRecipient(m));
}

function siteUrl() {
  return (process.env.WEB_ORIGIN || process.env.WEB_URL || "http://localhost:3000").replace(/\/$/, "");
}

function formatIst(date: Date) {
  return date.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

function labelRental(value: string) {
  return value.replaceAll("_", " ");
}
