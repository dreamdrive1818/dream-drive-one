import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  forwardRef,
} from "@nestjs/common";
import { PaymentEngine } from "../payment/payment.service";
import { createHash, randomInt, timingSafeEqual } from "crypto";
import {
  BookingStatus,
  OfferType,
  RentalType,
  TripDirection,
} from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { bookingsCacheKey, invalidateUserBookings, invalidateUserProfile, remember } from "../../lib/cache";
import { addMinutes, daysBetween, hoursBetween, hourInIst, isNightHour, nightsBetween, internalFetch, serviceUrls } from "../../lib/http";
import type { AuthUser } from "../../lib/auth";
import { freezeBookingCommission } from "../../lib/commission";
import { assertPartnerContractActive, bookingScopeWhere, vehicleScopeWhere, dlCovers, insuranceCovers } from "../../lib/vehicle-rules";
import { DEFAULT_TOKEN_PAISE } from "../../lib/token";

const HOLD_MINUTES = Number(process.env.HOLD_MINUTES ?? 15);
const STAFF_HOLD_HOURS = Number(process.env.STAFF_HOLD_HOURS ?? 48);
const STAFF_CREATED = "staff booking";
const QUOTE_TTL_MINUTES = Number(process.env.QUOTE_TTL_MINUTES ?? 20);
const NO_SHOW_GRACE_HOURS = Number(process.env.NO_SHOW_GRACE_HOURS ?? 2);
const MIN_OFFER_FLOOR_PAISE = 100;
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_WINDOW_MS = 15 * 60 * 1000;
const OTP_MAX_SEND = 3;
const OTP_MAX_ATTEMPTS = 5;

const MAX_DAYS_BY_TYPE: Record<RentalType, number> = {
  SELF_DRIVE: 30,
  WITH_DRIVER_LOCAL: 7,
  WITH_DRIVER_INTERCITY: 15,
  AIRPORT: 2,
  OUTSTATION: 15,
  ONE_WAY: 5,
  TOUR_PACKAGE: 21,
  SUBSCRIPTION: 365,
};

const ACTIVE_TRIP: BookingStatus[] = [
  "CONFIRMED",
  "HANDOVER",
  "ONGOING",
  "RETURN_PENDING",
];

const DRIVER_ON_TRIP: BookingStatus[] = ["HANDOVER", "ONGOING", "RETURN_PENDING"];

const CANCEL_LOCKED: BookingStatus[] = ["HANDOVER", "ONGOING", "COMPLETED"];

type PolicyBand = { hours: number; refundPct: number };

const CANCEL_POLICY: Record<RentalType, PolicyBand[]> = {
  SELF_DRIVE: [
    { hours: 48, refundPct: 100 },
    { hours: 24, refundPct: 50 },
    { hours: 0, refundPct: 0 },
  ],
  WITH_DRIVER_LOCAL: [
    { hours: 24, refundPct: 100 },
    { hours: 6, refundPct: 50 },
    { hours: 0, refundPct: 0 },
  ],
  WITH_DRIVER_INTERCITY: [
    { hours: 48, refundPct: 100 },
    { hours: 12, refundPct: 50 },
    { hours: 0, refundPct: 0 },
  ],
  AIRPORT: [
    { hours: 12, refundPct: 100 },
    { hours: 3, refundPct: 50 },
    { hours: 0, refundPct: 0 },
  ],
  OUTSTATION: [
    { hours: 48, refundPct: 100 },
    { hours: 12, refundPct: 50 },
    { hours: 0, refundPct: 0 },
  ],
  ONE_WAY: [
    { hours: 24, refundPct: 100 },
    { hours: 6, refundPct: 50 },
    { hours: 0, refundPct: 0 },
  ],
  TOUR_PACKAGE: [
    { hours: 72, refundPct: 100 },
    { hours: 24, refundPct: 50 },
    { hours: 0, refundPct: 0 },
  ],
  SUBSCRIPTION: [
    { hours: 168, refundPct: 100 },
    { hours: 48, refundPct: 50 },
    { hours: 0, refundPct: 0 },
  ],
};

type QuotePayload = {
  days: number;
  hours: number;
  nights?: number;
  pickupBranchId: string;
  dropBranchId: string;
  extraKmPaise: number | null;
  extras?: { label: string; amountPaise: number }[];
  packageId?: string;
  terminalId?: string;
  flightNumber?: string;
  waitMinutes?: number;
  estimatedKm?: number;
  tripDirection?: TripDirection;
  doorstepPickup?: boolean;
  doorstepDrop?: boolean;
  pickupAddress?: string;
  dropAddress?: string;
  pickupFeePaise?: number;
  dropFeePaise?: number;
  grossPaise: number;
  oneWayPaise?: number;
  waitPaise?: number;
  nightPaise?: number;
  driverAllowancePaise?: number;
  breakdown?: { label: string; amountPaise: number }[];
};

type ExtraInput = { label?: string; amountPaise?: number };

export type CustomerEssentials = {
  fullName?: string;
  email?: string;
  phone?: string;
  dateOfBirth?: string;
  termsAccepted?: boolean;
  address?: { line1?: string; line2?: string; city?: string; state?: string; zip?: string };
};

export type AdminCreateInput = {
  userId?: string;
  customerEmail?: string;
  customerName?: string;
  customerPhone?: string;
  dateOfBirth?: string;
  termsAccepted?: boolean;
  address?: CustomerEssentials["address"];
  carModelId: string;
  vehicleId?: string;
  rentalType: RentalType;
  startsAt: string;
  endsAt: string;
  pickupBranchId?: string;
  dropBranchId?: string;
  offerCode?: string;
  extras?: ExtraInput[];
  notes?: string;
  flightNumber?: string;
  packageId?: string;
  terminalId?: string;
  waitMinutes?: number;
  estimatedKm?: number;
  tripDirection?: TripDirection;
  doorstepPickup?: boolean;
  doorstepDrop?: boolean;
  pickupAddress?: string;
  dropAddress?: string;
  comped?: boolean;
  offline?: boolean;
  amountPaise?: number;
  depositPaise?: number;
  tokenPaise?: number;
};

@Injectable()
export class BookingEngine {
  constructor(
    @Optional()
    @Inject(forwardRef(() => PaymentEngine))
    private readonly payments?: PaymentEngine
  ) {}

  async quote(input: {
    userId?: string;
    carModelId: string;
    rentalType: RentalType;
    startsAt: string;
    endsAt: string;
    pickupBranchId?: string;
    dropBranchId?: string;
    offerCode?: string;
    extras?: ExtraInput[];
    packageId?: string;
    terminalId?: string;
    flightNumber?: string;
    waitMinutes?: number;
    estimatedKm?: number;
    tripDirection?: TripDirection;
    doorstepPickup?: boolean;
    doorstepDrop?: boolean;
    pickupAddress?: string;
    dropAddress?: string;
  }) {
    const priced = await this.priceWindow({ ...input, allowPast: false });
    const quote = await prisma.quote.create({
      data: {
        userId: input.userId,
        carModelId: input.carModelId,
        rentalType: input.rentalType,
        startsAt: priced.startsAt,
        endsAt: priced.endsAt,
        amountPaise: priced.amountPaise,
        depositPaise: priced.depositPaise,
        tokenPaise: priced.tokenPaise,
        offerId: priced.offerId,
        expiresAt: addMinutes(new Date(), QUOTE_TTL_MINUTES),
        payload: priced.payload,
      },
    });
    return this.hydrateQuote(quote);
  }

  async getQuote(id: string, userId: string, staff: boolean) {
    const quote = await prisma.quote.findUnique({ where: { id } });
    if (!quote) throw new NotFoundException("Quote not found");
    if (quote.userId && quote.userId !== userId && !staff) {
      throw new BadRequestException("Not your quote");
    }
    return this.hydrateQuote(quote);
  }

  async applyOffer(quoteId: string, code: string, userId?: string) {
    const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
    if (!quote || quote.expiresAt < new Date()) {
      throw new BadRequestException("Quote expired");
    }
    if (quote.userId && userId && quote.userId !== userId) {
      throw new BadRequestException("Not your quote");
    }
    const payload = (quote.payload ?? {}) as QuotePayload;
    const extrasPaise = this.sumExtras(payload.extras);
    const gross = payload.grossPaise ?? Math.max(0, quote.amountPaise - extrasPaise);
    let cityId: string | null = null;
    if (payload.pickupBranchId) {
      const branch = await prisma.branch.findUnique({
        where: { id: payload.pickupBranchId },
        select: { cityId: true },
      });
      cityId = branch?.cityId ?? null;
    }
    const offer = await this.validOffer(code, userId, {
      cityId,
      rentalType: quote.rentalType,
      days: payload.days ?? daysBetween(quote.startsAt, quote.endsAt),
    });
    const discounted = this.discount(gross, offer);
    const amountPaise = discounted + extrasPaise;
    const updated = await prisma.quote.update({
      where: { id: quoteId },
      data: {
        amountPaise,
        offerId: offer.id,
        payload: { ...payload, grossPaise: gross },
      },
    });
    return this.hydrateQuote(updated);
  }

