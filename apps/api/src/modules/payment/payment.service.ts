import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  forwardRef,
} from "@nestjs/common";
import { createHmac } from "crypto";
import { PaymentKind } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { invalidateUserBookings } from "../../lib/cache";
import { internalFetch, serviceUrls } from "../../lib/http";
import { buildInvoicePdf } from "./invoice-pdf";
import type { AuthUser } from "../../lib/auth";
import { bookingInScope, bookingScopeWhere } from "../../lib/vehicle-rules";
import { allocateInvoiceNumber } from "../../lib/invoice-series";
import { tokenDuePaise } from "../../lib/token";
import { BookingEngine } from "../booking/booking.service";
import { PartnerEngine } from "../partner/partner.service";

/** Dream-Drive operates from Karnataka. */
const SUPPLIER_STATE = "KA";

/** GST rate as a fraction (18%). */
const GST_RATE = 0.18;
const HIRE_REFUND_KINDS: PaymentKind[] = ["TOKEN", "BALANCE", "WALLET", "EXTRA"];
const ALL_REFUND_KINDS: PaymentKind[] = ["TOKEN", "BALANCE", "WALLET", "EXTRA", "PENALTY", "DEPOSIT"];
const REFUND_KIND_ORDER: PaymentKind[] = ["TOKEN", "BALANCE", "WALLET", "EXTRA", "PENALTY", "DEPOSIT"];

export type BookingRefundInput = {
  mode?: "policy" | "full" | "custom" | "none";
  amountPaise?: number;
  includeDeposit?: boolean;
  kinds?: PaymentKind[];
  paymentId?: string;
  reason?: string;
  cancel?: boolean;
};

@Injectable()
export class PaymentEngine {
  constructor(
    @Inject(forwardRef(() => BookingEngine))
    private readonly bookings: BookingEngine,
    private readonly partners: PartnerEngine
  ) {}

  mockMode() {
    return !this.razorpayKey() || process.env.PAYMENTS_MOCK === "true";
  }

  private isProduction() {
    return process.env.NODE_ENV === "production";
  }

  /**
   * Block checkout before any payment row / Razorpay call when the gateway
   * cannot complete a real (or allowed mock) charge.
   */
  private assertPaymentsAvailable() {
    if (this.mockMode()) {
      const allowMock =
        process.env.ALLOW_MOCK_PAYMENTS === "true" || !this.isProduction();
      if (!allowMock) {
        throw new BadRequestException(
          "Online payments are temporarily unavailable. Please try again later or contact support — nothing was charged."
        );
      }
      return;
    }
    if (!this.razorpayKey() || !this.razorpaySecret()) {
      throw new BadRequestException(
        "Online payments are temporarily unavailable. Please try again later or contact support — nothing was charged."
      );
    }
  }

  // ─── Razorpay helpers ───────────────────────────────

  private razorpayKey() {
    return (process.env.RAZORPAY_KEY_ID || "").trim();
  }

  private razorpaySecret() {
    return (process.env.RAZORPAY_KEY_SECRET || "").trim();
  }

  private razorpayAuth() {
    return Buffer.from(`${this.razorpayKey()}:${this.razorpaySecret()}`).toString("base64");
  }

  /** Razorpay receipt max length is 40. */
  private receiptFor(paymentId: string) {
    return String(paymentId).slice(0, 40);
  }

  /**
   * If Razorpay already captured money for a PENDING order (verify/webhook missed),
   * mark it SUCCESS so the customer is not charged again.
   */
  private async reconcilePendingWithGateway(bookingId: string, kind: PaymentKind) {
    if (this.mockMode()) return;
    const pending = await prisma.payment.findMany({
      where: {
        bookingId,
        kind,
        status: { in: ["CREATED", "PENDING"] },
        razorpayOrderId: { not: null },
      },
      orderBy: { createdAt: "desc" },
      take: 5,
    });
    for (const payment of pending) {
      const orderId = payment.razorpayOrderId;
      if (!orderId || orderId.startsWith("order_mock_") || orderId.startsWith("wallet_")) continue;
      const captured = await this.fetchRazorpayCapturedPayment(orderId);
      if (!captured) continue;
      await this.markSuccess(
        payment.id,
        captured.paymentId,
        `reconcile:${captured.paymentId}`
      );
    }
  }

