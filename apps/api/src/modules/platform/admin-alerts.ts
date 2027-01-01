import { prisma } from "../../lib/prisma";
import { isSuper, type AuthUser } from "../../lib/auth";
import { bookingScopeWhere, vehicleScopeWhere } from "../../lib/vehicle-rules";

type Tone = "danger" | "warn" | "info";

type AlertRule = {
  key: string;
  section: string;
  roles: string[];
  tone: Tone;
  label: (n: number) => string;
  href?: string;
  count: () => Promise<number>;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Pending work per admin section, limited to what the signed-in staff member can open. */
export async function adminAlerts(user: AuthUser) {
  const now = new Date();
  const day = 86_400_000;
  const inDays = (n: number) => new Date(now.getTime() + n * day);
  const booking = bookingScopeWhere(user);
  const vehicle = vehicleScopeWhere(user);
  const scoped = Object.keys(booking).length > 0;
  const byBooking = scoped ? { booking } : {};
  const byVehicle = Object.keys(vehicle).length ? { vehicle } : {};
  const live = { notIn: ["COMPLETED", "CANCELLED", "NO_SHOW"] as ("COMPLETED" | "CANCELLED" | "NO_SHOW")[] };

  const OPS = ["SALES", "SUPPORT", "FLEET_OPS", "BRANCH_MANAGER", "CITY_MANAGER"];
  const FLEET = ["FLEET_OPS", "BRANCH_MANAGER", "CITY_MANAGER"];
  const PEOPLE = ["SUPPORT", "SALES"];

  const rules: AlertRule[] = [
    {
      key: "overdue-returns", section: "/bookings", roles: OPS, tone: "danger",
      label: (n) => `${plural(n, "overdue return")}`,
      count: () => prisma.booking.count({ where: { ...booking, endsAt: { lt: now }, status: { in: ["HANDOVER", "ONGOING", "RETURN_PENDING"] } } }),
    },
    {
      key: "pickups-soon", section: "/bookings", roles: OPS, tone: "warn", href: "/bookings?status=CONFIRMED",
      label: (n) => `${plural(n, "pickup")} in the next 24 hours`,
      count: () => prisma.booking.count({ where: { ...booking, status: "CONFIRMED", startsAt: { gte: now, lte: inDays(1) } } }),
    },
    {
      key: "unassigned", section: "/bookings", roles: OPS, tone: "warn",
      label: (n) => `${plural(n, "booking")} without a vehicle`,
      count: () => prisma.booking.count({ where: { ...booking, vehicleId: null, status: { in: ["AWAITING_KYC", "AWAITING_SIGNATURE", "CONFIRMED"] } } }),
    },
    {
      key: "awaiting-payment", section: "/bookings", roles: OPS, tone: "info", href: "/bookings?status=AWAITING_PAYMENT",
      label: (n) => `${plural(n, "booking")} awaiting payment`,
      count: () => prisma.booking.count({ where: { ...booking, status: "AWAITING_PAYMENT" } }),
    },
    {
      key: "vehicle-docs", section: "/fleet", roles: [...FLEET, "SALES"], tone: "danger",
      label: (n) => `${plural(n, "vehicle")} with expired or expiring documents`,
      count: () => prisma.vehicle.count({ where: { ...vehicle, status: { not: "SOLD" }, documents: { some: { expiresAt: { lte: inDays(15) } } } } }),
    },
    {
      key: "blocked-vehicles", section: "/availability", roles: [...FLEET, "SALES"], tone: "info",
      label: (n) => `${plural(n, "vehicle")} blocked from booking`,
      count: () => prisma.vehicle.count({ where: { ...vehicle, status: "BLOCKED" } }),
    },
    {
      key: "driver-docs", section: "/drivers", roles: FLEET, tone: "warn",
      label: (n) => `${plural(n, "driver")} with expiring documents`,
      count: () => prisma.driver.count({ where: { ...vehicle, active: true, documents: { some: { expiresAt: { lte: inDays(15) } } } } }),
    },
    {
      key: "no-driver", section: "/drivers", roles: FLEET, tone: "warn",
      label: (n) => `${plural(n, "chauffeur trip")} ${n === 1 ? "needs" : "need"} a driver`,
      count: () => prisma.booking.count({ where: { ...booking, rentalType: { notIn: ["SELF_DRIVE", "SUBSCRIPTION"] }, status: "CONFIRMED", driverAssignment: null } }),
    },
    {
      key: "maintenance", section: "/maintenance", roles: FLEET, tone: "warn",
      label: (n) => `${plural(n, "open maintenance job")}`,
      count: () => prisma.maintenanceJob.count({ where: { ...byVehicle, status: { in: ["OPEN", "SCHEDULED", "IN_PROGRESS"] } } }),
    },
    {
      key: "inspections", section: "/inspections", roles: FLEET, tone: "warn",
      label: (n) => `${plural(n, "inspection")} waiting to be closed`,
      count: () => prisma.inspection.count({ where: { ...byBooking, status: "OPEN" } }),
    },
    {
      key: "damages", section: "/inspections", roles: FLEET, tone: "info",
      label: (n) => `${plural(n, "unsettled damage charge")}`,
      count: () => prisma.damageCharge.count({ where: { status: "OPEN", ...(scoped ? { inspection: { booking } } : {}) } }),
    },
    {
      key: "kyc", section: "/kyc", roles: PEOPLE, tone: "warn",
      label: (n) => `${plural(n, "KYC case")} waiting for review`,
      count: () => prisma.kycCase.count({
        where: { status: { in: ["SUBMITTED", "UNDER_REVIEW"] }, ...(scoped ? { OR: [{ bookingId: null }, { booking }] } : {}) },
      }),
    },
    {
      key: "kyc-missing", section: "/kyc", roles: PEOPLE, tone: "info", href: "/bookings?status=AWAITING_KYC",
      label: (n) => `${plural(n, "booking")} still waiting for KYC documents`,
      count: () => prisma.booking.count({ where: { ...booking, status: "AWAITING_KYC", kycCase: null } }),
    },
    {
      key: "agreements", section: "/agreements", roles: PEOPLE, tone: "warn",
      label: (n) => `${plural(n, "agreement")} waiting for signature`,
      count: () => prisma.agreement.count({ where: { status: { in: ["DRAFT", "SENT"] }, booking: { ...booking, status: live } } }),
    },
    {
      key: "agreement-missing", section: "/agreements", roles: PEOPLE, tone: "warn",
      label: (n) => `${plural(n, "booking")} ${n === 1 ? "needs" : "need"} an agreement`,
      count: () => prisma.booking.count({ where: { ...booking, status: "AWAITING_SIGNATURE", agreements: { none: { status: { not: "VOID" } } } } }),
    },
    {
      key: "new-customers", section: "/customers", roles: PEOPLE, tone: "info",
      label: (n) => `${plural(n, "new customer")} in the last 24 hours`,
      count: () => prisma.user.count({ where: { createdAt: { gte: inDays(-1) }, roles: { some: { role: { name: "CUSTOMER" } } } } }),
    },
    {
      key: "staff-unscoped", section: "/staff", roles: ["CITY_MANAGER"], tone: "info",
      label: (n) => `${plural(n, "staff member")} without a location`,
      count: () => prisma.user.count({
        where: {
          status: "ACTIVE",
          staffScopes: { none: {} },
          roles: { some: { role: { name: { in: ["SUPPORT", "SALES", "FLEET_OPS", "FINANCE", "BRANCH_MANAGER", "CITY_MANAGER"] } } } },
        },
      }),
    },
    {
      key: "empty-cities", section: "/cities", roles: ["CITY_MANAGER"], tone: "info",
      label: (n) => `${plural(n, "active city", "active cities")} without a branch`,
      count: () => prisma.city.count({ where: { active: true, branches: { none: {} } } }),
    },
    {
      key: "empty-branches", section: "/branches", roles: FLEET, tone: "info",
      label: (n) => `${plural(n, "branch", "branches")} without vehicles`,
      count: () => prisma.branch.count({ where: { active: true, vehicles: { none: {} }, ...(user.cityId ? { cityId: user.cityId } : {}) } }),
    },
    {
      key: "partner-contracts", section: "/partners", roles: ["FINANCE", "FLEET_OPS", "CITY_MANAGER"], tone: "warn",
      label: (n) => `${plural(n, "partner")} with no contract or one ending soon`,
      count: () => prisma.partner.count({
        where: { active: true, contracts: { none: { OR: [{ endsOn: null }, { endsOn: { gt: inDays(15) } }] } } },
      }),
    },
    {
      key: "tickets", section: "/tickets", roles: PEOPLE, tone: "warn",
      label: (n) => `${plural(n, "open support ticket")}`,
      count: () => prisma.ticket.count({
        where: { status: "OPEN", OR: [{ slaDueAt: null }, { slaDueAt: { gte: now } }, { firstRespondedAt: { not: null } }] },
      }),
    },
    {
      key: "tickets-sla", section: "/tickets", roles: PEOPLE, tone: "danger",
      label: (n) => `${plural(n, "ticket")} past the response deadline`,
      count: () => prisma.ticket.count({ where: { status: { in: ["OPEN", "PENDING"] }, slaDueAt: { lt: now }, firstRespondedAt: null } }),
    },
    {
      key: "reviews", section: "/reviews", roles: PEOPLE, tone: "info",
      label: (n) => `${plural(n, "review")} to moderate`,
      count: () => prisma.review.count({ where: { ...byBooking, OR: [{ published: false }, { flagged: true }] } }),
    },
    {
      key: "failed-mail", section: "/notifications", roles: ["SUPPORT"], tone: "danger",
      label: (n) => `${plural(n, "failed message")} this week`,
      count: () => prisma.notificationLog.count({ where: { status: { in: ["failed", "dead"] }, createdAt: { gte: inDays(-7) } } }),
    },
    {
      key: "failed-payments", section: "/payments", roles: ["FINANCE"], tone: "danger",
      label: (n) => `${plural(n, "failed payment")} this week`,
      count: () => prisma.payment.count({ where: { ...byBooking, status: "FAILED", createdAt: { gte: inDays(-7) } } }),
    },
    {
      key: "deposits", section: "/payments", roles: ["FINANCE"], tone: "warn",
      label: (n) => `${plural(n, "security deposit")} to release`,
      count: () => prisma.securityDeposit.count({ where: { held: true, released: false, booking: { ...booking, status: "COMPLETED" } } }),
    },
    {
      key: "settlements", section: "/settlements", roles: ["FINANCE"], tone: "warn",
      label: (n) => `${plural(n, "unpaid partner settlement")}`,
      count: () => prisma.settlement.count({ where: { paid: false } }),
    },
    {
      key: "subscriptions", section: "/subscriptions", roles: ["SALES", "FLEET_OPS", "FINANCE"], tone: "warn",
      label: (n) => `${plural(n, "subscription")} paused or due for a swap`,
      count: () => prisma.subscription.count({ where: { ...byBooking, OR: [{ status: "PAUSED" }, { status: "ACTIVE", swapDueReason: { not: null } }] } }),
    },
    {
      key: "reports", section: "/reports", roles: ["FINANCE", "CITY_MANAGER"], tone: "info",
      label: () => "No report snapshot in the last 2 days",
      count: async () => ((await prisma.reportSnapshot.count({ where: { createdAt: { gte: inDays(-2) } } })) ? 0 : 1),
    },
    {
      key: "leads", section: "/leads", roles: [...PEOPLE, "CITY_MANAGER"], tone: "warn",
      label: (n) => `${plural(n, "new lead")} to contact`,
      count: () => prisma.lead.count({ where: { status: "NEW" } }),
    },
    {
      key: "lead-reminders", section: "/leads", roles: [...PEOPLE, "CITY_MANAGER"], tone: "info",
      label: (n) => `${plural(n, "lead follow-up")} due`,
      count: () => prisma.lead.count({ where: { status: { in: ["CONTACTED", "QUALIFIED"] }, remindAt: { lte: now } } }),
    },
    {
      key: "offers", section: "/offers", roles: ["SALES"], tone: "info",
      label: (n) => `${plural(n, "offer")} ending within 3 days`,
      count: () => prisma.offer.count({ where: { active: true, endsAt: { gte: now, lte: inDays(3) } } }),
    },
    {
      key: "coupons", section: "/coupons", roles: ["SALES"], tone: "info",
      label: (n) => `${plural(n, "expired coupon")} still switched on`,
      count: () => prisma.offer.count({ where: { active: true, endsAt: { lt: now } } }),
    },
    {
      key: "packages", section: "/packages", roles: ["SALES", "FLEET_OPS"], tone: "info",
      label: (n) => `${plural(n, "unpublished tour package")}`,
      count: () => prisma.tourPackage.count({ where: { published: false } }),
    },
    {
      key: "cms", section: "/cms", roles: ["SALES"], tone: "info",
      label: (n) => `${plural(n, "unpublished page")}`,
      count: () => prisma.cmsPage.count({ where: { published: false } }),
    },
    {
      key: "banners", section: "/banners", roles: ["SALES"], tone: "info",
      label: (n) => `${plural(n, "expired banner")} still active`,
      count: () => prisma.banner.count({ where: { active: true, endsAt: { lt: now } } }),
    },
    {
      key: "getaways", section: "/getaways", roles: ["SALES"], tone: "info",
      label: (n) => `${plural(n, "getaway")} without a link`,
      count: () => prisma.homeGetaway.count({ where: { active: true, OR: [{ href: null }, { href: "" }] } }),
    },
    {
      key: "blog-comments", section: "/blogs", roles: ["SALES"], tone: "info",
      label: (n) => `${plural(n, "blog comment")} to approve`,
      count: () => prisma.blogComment.count({ where: { approved: false } }),
    },
    {
      key: "media", section: "/media", roles: ["SALES"], tone: "info",
      label: (n) => `${plural(n, "new media file")} today`,
      count: () => prisma.mediaAsset.count({ where: { createdAt: { gte: inDays(-1) } } }),
    },
    {
      key: "audit", section: "/audit", roles: [], tone: "info",
      label: (n) => `${plural(n, "admin action")} in the last 24 hours`,
      count: () => prisma.auditLog.count({ where: { createdAt: { gte: inDays(-1) } } }),
    },
  ];

  const allowed = rules.filter((rule) => isSuper(user) || rule.roles.some((role) => user.roles.includes(role)));
  const counts = await Promise.all(allowed.map((rule) => rule.count().catch(() => 0)));
  const items = allowed
    .map((rule, i) => ({
      key: rule.key,
      section: rule.section,
      href: rule.href ?? rule.section,
      tone: rule.tone,
      count: counts[i],
      label: rule.label(counts[i]),
    }))
    .filter((item) => item.count > 0);

  const recent = await prisma.bookingStatusHistory.findMany({
    where: { ...byBooking, createdAt: { gte: inDays(-2) }, to: { not: "HOLD" } },
    orderBy: { createdAt: "desc" },
    take: 12,
    select: {
      id: true,
      from: true,
      to: true,
      reason: true,
      createdAt: true,
      booking: { select: { id: true, publicId: true, user: { select: { email: true, profile: { select: { fullName: true } } } } } },
    },
  });

  const sections: Record<string, { count: number; tone: Tone }> = {};
  const rank = { info: 0, warn: 1, danger: 2 };
  for (const item of items) {
    const current = sections[item.section];
    sections[item.section] = {
      count: (current?.count ?? 0) + item.count,
      tone: current && rank[current.tone] > rank[item.tone] ? current.tone : item.tone,
    };
  }

  return {
    generatedAt: now,
    sections,
    items,
    activity: recent.map((row) => ({
      id: row.id,
      href: `/bookings/${row.booking.id}`,
      publicId: row.booking.publicId,
      customer: row.booking.user.profile?.fullName || row.booking.user.email,
      from: row.from,
      to: row.to,
      reason: row.reason,
      at: row.createdAt,
    })),
  };
}