  async createBooking(userId: string, quoteId: string, opts: { staff?: boolean; vehicleId?: string } = {}) {
    const quote = await prisma.quote.findUnique({ where: { id: quoteId } });
    if (!quote || quote.expiresAt < new Date()) {
      throw new BadRequestException("Quote expired");
    }
    if (quote.userId && quote.userId !== userId) {
      throw new BadRequestException("Not your quote");
    }
    const existing = await prisma.booking.findUnique({ where: { quoteId } });
    if (existing) {
      if (existing.status === "HOLD" || existing.status === "AWAITING_PAYMENT") {
        return this.get(existing.id);
      }
      await prisma.booking.update({
        where: { id: existing.id },
        data: { quoteId: null },
      });
    }

    const payload = (quote.payload ?? {}) as QuotePayload;
    if (!payload.pickupBranchId) throw new BadRequestException("Quote is missing pickup branch");

    const booking = await prisma.booking.create({
      data: {
        publicId: this.publicId(),
        userId,
        quoteId: quote.id,
        carModelId: quote.carModelId,
        rentalType: quote.rentalType,
        tripDirection: payload.tripDirection ?? null,
        status: "HOLD",
        startsAt: quote.startsAt,
        endsAt: quote.endsAt,
        pickupBranchId: payload.pickupBranchId,
        dropBranchId: payload.dropBranchId || payload.pickupBranchId,
        doorstepPickup: Boolean(payload.doorstepPickup),
        doorstepDrop: Boolean(payload.doorstepDrop),
        pickupAddress: payload.pickupAddress || null,
        dropAddress: payload.dropAddress || null,
        pickupFeePaise: payload.pickupFeePaise || 0,
        dropFeePaise: payload.dropFeePaise || 0,
        amountPaise: quote.amountPaise,
        depositPaise: quote.depositPaise,
        tokenPaise: quote.tokenPaise > 0 ? quote.tokenPaise : DEFAULT_TOKEN_PAISE,
        offerId: quote.offerId,
        flightNumber: payload.flightNumber ?? null,
        terminalId: payload.terminalId ?? null,
        packageId: payload.packageId ?? null,
        estimatedKm: payload.estimatedKm ?? null,
        waitMinutes: payload.waitMinutes ?? null,
        extras: payload.extras?.length
          ? { create: payload.extras.map((e) => ({ label: e.label, amountPaise: e.amountPaise })) }
          : undefined,
        history: {
          create: { to: "HOLD", reason: opts.staff ? STAFF_CREATED : "quote confirmed" },
        },
      },
    });

    try {
      const reserved = await internalFetch<{ vehicleId: string }>(
        serviceUrls().catalog,
        "/internal/availability/reserve",
        {
          method: "POST",
          body: JSON.stringify({
            carModelId: quote.carModelId,
            vehicleId: opts.vehicleId || undefined,
            startsAt: quote.startsAt.toISOString(),
            endsAt: quote.endsAt.toISOString(),
            bookingId: booking.id,
          }),
        }
      );
      await prisma.booking.update({
        where: { id: booking.id },
        data: { vehicleId: reserved.vehicleId, status: "AWAITING_PAYMENT" },
      });
      await freezeBookingCommission(booking.id);
      await prisma.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          from: "HOLD",
          to: "AWAITING_PAYMENT",
        },
      });
      await this.emitRealtime(booking.id, booking.publicId, "AWAITING_PAYMENT", "vehicle reserved");
    } catch (err) {
      const mock =
        process.env.PAYMENTS_MOCK === "true" ||
        process.env.BOOKINGS_MOCK === "true" ||
        process.env.NODE_ENV === "development";
      if (mock) {
        await prisma.booking.update({
          where: { id: booking.id },
          data: { status: "AWAITING_PAYMENT" },
        });
        await prisma.bookingStatusHistory.create({
          data: {
            bookingId: booking.id,
            from: "HOLD",
            to: "AWAITING_PAYMENT",
            reason: "mock booking — vehicle assigned later",
          },
        });
        await invalidateUserBookings(userId);
        const mockBooking = await this.get(booking.id);
        void this.notifyOpsBookingTask(booking.id);
        return mockBooking;
      }
      await prisma.booking.update({
        where: { id: booking.id },
        data: { status: "CANCELLED" },
      });
      await prisma.bookingStatusHistory.create({
        data: {
          bookingId: booking.id,
          from: "HOLD",
          to: "CANCELLED",
          reason: "no vehicle available",
        },
      });
      const message = err instanceof Error ? err.message : "";
      if (/no vehicle available|vehicle no longer free/i.test(message)) {
        throw new BadRequestException("No vehicle available for these dates. Try another car or dates.");
      }
      throw err;
    }

    if (quote.offerId && userId) {
      await prisma.offerRedemption.create({
        data: { offerId: quote.offerId, userId },
      }).catch(() => undefined);
      await this.expireOfferIfUsedUp(quote.offerId);
    }

    await invalidateUserBookings(userId);
    const created = await this.get(booking.id);
    void this.notifyOpsBookingTask(booking.id);
    return created;
  }

  async get(id: string) {
    const booking = await prisma.booking.findFirst({
      where: { OR: [{ id }, { publicId: id }] },
      include: this.bookingInclude(),
    });
    if (!booking) return null;
    const carModel =
      booking.vehicle?.carModel ||
      (await prisma.carModel.findUnique({
        where: { id: booking.carModelId },
        select: {
          id: true,
          name: true,
          slug: true,
          type: true,
          seats: true,
          fuel: true,
          transmission: true,
          doorstepPickup: true,
          doorstepDrop: true,
          pickupPaise: true,
          dropPaise: true,
          images: { select: { url: true }, take: 1, orderBy: { sortOrder: "asc" } },
        },
      }));
    return { ...booking, carModel: carModel ?? null };
  }

  mine(userId: string) {
    return remember(bookingsCacheKey(userId), 45, () =>
      prisma.booking.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        include: {
          payments: { select: { id: true, status: true, kind: true, amountPaise: true } },
          kycCase: { select: { id: true, status: true } },
          pickupBranch: { select: { id: true, name: true, cityId: true } },
          dropBranch: { select: { id: true, name: true, cityId: true } },
          subscription: { select: { id: true, status: true, swapCount: true, swapDueReason: true } },
        },
      }).then(async (rows) => {
        const ids = [...new Set(rows.map((b) => b.carModelId))];
        const models = ids.length
          ? await prisma.carModel.findMany({
              where: { id: { in: ids } },
              select: {
                id: true,
                name: true,
                slug: true,
                images: { select: { url: true }, take: 1, orderBy: { sortOrder: "asc" } },
              },
            })
          : [];
        const byId = new Map(models.map((m) => [m.id, m]));
        return rows.map((b) => ({ ...b, carModel: byId.get(b.carModelId) ?? null }));
      })
    );
  }

  previewCancelPolicy(rentalType: RentalType, startsAt: Date) {
    return this.cancelPolicy(rentalType, startsAt);
  }

  async cancel(userId: string, id: string, staff: boolean, reason?: string) {
    const booking = await this.require(id);
    if (!staff && booking.userId !== userId) {
      throw new BadRequestException("Not your booking");
    }
    if (booking.status === "CANCELLED" || booking.status === "NO_SHOW") {
      return { ...(await this.get(booking.id)), refundPaise: 0, refundPct: 0 };
    }
    if (!staff && CANCEL_LOCKED.includes(booking.status)) {
      throw new BadRequestException("Cannot cancel after handover");
    }
    if (staff && booking.status === "COMPLETED") {
      throw new BadRequestException("Completed trips stay completed. Issue a refund from Payments instead.");
    }

    const policy = this.cancelPolicy(booking.rentalType, booking.startsAt);
    const refundPaise = await this.refundPaid(booking.id, policy.refundPct);
    return this.finishCancel(booking, reason ?? (staff ? "admin cancel" : "customer cancel"), refundPaise, policy.refundPct, policy.hoursBefore);
  }

  async adminCancel(
    id: string,
    reason: string,
    actorId?: string,
    meta?: { refundPaise?: number; refundPct?: number }
  ) {
    const booking = await this.require(id);
    if (booking.status === "CANCELLED") return this.get(booking.id);
    if (booking.status === "COMPLETED") {
      throw new BadRequestException("Completed trips stay completed. Issue a refund from Payments instead.");
    }
    const fresh = await this.finishCancel(
      booking,
      reason,
      meta?.refundPaise ?? 0,
      meta?.refundPct ?? 0
    );
    if (actorId) {
      await prisma.auditLog.create({
        data: {
          actorId,
          action: "booking.cancel",
          entity: "Booking",
          entityId: booking.id,
          payload: { reason, refundPaise: meta?.refundPaise ?? 0 },
        },
      }).catch(() => undefined);
    }
    return fresh;
  }

  private async finishCancel(
    booking: { id: string; userId: string; publicId: string; vehicleId: string | null },
    reason: string,
    refundPaise: number,
    refundPct: number,
    hoursBefore?: number
  ) {
    await this.setStatus(booking.id, "CANCELLED", reason);
    await this.releaseVehicle(booking.id);
    if (booking.vehicleId) {
      await prisma.vehicle.updateMany({
        where: { id: booking.vehicleId, status: "ON_TRIP" },
        data: { status: "AVAILABLE" },
      });
    }
    await this.notifyCancelled(booking.userId, booking.publicId, {
      refundPct: String(refundPct),
      refundAmount: formatInr(refundPaise),
      reason,
    });
    await invalidateUserBookings(booking.userId);
    const fresh = await this.get(booking.id);
    return {
      ...fresh,
      refundPaise,
      refundPct,
      policyHoursBeforeStart: hoursBefore != null ? Math.round(hoursBefore * 10) / 10 : undefined,
    };
  }

  /** Cars, vehicles and branches the admin booking form can choose from. */
  async adminOptions(user: AuthUser) {
    const scope = vehicleScopeWhere(user);
    const [cars, vehicles, branches] = await Promise.all([
      prisma.carModel.findMany({
        where: user.cityId ? { cityId: user.cityId } : {},
        orderBy: [{ displayOrder: "asc" }, { name: "asc" }],
        select: {
          id: true,
          name: true,
          type: true,
          cityId: true,
          published: true,
          city: { select: { name: true } },
          pricingRules: { select: { rentalType: true, dailyPaise: true, under12Paise: true, depositPaise: true } },
          doorstepPickup: true,
          doorstepDrop: true,
          pickupPaise: true,
          dropPaise: true,
        },
      }),
      prisma.vehicle.findMany({
        where: { ...scope, status: "AVAILABLE" },
        orderBy: { registration: "asc" },
        select: {
          id: true,
          registration: true,
          carModelId: true,
          branchId: true,
          documents: { select: { kind: true, expiresAt: true } },
        },
      }),
      prisma.branch.findMany({
        where: { active: true },
        orderBy: { name: "asc" },
        select: { id: true, name: true, cityId: true, city: { select: { name: true } } },
      }),
    ]);
    return { cars, vehicles, branches };
  }

  /** Price a trip for the admin booking form without saving a quote. */
  async adminPreview(body: AdminCreateInput) {
    if (!body?.carModelId) throw new BadRequestException("Select a car");
    const priced = await this.priceWindow({ ...body, allowPast: Boolean(body.offline), requireDoorstepAddress: false });
    return {
      amountPaise: priced.amountPaise,
      depositPaise: priced.depositPaise,
      tokenPaise: priced.tokenPaise,
      days: priced.payload.days,
      hours: priced.payload.hours,
      breakdown: priced.payload.breakdown ?? [],
      extras: priced.payload.extras ?? [],
    };
  }

  async adminCreate(body: AdminCreateInput, actorId?: string) {
    if (!body?.carModelId) throw new BadRequestException("Select a car");
    if (!body.rentalType || !(body.rentalType in MAX_DAYS_BY_TYPE)) {
      throw new BadRequestException("Select a rental type");
    }
    const essentials: CustomerEssentials = {
      fullName: body.customerName,
      phone: body.customerPhone,
      dateOfBirth: body.dateOfBirth,
      termsAccepted: body.termsAccepted,
      address: body.address,
    };
    this.validateEssentials(essentials, true);
    const amountPaise = optionalPaise(body.amountPaise, "Hire amount");
    const depositPaise = optionalPaise(body.depositPaise, "Deposit");
    const tokenPaise = optionalPaise(body.tokenPaise, "Token");

    if (body.vehicleId) {
      const vehicle = await prisma.vehicle.findUnique({
        where: { id: body.vehicleId },
        include: { documents: true },
      });
      if (!vehicle) throw new NotFoundException("Vehicle not found");
      if (vehicle.carModelId !== body.carModelId) {
        throw new BadRequestException("Vehicle is a different car model");
      }
      if (vehicle.status !== "AVAILABLE") throw new BadRequestException(`Vehicle is ${vehicle.status}`);
      if (!insuranceCovers(vehicle.documents, new Date(body.endsAt))) {
        throw new BadRequestException("Vehicle insurance must cover the booking dates");
      }
    }

    // Validate the trip before creating a customer account.
    await this.priceWindow({ ...body, userId: undefined, allowPast: Boolean(body.offline) });
    const userId = await this.resolveCustomer(body.userId, body.customerEmail, body.customerName, body.customerPhone);
    await this.applyEssentials(userId, essentials);

    const priced = await this.priceWindow({ ...body, userId, allowPast: Boolean(body.offline) });
    const quote = await prisma.quote.create({
      data: {
        userId,
        carModelId: body.carModelId,
        rentalType: body.rentalType,
        startsAt: priced.startsAt,
        endsAt: priced.endsAt,
        amountPaise: amountPaise ?? priced.amountPaise,
        depositPaise: depositPaise ?? priced.depositPaise,
        tokenPaise: tokenPaise || priced.tokenPaise,
        offerId: priced.offerId,
        expiresAt: addMinutes(new Date(), QUOTE_TTL_MINUTES),
        payload: priced.payload,
      },
    });
    const booking = await this.createBooking(userId, quote.id, { staff: true, vehicleId: body.vehicleId });
    if (!booking) throw new BadRequestException("Could not create booking");

    await prisma.booking.update({
      where: { id: booking.id },
      data: {
        notes: body.notes?.trim() || undefined,
        flightNumber: body.flightNumber?.trim() || undefined,
        termsAcceptedAt: body.termsAccepted ? new Date() : undefined,
      },
    });
    await this.confirmHold(booking.id);

    if (actorId) {
      await prisma.auditLog.create({
        data: {
          actorId,
          action: body.offline ? "booking.offline_create" : "booking.admin_create",
          entity: "Booking",
          entityId: booking.id,
          payload: { publicId: booking.publicId, userId },
        },
      }).catch(() => undefined);
    }

    if (body.comped) {
      await this.advanceAfterPayment(booking.id, "admin-comped (token waived)");
    }
    await invalidateUserBookings(userId);
    return this.get(booking.id);
  }

  private async isStaffCreated(bookingId: string) {
    const row = await prisma.bookingStatusHistory.findFirst({
      where: { bookingId, reason: STAFF_CREATED },
      select: { id: true },
    });
    return Boolean(row);
  }

  async adminEssentials(id: string, body: CustomerEssentials, actorId?: string) {
    const booking = await this.require(id);
    this.validateEssentials(body);
    await this.applyEssentials(booking.userId, body);
    if (body.termsAccepted && !booking.termsAcceptedAt) {
      await prisma.booking.update({ where: { id: booking.id }, data: { termsAcceptedAt: new Date() } });
    }
    if (actorId) {
      await prisma.auditLog.create({
        data: {
          actorId,
          action: "booking.essentials",
          entity: "Booking",
          entityId: booking.id,
          payload: { userId: booking.userId, termsAccepted: Boolean(body.termsAccepted) },
        },
      }).catch(() => undefined);
    }
    return this.get(booking.id);
  }

  async sendOnlineInvite(id: string) {
    const booking = await this.get(id);
    if (!booking) throw new NotFoundException("Booking not found");
    if (["COMPLETED", "CANCELLED", "NO_SHOW"].includes(booking.status)) {
      throw new BadRequestException("This booking is closed");
    }
    const web = siteUrl();
    const nextStep =
      booking.status === "AWAITING_PAYMENT" || booking.status === "HOLD"
        ? "Pay the booking token"
        : booking.status === "AWAITING_KYC"
          ? "Upload your KYC documents"
          : booking.status === "AWAITING_SIGNATURE"
            ? "Sign your rental agreement"
            : "View your trip details";
    const missing = [
      !booking.user?.profile?.fullName && "full name",
      !booking.user?.phone && "mobile number",
      !booking.user?.profile?.dateOfBirth && "date of birth",
      !booking.termsAcceptedAt && "accepted rental terms",
    ].filter(Boolean);
    if (missing.length) {
      throw new BadRequestException(`Complete the customer details first: ${missing.join(", ")}`);
    }
    const actionUrl =
      booking.status === "AWAITING_PAYMENT" || booking.status === "HOLD"
        ? `${web}/checkout/pay?booking=${encodeURIComponent(booking.publicId)}`
        : `${web}/account/bookings/${booking.id}`;
    const payload = await this.bookingMailData(booking.publicId);
    const result = await internalFetch<{ ok?: boolean; error?: string }>(
      serviceUrls().notification,
      "/internal/notify",
      {
        method: "POST",
        signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({
          template: "booking_online_invite",
          toUserId: booking.userId,
          ref: booking.publicId,
          data: {
            ...payload,
            customerName: payload.customerName || "there",
            customerEmail: booking.user.email,
            nextStep,
            actionUrl,
          },
        }),
      }
    ).catch((err) => ({ ok: false, error: err instanceof Error ? err.message : "Email failed" }));
    return { ok: Boolean(result?.ok), error: result?.error ?? null, to: booking.user.email, actionUrl, nextStep };
  }

  private validateEssentials(body: CustomerEssentials, required = false) {
    const name = String(body.fullName || "").trim();
    if (required && name.length < 2) throw new BadRequestException("Enter the customer's full name");
    if (name && name.length < 2) throw new BadRequestException("Enter the customer's full name");
    if (required && !body.phone) throw new BadRequestException("Enter a valid 10-digit mobile number");
    if (body.phone) this.normalizePhone(body.phone);
    if (required && !body.dateOfBirth) throw new BadRequestException("Enter the customer's date of birth");
    if (body.dateOfBirth) parseDateOfBirth(body.dateOfBirth);
    if (required && body.termsAccepted !== true) throw new BadRequestException("Confirm the customer has accepted the rental terms");
    if (body.email != null && String(body.email).trim()) {
      const email = String(body.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException("Enter a valid email address");
    }
    const a = body.address;
    if (a && [a.line1, a.city, a.state, a.zip].some((v) => String(v || "").trim())) {
      if (![a.line1, a.city, a.state, a.zip].every((v) => String(v || "").trim())) {
        throw new BadRequestException("Address needs line 1, city, state and PIN code");
      }
    }
  }

  private async applyEssentials(userId: string, body: CustomerEssentials) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true, addresses: true },
    });
    if (!user) throw new NotFoundException("Customer not found");
    const fullName = String(body.fullName || "").trim().replace(/\s+/g, " ");
    const dateOfBirth = body.dateOfBirth ? parseDateOfBirth(body.dateOfBirth) : undefined;
    if (body.phone) {
      const phone = this.normalizePhone(body.phone);
      if (phone !== user.phone) {
        const taken = await prisma.user.findFirst({ where: { phone, NOT: { id: userId } }, select: { id: true } });
        if (taken) throw new BadRequestException("This mobile number belongs to another customer");
        await prisma.user.update({ where: { id: userId }, data: { phone } });
      }
    }
    if (body.email != null && String(body.email).trim()) {
      const email = String(body.email).trim().toLowerCase();
      if (email !== user.email.toLowerCase()) {
        const taken = await prisma.user.findFirst({ where: { email, NOT: { id: userId } }, select: { id: true } });
        if (taken) throw new BadRequestException("This email belongs to another customer");
        await prisma.user.update({ where: { id: userId }, data: { email } });
      }
    }
    if (fullName || dateOfBirth) {
      await prisma.customerProfile.upsert({
        where: { userId },
        create: { userId, fullName: fullName || user.email.split("@")[0], dateOfBirth },
        update: { ...(fullName ? { fullName } : {}), ...(dateOfBirth ? { dateOfBirth } : {}) },
      });
    }
    const a = body.address;
    if (a?.line1?.trim()) {
      const data = {
        line1: a.line1.trim(),
        line2: a.line2?.trim() || null,
        city: String(a.city).trim(),
        state: String(a.state).trim(),
        zip: String(a.zip).trim(),
      };
      const current = user.addresses.find((row) => row.isDefault) ?? user.addresses[0];
      if (current) await prisma.address.update({ where: { id: current.id }, data });
      else await prisma.address.create({ data: { userId, ...data, isDefault: true } });
    }
    await invalidateUserProfile(userId);
  }

  async adminPatch(id: string, body: Record<string, unknown>, actorId?: string) {
    const booking = await this.require(id);
    const notes = body.notes != null ? String(body.notes) : undefined;
    const flightNumber = body.flightNumber != null ? String(body.flightNumber) : undefined;
    const carModelId = body.carModelId != null ? String(body.carModelId) : booking.carModelId;
    const rentalType = (body.rentalType as RentalType) || booking.rentalType;
    const startsAt = body.startsAt ? new Date(String(body.startsAt)) : booking.startsAt;
    const endsAt = body.endsAt ? new Date(String(body.endsAt)) : booking.endsAt;
    const pickupBranchId = body.pickupBranchId != null ? String(body.pickupBranchId) : booking.pickupBranchId;
    const dropBranchId = body.dropBranchId != null ? String(body.dropBranchId) : booking.dropBranchId;
    const doorstepPickup = body.doorstepPickup != null ? Boolean(body.doorstepPickup) : booking.doorstepPickup;
    const doorstepDrop = body.doorstepDrop != null ? Boolean(body.doorstepDrop) : booking.doorstepDrop;
    const pickupAddress = body.pickupAddress != null ? String(body.pickupAddress) : booking.pickupAddress || "";
    const dropAddress = body.dropAddress != null ? String(body.dropAddress) : booking.dropAddress || "";
    const amountPaise = optionalPaise(body.amountPaise, "Hire amount");
    const depositPaise = optionalPaise(body.depositPaise, "Deposit");
    const tokenPaise = optionalPaise(body.tokenPaise, "Token");
    const money = {
      ...(amountPaise != null ? { amountPaise } : {}),
      ...(depositPaise != null ? { depositPaise } : {}),
      ...(tokenPaise != null ? { tokenPaise } : {}),
    };
    const closed = ["COMPLETED", "CANCELLED", "NO_SHOW"].includes(booking.status);

    const datesChanged =
      startsAt.getTime() !== booking.startsAt.getTime() ||
      endsAt.getTime() !== booking.endsAt.getTime() ||
      carModelId !== booking.carModelId ||
      rentalType !== booking.rentalType ||
      pickupBranchId !== booking.pickupBranchId ||
      dropBranchId !== booking.dropBranchId ||
      doorstepPickup !== booking.doorstepPickup ||
      doorstepDrop !== booking.doorstepDrop ||
      pickupAddress !== (booking.pickupAddress || "") ||
      dropAddress !== (booking.dropAddress || "");

    if (closed && (datesChanged || Object.keys(money).length)) {
      throw new BadRequestException("This booking is closed and cannot be edited");
    }

    if (!datesChanged) {
      const updated = await prisma.booking.update({
        where: { id: booking.id },
        data: { notes, flightNumber, ...money },
      });
      if (Object.keys(money).length && actorId) {
        await prisma.auditLog.create({
          data: {
            actorId,
            action: "booking.amount",
            entity: "Booking",
            entityId: booking.id,
            payload: { publicId: booking.publicId, ...money },
          },
        }).catch(() => undefined);
      }
      return this.get(booking.id);
    }

    const onTrip = ["HANDOVER", "ONGOING", "RETURN_PENDING"].includes(booking.status);
    if (onTrip) {
      if (
        startsAt.getTime() !== booking.startsAt.getTime() ||
        carModelId !== booking.carModelId ||
        rentalType !== booking.rentalType ||
        pickupBranchId !== booking.pickupBranchId ||
        dropBranchId !== booking.dropBranchId ||
        doorstepPickup !== booking.doorstepPickup ||
        doorstepDrop !== booking.doorstepDrop
      ) {
        throw new BadRequestException("During a trip you can only extend the return time");
      }
      if (!(endsAt.getTime() > booking.endsAt.getTime())) {
        throw new BadRequestException("Choose a later return time to extend this trip");
      }
      await this.assertFreeForExtension(booking, endsAt);
      const priced = await this.priceWindow({
        carModelId,
        rentalType,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        pickupBranchId,
        dropBranchId,
        doorstepPickup,
        doorstepDrop,
        pickupAddress,
        dropAddress,
        allowPast: true,
      });
      if (booking.vehicleId) {
        await prisma.availabilityBlock.updateMany({
          where: {
            vehicleId: booking.vehicleId,
            OR: [{ reason: `HOLD:${booking.id}` }, { reason: `BOOKING:${booking.id}` }],
          },
          data: { endsAt: priced.endsAt },
        });
      }
      const updated = await prisma.booking.update({
        where: { id: booking.id },
        data: {
          notes,
          flightNumber,
          endsAt: priced.endsAt,
          amountPaise: amountPaise ?? priced.amountPaise,
          depositPaise: depositPaise ?? priced.depositPaise,
          ...(tokenPaise != null ? { tokenPaise } : {}),
        },
      });
      if (actorId) {
        await prisma.auditLog.create({
          data: {
            actorId,
            action: "booking.extend",
            entity: "Booking",
            entityId: booking.id,
            payload: {
              publicId: booking.publicId,
              from: booking.endsAt.toISOString(),
              to: priced.endsAt.toISOString(),
              amountPaise: updated.amountPaise,
            },
          },
        }).catch(() => undefined);
      }
      return this.get(booking.id);
    }

    if (booking.status === "COMPLETED") {
      throw new BadRequestException("Cannot change dates after handover");
    }

    const priced = await this.priceWindow({
      carModelId,
      rentalType,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      pickupBranchId,
      dropBranchId,
      doorstepPickup,
      doorstepDrop,
      pickupAddress,
      dropAddress,
      allowPast: true,
    });

    await this.releaseVehicle(booking.id);
    try {
      const reserved = await internalFetch<{ vehicleId: string }>(
        serviceUrls().catalog,
        "/internal/availability/reserve",
        {
          method: "POST",
          body: JSON.stringify({
            carModelId,
            vehicleId: carModelId === booking.carModelId ? booking.vehicleId : undefined,
            startsAt: priced.startsAt.toISOString(),
            endsAt: priced.endsAt.toISOString(),
            bookingId: booking.id,
          }),
        }
      );
      if (["CONFIRMED", "AWAITING_KYC", "AWAITING_SIGNATURE"].includes(booking.status)) {
        await this.confirmHold(booking.id);
      }
      await prisma.booking.update({
        where: { id: booking.id },
        data: {
          notes,
          flightNumber,
          carModelId,
          rentalType,
          startsAt: priced.startsAt,
          endsAt: priced.endsAt,
          pickupBranchId: priced.payload.pickupBranchId,
          dropBranchId: priced.payload.dropBranchId,
          doorstepPickup: Boolean(priced.payload.doorstepPickup),
          doorstepDrop: Boolean(priced.payload.doorstepDrop),
          pickupAddress: priced.payload.pickupAddress || null,
          dropAddress: priced.payload.dropAddress || null,
          pickupFeePaise: priced.payload.pickupFeePaise || 0,
          dropFeePaise: priced.payload.dropFeePaise || 0,
          amountPaise: amountPaise ?? priced.amountPaise,
          depositPaise: depositPaise ?? priced.depositPaise,
          tokenPaise: tokenPaise ?? priced.tokenPaise,
          vehicleId: reserved.vehicleId,
          tripDirection: priced.payload.tripDirection ?? null,
        },
      });
      await freezeBookingCommission(booking.id);
      if (actorId) {
        await prisma.auditLog.create({
          data: {
            actorId,
            action: "booking.edit",
            entity: "Booking",
            entityId: booking.id,
            payload: {
              publicId: booking.publicId,
              carModelId,
              rentalType,
              startsAt: priced.startsAt.toISOString(),
              endsAt: priced.endsAt.toISOString(),
              amountPaise: amountPaise ?? priced.amountPaise,
            },
          },
        }).catch(() => undefined);
      }
      return this.get(booking.id);
    } catch (err) {
      if (booking.vehicleId) {
        await internalFetch(serviceUrls().catalog, "/internal/availability/reserve", {
          method: "POST",
          body: JSON.stringify({
            carModelId: booking.carModelId,
            vehicleId: booking.vehicleId,
            startsAt: booking.startsAt.toISOString(),
            endsAt: booking.endsAt.toISOString(),
            bookingId: booking.id,
          }),
        }).catch(() => undefined);
        if (["CONFIRMED", "AWAITING_KYC", "AWAITING_SIGNATURE"].includes(booking.status)) {
          await this.confirmHold(booking.id);
        }
      }
      throw err;
    }
  }

  async adminStatus(id: string, to: BookingStatus, reason?: string, comped?: boolean, actorId?: string) {
    const booking = await this.require(id);
    if (!to || !(to in BookingStatus)) throw new BadRequestException("Choose a valid status");
    if (booking.status === to) return this.get(booking.id);
    const from = booking.status;
    const closed: BookingStatus[] = ["COMPLETED", "CANCELLED", "NO_SHOW"];
    if (closed.includes(from)) {
      if ((from === "CANCELLED" || from === "NO_SHOW") && to === "AWAITING_PAYMENT") {
        const why = reason?.trim() || "admin reopen";
        await this.setStatus(booking.id, to, why);
        try {
          const reserved = await internalFetch<{ vehicleId: string }>(
            serviceUrls().catalog,
            "/internal/availability/reserve",
            {
              method: "POST",
              body: JSON.stringify({
                carModelId: booking.carModelId,
                vehicleId: booking.vehicleId || undefined,
                startsAt: booking.startsAt.toISOString(),
                endsAt: booking.endsAt.toISOString(),
                bookingId: booking.id,
              }),
            }
          );
          await prisma.booking.update({
            where: { id: booking.id },
            data: { vehicleId: reserved.vehicleId },
          });
        } catch {
          /* Staff can assign a free car after reopening. */
        }
        if (actorId) {
          await prisma.auditLog.create({
            data: {
              actorId,
              action: "booking.status",
              entity: "Booking",
              entityId: booking.id,
              payload: { from, to, reason: why },
            },
          }).catch(() => undefined);
        }
        return this.get(booking.id);
      }
      throw new BadRequestException("This booking is closed and cannot change status");
    }
    const onTrip: BookingStatus[] = ["HANDOVER", "ONGOING", "RETURN_PENDING"];
    if (onTrip.includes(from) && !["HANDOVER", "ONGOING", "RETURN_PENDING", "COMPLETED"].includes(to)) {
      throw new BadRequestException("A trip that has started can only move forward to return or completion");
    }
    if (to === "COMPLETED" && !onTrip.includes(from)) {
      throw new BadRequestException("Start the trip with a handover before completing it");
    }
    if ((to === "HANDOVER" || to === "ONGOING" || to === "RETURN_PENDING") && !onTrip.includes(from)) {
      throw new BadRequestException("Record the handover inspection to start this trip");
    }
    if (to === "RETURN_PENDING") {
      throw new BadRequestException("Record the return inspection to move into return pending");
    }
    if (to === "COMPLETED") {
      const openReturn = await prisma.inspection.findFirst({
        where: { bookingId: booking.id, type: "RETURN", status: "OPEN" },
      });
      if (openReturn) throw new BadRequestException("Close the open return inspection to complete this trip");
    }
    if (["AWAITING_KYC", "AWAITING_SIGNATURE", "CONFIRMED"].includes(to)) {
      const paid = await prisma.payment.findFirst({
        where: {
          bookingId: booking.id,
          status: "SUCCESS",
          kind: { in: ["TOKEN", "BALANCE", "WALLET"] },
        },
      });
      const waived = paid || comped || (await prisma.bookingStatusHistory.findFirst({
        where: { bookingId: booking.id, reason: { startsWith: "admin-comped" } },
        select: { id: true },
      }));
      if (!waived) {
        throw new BadRequestException("Token payment required (or mark as comped)");
      }
    }
    if (to === "DRAFT" || to === "HOLD") throw new BadRequestException("This status is set by the system");
    if (to === "AWAITING_SIGNATURE" && booking.rentalType === "SELF_DRIVE") {
      let kyc = await prisma.kycCase.findFirst({ where: { bookingId: booking.id, status: "APPROVED" } });
      if (!kyc) {
        await this.reuseKyc(booking.id);
        kyc = await prisma.kycCase.findFirst({ where: { bookingId: booking.id, status: "APPROVED" } });
      }
      if (!kyc) throw new BadRequestException("Approve KYC before moving to signature");
      const fresh = await this.require(booking.id);
      if (fresh.status === to) return this.get(booking.id);
    }
    if (to === "HANDOVER" && booking.rentalType === "SELF_DRIVE") {
      await this.assertSelfDriveHandoverReady(booking.id);
    }
    const why = reason?.trim() || (comped ? "admin-comped" : "admin");
    await this.setStatus(booking.id, to, comped && !why.startsWith("admin-comped") ? `admin-comped: ${why}` : why);
    if (["AWAITING_KYC", "AWAITING_SIGNATURE", "CONFIRMED"].includes(to)) await this.confirmHold(booking.id);
    if (to === "AWAITING_KYC" || to === "AWAITING_SIGNATURE") await this.reuseKyc(booking.id);
    if (to === "CONFIRMED") void this.notifyConfirmed(booking.userId, booking.publicId).catch(() => undefined);
    if (to === "CANCELLED" || to === "NO_SHOW") await this.releaseVehicle(booking.id);
    if (to === "COMPLETED") {
      await this.releaseVehicle(booking.id);
      if (booking.vehicleId) {
        await prisma.vehicle.updateMany({
          where: { id: booking.vehicleId, status: "ON_TRIP" },
          data: { status: "AVAILABLE" },
        });
      }
      await internalFetch(serviceUrls().partner, "/internal/ledger/trip-complete", {
        method: "POST",
        body: JSON.stringify({ bookingId: booking.id }),
      }).catch(() => undefined);
    }
    if (actorId) {
      await prisma.auditLog.create({
        data: {
          actorId,
          action: "booking.status",
          entity: "Booking",
          entityId: booking.id,
          payload: { from, to, reason: why },
        },
      }).catch(() => undefined);
    }
    return this.get(booking.id);
  }

  async assignVehicle(id: string, vehicleId: string) {
    const booking = await this.require(id);
    if (!vehicleId) throw new BadRequestException("vehicleId required");
    const vehicle = await prisma.vehicle.findUnique({
      where: { id: vehicleId },
      include: { documents: true, carModel: true, partner: { include: { contracts: true } } },
    });
    if (!vehicle) throw new NotFoundException("Vehicle not found");
    if (vehicle.carModelId !== booking.carModelId) {
      throw new BadRequestException("Vehicle is a different car model");
    }
    if (vehicle.status === "BLOCKED" || vehicle.status === "MAINTENANCE" || vehicle.status === "SOLD") {
      throw new BadRequestException(`Cannot assign ${vehicle.status} vehicle`);
    }
    if (vehicle.status !== "AVAILABLE" && booking.vehicleId !== vehicle.id) {
      throw new BadRequestException(`Vehicle is ${vehicle.status}`);
    }
    if (!insuranceCovers(vehicle.documents, booking.endsAt)) {
      throw new BadRequestException("Vehicle insurance must cover the booking dates");
    }
    if (vehicle.ownerType === "PARTNER" || vehicle.partnerId) {
      await assertPartnerContractActive(vehicle.partnerId, booking.startsAt, booking.endsAt);
    }

    await this.releaseVehicle(booking.id);
    await internalFetch<{ vehicleId: string }>(
      serviceUrls().catalog,
      "/internal/availability/reserve",
      {
        method: "POST",
        body: JSON.stringify({
          carModelId: booking.carModelId,
          vehicleId: vehicle.id,
          startsAt: booking.startsAt.toISOString(),
          endsAt: booking.endsAt.toISOString(),
          bookingId: booking.id,
        }),
      }
    );
    if (["CONFIRMED", "AWAITING_KYC", "AWAITING_SIGNATURE"].includes(booking.status) || (await this.isStaffCreated(booking.id))) {
      await this.confirmHold(booking.id);
    }

    await prisma.booking.update({
      where: { id: booking.id },
      data: { vehicleId: vehicle.id },
    });
    await freezeBookingCommission(booking.id);
    return prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
      include: this.bookingInclude(),
    });
  }

  async assignDriver(
    id: string,
    driverId: string,
    user?: AuthUser,
    opts?: { overrideCity?: boolean }
  ) {
    const booking = await this.require(id);
    if (!driverId) throw new BadRequestException("driverId required");
    if (booking.rentalType === "SELF_DRIVE") {
      throw new BadRequestException("Self-drive bookings do not take a chauffeur");
    }
    const driver = await prisma.driver.findUnique({
      where: { id: driverId },
      include: { branch: true, leaves: true, documents: true },
    });
    if (!driver) throw new NotFoundException("Driver not found");
    if (!driver.active) throw new BadRequestException("Driver is inactive");

    const pickup = await prisma.branch.findUnique({ where: { id: booking.pickupBranchId } });
    if (pickup && driver.branch.cityId !== pickup.cityId) {
      const canOverride =
        !!user &&
        (user.roles.includes("CITY_MANAGER") || user.roles.includes("SUPER_ADMIN"));
      if (!opts?.overrideCity || !canOverride) {
        throw new BadRequestException(
          canOverride
            ? "Driver is based in a different city. Pass overrideCity=true to assign anyway."
            : "Driver is based in a different city"
        );
      }
    }

    if (!dlCovers(driver.documents, booking.endsAt)) {
      throw new BadRequestException("Driver licence must be valid through trip end");
    }

    const onLeave = driver.leaves.some(
      (leave) => leave.startsAt < booking.endsAt && leave.endsAt > booking.startsAt
    );
    if (onLeave) throw new BadRequestException("Driver is on leave for these dates");

    const ongoing = await prisma.driverAssignment.findFirst({
      where: {
        driverId,
        bookingId: { not: booking.id },
        booking: { status: { in: DRIVER_ON_TRIP } },
      },
      include: { booking: { select: { publicId: true, status: true } } },
    });
    if (ongoing) {
      throw new BadRequestException(
        `Driver already has an ONGOING assignment (${ongoing.booking.publicId})`
      );
    }

    const clash = await prisma.driverAssignment.findFirst({
      where: {
        driverId,
        bookingId: { not: booking.id },
        booking: {
          status: { in: ACTIVE_TRIP },
          startsAt: { lt: booking.endsAt },
          endsAt: { gt: booking.startsAt },
        },
      },
      include: { booking: { select: { publicId: true, status: true } } },
    });
    if (clash) {
      throw new BadRequestException(
        `Driver already assigned to ${clash.booking.publicId} (${clash.booking.status})`
      );
    }

    return prisma.driverAssignment.upsert({
      where: { bookingId: booking.id },
      create: { bookingId: booking.id, driverId },
      update: { driverId },
      include: { driver: { select: { id: true, fullName: true, phone: true } } },
    });
  }

  async saveEssentials(
    userId: string,
    bookingId: string,
    body: {
      fullName?: string;
      dateOfBirth?: string;
      phone?: string;
      email?: string;
      termsAccepted?: boolean;
    }
  ) {
    const booking = await this.require(bookingId);
    if (booking.userId !== userId) throw new BadRequestException("Not your booking");
    if (!["HOLD", "AWAITING_PAYMENT"].includes(booking.status)) {
      throw new BadRequestException("This booking is no longer waiting for the token");
    }
    if (body.termsAccepted !== true) {
      throw new BadRequestException("Accept the terms and conditions to continue");
    }

    const fullName = String(body.fullName || "").trim().replace(/\s+/g, " ");
    if (fullName.length < 2) throw new BadRequestException("Enter your full name");
    const dateOfBirth = parseDateOfBirth(body.dateOfBirth);
    const phone = this.normalizePhone(String(body.phone || ""));

    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true },
    });
    if (!user) throw new NotFoundException("User not found");
    // Identity comes from the signed-in account — never require the client to
    // re-prove email (whitespace / stale client state was failing this check).
    const accountEmail = String(user.email || "").trim().toLowerCase();
    const submittedEmail = String(body.email || "").trim().toLowerCase();
    if (!accountEmail) {
      throw new BadRequestException("Your account needs an email. Sign in again.");
    }
    if (submittedEmail && submittedEmail !== accountEmail) {
      throw new BadRequestException("Email must match the account used to sign in");
    }
    if (user.profile?.kycStatus === "APPROVED") {
      const locked = (user.profile.fullName || "").trim().toLowerCase();
      if (locked && locked !== fullName.toLowerCase()) {
        throw new ForbiddenException("Name is locked to the approved KYC record");
      }
    }

    const taken = await prisma.user.findFirst({
      where: { phone, NOT: { id: userId } },
      select: { id: true },
    });
    if (taken) throw new BadRequestException("Phone already in use");

    await prisma.user.update({ where: { id: userId }, data: { phone } });
    await prisma.customerProfile.upsert({
      where: { userId },
      create: { userId, fullName, dateOfBirth },
      update: { fullName, dateOfBirth },
    });
    await prisma.booking.update({
      where: { id: booking.id },
      data: { termsAcceptedAt: booking.termsAcceptedAt ?? new Date() },
    });
    return this.get(booking.id);
  }

  async paymentCaptured(id: string) {
    const booking = await this.require(id);
    // Later balance payments must not roll a booking back to the start of the flow.
    if (!["DRAFT", "HOLD", "AWAITING_PAYMENT"].includes(booking.status)) return this.get(booking.id);
    await this.advanceAfterPayment(booking.id, "payment captured");
    return this.get(booking.id);
  }

  private async advanceAfterPayment(id: string, reason: string) {
    const booking = await this.require(id);
    const next: BookingStatus =
      booking.rentalType === "SELF_DRIVE" ? "AWAITING_KYC" : "CONFIRMED";
    await this.setStatus(booking.id, next, reason);
    await this.confirmHold(booking.id);
    if (next === "AWAITING_KYC") await this.reuseKyc(booking.id);
    if (next === "CONFIRMED") {
      void this.notifyConfirmed(booking.userId, booking.publicId).catch(() => undefined);
    }
  }

  private kycReuser?: (bookingId: string) => Promise<unknown>;

  /** Lets the document engine run in-process without a circular dependency. */
  registerKycReuser(fn: (bookingId: string) => Promise<unknown>) {
    this.kycReuser = fn;
  }

  private async reuseKyc(bookingId: string) {
    if (this.kycReuser) {
      await this.kycReuser(bookingId).catch((err) => console.error("kyc reuse failed", bookingId, err));
      return;
    }
    await internalFetch(
      serviceUrls().document,
      "/internal/kyc/apply-reusable",
      { method: "POST", body: JSON.stringify({ bookingId }) }
    ).catch(() => undefined);
  }

  async kycApproved(id: string) {
    const booking = await this.require(id);
    if (booking.status === "AWAITING_KYC") {
      const signed = await prisma.agreement.findFirst({
        where: { bookingId: booking.id, status: { in: ["SIGNED", "WAIVED"] } },
        select: { id: true },
      });
      if (signed) {
        await this.setStatus(booking.id, "CONFIRMED", "kyc approved and agreement signed");
        void this.notifyConfirmed(booking.userId, booking.publicId).catch(() => undefined);
      } else {
        await this.setStatus(booking.id, "AWAITING_SIGNATURE", "kyc approved");
      }
    }
    return this.get(booking.id);
  }

  async agreementSigned(id: string) {
    const booking = await this.require(id);
    if (booking.status === "AWAITING_KYC" && booking.rentalType === "SELF_DRIVE") {
      const kyc = await prisma.kycCase.findFirst({ where: { bookingId: booking.id, status: "APPROVED" } });
      if (!kyc) return this.get(booking.id);
    }
    if (booking.status === "AWAITING_SIGNATURE" || booking.status === "AWAITING_KYC") {
      await this.setStatus(booking.id, "CONFIRMED", "agreement signed");
      await this.confirmHold(booking.id);
      void this.notifyConfirmed(booking.userId, booking.publicId).catch(() => undefined);
    }
    return this.get(booking.id);
  }

  async listAdmin(
    user: AuthUser,
    query: {
      status?: BookingStatus;
      q?: string;
      from?: string;
      to?: string;
      onDate?: string;
      page?: string | number;
      pageSize?: string | number;
    } = {}
  ) {
    const term = query.q?.trim();
    const onDate = query.onDate && /^\d{4}-\d{2}-\d{2}$/.test(query.onDate) ? query.onDate : "";
    const dayStart = onDate ? new Date(`${onDate}T00:00:00+05:30`) : null;
    const dayEnd = dayStart ? new Date(dayStart.getTime() + 86_400_000) : null;
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 100));
    const page = Math.max(1, Number(query.page) || 1);
    const where = {
      ...bookingScopeWhere(user),
      ...(query.status ? { status: query.status } : {}),
      ...(dayStart && dayEnd
        ? {
            startsAt: { lt: dayEnd },
            endsAt: { gt: dayStart },
            ...(!query.status ? { status: { notIn: ["DRAFT" as const, "CANCELLED" as const] } } : {}),
          }
        : query.from || query.to
          ? {
              startsAt: {
                ...(query.from ? { gte: new Date(query.from) } : {}),
                ...(query.to ? { lte: new Date(query.to) } : {}),
              },
            }
          : {}),
      ...(term
        ? {
            OR: [
              { publicId: { contains: term, mode: "insensitive" as const } },
              { user: { email: { contains: term, mode: "insensitive" as const } } },
              { user: { phone: { contains: term } } },
              { user: { profile: { fullName: { contains: term, mode: "insensitive" as const } } } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.booking.count({ where }),
      prisma.booking.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          user: { select: { id: true, email: true, phone: true, profile: { select: { fullName: true } } } },
          payments: { select: { id: true, status: true, kind: true, amountPaise: true } },
          kycCase: { select: { id: true, status: true } },
          extras: true,
          pickupBranch: { select: { id: true, name: true } },
          dropBranch: { select: { id: true, name: true } },
          driverAssignment: { include: { driver: { select: { id: true, fullName: true, phone: true } } } },
          vehicle: { select: { id: true, registration: true } },
        },
      }),
    ]);
    const ids = [...new Set(rows.map((b) => b.carModelId))];
    const models = ids.length
      ? await prisma.carModel.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true, slug: true },
        })
      : [];
    const byId = new Map(models.map((m) => [m.id, m]));
    return {
      items: rows.map((b) => ({ ...b, carModel: byId.get(b.carModelId) ?? null })),
      total,
      page,
      pageSize,
      pages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async occupancyCalendar(user: AuthUser, month?: string) {
    const nowIst = new Date().toLocaleString("en-CA", { timeZone: "Asia/Kolkata" });
    const key = month && /^\d{4}-\d{2}$/.test(month) ? month : nowIst.slice(0, 7);
    const [year, mo] = key.split("-").map(Number);
    const nextKey = mo === 12 ? `${year + 1}-01` : `${year}-${String(mo + 1).padStart(2, "0")}`;
    const start = new Date(`${key}-01T00:00:00+05:30`);
    const end = new Date(`${nextKey}-01T00:00:00+05:30`);
    const daysInMonth = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    return (async () => {
      const [rows, models] = await Promise.all([
        prisma.booking.findMany({
          where: {
            ...bookingScopeWhere(user),
            status: { notIn: ["DRAFT", "CANCELLED"] },
            startsAt: { lt: end },
            endsAt: { gt: start },
          },
          select: {
            id: true,
            publicId: true,
            startsAt: true,
            endsAt: true,
            status: true,
            carModelId: true,
          },
        }),
        prisma.carModel.findMany({ select: { id: true, name: true } }),
      ]);
      const names = new Map(models.map((m) => [m.id, m.name]));

      const days = [];
      for (let d = 1; d <= daysInMonth; d += 1) {
        const date = `${key}-${String(d).padStart(2, "0")}`;
        const dayStart = new Date(`${date}T00:00:00+05:30`);
        const dayEnd = new Date(dayStart.getTime() + 86_400_000);
        const hit = rows.filter((b) => b.startsAt < dayEnd && b.endsAt > dayStart);
        days.push({
          date,
          count: hit.length,
          bookings: hit.map((b) => ({
            id: b.id,
            publicId: b.publicId,
            status: b.status,
            car: names.get(b.carModelId) || "—",
          })),
        });
      }
      const peak = days.reduce((best, day) => (day.count > (best?.count || 0) ? day : best), days[0] || null);
      return { month: key, days, peak: peak ? { date: peak.date, count: peak.count } : null };
    })();
  }

  async expireHolds() {
    const cutoff = addMinutes(new Date(), -HOLD_MINUTES);
    const staffCutoff = addMinutes(new Date(), -STAFF_HOLD_HOURS * 60);
    const stale = await prisma.booking.findMany({
      where: {
        status: { in: ["HOLD", "AWAITING_PAYMENT"] },
        createdAt: { lt: cutoff },
        payments: { none: { status: "SUCCESS" } },
        OR: [
          { history: { none: { reason: STAFF_CREATED } } },
          { createdAt: { lt: staffCutoff } },
        ],
      },
      select: { id: true },
    });
    for (const booking of stale) {
      await this.setStatus(booking.id, "CANCELLED", "hold expired");
      await this.releaseVehicle(booking.id);
    }
    return { expired: stale.length };
  }

  async markNoShows() {
    const cutoff = new Date(Date.now() - NO_SHOW_GRACE_HOURS * 3_600_000);
    const stale = await prisma.booking.findMany({
      where: {
        status: { in: ["CONFIRMED", "AWAITING_KYC", "AWAITING_SIGNATURE"] },
        startsAt: { lt: cutoff },
        // Offline bookings entered after their start time get the same grace from entry.
        createdAt: { lt: cutoff },
      },
      select: { id: true },
    });
    for (const booking of stale) {
      await this.setStatus(booking.id, "NO_SHOW", `not handed over within ${NO_SHOW_GRACE_HOURS}h of start`);
      await this.releaseVehicle(booking.id);
    }
    return { marked: stale.length, graceHours: NO_SHOW_GRACE_HOURS };
  }

  async requestTrackOtp(publicId: string, phoneRaw: string) {
    const booking = await prisma.booking.findFirst({
      where: { publicId: publicId.trim().toUpperCase() },
      include: { user: true },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    const phone = this.normalizePhone(phoneRaw);
    if (!booking.user.phone) {
      throw new BadRequestException("No phone on file — sign in to track this booking");
    }
    if (this.normalizePhone(booking.user.phone) !== phone) {
      throw new BadRequestException("Phone does not match this booking");
    }
    const key = this.trackOtpKey(booking.publicId, phone);
    const now = new Date();
    const existing = await prisma.emailOtp.findUnique({ where: { email: key } });
    let windowStart = existing?.windowStart ?? now;
    let windowCount = existing?.windowCount ?? 0;
    if (now.getTime() - windowStart.getTime() > OTP_WINDOW_MS) {
      windowStart = now;
      windowCount = 0;
    }
    if (windowCount >= OTP_MAX_SEND) {
      throw new BadRequestException("Too many OTP requests. Try again in 15 minutes.");
    }
    const code = String(randomInt(100000, 1000000));
    await prisma.emailOtp.upsert({
      where: { email: key },
      create: {
        email: key,
        codeHash: this.hashOtp(key, code),
        expiresAt: new Date(now.getTime() + OTP_TTL_MS),
        attempts: 0,
        windowStart,
        windowCount: 1,
      },
      update: {
        codeHash: this.hashOtp(key, code),
        expiresAt: new Date(now.getTime() + OTP_TTL_MS),
        attempts: 0,
        windowStart,
        windowCount: windowCount + 1,
      },
    });
    void internalFetch(serviceUrls().notification, "/internal/notify", {
      method: "POST",
      body: JSON.stringify({
        template: "otp",
        toUserId: booking.userId,
        ref: booking.publicId,
        data: { code, purpose: "booking-track", publicId: booking.publicId },
      }),
    }).catch(() => undefined);
    return { ok: true, expiresInSec: OTP_TTL_MS / 1000 };
  }

  async verifyTrackOtp(publicId: string, phoneRaw: string, code: string) {
    const booking = await prisma.booking.findFirst({
      where: { publicId: publicId.trim().toUpperCase() },
      include: { user: true },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    const phone = this.normalizePhone(phoneRaw);
    if (!booking.user.phone || this.normalizePhone(booking.user.phone) !== phone) {
      throw new BadRequestException("Phone does not match this booking");
    }
    const key = this.trackOtpKey(booking.publicId, phone);
    const row = await prisma.emailOtp.findUnique({ where: { email: key } });
    if (!row || row.expiresAt < new Date()) {
      throw new BadRequestException("Invalid or expired OTP");
    }
    if (row.attempts >= OTP_MAX_ATTEMPTS) {
      await prisma.emailOtp.delete({ where: { email: key } }).catch(() => undefined);
      throw new BadRequestException("Too many attempts. Request a new OTP.");
    }
    if (!this.hashesMatch(row.codeHash, this.hashOtp(key, code.trim()))) {
      await prisma.emailOtp.update({
        where: { email: key },
        data: { attempts: row.attempts + 1 },
      });
      throw new BadRequestException("Invalid or expired OTP");
    }
    await prisma.emailOtp.delete({ where: { email: key } }).catch(() => undefined);
    return this.get(booking.id);
  }

  // ─── Subscription Plans ───────────────────────────────

  listSubscriptionPlans() {
    return prisma.subscriptionPlan.findMany({
      where: { active: true },
      include: {
        carModel: {
          select: {
            id: true,
            name: true,
            slug: true,
            type: true,
            images: { select: { url: true }, take: 1, orderBy: { sortOrder: "asc" } },
          },
        },
      },
      orderBy: [{ carModelId: "asc" }, { months: "asc" }],
    });
  }

  adminListSubscriptionPlans() {
    return prisma.subscriptionPlan.findMany({
      include: {
        carModel: { select: { id: true, name: true, slug: true } },
        _count: { select: { subscriptions: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  createSubscriptionPlan(body: {
    carModelId: string;
    months: number;
    pricePaise: number;
    includedKm: number;
    depositPaise?: number;
    maintenanceIncl?: boolean;
    swapAllowed?: boolean;
  }) {
    return prisma.subscriptionPlan.create({
      data: {
        carModelId: body.carModelId,
        months: body.months,
        pricePaise: body.pricePaise,
        includedKm: body.includedKm,
        depositPaise: body.depositPaise ?? 0,
        maintenanceIncl: body.maintenanceIncl ?? true,
        swapAllowed: body.swapAllowed ?? false,
      },
    });
  }

  updateSubscriptionPlan(id: string, body: Record<string, unknown>) {
    return prisma.subscriptionPlan.update({
      where: { id },
      data: {
        months: body.months != null ? Number(body.months) : undefined,
        pricePaise: body.pricePaise != null ? Number(body.pricePaise) : undefined,
        includedKm: body.includedKm != null ? Number(body.includedKm) : undefined,
        depositPaise: body.depositPaise != null ? Number(body.depositPaise) : undefined,
        maintenanceIncl: body.maintenanceIncl != null ? Boolean(body.maintenanceIncl) : undefined,
        swapAllowed: body.swapAllowed != null ? Boolean(body.swapAllowed) : undefined,
        active: body.active != null ? Boolean(body.active) : undefined,
      },
    });
  }

  deleteSubscriptionPlan(id: string) {
    return prisma.subscriptionPlan.update({
      where: { id },
      data: { active: false },
    });
  }

  // ─── Subscription Lifecycle ─────────────────────────

  async createSubscription(userId: string, planId: string) {
    const plan = await prisma.subscriptionPlan.findUnique({ where: { id: planId } });
    if (!plan) throw new NotFoundException("Plan not found");
    if (!plan.active) throw new BadRequestException("Plan is no longer available");
    const startsAt = new Date();
    const endsAt = new Date(startsAt);
    endsAt.setMonth(endsAt.getMonth() + plan.months);
    const quote = await this.quote({
      userId,
      carModelId: plan.carModelId,
      rentalType: "SUBSCRIPTION",
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    });
    await prisma.quote.update({
      where: { id: quote.id },
      data: { amountPaise: plan.pricePaise, depositPaise: plan.depositPaise },
    });
    const booking = await this.createBooking(userId, quote.id);
    if (!booking) throw new BadRequestException("Could not create subscription booking");
    const subscription = await prisma.subscription.create({
      data: { bookingId: booking.id, planId: plan.id },
    });
    await this.generateInvoiceSchedule(subscription.id, plan, startsAt);
    return this.getSubscription(subscription.id);
  }

  async swapSubscriptionVehicle(subscriptionId: string, newVehicleId: string) {
    const sub = await prisma.subscription.findUnique({
      where: { id: subscriptionId },
      include: { plan: true, booking: true },
    });
    if (!sub) throw new NotFoundException("Subscription not found");
    if (sub.status !== "ACTIVE") throw new BadRequestException("Subscription is not active");
    if (!sub.plan.swapAllowed) throw new BadRequestException("Swap not allowed on this plan");

    await this.assignVehicle(sub.bookingId, newVehicleId);
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { swapCount: sub.swapCount + 1, swapDueReason: null },
    });
    return this.getSubscription(subscriptionId);
  }

  async closeSubscription(subscriptionId: string, reason?: string) {
    const sub = await prisma.subscription.findUnique({
      where: { id: subscriptionId },
      include: { booking: true },
    });
    if (!sub) throw new NotFoundException("Subscription not found");
    if (sub.status === "CLOSED" || sub.status === "COMPLETED") {
      throw new BadRequestException("Subscription already closed");
    }
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: "CLOSED", earlyCloseAt: new Date(), closedReason: reason },
    });
    await this.setStatus(sub.bookingId, "COMPLETED", reason ?? "subscription early close");
    await this.releaseVehicle(sub.bookingId);
    return this.getSubscription(subscriptionId);
  }

  async pauseSubscription(subscriptionId: string) {
    const sub = await prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub) throw new NotFoundException("Subscription not found");
    if (sub.status !== "ACTIVE") throw new BadRequestException("Can only pause active subscriptions");
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: "PAUSED", pausedAt: new Date() },
    });
    return this.getSubscription(subscriptionId);
  }

  async resumeSubscription(subscriptionId: string) {
    const sub = await prisma.subscription.findUnique({ where: { id: subscriptionId } });
    if (!sub) throw new NotFoundException("Subscription not found");
    if (sub.status !== "PAUSED") throw new BadRequestException("Subscription is not paused");
    await prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: "ACTIVE", pausedAt: null },
    });
    return this.getSubscription(subscriptionId);
  }

  async getSubscription(id: string) {
    return prisma.subscription.findUnique({
      where: { id },
      include: {
        plan: { include: { carModel: { select: { id: true, name: true, slug: true } } } },
        booking: { include: this.bookingInclude() },
        invoiceSchedule: { orderBy: { monthNumber: "asc" } },
      },
    });
  }

  async listAdminSubscriptions(query: { status?: string } = {}) {
    return prisma.subscription.findMany({
      where: query.status ? { status: query.status as any } : undefined,
      include: {
        plan: true,
        booking: {
          include: {
            user: { select: { id: true, email: true, phone: true, profile: { select: { fullName: true } } } },
            vehicle: { select: { id: true, registration: true } },
          },
        },
        invoiceSchedule: { orderBy: { monthNumber: "asc" } },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  }

  private async generateInvoiceSchedule(
    subscriptionId: string,
    plan: { months: number; pricePaise: number },
    startDate: Date
  ) {
    const monthlyAmount = Math.round(plan.pricePaise / plan.months);
    const schedules = Array.from({ length: plan.months }, (_, i) => {
      const dueDate = new Date(startDate);
      dueDate.setMonth(dueDate.getMonth() + i);
      return {
        subscriptionId,
        monthNumber: i + 1,
        dueDate,
        amountPaise: i === plan.months - 1
          ? plan.pricePaise - monthlyAmount * (plan.months - 1)
          : monthlyAmount,
      };
    });
    await prisma.subscriptionInvoiceSchedule.createMany({ data: schedules });
  }

  listPackages() {
    return remember("dd:packages", 600, () =>
      prisma.tourPackage.findMany({
      where: { published: true },
      include: {
        daysDetail: { orderBy: { dayNumber: "asc" } },
        city: { select: { id: true, name: true, slug: true } },
      },
      orderBy: { name: "asc" },
    })
    );
  }

  async getPackage(slugOrId: string) {
    const pack = await prisma.tourPackage.findFirst({
      where: { published: true, OR: [{ slug: slugOrId }, { id: slugOrId }] },
      include: {
        daysDetail: { orderBy: { dayNumber: "asc" } },
        city: { select: { id: true, name: true, slug: true, branches: { select: { id: true, name: true } } } },
      },
    });
    if (!pack) throw new NotFoundException("Package not found");
    return pack;
  }

  adminPackages() {
    return prisma.tourPackage.findMany({
      include: {
        daysDetail: { orderBy: { dayNumber: "asc" } },
        city: { select: { id: true, name: true } },
        _count: { select: { bookings: true } },
      },
      orderBy: { name: "asc" },
    });
  }

  async createPackage(body: {
    slug: string;
    name: string;
    days: number;
    pricePaise: number;
    depositPaise?: number;
    cityId?: string;
    carClass?: string;
    inclusions?: string;
    published?: boolean;
    daysDetail?: { dayNumber: number; title: string; description?: string }[];
  }) {
    if (!body.slug || !body.name || !body.days || body.pricePaise == null) {
      throw new BadRequestException("slug, name, days and pricePaise required");
    }
    return prisma.tourPackage.create({
      data: {
        slug: body.slug.trim().toLowerCase(),
        name: body.name,
        days: Number(body.days),
        pricePaise: Number(body.pricePaise),
        depositPaise: body.depositPaise ?? 0,
        cityId: body.cityId || null,
        carClass: body.carClass || null,
        inclusions: body.inclusions || null,
        published: body.published ?? false,
        daysDetail: body.daysDetail?.length
          ? {
              create: body.daysDetail.map((d) => ({
                dayNumber: Number(d.dayNumber),
                title: d.title,
                description: d.description || null,
              })),
            }
          : undefined,
      },
      include: { daysDetail: { orderBy: { dayNumber: "asc" } } },
    });
  }

  async updatePackage(id: string, body: Record<string, unknown>) {
    const daysDetail = Array.isArray(body.daysDetail)
      ? (body.daysDetail as { dayNumber?: number; title?: string; description?: string }[])
      : null;
    if (daysDetail) {
      await prisma.tourDay.deleteMany({ where: { packageId: id } });
    }
    return prisma.tourPackage.update({
      where: { id },
      data: {
        name: body.name != null ? String(body.name) : undefined,
        slug: body.slug != null ? String(body.slug).trim().toLowerCase() : undefined,
        days: body.days != null ? Number(body.days) : undefined,
        pricePaise: body.pricePaise != null ? Number(body.pricePaise) : undefined,
        depositPaise: body.depositPaise != null ? Number(body.depositPaise) : undefined,
        cityId: body.cityId === "" ? null : body.cityId != null ? String(body.cityId) : undefined,
        carClass: body.carClass === "" ? null : body.carClass != null ? String(body.carClass) : undefined,
        inclusions: body.inclusions != null ? String(body.inclusions) : undefined,
        published: body.published != null ? Boolean(body.published) : undefined,
        daysDetail: daysDetail
          ? {
              create: daysDetail
                .filter((d) => d.title)
                .map((d, i) => ({
                  dayNumber: Number(d.dayNumber ?? i + 1),
                  title: String(d.title),
                  description: d.description ? String(d.description) : null,
                })),
            }
          : undefined,
      },
      include: { daysDetail: { orderBy: { dayNumber: "asc" } } },
    });
  }

  deletePackage(id: string) {
    return prisma.tourPackage.update({
      where: { id },
      data: { published: false },
    });
  }

  listCityPairs() {
    return prisma.cityPairRate.findMany({
      include: {
        fromCity: { select: { id: true, name: true, slug: true } },
        toCity: { select: { id: true, name: true, slug: true } },
      },
      orderBy: { oneWayPaise: "asc" },
    });
  }

  upsertCityPair(body: { fromCityId: string; toCityId: string; oneWayPaise: number }) {
    if (!body.fromCityId || !body.toCityId) throw new BadRequestException("fromCityId and toCityId required");
    if (body.fromCityId === body.toCityId) throw new BadRequestException("Pickup and drop cities must differ");
    return prisma.cityPairRate.upsert({
      where: { fromCityId_toCityId: { fromCityId: body.fromCityId, toCityId: body.toCityId } },
      create: {
        fromCityId: body.fromCityId,
        toCityId: body.toCityId,
        oneWayPaise: Number(body.oneWayPaise),
      },
      update: { oneWayPaise: Number(body.oneWayPaise) },
      include: {
        fromCity: { select: { id: true, name: true } },
        toCity: { select: { id: true, name: true } },
      },
    });
  }

  deleteCityPair(id: string) {
    return prisma.cityPairRate.delete({ where: { id } });
  }

  listTripExtras() {
    return prisma.tripExtra.findMany({ where: { active: true }, orderBy: { label: "asc" } });
  }

  async addBookingExtras(
    bookingId: string,
    extras: ExtraInput[],
    override = false
  ) {
    const booking = await this.require(bookingId);
    if (!["RETURN_PENDING", "COMPLETED", "ONGOING", "HANDOVER"].includes(booking.status) && !override) {
      throw new BadRequestException("Extras are added on return (or SALES may override)");
    }
    const rows = (extras ?? [])
      .filter((e) => e.label && Number(e.amountPaise) > 0)
      .map((e) => ({ label: String(e.label), amountPaise: Number(e.amountPaise) }));
    if (!rows.length) throw new BadRequestException("At least one extra with amount is required");
    await prisma.bookingExtra.createMany({
      data: rows.map((e) => ({ bookingId: booking.id, ...e })),
    });
    const added = rows.reduce((s, e) => s + e.amountPaise, 0);
    await prisma.booking.update({
      where: { id: booking.id },
      data: { amountPaise: booking.amountPaise + added },
    });
    return this.get(booking.id);
  }

  async updateBookingExtra(bookingId: string, extraId: string, body: ExtraInput) {
    const booking = await this.require(bookingId);
    if (["COMPLETED", "CANCELLED", "NO_SHOW"].includes(booking.status)) {
      throw new BadRequestException("This booking is closed and extras cannot be edited");
    }
    const extra = await prisma.bookingExtra.findFirst({ where: { id: extraId, bookingId: booking.id } });
    if (!extra) throw new NotFoundException("Extra not found");
    const label = body.label != null ? String(body.label).trim() : extra.label;
    const amountPaise = body.amountPaise != null ? Number(body.amountPaise) : extra.amountPaise;
    if (!label) throw new BadRequestException("Enter a description for this extra");
    if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
      throw new BadRequestException("Enter an extra amount greater than zero");
    }
    await prisma.bookingExtra.update({ where: { id: extra.id }, data: { label, amountPaise } });
    await prisma.booking.update({
      where: { id: booking.id },
      data: { amountPaise: Math.max(0, booking.amountPaise - extra.amountPaise + amountPaise) },
    });
    return this.get(booking.id);
  }

  async deleteBookingExtra(bookingId: string, extraId: string) {
    const booking = await this.require(bookingId);
    if (["COMPLETED", "CANCELLED", "NO_SHOW"].includes(booking.status)) {
      throw new BadRequestException("This booking is closed and extras cannot be edited");
    }
    const extra = await prisma.bookingExtra.findFirst({ where: { id: extraId, bookingId: booking.id } });
    if (!extra) throw new NotFoundException("Extra not found");
    await prisma.bookingExtra.delete({ where: { id: extra.id } });
    await prisma.booking.update({
      where: { id: booking.id },
      data: { amountPaise: Math.max(0, booking.amountPaise - extra.amountPaise) },
    });
    return this.get(booking.id);
  }

  private async priceWindow(input: {
    carModelId: string;
    rentalType: RentalType;
    startsAt: string;
    endsAt: string;
    pickupBranchId?: string;
    dropBranchId?: string;
    offerCode?: string;
    extras?: ExtraInput[];
    packageId?: string;
    terminalId?: string;
    flightNumber?: string;
    waitMinutes?: number;
    estimatedKm?: number;
    tripDirection?: TripDirection;
    doorstepPickup?: boolean;
    doorstepDrop?: boolean;
    pickupAddress?: string;
    dropAddress?: string;
    userId?: string;
    allowPast?: boolean;
    requireDoorstepAddress?: boolean;
  }) {
    const startsAt = new Date(input.startsAt);
    let endsAt = new Date(input.endsAt);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
      throw new BadRequestException("Invalid dates");
    }
    if (!(startsAt < endsAt)) throw new BadRequestException("Invalid dates");
    if (!input.allowPast && startsAt < new Date()) throw new BadRequestException("Cannot book in the past");

    let days = daysBetween(startsAt, endsAt);
    const cap = MAX_DAYS_BY_TYPE[input.rentalType] ?? 30;
    if (days > cap) {
      throw new BadRequestException(`Maximum rental length is ${cap} days for this product`);
    }

    const model = await prisma.carModel.findUnique({
      where: { id: input.carModelId },
      include: { pricingRules: true, city: { include: { branches: true } } },
    });
    if (!model) throw new NotFoundException("Car not found");

    const pickup =
      input.pickupBranchId ??
      model.city.branches[0]?.id;
    if (!pickup) throw new BadRequestException("No pickup branch");
    const drop = input.dropBranchId ?? pickup;

    const pickupBranch = await prisma.branch.findUnique({ where: { id: pickup } });
    const dropBranch = await prisma.branch.findUnique({ where: { id: drop } });
    if (!pickupBranch) throw new BadRequestException("Pickup branch not found");
    if (!dropBranch) throw new BadRequestException("Drop branch not found");

    const hours = hoursBetween(startsAt, endsAt);
    const nights = nightsBetween(startsAt, endsAt);
    const extras = (input.extras ?? [])
      .filter((e) => e.label && Number(e.amountPaise) > 0)
      .map((e) => ({ label: String(e.label), amountPaise: Number(e.amountPaise) }));

    let amountPaise = 0;
    let depositPaise = 0;
    let extraKmPaise: number | null = null;
    let oneWayPaise = 0;
    let waitPaise = 0;
    let nightPaise = 0;
    let driverAllowancePaise = 0;
    let tripDirection: TripDirection | undefined = input.tripDirection;
    let packageId = input.packageId;
    const flightNumber = input.flightNumber?.trim() || undefined;
    const waitMinutes = input.waitMinutes != null ? Math.max(0, Number(input.waitMinutes)) : 0;
    const estimatedKm = input.estimatedKm != null ? Math.max(0, Number(input.estimatedKm)) : undefined;
    const breakdown: { label: string; amountPaise: number }[] = [];

    if (input.rentalType === "TOUR_PACKAGE") {
      if (!input.packageId) throw new BadRequestException("packageId required for tour bookings");
      const pack = await prisma.tourPackage.findUnique({ where: { id: input.packageId } });
      if (!pack || !pack.published) throw new BadRequestException("Package not available");
      if (pack.carClass && model.type && pack.carClass.toLowerCase() !== model.type.toLowerCase()) {
        throw new BadRequestException(`This package requires a ${pack.carClass} (this car is ${model.type})`);
      }
      const minEnd = new Date(startsAt.getTime() + pack.days * 86_400_000);
      if (endsAt < minEnd) {
        endsAt = minEnd;
        days = pack.days;
      }
      amountPaise = pack.pricePaise;
      depositPaise = pack.depositPaise ?? 0;
      packageId = pack.id;
      breakdown.push({ label: pack.name, amountPaise: pack.pricePaise });
    } else if (input.rentalType === "SUBSCRIPTION") {
      const rule = this.pickPriceRule(model.pricingRules, input.rentalType, startsAt);
      amountPaise = rule?.dailyPaise ? rule.dailyPaise * days : 0;
      depositPaise = rule?.depositPaise ?? 0;
    } else {
      const rule = this.pickPriceRule(model.pricingRules, input.rentalType, startsAt);
      if (!rule) throw new BadRequestException("No price for this rental type");
      depositPaise = rule.depositPaise;
      extraKmPaise = rule.extraKmPaise;
      if (input.rentalType === "AIRPORT" && rule.hourlyPaise && hours <= 8) {
        amountPaise = rule.hourlyPaise * hours;
        breakdown.push({ label: `Airport transfer ${hours}h`, amountPaise });
      } else if (hours <= 12) {
        const under12 =
          rule.under12Paise != null && rule.under12Paise > 0
            ? rule.under12Paise
            : Math.round(rule.dailyPaise * 0.55);
        amountPaise = under12;
        breakdown.push({
          label: `Under 12 hours package (${hours}h)`,
          amountPaise,
        });
      } else if (input.rentalType === "WITH_DRIVER_LOCAL" && rule.hourlyPaise) {
        amountPaise = rule.hourlyPaise * hours;
        breakdown.push({ label: `Chauffeur ${hours}h`, amountPaise });
      } else {
        amountPaise = rule.dailyPaise * days;
        breakdown.push({
          label: `${days} × 24h day${days === 1 ? "" : "s"}`,
          amountPaise,
        });
      }
    }

    if (input.rentalType === "AIRPORT") {
      const terminal = input.terminalId
        ? await prisma.airportTerminal.findUnique({ where: { id: input.terminalId } })
        : await prisma.airportTerminal.findFirst({
            where: { cityId: pickupBranch.cityId, active: true },
          });
      if (input.terminalId && !terminal) throw new BadRequestException("Airport terminal not found");
      if (terminal) {
        if (terminal.cityId !== pickupBranch.cityId && terminal.cityId !== dropBranch.cityId) {
          throw new BadRequestException("Terminal is not in the pickup or drop city");
        }
        const chargedWait = Math.max(0, waitMinutes - terminal.freeWaitMinutes);
        waitPaise = chargedWait * terminal.waitPaisePerMin;
        if (waitPaise) {
          extras.push({ label: `Airport wait (${chargedWait} min after ${terminal.freeWaitMinutes} free)`, amountPaise: waitPaise });
        }
        const hour = hourInIst(startsAt);
        if (isNightHour(hour, terminal.nightStartsHour, terminal.nightEndsHour) && terminal.nightSurchargePaise > 0) {
          nightPaise = terminal.nightSurchargePaise;
          extras.push({ label: "Night surcharge", amountPaise: nightPaise });
        }
      }
    }

    if (input.rentalType === "OUTSTATION") {
      const settings = await prisma.catalogSettings.findUnique({ where: { id: "default" } });
      const perNight = settings?.driverAllowancePerNightPaise ?? 30000;
      driverAllowancePaise = nights * perNight;
      if (driverAllowancePaise > 0) {
        extras.push({
          label: `Driver allowance (${nights} night${nights === 1 ? "" : "s"})`,
          amountPaise: driverAllowancePaise,
        });
      }
    }

    const differentCity = pickupBranch.cityId !== dropBranch.cityId;
    if (input.rentalType === "ONE_WAY") {
      if (!differentCity) {
        throw new BadRequestException("One-way requires a different drop city");
      }
      tripDirection = "ONE_WAY";
      const pair = await prisma.cityPairRate.findUnique({
        where: {
          fromCityId_toCityId: {
            fromCityId: pickupBranch.cityId,
            toCityId: dropBranch.cityId,
          },
        },
      });
      if (!pair) {
        throw new BadRequestException("No one-way rate configured for this city pair");
      }
      oneWayPaise = pair.oneWayPaise;
      amountPaise += oneWayPaise;
      breakdown.push({ label: "One-way fee", amountPaise: oneWayPaise });
    } else if (differentCity && input.rentalType !== "SELF_DRIVE" && input.rentalType !== "TOUR_PACKAGE") {
      tripDirection = "ONE_WAY";
      const pair = await prisma.cityPairRate.findUnique({
        where: {
          fromCityId_toCityId: {
            fromCityId: pickupBranch.cityId,
            toCityId: dropBranch.cityId,
          },
        },
      });
      oneWayPaise = pair?.oneWayPaise ?? 0;
      amountPaise += oneWayPaise;
      if (oneWayPaise) breakdown.push({ label: "One-way fee", amountPaise: oneWayPaise });
    } else if (!tripDirection) {
      tripDirection = "ROUND_TRIP";
    }

    const doorstep = this.doorstepChoice(model, input);
    if (doorstep.pickupFeePaise) {
      extras.push({ label: "Doorstep pickup", amountPaise: doorstep.pickupFeePaise });
      breakdown.push({ label: "Doorstep pickup", amountPaise: doorstep.pickupFeePaise });
    } else if (doorstep.doorstepPickup) {
      breakdown.push({ label: "Doorstep pickup", amountPaise: 0 });
    }
    if (doorstep.dropFeePaise) {
      extras.push({ label: "Doorstep drop", amountPaise: doorstep.dropFeePaise });
      breakdown.push({ label: "Doorstep drop", amountPaise: doorstep.dropFeePaise });
    } else if (doorstep.doorstepDrop) {
      breakdown.push({ label: "Doorstep drop", amountPaise: 0 });
    }

    const extrasPaise = this.sumExtras(extras);
    const grossPaise = amountPaise + waitPaise + nightPaise + driverAllowancePaise;
    amountPaise = grossPaise + (extrasPaise - waitPaise - nightPaise - driverAllowancePaise);

    let offerId: string | undefined;
    if (input.offerCode) {
      const offer = await this.validOffer(input.offerCode, input.userId, {
        cityId: model.cityId,
        rentalType: input.rentalType,
        days,
      });
      amountPaise = this.discount(grossPaise, offer) + (extrasPaise - waitPaise - nightPaise - driverAllowancePaise);
      offerId = offer.id;
    }

    const payload: QuotePayload = {
      days,
      hours,
      nights,
      pickupBranchId: pickup,
      dropBranchId: drop,
      extraKmPaise,
      extras,
      packageId,
      terminalId: input.terminalId,
      flightNumber,
      waitMinutes: waitMinutes || undefined,
      estimatedKm,
      tripDirection,
      doorstepPickup: doorstep.doorstepPickup,
      doorstepDrop: doorstep.doorstepDrop,
      pickupAddress: doorstep.pickupAddress || undefined,
      dropAddress: doorstep.dropAddress || undefined,
      pickupFeePaise: doorstep.pickupFeePaise || undefined,
      dropFeePaise: doorstep.dropFeePaise || undefined,
      grossPaise,
      oneWayPaise: oneWayPaise || undefined,
      waitPaise: waitPaise || undefined,
      nightPaise: nightPaise || undefined,
      driverAllowancePaise: driverAllowancePaise || undefined,
      breakdown,
    };

    const tokenPaise = model.tokenPaise > 0 ? model.tokenPaise : DEFAULT_TOKEN_PAISE;
    return { startsAt, endsAt, amountPaise, depositPaise, tokenPaise, offerId, payload };
  }

  private doorstepChoice(
    model: { doorstepPickup: boolean; doorstepDrop: boolean; pickupPaise: number; dropPaise: number },
    input: {
      doorstepPickup?: boolean;
      doorstepDrop?: boolean;
      pickupAddress?: string;
      dropAddress?: string;
      requireDoorstepAddress?: boolean;
    }
  ) {
    const doorstepPickup = Boolean(input.doorstepPickup);
    const doorstepDrop = Boolean(input.doorstepDrop);
    if (doorstepPickup && !model.doorstepPickup) {
      throw new BadRequestException("Doorstep pickup is not offered for this car");
    }
    if (doorstepDrop && !model.doorstepDrop) {
      throw new BadRequestException("Doorstep drop is not offered for this car");
    }
    const pickupAddress = String(input.pickupAddress || "").trim();
    const dropAddress = String(input.dropAddress || "").trim();
    const requireAddress = input.requireDoorstepAddress !== false;
    if (requireAddress && doorstepPickup && pickupAddress.length < 5) {
      throw new BadRequestException("Enter the doorstep pickup address");
    }
    if (requireAddress && doorstepDrop && dropAddress.length < 5) {
      throw new BadRequestException("Enter the doorstep drop address");
    }
    return {
      doorstepPickup,
      doorstepDrop,
      pickupAddress: doorstepPickup ? pickupAddress : "",
      dropAddress: doorstepDrop ? dropAddress : "",
      pickupFeePaise: doorstepPickup ? Math.max(0, model.pickupPaise || 0) : 0,
      dropFeePaise: doorstepDrop ? Math.max(0, model.dropPaise || 0) : 0,
    };
  }

  private pickPriceRule(
    rules: {
      rentalType: RentalType;
      dailyPaise: number;
      extraKmPaise: number | null;
      depositPaise: number;
      hourlyPaise: number | null;
      under12Paise?: number | null;
      startsOn: Date | null;
      endsOn: Date | null;
    }[],
    rentalType: RentalType,
    at: Date
  ) {
    const typed = rules.filter((r) => r.rentalType === rentalType);
    const pool = typed.length ? typed : rules.filter((r) => r.rentalType === "SELF_DRIVE");
    const fallback = pool.length ? pool : rules;
    if (!fallback.length) return null;
    const seasonal = fallback.filter((r) => {
      if (!r.startsOn && !r.endsOn) return false;
      if (r.startsOn && at < r.startsOn) return false;
      if (r.endsOn && at > r.endsOn) return false;
      return true;
    });
    if (seasonal.length) {
      seasonal.sort((a, b) => {
        const aSpan = (a.endsOn?.getTime() ?? Number.MAX_SAFE_INTEGER) - (a.startsOn?.getTime() ?? 0);
        const bSpan = (b.endsOn?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.startsOn?.getTime() ?? 0);
        return aSpan - bSpan;
      });
      return seasonal[0];
    }
    return fallback.find((r) => !r.startsOn && !r.endsOn) ?? fallback[0];
  }

  private discount(amount: number, offer: { type: OfferType; value: number }) {
    const raw =
      offer.type === "PERCENT"
        ? Math.round(amount * (1 - offer.value / 100))
        : amount - offer.value;
    const floor = Math.max(MIN_OFFER_FLOOR_PAISE, Math.round(amount * 0.1));
    return Math.max(floor, raw);
  }

  private async validOffer(
    code: string,
    userId?: string,
    ctx?: { cityId?: string | null; rentalType?: string; days?: number }
  ) {
    const offer = await prisma.offer.findUnique({
      where: { code: code.trim().toUpperCase() },
      include: { redemptions: true },
    });
    const now = new Date();
    if (!offer || !offer.active || offer.startsAt > now || offer.endsAt < now) {
      throw new BadRequestException("Offer not valid");
    }
    if (offer.maxRedemptions && offer.redemptions.length >= offer.maxRedemptions) {
      throw new BadRequestException("Offer fully redeemed");
    }
    if (userId && offer.redemptions.some((r) => r.userId === userId)) {
      throw new BadRequestException("Offer already used");
    }
    if (offer.cityId && ctx?.cityId && offer.cityId !== ctx.cityId) {
      throw new BadRequestException("Offer not valid in this city");
    }
    if (offer.rentalType && ctx?.rentalType && offer.rentalType !== ctx.rentalType) {
      throw new BadRequestException("Offer not valid for this product");
    }
    if (offer.minDays && (ctx?.days ?? 0) < offer.minDays) {
      throw new BadRequestException(`Offer requires at least ${offer.minDays} days`);
    }
    return offer;
  }

  private async expireOfferIfUsedUp(offerId: string) {
    const offer = await prisma.offer.findUnique({
      where: { id: offerId },
      include: { redemptions: true },
    });
    if (!offer) return;
    const usedUp = offer.maxRedemptions != null && offer.redemptions.length >= offer.maxRedemptions;
    if (usedUp && offer.active) {
      await prisma.offer.update({ where: { id: offerId }, data: { active: false } });
    }
  }

  private publicId() {
    return "DD" + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 100)
      .toString()
      .padStart(2, "0");
  }

  private async require(id: string) {
    const booking = await prisma.booking.findFirst({
      where: { OR: [{ id }, { publicId: id }] },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    return booking;
  }

  private async setStatus(id: string, to: BookingStatus, reason: string) {
    const booking = await prisma.booking.findUnique({ where: { id } });
    if (!booking) throw new NotFoundException("Booking not found");
    if (booking.status === to) return booking;
    await prisma.booking.update({ where: { id }, data: { status: to } });
    await prisma.bookingStatusHistory.create({
      data: { bookingId: id, from: booking.status, to, reason },
    });
    void this.emitRealtime(id, booking.publicId, to, reason);
    await invalidateUserBookings(booking.userId).catch(() => undefined);
    if (to === "COMPLETED") {
      await internalFetch(serviceUrls().platform, "/internal/loyalty/booking-completed", {
        method: "POST",
        body: JSON.stringify({ bookingId: id }),
      }).catch(() => undefined);
    }
    return booking;
  }

  private async emitRealtime(bookingId: string, publicId: string, status: BookingStatus, reason?: string) {
    await internalFetch(serviceUrls().socket, "/internal/booking-status", {
      method: "POST",
      body: JSON.stringify({ bookingId, publicId, status, reason }),
    }).catch(() => undefined);
  }

  private async confirmHold(bookingId: string) {
    await internalFetch(serviceUrls().catalog, "/internal/availability/confirm", {
      method: "POST",
      body: JSON.stringify({ bookingId }),
    }).catch(() => undefined);
  }

  private async assertFreeForExtension(
    booking: { id: string; vehicleId: string | null; endsAt: Date },
    endsAt: Date
  ) {
    if (!booking.vehicleId) return;
    const settings = await prisma.catalogSettings.findUnique({ where: { id: "default" } });
    const bufferHours = settings?.bufferHours ?? 3;
    const from = booking.endsAt;
    const to = new Date(endsAt.getTime() + bufferHours * 3_600_000);
    const [otherBooking, block, job] = await Promise.all([
      prisma.booking.findFirst({
        where: {
          id: { not: booking.id },
          vehicleId: booking.vehicleId,
          status: { in: ["HOLD", "AWAITING_PAYMENT", "AWAITING_KYC", "AWAITING_SIGNATURE", "CONFIRMED", "HANDOVER", "ONGOING", "RETURN_PENDING"] },
          startsAt: { lt: to },
          endsAt: { gt: from },
        },
        select: { publicId: true },
      }),
      prisma.availabilityBlock.findFirst({
        where: {
          vehicleId: booking.vehicleId,
          startsAt: { lt: to },
          endsAt: { gt: from },
          NOT: { OR: [{ reason: `HOLD:${booking.id}` }, { reason: `BOOKING:${booking.id}` }] },
        },
        select: { id: true },
      }),
      prisma.maintenanceJob.findFirst({
        where: {
          vehicleId: booking.vehicleId,
          status: { in: ["SCHEDULED", "IN_PROGRESS"] },
          startsAt: { lt: to },
          endsAt: { gt: from },
        },
        select: { id: true },
      }),
    ]);
    if (otherBooking || block || job) {
      throw new BadRequestException(
        otherBooking
          ? `This car is already booked as ${otherBooking.publicId} during the extension`
          : "This car is blocked or in the workshop during the extension"
      );
    }
  }

  private async releaseVehicle(bookingId: string) {
    await internalFetch(serviceUrls().catalog, "/internal/availability/release", {
      method: "POST",
      body: JSON.stringify({ bookingId }),
    }).catch(() => undefined);
  }

  private async notifyConfirmed(userId: string, publicId: string) {
    const payload = await this.bookingMailData(publicId);
    await internalFetch(serviceUrls().notification, "/internal/notify", {
      method: "POST",
      body: JSON.stringify({
        template: "booking_confirmed",
        toUserId: userId,
        ref: publicId,
        data: payload,
      }),
    }).catch(() => undefined);
  }

  /** Internal ops alert — checklist + deep link into admin booking task. */
  private async notifyOpsBookingTask(bookingId: string) {
    const booking = await this.get(bookingId);
    if (!booking) return;
    const opsTo = (process.env.OPS_EMAIL || "dreamdrive1818@gmail.com").trim();
    if (!opsTo) return;
    const paid = (booking.payments || []).some((p: { status: string }) => p.status === "SUCCESS");
    const kycStatus = booking.kycCase?.status || "NOT_STARTED";
    const signed = (booking.agreements || []).some(
      (a: { status: string }) => a.status === "SIGNED" || a.status === "WAIVED"
    );
    const needsDriver = booking.rentalType !== "SELF_DRIVE";
    const vehicleOk = Boolean(booking.vehicleId || booking.vehicle?.id);
    const driverOk = Boolean(booking.driverAssignment?.driver?.id);
    const mark = (ok: boolean, label: string) => `${ok ? "✅" : "⬜"} ${label}`;
    const checklist = [
      mark(paid, `Token / payment${paid ? "" : " (pending)"}`),
      mark(
        booking.rentalType !== "SELF_DRIVE" || kycStatus === "APPROVED",
        `KYC (${booking.rentalType === "SELF_DRIVE" ? kycStatus : "N/A"})`
      ),
      mark(
        booking.rentalType !== "SELF_DRIVE" || signed,
        `Agreement (${signed ? "signed/waived" : "pending"})`
      ),
      mark(vehicleOk, `Vehicle (${booking.vehicle?.registration || "unassigned"})`),
      mark(
        !needsDriver || driverOk,
        needsDriver
          ? `Driver (${booking.driverAssignment?.driver?.fullName || "unassigned"})`
          : "Driver (self-drive)"
      ),
    ].join("<br/>");
    const car =
      booking.vehicle?.carModel?.name ||
      booking.carModel?.name ||
      "";
    const panel = adminPanelUrl();
    await internalFetch(serviceUrls().notification, "/internal/notify", {
      method: "POST",
      body: JSON.stringify({
        template: "ops_booking_task",
        to: opsTo,
        ref: booking.publicId,
        data: {
          publicId: booking.publicId,
          status: String(booking.status || "").replaceAll("_", " "),
          customerName: booking.user?.profile?.fullName || "",
          customerEmail: booking.user?.email || "",
          customerPhone: booking.user?.phone || "—",
          carName: car,
          rentalType: String(booking.rentalType || "").replaceAll("_", " "),
          startsAt: formatIst(new Date(booking.startsAt)),
          endsAt: formatIst(new Date(booking.endsAt)),
          city: booking.pickupBranch?.city?.name || "",
          branch: booking.pickupBranch?.name || "",
          amount: formatInr(booking.amountPaise ?? 0),
          checklist,
          panelUrl: `${panel}/bookings/${booking.id}`,
        },
      }),
    }).catch(() => undefined);
  }

  private async notifyCancelled(
    userId: string,
    publicId: string,
    extra: { refundPct: string; refundAmount: string; reason: string }
  ) {
    await internalFetch(serviceUrls().notification, "/internal/notify", {
      method: "POST",
      body: JSON.stringify({
        template: "booking_cancelled",
        toUserId: userId,
        ref: publicId,
        data: { publicId, ...extra },
      }),
    }).catch(() => undefined);
  }

  private async bookingMailData(publicId: string) {
    const booking = await prisma.booking.findUnique({
      where: { publicId },
      include: {
        user: { include: { profile: true } },
        pickupBranch: { include: { city: true } },
      },
    });
    const car = booking
      ? await prisma.carModel.findUnique({ where: { id: booking.carModelId } })
      : null;
    const web = siteUrl();
    return {
      publicId,
      customerName: booking?.user?.profile?.fullName || "",
      carName: car?.name || "",
      carType: car?.type || "",
      seats: String(car?.seats ?? ""),
      fuel: car?.fuel || "",
      transmission: car?.transmission || "",
      rentalType: (booking?.rentalType || "").replaceAll("_", " "),
      startsAt: booking ? formatIst(booking.startsAt) : "",
      endsAt: booking ? formatIst(booking.endsAt) : "",
      city: booking?.pickupBranch?.city?.name || "",
      branch: booking?.pickupBranch?.name || "",
      amount: formatInr(booking?.amountPaise ?? 0),
      trackUrl: `${web}/track/${publicId}`,
    };
  }

  private cancelPolicy(rentalType: RentalType, startsAt: Date) {
    const hoursBefore = (startsAt.getTime() - Date.now()) / 3_600_000;
    const bands = CANCEL_POLICY[rentalType] ?? CANCEL_POLICY.SELF_DRIVE;
    const band = bands.find((b) => hoursBefore >= b.hours) ?? bands[bands.length - 1];
    return { hoursBefore, refundPct: band.refundPct };
  }

  private async refundPaid(bookingId: string, refundPct: number) {
    if (refundPct <= 0) return 0;
    if (this.payments) {
      const result = await this.payments.policyRefund(bookingId, refundPct);
      return result.refundPaise ?? 0;
    }
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 30000);
    try {
      const result = await internalFetch<{ refundPaise?: number }>(
        serviceUrls().payment,
        `/internal/bookings/${bookingId}/policy-refund`,
        { method: "POST", body: JSON.stringify({ refundPct }), signal: timeout.signal }
      );
      return result.refundPaise ?? 0;
    } finally {
      clearTimeout(timer);
    }
  }

  private async assertSelfDriveHandoverReady(bookingId: string) {
    const kyc = await prisma.kycCase.findFirst({ where: { bookingId } });
    if (!kyc || kyc.status !== "APPROVED") {
      throw new BadRequestException("Self-drive handover needs approved KYC");
    }
    const signed = await prisma.agreement.findFirst({
      where: { bookingId, status: { in: ["SIGNED", "WAIVED"] } },
    });
    if (!signed) {
      throw new BadRequestException("Self-drive handover needs a signed agreement");
    }
  }

  private async resolveCustomer(userId?: string, customerEmail?: string, customerName?: string, customerPhone?: string) {
    const phone = customerPhone ? this.normalizePhone(customerPhone) : undefined;
    if (userId) {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) throw new NotFoundException("Customer not found");
      if (user.status === "DISABLED") throw new BadRequestException("This customer account is disabled");
      return user.id;
    }
    const email = String(customerEmail || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException("Enter a valid customer email");
    }
    const user = await prisma.user.findUnique({ where: { email } });
    if (user) {
      if (user.status === "DISABLED") throw new BadRequestException("This customer account is disabled");
      return user.id;
    }
    const fullName = String(customerName || "").trim().replace(/\s+/g, " ");
    if (fullName.length < 2) throw new BadRequestException("Enter the new customer's full name");
    if (phone) {
      const taken = await prisma.user.findUnique({ where: { phone }, select: { email: true } });
      if (taken) throw new BadRequestException(`This mobile number is already registered to ${taken.email}`);
    }
    const role = await prisma.role.upsert({
      where: { name: "CUSTOMER" },
      create: { name: "CUSTOMER" },
      update: {},
    });
    const created = await prisma.user.create({
      data: {
        firebaseUid: `otp:${email}`,
        email,
        phone,
        profile: { create: { fullName } },
        roles: { create: { roleId: role.id } },
        wallet: { create: { balancePaise: 0 } },
        loyalty: { create: { points: 0 } },
      },
    });
    return created.id;
  }

  private async hydrateQuote(quote: {
    id: string;
    userId: string | null;
    carModelId: string;
    rentalType: RentalType;
    startsAt: Date;
    endsAt: Date;
    amountPaise: number;
    depositPaise: number;
    offerId: string | null;
    expiresAt: Date;
    payload: unknown;
  }) {
    const car = await prisma.carModel.findUnique({
      where: { id: quote.carModelId },
      select: {
        id: true,
        name: true,
        slug: true,
        city: { select: { id: true, name: true } },
        images: { select: { url: true }, take: 1, orderBy: { sortOrder: "asc" } },
      },
    });
    const payload = (quote.payload ?? {}) as QuotePayload;
    const pickup = payload.pickupBranchId
      ? await prisma.branch.findUnique({
          where: { id: payload.pickupBranchId },
          select: { id: true, name: true, cityId: true },
        })
      : null;
    const drop = payload.dropBranchId
      ? await prisma.branch.findUnique({
          where: { id: payload.dropBranchId },
          select: { id: true, name: true, cityId: true },
        })
      : null;
    const terminal = payload.terminalId
      ? await prisma.airportTerminal.findUnique({
          where: { id: payload.terminalId },
          select: { id: true, name: true, code: true, freeWaitMinutes: true },
        })
      : null;
    const tourPackage = payload.packageId
      ? await prisma.tourPackage.findUnique({
          where: { id: payload.packageId },
          select: { id: true, name: true, slug: true, days: true, carClass: true },
        })
      : null;
    return {
      ...quote,
      expired: quote.expiresAt < new Date(),
      carModel: car,
      pickupBranch: pickup,
      dropBranch: drop,
      terminal,
      tourPackage,
    };
  }

  private bookingInclude() {
    return {
      history: { orderBy: { createdAt: "asc" as const } },
      extras: true,
      payments: { include: { refunds: true, attempts: true }, orderBy: { createdAt: "asc" as const } },
      kycCase: { include: { documents: true } },
      agreements: { include: { envelope: true }, orderBy: { createdAt: "desc" as const } },
      driverAssignment: { include: { driver: { select: { id: true, fullName: true, phone: true } } } },
      inspections: { include: { photos: true, items: true, damages: true }, orderBy: { createdAt: "asc" as const } },
      invoices: { select: { id: true, number: true, amountPaise: true, createdAt: true }, orderBy: { createdAt: "desc" as const } },
      pickupBranch: { select: { id: true, name: true, cityId: true, city: { select: { name: true, state: true } } } },
      dropBranch: { select: { id: true, name: true, cityId: true, city: { select: { name: true, state: true } } } },
      terminal: { select: { id: true, name: true, code: true } },
      tourPackage: { select: { id: true, name: true, slug: true, days: true, carClass: true } },
      vehicle: {
        select: {
          id: true,
          registration: true,
          status: true,
          color: true,
          odometerKm: true,
          carModel: {
            select: {
              id: true,
              name: true,
              slug: true,
              type: true,
              seats: true,
              fuel: true,
              transmission: true,
              doorstepPickup: true,
              doorstepDrop: true,
              pickupPaise: true,
              dropPaise: true,
              images: { select: { url: true }, take: 1, orderBy: { sortOrder: "asc" as const } },
            },
          },
        },
      },
      subscription: { select: { id: true, status: true, swapCount: true, swapDueReason: true } },
      review: { select: { id: true, rating: true, body: true, published: true, flagged: true } },
      user: {
        select: {
          id: true,
          email: true,
          phone: true,
          profile: { select: { fullName: true, dateOfBirth: true, kycStatus: true } },
          addresses: { orderBy: { isDefault: "desc" as const }, take: 1 },
        },
      },
    };
  }

  private sumExtras(extras?: { amountPaise: number }[]) {
    return (extras ?? []).reduce((sum, e) => sum + (e.amountPaise || 0), 0);
  }

  private trackOtpKey(publicId: string, phone: string) {
    return `track:${publicId}:${phone}@booking.local`;
  }

  private hashOtp(key: string, code: string) {
    const secret = process.env.SESSION_SECRET || process.env.INTERNAL_TOKEN || "dev-internal";
    return createHash("sha256").update(`${key}:${code}:${secret}`).digest("hex");
  }

  private hashesMatch(a: string, b: string) {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    if (left.length !== right.length) return false;
    return timingSafeEqual(left, right);
  }

  private normalizePhone(raw: string) {
    let phone = String(raw || "").replace(/\D/g, "");
    if (phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
    if (phone.length === 11 && phone.startsWith("0")) phone = phone.slice(1);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      throw new BadRequestException("Valid Indian mobile number required");
    }
    return phone;
  }
}

function siteUrl() {
  return (process.env.WEB_ORIGIN || process.env.WEB_URL || "http://localhost:3000").replace(/\/$/, "");
}

function adminPanelUrl() {
  return (process.env.ADMIN_ORIGIN || process.env.ADMIN_URL || "http://localhost:3001").replace(
    /\/$/,
    ""
  );
}

function formatIst(date: Date) {
  return date.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

function formatInr(paise: number) {
  return `₹${(paise / 100).toLocaleString("en-IN")}`;
}

function optionalPaise(value: unknown, label: string) {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new BadRequestException(`${label} is invalid`);
  return n;
}

function parseDateOfBirth(value?: string) {
  const raw = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new BadRequestException("Enter a valid date of birth");
  }
  const dob = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(dob.getTime())) throw new BadRequestException("Enter a valid date of birth");
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const month = now.getUTCMonth() - dob.getUTCMonth();
  if (month < 0 || (month === 0 && now.getUTCDate() < dob.getUTCDate())) age -= 1;
  if (age < 18) throw new BadRequestException("You must be at least 18 years old");
  if (age > 100) throw new BadRequestException("Enter a valid date of birth");
  return dob;
}