  private async fetchRazorpayCapturedPayment(
    orderId: string
  ): Promise<{ paymentId: string } | null> {
    try {
      const res = await fetch(`https://api.razorpay.com/v1/orders/${orderId}/payments`, {
        headers: { Authorization: `Basic ${this.razorpayAuth()}` },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        items?: Array<{ id?: string; status?: string }>;
      };
      const hit = (data.items || []).find(
        (p) => p.id && (p.status === "captured" || p.status === "authorized")
      );
      return hit?.id ? { paymentId: hit.id } : null;
    } catch (err) {
      console.error("Razorpay order payments lookup failed", orderId, err);
      return null;
    }
  }

  /** Advance booking when token is already fully paid but status lagged. */
  private async ensureTokenBookingAdvanced(booking: {
    id: string;
    status?: string;
  }) {
    const current = await prisma.booking.findUnique({ where: { id: booking.id } });
    if (!current || !["HOLD", "AWAITING_PAYMENT"].includes(current.status)) return;
    const due = await this.remainingToken(current);
    if (due > 0) return;
    await this.bookings.paymentCaptured(current.id);
  }

  /**
   * Customer-facing sync: pick up gateway captures + advance booking if token is paid.
   * Safe to call from the pay page when status still shows Token due after a charge.
   */
  async syncBookingPayment(userId: string, bookingId: string) {
    const booking = await prisma.booking.findFirst({
      where: { OR: [{ id: bookingId }, { publicId: bookingId }] },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    if (booking.userId !== userId) throw new BadRequestException("Not your booking");

    await this.reconcilePendingWithGateway(booking.id, "TOKEN");
    await this.ensureTokenBookingAdvanced(booking);

    const refreshed = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    const tokenDue = await this.remainingToken(refreshed);
    return {
      bookingId: refreshed.id,
      publicId: refreshed.publicId,
      status: refreshed.status,
      tokenDuePaise: tokenDue,
      paid: tokenDue <= 0,
    };
  }

  // ─── Create order ───────────────────────────────────

  async createOrder(
    userId: string,
    bookingId: string,
    kind: PaymentKind = "TOKEN",
    walletPaise = 0
  ) {
    const booking = await prisma.booking.findFirst({
      where: { OR: [{ id: bookingId }, { publicId: bookingId }] },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    if (booking.userId !== userId) throw new BadRequestException("Not your booking");
    if (kind === "TOKEN") await this.assertTokenCheckout(booking);

    // Reconcile first so an already-captured token advances without needing the gateway.
    if (kind === "TOKEN" || kind === "BALANCE") {
      await this.reconcilePendingWithGateway(booking.id, kind);
    }
    if (kind === "TOKEN") {
      await this.ensureTokenBookingAdvanced(booking);
      const stillDue = await this.remainingToken(booking);
      if (stillDue <= 0) {
        return {
          paymentId: null,
          orderId: null,
          amountPaise: 0,
          walletPaise: 0,
          currency: "INR",
          keyId: this.mockMode() ? "rzp_mock" : this.razorpayKey(),
          mock: this.mockMode(),
          paidInFull: true,
        };
      }
    }

    const amountPaise =
      kind === "DEPOSIT"
        ? booking.depositPaise
        : kind === "BALANCE"
          ? await this.remainingBalance(booking)
          : kind === "TOKEN"
            ? await this.remainingToken(booking)
            : booking.amountPaise;
    if (amountPaise <= 0) throw new BadRequestException("Nothing to pay");

    let due = amountPaise;
    let appliedWallet = 0;
    let walletPaymentId: string | undefined;

    if (walletPaise > 0 && (kind === "TOKEN" || kind === "BALANCE")) {
      appliedWallet = await this.debitWallet(
        userId,
        Math.min(Math.floor(walletPaise), due),
        `${kind} payment for ${booking.publicId}`
      );
      if (appliedWallet > 0) {
        const walletPay = await prisma.payment.create({
          data: {
            bookingId: booking.id,
            kind: "WALLET",
            status: "SUCCESS",
            amountPaise: appliedWallet,
            razorpayOrderId: `wallet_${Date.now()}_${booking.id.slice(-6)}`,
          },
        });
        walletPaymentId = walletPay.id;
        await this.afterSuccess(walletPay.id, `Wallet ${kind}`);
        due -= appliedWallet;
      }
    }

    if (due <= 0) {
      if (kind === "TOKEN" || kind === "BALANCE") {
        await this.bookings.paymentCaptured(booking.id).catch((err) => {
          console.error("paymentCaptured after wallet pay failed", booking.id, err);
        });
      }
      return {
        paymentId: walletPaymentId,
        orderId: null,
        amountPaise: 0,
        walletPaise: appliedWallet,
        currency: "INR",
        keyId: this.mockMode() ? "rzp_mock" : this.razorpayKey(),
        mock: true,
        paidInFull: true,
      };
    }

    if (due < 100) {
      throw new BadRequestException("Amount must be at least 100 paise (₹1)");
    }

    // Gateway required from here — do not create orphan payment rows if checkout cannot run.
    this.assertPaymentsAvailable();

    // Reuse an open PENDING order for the same amount so a prior Razorpay charge can still verify.
    const reusable = await prisma.payment.findFirst({
      where: {
        bookingId: booking.id,
        kind,
        status: "PENDING",
        amountPaise: due,
        razorpayOrderId: { not: null },
      },
      orderBy: { createdAt: "desc" },
    });
    if (reusable?.razorpayOrderId) {
      return {
        paymentId: reusable.id,
        orderId: reusable.razorpayOrderId,
        amountPaise: due,
        walletPaise: appliedWallet,
        currency: "INR",
        keyId: this.mockMode() ? "rzp_mock" : this.razorpayKey(),
        mock: this.mockMode() || reusable.razorpayOrderId.startsWith("order_mock_"),
        paidInFull: false,
      };
    }

    const payment = await prisma.payment.create({
      data: { bookingId: booking.id, kind, status: "CREATED", amountPaise: due },
    });

    if (this.mockMode()) {
      const orderId = `order_mock_${payment.id}`;
      await prisma.payment.update({
        where: { id: payment.id },
        data: { razorpayOrderId: orderId, status: "PENDING" },
      });
      return {
        paymentId: payment.id,
        orderId,
        amountPaise: due,
        walletPaise: appliedWallet,
        currency: "INR",
        keyId: "rzp_mock",
        mock: true,
        paidInFull: false,
      };
    }

    const res = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${this.razorpayAuth()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        amount: due,
        currency: "INR",
        receipt: this.receiptFor(payment.id),
        notes: {
          bookingId: booking.id,
          publicId: booking.publicId,
          kind,
        },
      }),
    });
    const order = (await res.json()) as {
      id?: string;
      error?: { description?: string; code?: string };
    };
    if (res.status === 401 || res.status === 403) {
      // Razorpay's own "Authentication failed" is a bad key pair, not the customer's session.
      console.error(
        `Razorpay order rejected (${res.status}): ${order.error?.description || order.error?.code || "no description"}`
      );
      throw new BadGatewayException(
        "The payment gateway rejected this request. Nothing was charged. Try again in a moment."
      );
    }
    if (!res.ok || !order.id) {
      const detail = order.error?.description || order.error?.code || "Razorpay order failed";
      console.error(`Razorpay order failed (${res.status}): ${detail}`);
      throw new BadGatewayException(
        /internal server error/i.test(detail)
          ? "The payment gateway had a temporary error. Nothing was charged. Please try again."
          : detail
      );
    }
    await prisma.payment.update({
      where: { id: payment.id },
      data: { razorpayOrderId: order.id, status: "PENDING" },
    });
    return {
      paymentId: payment.id,
      orderId: order.id,
      amountPaise: due,
      walletPaise: appliedWallet,
      currency: "INR",
      keyId: this.razorpayKey(),
      mock: false,
      paidInFull: false,
    };
  }

  // ─── Verify ─────────────────────────────────────────

  async verify(userId: string, body: {
    paymentId: string;
    razorpayOrderId?: string;
    razorpayPaymentId?: string;
    razorpaySignature?: string;
  }) {
    if (!body?.paymentId) {
      throw new BadRequestException("paymentId is required");
    }
    const payment = await prisma.payment.findUnique({
      where: { id: body.paymentId },
      include: { booking: true },
    });
    if (!payment) throw new NotFoundException("Payment not found");
    if (payment.booking.userId !== userId) throw new BadRequestException("Not your payment");

    if (this.mockMode()) {
      return this.markSuccess(
        payment.id,
        body.razorpayPaymentId ?? `pay_mock_${payment.id}`,
        `verify-mock:${payment.id}`
      );
    }

    if (!body.razorpayOrderId || !body.razorpayPaymentId || !body.razorpaySignature) {
      // Signature missing (rare) — still accept if Razorpay shows the order as paid.
      if (payment.razorpayOrderId) {
        const captured = await this.fetchRazorpayCapturedPayment(payment.razorpayOrderId);
        if (captured) {
          return this.markSuccess(
            payment.id,
            captured.paymentId,
            `verify-fetch:${captured.paymentId}`
          );
        }
      }
      throw new BadRequestException(
        "razorpayOrderId, razorpayPaymentId, and razorpaySignature are required"
      );
    }

    const secret = this.razorpaySecret();
    const expected = createHmac("sha256", secret)
      .update(`${body.razorpayOrderId}|${body.razorpayPaymentId}`)
      .digest("hex");
    if (expected !== body.razorpaySignature) {
      const captured = await this.fetchRazorpayCapturedPayment(
        body.razorpayOrderId || payment.razorpayOrderId || ""
      );
      if (captured) {
        return this.markSuccess(
          payment.id,
          captured.paymentId,
          `verify-fetch:${captured.paymentId}`
        );
      }
      throw new BadRequestException("Invalid signature");
    }
    // Must be unique per payment — a shared "verify" eventId caused 500s after the first success.
    return this.markSuccess(
      payment.id,
      body.razorpayPaymentId,
      `verify:${body.razorpayPaymentId}`
    );
  }

  // ─── Webhook ────────────────────────────────────────

  async webhook(rawBody: string, signature: string | undefined) {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (secret && signature) {
      const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
      if (expected !== signature && !this.mockMode()) {
        throw new BadRequestException("Invalid webhook signature");
      }
    }
    const event = JSON.parse(rawBody) as {
      event?: string;
      payload?: {
        payment?: { entity?: { id?: string; order_id?: string; amount?: number } };
        refund?: { entity?: { id?: string; payment_id?: string; amount?: number } };
      };
    };

    // Handle refund webhooks
    if (event.event === "refund.processed" || event.event === "refund.created") {
      const refundEntity = event.payload?.refund?.entity;
      if (refundEntity?.id && refundEntity?.payment_id) {
        await prisma.refund.updateMany({
          where: { paymentId: { not: undefined }, razorpayRefundId: null },
          data: {},
        });
        // Find refund by payment's razorpayPaymentId and update
        const payment = await prisma.payment.findFirst({
          where: { razorpayPaymentId: refundEntity.payment_id },
          include: { refunds: true },
        });
        if (payment) {
          const pendingRefund = payment.refunds.find((r) => !r.razorpayRefundId);
          if (pendingRefund) {
            await prisma.refund.update({
              where: { id: pendingRefund.id },
              data: { razorpayRefundId: refundEntity.id },
            });
          }
        }
      }
      return { ok: true };
    }

    const entity = event.payload?.payment?.entity;
    const eventId = `${event.event}:${entity?.id ?? Date.now()}`;
    const dup = await prisma.payment.findUnique({ where: { eventId } });
    if (dup) return { ok: true, duplicate: true };

    const orderId = entity?.order_id;
    if (!orderId) return { ok: true, ignored: true };
    const payment = await prisma.payment.findUnique({ where: { razorpayOrderId: orderId } });
    if (!payment) return { ok: true, ignored: true };
    if (event.event === "payment.captured" || event.event === "payment.authorized") {
      await this.markSuccess(payment.id, entity?.id ?? "", eventId);
    }
    return { ok: true };
  }

  // ─── Read ───────────────────────────────────────────

  async get(id: string) {
    return prisma.payment.findUnique({
      where: { id },
      include: { booking: true, refunds: true },
    });
  }

  invoices(userId: string) {
    return prisma.invoice.findMany({
      where: { booking: { userId } },
      include: {
        lines: true,
        series: { select: { gstin: true, prefix: true, fyLabel: true } },
        booking: { select: { id: true, publicId: true, status: true, rentalType: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async invoiceForUser(userId: string, invoiceId: string, staff = false) {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        lines: true,
        series: true,
        booking: {
          select: {
            id: true,
            publicId: true,
            userId: true,
            status: true,
            rentalType: true,
            startsAt: true,
            endsAt: true,
            amountPaise: true,
            user: { select: { email: true, profile: { select: { fullName: true } } } },
          },
        },
      },
    });
    if (!invoice) throw new NotFoundException("Invoice not found");
    if (!staff && invoice.booking.userId !== userId) {
      throw new NotFoundException("Invoice not found");
    }
    return invoice;
  }

  async wallet(userId: string) {
    return prisma.wallet.upsert({
      where: { userId },
      create: { userId, balancePaise: 0 },
      update: {},
      include: { txns: { orderBy: { createdAt: "desc" }, take: 50 } },
    });
  }

  /** Admin credit (positive) or debit (negative). Balance cannot go negative. */
  async adjustWallet(
    actorId: string,
    userId: string,
    amountPaise: number,
    reason: string
  ) {
    const amount = Math.trunc(Number(amountPaise));
    if (!Number.isFinite(amount) || amount === 0) {
      throw new BadRequestException("amountPaise must be a non-zero integer");
    }
    if (!reason?.trim()) throw new BadRequestException("Reason is required");
    const wallet = await prisma.wallet.upsert({
      where: { userId },
      create: { userId, balancePaise: 0 },
      update: {},
    });
    if (wallet.balancePaise + amount < 0) {
      throw new BadRequestException("Wallet cannot go negative");
    }
    const [updated] = await prisma.$transaction([
      prisma.wallet.update({
        where: { id: wallet.id },
        data: { balancePaise: { increment: amount } },
      }),
      prisma.walletTxn.create({
        data: {
          walletId: wallet.id,
          amountPaise: amount,
          reason: reason.trim(),
        },
      }),
      prisma.auditLog.create({
        data: {
          actorId,
          action: "wallet.adjust",
          entity: "Wallet",
          entityId: wallet.id,
          payload: { userId, amountPaise: amount, reason: reason.trim() },
        },
      }),
    ]);
    return prisma.wallet.findUnique({
      where: { id: updated.id },
      include: { txns: { orderBy: { createdAt: "desc" }, take: 50 } },
    });
  }

  private async debitWallet(userId: string, amountPaise: number, reason: string) {
    const amount = Math.floor(amountPaise);
    if (amount <= 0) return 0;
    const wallet = await prisma.wallet.upsert({
      where: { userId },
      create: { userId, balancePaise: 0 },
      update: {},
    });
    if (wallet.balancePaise <= 0) return 0;
    const debit = Math.min(amount, wallet.balancePaise);
    await prisma.$transaction([
      prisma.wallet.update({
        where: { id: wallet.id },
        data: { balancePaise: { decrement: debit } },
      }),
      prisma.walletTxn.create({
        data: { walletId: wallet.id, amountPaise: -debit, reason },
      }),
    ]);
    return debit;
  }

  // ─── Admin: offline ─────────────────────────────────

  async offline(
    actorId: string,
    body: { bookingId: string; amountPaise: number; kind?: PaymentKind; method?: string; reference?: string }
  ) {
    const booking = await prisma.booking.findFirst({
      where: { OR: [{ id: String(body.bookingId || "").trim() }, { publicId: String(body.bookingId || "").trim() }] },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    if (["CANCELLED", "NO_SHOW"].includes(booking.status)) {
      throw new BadRequestException("Cannot record a payment on a closed booking");
    }
    const amountPaise = Number(body.amountPaise);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw new BadRequestException("Enter a payment amount greater than zero");
    }
    const kind = body.kind ?? "TOKEN";
    if (!["TOKEN", "BALANCE", "DEPOSIT", "EXTRA", "PENALTY"].includes(kind)) {
      throw new BadRequestException("Choose a valid payment type");
    }
    const method = String(body.method || "CASH").trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 20) || "CASH";
    const reference = String(body.reference || "").trim().slice(0, 80);
    const payment = await prisma.payment.create({
      data: {
        bookingId: booking.id,
        kind,
        status: "SUCCESS",
        amountPaise,
        razorpayOrderId: `offline_${Date.now()}_${method}_${Math.random().toString(36).slice(2, 7)}`,
        attempts: { create: { payload: { offline: true, method, reference, actorId } } },
      },
    });
    await this.afterSuccess(payment.id, `${kind} payment (${method}${reference ? ` ${reference}` : ""})`);
    await prisma.auditLog.create({
      data: {
        actorId,
        action: "payment.offline",
        entity: "Payment",
        entityId: payment.id,
        payload: body,
      },
    }).catch(() => undefined);
    return payment;
  }

  async updateOffline(
    actor: AuthUser,
    id: string,
    body: { amountPaise?: number; kind?: PaymentKind; method?: string; reference?: string }
  ) {
    const payment = await prisma.payment.findUnique({
      where: { id },
      include: {
        refunds: true,
        attempts: true,
        booking: {
          include: {
            pickupBranch: { include: { city: true } },
            user: { include: { addresses: { where: { isDefault: true }, take: 1 } } },
          },
        },
      },
    });
    if (!payment) throw new NotFoundException("Payment not found");
    if (!bookingInScope(actor, payment.booking)) throw new NotFoundException("Payment not found");
    if (!payment.razorpayOrderId?.startsWith("offline_")) {
      throw new BadRequestException("Only counter payments can be edited");
    }
    if (!["SUCCESS", "PARTIALLY_REFUNDED"].includes(payment.status)) {
      throw new BadRequestException("Only received payments can be edited");
    }

    const refunded = payment.refunds.reduce((sum, row) => sum + row.amountPaise, 0);
    const amountPaise = body.amountPaise == null ? payment.amountPaise : Number(body.amountPaise);
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw new BadRequestException("Enter a payment amount greater than zero");
    }
    if (amountPaise < refunded) {
      throw new BadRequestException("Amount cannot be less than the amount already refunded");
    }
    const kind = (body.kind ?? payment.kind) as PaymentKind;
    if (!["TOKEN", "BALANCE", "DEPOSIT", "EXTRA", "PENALTY"].includes(kind)) {
      throw new BadRequestException("Choose a valid payment type");
    }
    const currentMethod = String(payment.razorpayOrderId.split("_")[2] || "CASH").toUpperCase();
    const method = String(body.method || currentMethod).trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 20) || "CASH";
    const reference = body.reference == null
      ? String([...(payment.attempts || [])].reverse().map((row) => (row.payload as { reference?: string })?.reference).find(Boolean) || "")
      : String(body.reference || "").trim().slice(0, 80);

    const updated = await prisma.payment.update({
      where: { id },
      data: {
        kind,
        amountPaise,
        razorpayOrderId: `offline_${Date.now()}_${method}_${Math.random().toString(36).slice(2, 7)}`,
        attempts: { create: { payload: { offline: true, edited: true, method, reference, actorId: actor.id } } },
      },
    });

    await this.refreshOfflineInvoice(payment, updated, method, reference);

    if (kind === "DEPOSIT") {
      await prisma.securityDeposit.upsert({
        where: { bookingId: payment.bookingId },
        create: { bookingId: payment.bookingId, amountPaise, held: true },
        update: { amountPaise, held: true },
      });
    } else if (payment.kind === "DEPOSIT") {
      const stillHeld = await prisma.payment.aggregate({
        where: { bookingId: payment.bookingId, kind: "DEPOSIT", status: { in: ["SUCCESS", "PARTIALLY_REFUNDED"] }, id: { not: id } },
        _sum: { amountPaise: true },
      });
      if ((stillHeld._sum.amountPaise ?? 0) > 0) {
        await prisma.securityDeposit.updateMany({
          where: { bookingId: payment.bookingId },
          data: { amountPaise: stillHeld._sum.amountPaise ?? 0 },
        });
      }
    }

    if (kind === "TOKEN" || kind === "BALANCE" || payment.kind === "TOKEN" || payment.kind === "BALANCE") {
      try {
        await this.bookings.paymentCaptured(payment.bookingId);
      } catch (err) {
        console.error("paymentCaptured after payment edit failed", id, err);
      }
    }

    await invalidateUserBookings(payment.booking.userId);
    await prisma.auditLog.create({
      data: {
        actorId: actor.id,
        action: "payment.offline.update",
        entity: "Payment",
        entityId: payment.id,
        payload: { before: { amountPaise: payment.amountPaise, kind: payment.kind }, after: { amountPaise, kind, method, reference } },
      },
    }).catch(() => undefined);
    return updated;
  }

  private async refreshOfflineInvoice(
    before: { bookingId: string; amountPaise: number; createdAt: Date; kind: PaymentKind },
    after: { bookingId: string; amountPaise: number; kind: PaymentKind },
    method: string,
    reference: string
  ) {
    const invoices = await prisma.invoice.findMany({
      where: { bookingId: before.bookingId, amountPaise: before.amountPaise },
      include: { lines: true },
    });
    if (!invoices.length) return;
    const invoice = invoices.reduce((best, row) => {
      const delta = Math.abs(row.createdAt.getTime() - before.createdAt.getTime());
      const bestDelta = Math.abs(best.createdAt.getTime() - before.createdAt.getTime());
      return delta < bestDelta ? row : best;
    });
    const booking = await prisma.booking.findUnique({
      where: { id: after.bookingId },
      include: {
        pickupBranch: { include: { city: true } },
        user: { include: { addresses: { where: { isDefault: true }, take: 1 } } },
      },
    });
    const supplierState = booking?.pickupBranch?.city?.state ?? SUPPLIER_STATE;
    const customerState = booking?.user?.addresses?.[0]?.state ?? supplierState;
    const gstPaise = Math.round(after.amountPaise * GST_RATE);
    const sameState = supplierState.toUpperCase() === customerState.toUpperCase();
    const cgstPaise = sameState ? Math.round(gstPaise / 2) : 0;
    const sgstPaise = sameState ? gstPaise - cgstPaise : 0;
    const igstPaise = sameState ? 0 : gstPaise;
    const gstLines = sameState
      ? [
          { label: "CGST 9%", amountPaise: cgstPaise },
          { label: "SGST 9%", amountPaise: sgstPaise },
        ]
      : [{ label: "IGST 18%", amountPaise: igstPaise }];
    const lineLabel = `${after.kind} payment (${method}${reference ? ` ${reference}` : ""})`;
    await prisma.$transaction([
      prisma.invoiceLine.deleteMany({ where: { invoiceId: invoice.id } }),
      prisma.invoice.update({
        where: { id: invoice.id },
        data: {
          amountPaise: after.amountPaise,
          gstPaise,
          cgstPaise,
          sgstPaise,
          igstPaise,
          supplierState,
          customerState,
          lines: { create: [{ label: lineLabel, amountPaise: after.amountPaise - gstPaise }, ...gstLines] },
        },
      }),
    ]);
  }

  // ─── Admin: refund (with Razorpay API) ──────────────

  async refund(id: string, amountPaise?: number, meta?: { actorId?: string; reason?: string }) {
    const payment = await prisma.payment.findUnique({
      where: { id },
      include: { booking: { select: { id: true, userId: true, publicId: true } } },
    });
    if (!payment) throw new NotFoundException("Payment not found");
    if (payment.status !== "SUCCESS" && payment.status !== "PARTIALLY_REFUNDED") {
      throw new BadRequestException("Only SUCCESS or PARTIALLY_REFUNDED payments can be refunded");
    }

    const existingRefunds = await prisma.refund.aggregate({
      where: { paymentId: id },
      _sum: { amountPaise: true },
    });
    const alreadyRefunded = existingRefunds._sum.amountPaise ?? 0;
    const maxRefundable = payment.amountPaise - alreadyRefunded;
    const amount = Math.min(amountPaise ?? maxRefundable, maxRefundable);
    if (amount <= 0) throw new BadRequestException("Nothing left to refund");

    // Call Razorpay refund API if we have a real razorpayPaymentId
    let razorpayRefundId: string | undefined;
    if (
      !this.mockMode() &&
      payment.kind !== "WALLET" &&
      payment.razorpayPaymentId &&
      !payment.razorpayPaymentId.startsWith("pay_mock_") &&
      !payment.razorpayOrderId?.startsWith("offline_") &&
      !payment.razorpayOrderId?.startsWith("wallet_")
    ) {
      try {
        const res = await fetch(
          `https://api.razorpay.com/v1/payments/${payment.razorpayPaymentId}/refund`,
          {
            method: "POST",
            headers: {
              Authorization: `Basic ${this.razorpayAuth()}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ amount }),
          }
        );
        const data = (await res.json()) as { id?: string; error?: { description?: string } };
        if (!res.ok) {
          throw new BadRequestException(data.error?.description ?? "Razorpay refund failed");
        }
        razorpayRefundId = data.id;
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
        throw new BadRequestException("Razorpay refund request failed");
      }
    }

    const refund = await prisma.refund.create({
      data: { paymentId: id, amountPaise: amount, razorpayRefundId },
    });
    const full = (alreadyRefunded + amount) >= payment.amountPaise;
    await prisma.payment.update({
      where: { id },
      data: { status: full ? "REFUNDED" : "PARTIALLY_REFUNDED" },
    });
    await this.afterRefund(payment, amount, meta?.actorId, meta?.reason);
    return refund;
  }

  async assertBookingScope(user: AuthUser, bookingId: string) {
    const booking = await prisma.booking.findFirst({
      where: { OR: [{ id: bookingId }, { publicId: bookingId }] },
      select: {
        id: true,
        pickupBranchId: true,
        pickupBranch: { select: { cityId: true } },
      },
    });
    if (!booking || !bookingInScope(user, booking)) throw new NotFoundException("Booking not found");
    return booking.id;
  }

  async refundPreview(bookingId: string, user?: AuthUser) {
    const id = user ? await this.assertBookingScope(user, bookingId) : bookingId;
    const booking = await prisma.booking.findFirst({
      where: { OR: [{ id }, { publicId: id }] },
      include: { payments: { include: { refunds: true }, orderBy: { createdAt: "asc" } } },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    const policy = this.bookings.previewCancelPolicy(booking.rentalType, booking.startsAt);
    const payments = booking.payments
      .filter((payment) => payment.status === "SUCCESS" || payment.status === "PARTIALLY_REFUNDED" || payment.status === "REFUNDED")
      .map((payment) => {
        const refundedPaise = payment.refunds.reduce((sum, row) => sum + row.amountPaise, 0);
        return {
          id: payment.id,
          kind: payment.kind,
          status: payment.status,
          amountPaise: payment.amountPaise,
          refundedPaise,
          refundablePaise: Math.max(0, payment.amountPaise - refundedPaise),
        };
      });
    const paidPaise = payments.reduce((sum, row) => sum + row.amountPaise, 0);
    const refundedPaise = payments.reduce((sum, row) => sum + row.refundedPaise, 0);
    const hireRefundablePaise = payments
      .filter((row) => HIRE_REFUND_KINDS.includes(row.kind))
      .reduce((sum, row) => sum + row.refundablePaise, 0);
    const depositRefundablePaise = payments
      .filter((row) => row.kind === "DEPOSIT")
      .reduce((sum, row) => sum + row.refundablePaise, 0);
    const policyBase = payments
      .filter((row) => ["TOKEN", "BALANCE", "WALLET"].includes(row.kind))
      .reduce((sum, row) => sum + Math.min(row.refundablePaise, Math.round((row.amountPaise * policy.refundPct) / 100)), 0);
    return {
      bookingId: booking.id,
      publicId: booking.publicId,
      status: booking.status,
      policyPct: policy.refundPct,
      policyHoursBefore: Math.round(policy.hoursBefore * 10) / 10,
      policyRefundPaise: policyBase,
      paidPaise,
      refundedPaise,
      refundablePaise: payments.reduce((sum, row) => sum + row.refundablePaise, 0),
      hireRefundablePaise,
      depositRefundablePaise,
      payments,
    };
  }

  async refundBooking(actor: AuthUser, bookingId: string, input: BookingRefundInput) {
    const id = await this.assertBookingScope(actor, bookingId);
    const booking = await prisma.booking.findUnique({ where: { id } });
    if (!booking) throw new NotFoundException("Booking not found");
    if (input.cancel && booking.status === "COMPLETED") {
      throw new BadRequestException("Completed trips stay completed. Issue a refund without cancelling.");
    }
    const preview = await this.refundPreview(id);
    const reason = input.reason?.trim() || (input.cancel ? "admin cancel refund" : "admin refund");
    const mode = input.mode || (input.amountPaise != null ? "custom" : "full");
    const slices = this.planBookingRefund(preview, { ...input, mode });
    let refundPaise = 0;
    const refunds = [];
    for (const slice of slices) {
      refunds.push(await this.refund(slice.paymentId, slice.amountPaise, { actorId: actor.id, reason }));
      refundPaise += slice.amountPaise;
    }
    if (mode !== "none" && !slices.length && !input.cancel) {
      throw new BadRequestException("Nothing left to refund on this booking");
    }
    let cancelled = null;
    if (input.cancel) {
      cancelled = await this.bookings.adminCancel(id, reason, actor.id, {
        refundPaise,
        refundPct: mode === "policy" ? preview.policyPct : refundPaise > 0 ? 100 : 0,
      });
    }
    await this.partners.syncRefundLedger(id);
    await invalidateUserBookings(booking.userId);
    const fresh = await this.bookings.get(id);
    return {
      ...fresh,
      refundPaise,
      refundPct: mode === "policy" ? preview.policyPct : undefined,
      refunds,
      cancelled: Boolean(cancelled),
    };
  }

  async policyRefund(bookingId: string, refundPct: number) {
    const preview = await this.refundPreview(bookingId);
    const slices = this.planBookingRefund(preview, {
      mode: "policy",
      includeDeposit: false,
      reason: "cancellation policy",
    }, refundPct);
    let total = 0;
    for (const slice of slices) {
      await this.refund(slice.paymentId, slice.amountPaise, { reason: "cancellation policy" });
      total += slice.amountPaise;
    }
    return { refundPaise: total };
  }

  private planBookingRefund(
    preview: Awaited<ReturnType<PaymentEngine["refundPreview"]>>,
    input: BookingRefundInput,
    policyPct = preview.policyPct
  ) {
    if (input.mode === "none") return [] as { paymentId: string; amountPaise: number }[];
    const kinds = new Set<PaymentKind>(
      input.kinds?.length
        ? input.kinds
        : input.paymentId
          ? ALL_REFUND_KINDS
          : input.includeDeposit
            ? ALL_REFUND_KINDS
            : [...HIRE_REFUND_KINDS, "PENALTY"]
    );
    let rows = preview.payments.filter((row) => row.refundablePaise > 0 && kinds.has(row.kind));
    if (input.paymentId) rows = rows.filter((row) => row.id === input.paymentId);
    rows = [...rows].sort(
      (a, b) => REFUND_KIND_ORDER.indexOf(a.kind) - REFUND_KIND_ORDER.indexOf(b.kind)
    );

    if (input.mode === "policy") {
      return rows
        .filter((row) => ["TOKEN", "BALANCE", "WALLET"].includes(row.kind) || (input.includeDeposit && row.kind === "DEPOSIT"))
        .map((row) => ({
          paymentId: row.id,
          amountPaise:
            row.kind === "DEPOSIT"
              ? row.refundablePaise
              : Math.min(row.refundablePaise, Math.round((row.amountPaise * policyPct) / 100)),
        }))
        .filter((row) => row.amountPaise > 0);
    }

    if (input.mode === "full") {
      return rows.map((row) => ({ paymentId: row.id, amountPaise: row.refundablePaise }));
    }

    let left = Math.round(Number(input.amountPaise));
    if (!Number.isFinite(left) || left <= 0) {
      throw new BadRequestException("Enter the refund amount");
    }
    const max = rows.reduce((sum, row) => sum + row.refundablePaise, 0);
    if (left > max) throw new BadRequestException("Refund amount is more than the refundable balance");
    const slices: { paymentId: string; amountPaise: number }[] = [];
    for (const row of rows) {
      if (left <= 0) break;
      const take = Math.min(left, row.refundablePaise);
      if (take > 0) slices.push({ paymentId: row.id, amountPaise: take });
      left -= take;
    }
    return slices;
  }

  private async afterRefund(
    payment: { id: string; bookingId: string; kind: PaymentKind; booking: { userId: string; publicId: string } },
    amountPaise: number,
    actorId?: string,
    reason?: string
  ) {
    if (payment.kind === "WALLET") {
      const wallet = await prisma.wallet.upsert({
        where: { userId: payment.booking.userId },
        create: { userId: payment.booking.userId, balancePaise: 0 },
        update: {},
      });
      await prisma.$transaction([
        prisma.wallet.update({
          where: { id: wallet.id },
          data: { balancePaise: { increment: amountPaise } },
        }),
        prisma.walletTxn.create({
          data: {
            walletId: wallet.id,
            amountPaise,
            reason: reason?.trim() || `Wallet refund ${payment.booking.publicId}`,
          },
        }),
      ]);
    }
    if (payment.kind === "DEPOSIT") {
      const deposits = await prisma.payment.findMany({
        where: {
          bookingId: payment.bookingId,
          kind: "DEPOSIT",
          status: { in: ["SUCCESS", "PARTIALLY_REFUNDED", "REFUNDED"] },
        },
        include: { refunds: true },
      });
      const remaining = deposits.reduce((sum, row) => {
        const refunded = row.refunds.reduce((inner, refund) => inner + refund.amountPaise, 0);
        return sum + Math.max(0, row.amountPaise - refunded);
      }, 0);
      if (remaining <= 0) {
        await prisma.securityDeposit.updateMany({
          where: { bookingId: payment.bookingId },
          data: { held: false, released: true },
        });
      }
    }
    await this.partners.syncRefundLedger(payment.bookingId);
    await invalidateUserBookings(payment.booking.userId);
    if (actorId) {
      await prisma.auditLog.create({
        data: {
          actorId,
          action: "payment.refund",
          entity: "Payment",
          entityId: payment.id,
          payload: { bookingId: payment.bookingId, amountPaise, reason: reason || null },
        },
      }).catch(() => undefined);
    }
  }

  // ─── Admin: deposit ─────────────────────────────────

  async depositCapture(id: string) {
    return prisma.securityDeposit.update({
      where: { id },
      data: { held: true, released: false },
    });
  }

  async depositRelease(id: string) {
    return prisma.securityDeposit.update({
      where: { id },
      data: { held: false, released: true },
    });
  }

  /** Called from fleet return inspection to auto-release deposit */
  async depositReleaseByBooking(bookingId: string) {
    const deposit = await prisma.securityDeposit.findUnique({ where: { bookingId } });
    if (!deposit || deposit.released) return { skipped: true, reason: "no deposit" };

    const ret = await prisma.inspection.findFirst({
      where: { bookingId, type: "RETURN" },
      include: { damages: true },
      orderBy: { createdAt: "desc" },
    });
    if (!ret || ret.status !== "CLOSED") {
      return { skipped: true, reason: "return inspection not closed" };
    }
    if (ret.damages.some((d) => d.status === "OPEN")) {
      return { skipped: true, reason: "open damages" };
    }

    return prisma.securityDeposit.update({
      where: { id: deposit.id },
      data: { held: false, released: true },
    });
  }

  /** Damage / penalty extra from fleet return inspection. Creates invoice line for the customer. */
  async raisePenalty(bookingId: string, label: string, amountPaise: number) {
    const booking = await prisma.booking.findFirst({
      where: { OR: [{ id: bookingId }, { publicId: bookingId }] },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    const amount = Number(amountPaise);
    if (!label?.trim() || !Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException("Penalty label and amount required");
    }
    const extra = await prisma.bookingExtra.create({
      data: { bookingId: booking.id, label: label.trim(), amountPaise: amount },
    });
    await prisma.booking.update({
      where: { id: booking.id },
      data: { amountPaise: { increment: amount } },
    });
    const payment = await prisma.payment.create({
      data: {
        bookingId: booking.id,
        kind: "PENALTY",
        status: "SUCCESS",
        amountPaise: amount,
        razorpayOrderId: `penalty_${Date.now()}_${extra.id.slice(-6)}`,
      },
    });
    await this.afterSuccess(payment.id, extra.label);
    return { id: extra.id, paymentId: payment.id, extra };
  }

  // ─── Admin: list all payments ───────────────────────

  async adminList(user: AuthUser, query?: { status?: string; kind?: string; q?: string }) {
    const scope = bookingScopeWhere(user);
    const where: Record<string, unknown> = {};
    if (query?.status) where.status = query.status;
    if (query?.kind) where.kind = query.kind;
    if (query?.q || Object.keys(scope).length) {
      where.booking = {
        ...scope,
        ...(query?.q ? { publicId: { contains: query.q, mode: "insensitive" } } : {}),
      };
    }
    return prisma.payment.findMany({
      where,
      include: {
        booking: { select: { publicId: true, rentalType: true, userId: true } },
        refunds: true,
        attempts: true,
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
  }

  async adminInvoices() {
    return prisma.invoice.findMany({
      include: {
        lines: true,
        booking: { select: { publicId: true, rentalType: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
  }

  async adminDeposits() {
    return prisma.securityDeposit.findMany({
      include: {
        booking: { select: { publicId: true, status: true, rentalType: true } },
      },
      orderBy: { bookingId: "desc" },
    });
  }

  // ─── Internal helpers ───────────────────────────────

  private async remainingBalance(booking: { id: string; amountPaise: number }) {
    const paid = await prisma.payment.aggregate({
      where: {
        bookingId: booking.id,
        status: "SUCCESS",
        kind: { in: ["TOKEN", "BALANCE", "WALLET"] },
      },
      _sum: { amountPaise: true },
    });
    return Math.max(0, booking.amountPaise - (paid._sum.amountPaise ?? 0));
  }

  /** Token due after prior TOKEN + WALLET successes (BALANCE is separate). */
  private async remainingToken(booking: { id: string; amountPaise: number; tokenPaise?: number }) {
    const paid = await prisma.payment.aggregate({
      where: {
        bookingId: booking.id,
        status: "SUCCESS",
        kind: { in: ["TOKEN", "WALLET"] },
      },
      _sum: { amountPaise: true },
    });
    return Math.max(0, tokenDuePaise(booking.tokenPaise, booking.amountPaise) - (paid._sum.amountPaise ?? 0));
  }

  private async assertTokenCheckout(booking: {
    userId: string;
    termsAcceptedAt: Date | null;
  }) {
    if (!booking.termsAcceptedAt) {
      throw new BadRequestException("Accept the terms and conditions before paying the token");
    }
    const user = await prisma.user.findUnique({
      where: { id: booking.userId },
      include: { profile: true },
    });
    if (!user?.email) throw new BadRequestException("Email is required");
    if (!user.phone) throw new BadRequestException("Phone number is required");
    if (!user.profile?.fullName?.trim()) throw new BadRequestException("Name is required");
    if (!user.profile.dateOfBirth) throw new BadRequestException("Date of birth is required");
  }

  private async markSuccess(paymentId: string, razorpayPaymentId: string, eventId: string) {
    const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new NotFoundException("Payment not found");
    if (payment.status === "SUCCESS") {
      // Status may have been marked paid while booking advance lagged — finish that.
      void this.afterSuccess(paymentId).catch((err) => {
        console.error("payment afterSuccess retry failed", paymentId, err);
      });
      return payment;
    }
    const uniqueEventId = eventId.includes(paymentId)
      ? eventId
      : `${eventId}:${paymentId}`;
    try {
      await prisma.payment.update({
        where: { id: paymentId },
        data: {
          status: "SUCCESS",
          razorpayPaymentId,
          eventId: uniqueEventId,
        },
      });
    } catch (err) {
      // Race with webhook: another writer may have claimed this eventId or already succeeded.
      const again = await prisma.payment.findUnique({ where: { id: paymentId } });
      if (again?.status === "SUCCESS") return again;
      console.error("markSuccess update failed", paymentId, err);
      throw new BadGatewayException(
        "Payment was received but confirmation failed. Tap Pay again — we will sync it."
      );
    }
    await prisma.paymentAttempt.create({
      data: { paymentId, payload: { eventId: uniqueEventId, razorpayPaymentId } },
    });
    // Await booking advance so the customer does not stay on Token due after a real charge.
    try {
      await this.afterSuccess(paymentId);
    } catch (err) {
      console.error("payment afterSuccess failed", paymentId, err);
    }
    return prisma.payment.findUnique({ where: { id: paymentId } });
  }

  private async afterSuccess(paymentId: string, lineLabel?: string) {
    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        booking: {
          include: {
            pickupBranch: { include: { city: true } },
            user: { include: { addresses: { where: { isDefault: true }, take: 1 } } },
          },
        },
      },
    });
    if (!payment) return;
    await invalidateUserBookings(payment.booking.userId);

    // ── GST: CGST+SGST if same state, IGST if inter-state ──
    const supplierState = payment.booking.pickupBranch?.city?.state ?? SUPPLIER_STATE;
    const customerState =
      payment.booking.user?.addresses?.[0]?.state ?? supplierState;

    const gstPaise = Math.round(payment.amountPaise * GST_RATE);
    const sameState = supplierState.toUpperCase() === customerState.toUpperCase();
    const cgstPaise = sameState ? Math.round(gstPaise / 2) : 0;
    const sgstPaise = sameState ? gstPaise - cgstPaise : 0;
    const igstPaise = sameState ? 0 : gstPaise;

    let invoiceNumber = "";
    try {
      const allocated = await allocateInvoiceNumber();
      const gstLines = sameState
        ? [
            { label: "CGST 9%", amountPaise: cgstPaise },
            { label: "SGST 9%", amountPaise: sgstPaise },
          ]
        : [{ label: "IGST 18%", amountPaise: igstPaise }];

      const invoice = await prisma.invoice.create({
        data: {
          bookingId: payment.bookingId,
          seriesId: allocated.seriesId,
          number: allocated.number,
          amountPaise: payment.amountPaise,
          gstPaise,
          cgstPaise,
          sgstPaise,
          igstPaise,
          supplierState,
          customerState,
          lines: {
            create: [
              { label: lineLabel || `${payment.kind} payment`, amountPaise: payment.amountPaise - gstPaise },
              ...gstLines,
            ],
          },
        },
      });
      invoiceNumber = invoice.number;
      await prisma.invoice.update({
        where: { id: invoice.id },
        data: { pdfUrl: `/v1/me/invoices/${invoice.id}/pdf` },
      });
    } catch (err) {
      console.error("invoice create failed", paymentId, err);
    }

    if (payment.kind === "DEPOSIT") {
      await prisma.securityDeposit.upsert({
        where: { bookingId: payment.bookingId },
        create: { bookingId: payment.bookingId, amountPaise: payment.amountPaise, held: true },
        update: { amountPaise: payment.amountPaise, held: true },
      });
    }
    if (payment.kind === "TOKEN" || payment.kind === "BALANCE") {
      try {
        await this.bookings.paymentCaptured(payment.bookingId);
      } catch (err) {
        console.error("paymentCaptured via BookingEngine failed, trying HTTP", err);
        await internalFetch(
          serviceUrls().booking,
          `/internal/bookings/${payment.bookingId}/payment-captured`,
          { method: "POST", body: "{}" }
        );
      }
    }

    const web = (process.env.WEB_ORIGIN || process.env.WEB_URL || "http://localhost:3000").replace(/\/$/, "");
    void internalFetch(serviceUrls().notification, "/internal/notify", {
      method: "POST",
      body: JSON.stringify({
        template: "payment_receipt",
        toUserId: payment.booking.userId,
        ref: payment.booking.publicId,
        data: {
          publicId: payment.booking.publicId,
          invoiceNumber: invoiceNumber || payment.booking.publicId,
          amount: `₹${(payment.amountPaise / 100).toLocaleString("en-IN")}`,
          kind: payment.kind,
          invoiceUrl: `${web}/account/invoices`,
        },
      }),
    }).catch(() => undefined);
  }

  async invoicePdf(userId: string, invoiceId: string, staff = false) {
    const invoice = await this.invoiceForUser(userId, invoiceId, staff);
    return {
      filename: `${invoice.number}.pdf`,
      buffer: await buildInvoicePdf({
        number: invoice.number,
        createdAt: invoice.createdAt,
        amountPaise: invoice.amountPaise,
        gstPaise: invoice.gstPaise,
        cgstPaise: invoice.cgstPaise,
        sgstPaise: invoice.sgstPaise,
        igstPaise: invoice.igstPaise,
        supplierState: invoice.supplierState,
        customerState: invoice.customerState,
        gstin: invoice.series?.gstin,
        lines: invoice.lines,
        booking: invoice.booking
          ? {
              ...invoice.booking,
              customerName: invoice.booking.user?.profile?.fullName || null,
              customerEmail: invoice.booking.user?.email || null,
            }
          : invoice.booking,
      }),
    };
  }

  reconList() {
    return prisma.payoutReconciliation.findMany({
      orderBy: { createdAt: "desc" },
      take: 500,
    });
  }

  async reconcile() {
    const now = new Date();
    if (this.mockMode()) {
      const payments = await prisma.payment.findMany({
        where: { status: { in: ["SUCCESS", "REFUNDED", "PARTIALLY_REFUNDED"] } },
        take: 500,
      });
      const rows = [];
      for (const p of payments) {
        const razorpayPaymentId = p.razorpayPaymentId || `internal:${p.id}`;
        const offline = p.razorpayOrderId?.startsWith("offline_");
        const row = await prisma.payoutReconciliation.upsert({
          where: { razorpayPaymentId },
          create: {
            razorpayPaymentId,
            razorpaySettlementId: offline ? "offline" : `setl_mock_${p.id}`,
            amountPaise: p.amountPaise,
            status: offline ? "OFFLINE" : "MATCHED",
            notes: "Mock reconciliation (PAYMENTS_MOCK or no Razorpay keys)",
            settledAt: now,
          },
          update: {
            amountPaise: p.amountPaise,
            status: offline ? "OFFLINE" : "MATCHED",
            notes: "Mock reconciliation (PAYMENTS_MOCK or no Razorpay keys)",
            settledAt: now,
          },
        });
        rows.push(row);
      }
      return { mock: true, count: rows.length, rows };
    }

    const months: { year: number; month: number }[] = [];
    for (let i = 0; i < 3; i += 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push({ year: d.getFullYear(), month: d.getMonth() + 1 });
    }

    type ReconItem = {
      entity_id?: string;
      type?: string;
      amount?: number;
      credit?: number;
      fee?: number;
      tax?: number;
      settlement_id?: string;
      settled_at?: number;
    };
    const items: ReconItem[] = [];
    for (const { year, month } of months) {
      const res = await fetch(
        `https://api.razorpay.com/v1/settlements/recon/combined?year=${year}&month=${month}`,
        { headers: { Authorization: `Basic ${this.razorpayAuth()}` } }
      );
      const data = (await res.json()) as { items?: ReconItem[]; error?: { description?: string } };
      if (!res.ok) {
        throw new BadRequestException(data.error?.description ?? "Razorpay recon fetch failed");
      }
      items.push(...(data.items ?? []).filter((it) => it.type === "payment" || !it.type));
    }

    const seen = new Set<string>();
    const rows = [];
    for (const item of items) {
      const razorpayPaymentId = item.entity_id;
      if (!razorpayPaymentId) continue;
      seen.add(razorpayPaymentId);
      const amountPaise = item.credit ?? item.amount ?? 0;
      const internal = await prisma.payment.findFirst({
        where: { razorpayPaymentId },
      });
      let status = "UNMATCHED_RAZORPAY";
      let notes: string | null = "Present in Razorpay settlements, missing internally";
      if (internal) {
        if (internal.amountPaise === amountPaise) {
          status = "MATCHED";
          notes = null;
        } else {
          status = "MISMATCH";
          notes = `Internal ${internal.amountPaise} paise vs Razorpay ${amountPaise} paise`;
        }
      }
      const row = await prisma.payoutReconciliation.upsert({
        where: { razorpayPaymentId },
        create: {
          razorpayPaymentId,
          razorpaySettlementId: item.settlement_id,
          amountPaise,
          feePaise: item.fee ?? 0,
          taxPaise: item.tax ?? 0,
          status,
          notes,
          settledAt: item.settled_at ? new Date(item.settled_at * 1000) : now,
        },
        update: {
          razorpaySettlementId: item.settlement_id,
          amountPaise,
          feePaise: item.fee ?? 0,
          taxPaise: item.tax ?? 0,
          status,
          notes,
          settledAt: item.settled_at ? new Date(item.settled_at * 1000) : now,
        },
      });
      rows.push(row);
    }

    const unmatchedInternal = await prisma.payment.findMany({
      where: {
        status: { in: ["SUCCESS", "REFUNDED", "PARTIALLY_REFUNDED"] },
        razorpayPaymentId: { not: null },
        NOT: { razorpayOrderId: { startsWith: "offline_" } },
      },
      take: 500,
    });
    for (const p of unmatchedInternal) {
      const id = p.razorpayPaymentId as string;
      if (seen.has(id)) continue;
      const row = await prisma.payoutReconciliation.upsert({
        where: { razorpayPaymentId: id },
        create: {
          razorpayPaymentId: id,
          amountPaise: p.amountPaise,
          status: "UNMATCHED_INTERNAL",
          notes: "Paid internally, not yet in Razorpay settlement report",
        },
        update: {
          amountPaise: p.amountPaise,
          status: "UNMATCHED_INTERNAL",
          notes: "Paid internally, not yet in Razorpay settlement report",
        },
      });
      rows.push(row);
    }

    return { mock: false, count: rows.length, rows };
  }
}
