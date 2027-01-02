const LABELS = {
  DRAFT: "Draft",
  HOLD: "On hold",
  AWAITING_PAYMENT: "Awaiting payment",
  AWAITING_KYC: "Awaiting KYC",
  AWAITING_SIGNATURE: "Awaiting signature",
  CONFIRMED: "Confirmed",
  HANDOVER: "Handover",
  ONGOING: "On trip",
  RETURN_PENDING: "Return pending",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  NO_SHOW: "No-show",
  SELF_DRIVE: "Self drive",
  WITH_DRIVER_LOCAL: "With driver · local",
  WITH_DRIVER_INTERCITY: "With driver · intercity",
  AIRPORT: "Airport transfer",
  OUTSTATION: "Outstation",
  ONE_WAY: "One way",
  TOUR_PACKAGE: "Tour package",
  SUBSCRIPTION: "Subscription",
  NOT_STARTED: "Not started",
  SUBMITTED: "Submitted",
  UNDER_REVIEW: "Under review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  NEEDS_REUPLOAD: "Needs re-upload",
  UPLOADED: "Uploaded",
  VERIFIED: "Verified",
  SENT: "Sent for signature",
  SIGNED: "Signed",
  WAIVED: "Waived",
  VOID: "Voided",
  SUCCESS: "Paid",
  FAILED: "Failed",
  PENDING: "Pending",
  CREATED: "Started",
  REFUNDED: "Refunded",
  PARTIALLY_REFUNDED: "Partly refunded",
  TOKEN: "Token",
  BALANCE: "Balance",
  DEPOSIT: "Deposit",
  EXTRA: "Extra",
  PENALTY: "Penalty",
  WALLET: "Wallet",
};

export function label(value) {
  const key = String(value || "");
  if (!key) return "—";
  if (LABELS[key]) return LABELS[key];
  const text = key.replace(/_/g, " ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function agreementLabel(status) {
  return status === "WAIVED" ? "Signed offline" : label(status);
}

export function rupees(paise) {
  return `₹${((paise || 0) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function toPaise(value) {
  if (value === "" || value == null) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : undefined;
}

export function fromPaise(paise) {
  return paise == null ? "" : String(paise / 100);
}

export function dateTime(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function dateOnly(value) {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function timeAgo(value) {
  const diff = Math.max(0, Date.now() - new Date(value).getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export function toLocalInput(value) {
  if (!value) return "";
  const d = new Date(value);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function isoDay(value) {
  return value ? new Date(value).toISOString().slice(0, 10) : "";
}

export const KYC_DOC_ORDER = ["DL", "AADHAAR_FRONT", "AADHAAR_BACK", "AADHAAR", "PAN", "SELFIE", "ADDRESS"];

/** Display labels — never show Aadhaar in the admin UI. */
export function kycKindLabel(kind) {
  const key = String(kind || "").trim().toUpperCase();
  switch (key) {
    case "AADHAAR":
      return "ID card";
    case "AADHAAR_FRONT":
    case "AADHAR_FRONT":
      return "ID card front";
    case "AADHAAR_BACK":
    case "AADHAR_BACK":
      return "ID card back";
    case "DL":
      return "Driving licence";
    case "PAN":
      return "PAN";
    case "SELFIE":
      return "Selfie with ID";
    case "ADDRESS":
      return "Address proof";
    default:
      return key ? label(key) : "Document";
  }
}

export function sortKycDocs(docs) {
  return [...(docs || [])].sort((a, b) => {
    const ai = KYC_DOC_ORDER.indexOf(String(a.kind || "").toUpperCase());
    const bi = KYC_DOC_ORDER.indexOf(String(b.kind || "").toUpperCase());
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
}

export function isPdf(doc) {
  return doc?.mimeType === "application/pdf" || /\.pdf(\?|$)/i.test(doc?.url || "");
}

export function duplicateKycKinds(docs) {
  const byUrl = new Map();
  for (const doc of docs || []) {
    const url = String(doc.url || "").split("?")[0];
    if (!url) continue;
    if (!byUrl.has(url)) byUrl.set(url, []);
    byUrl.get(url).push(doc.kind);
  }
  return [...byUrl.values()].filter((kinds) => kinds.length > 1);
}

export const PAY_METHOD_NAMES = { CASH: "Cash", UPI: "UPI", CARD: "Card", BANK: "Bank transfer", OTHER: "Other" };
export const PAY_METHODS = [
  ["CASH", "Cash"],
  ["UPI", "UPI"],
  ["CARD", "Card"],
  ["BANK", "Bank transfer"],
  ["OTHER", "Other"],
];

export function isOfflinePayment(payment) {
  return String(payment?.razorpayOrderId || "").startsWith("offline_");
}

export function paymentMethodCode(payment) {
  const fromAttempt = [...(payment?.attempts || [])].reverse().map((row) => row?.payload?.method).find(Boolean);
  if (fromAttempt) return String(fromAttempt).toUpperCase();
  const order = String(payment?.razorpayOrderId || "");
  if (order.startsWith("offline_")) return order.split("_")[2] || "CASH";
  return "";
}

export function paymentReference(payment) {
  return [...(payment?.attempts || [])].reverse().map((row) => row?.payload?.reference).find(Boolean) || "";
}

export function paymentMethod(payment) {
  if (!isOfflinePayment(payment)) return payment?.kind === "WALLET" ? "Wallet" : "Online";
  const method = paymentMethodCode(payment);
  return PAY_METHOD_NAMES[method] ? `Offline · ${PAY_METHOD_NAMES[method]}` : "Offline";
}
