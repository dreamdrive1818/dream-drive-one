/** Backend RentalType enum — do not add values not in Prisma. */
export const RENTAL_TYPES = [
  { value: "SELF_DRIVE", label: "Self drive" },
  { value: "WITH_DRIVER_LOCAL", label: "With driver (local)" },
  { value: "WITH_DRIVER_INTERCITY", label: "With driver (intercity)" },
  { value: "AIRPORT", label: "Airport transfer" },
  { value: "OUTSTATION", label: "Outstation" },
  { value: "ONE_WAY", label: "One way" },
  { value: "TOUR_PACKAGE", label: "Tour package" },
  { value: "SUBSCRIPTION", label: "Subscription" },
];

export const RENTAL_TYPE_LABELS = Object.fromEntries(
  RENTAL_TYPES.map((t) => [t.value, t.label])
);

export const SORT_OPTIONS = [
  { value: "", label: "Featured" },
  { value: "price-asc", label: "Price: Low to High" },
  { value: "price-desc", label: "Price: High to Low" },
  { value: "popularity", label: "Popularity" },
];

export const TYPE_OPTIONS = [
  { value: "", label: "Any type" },
  { value: "hatchback", label: "Hatchback" },
  { value: "sedan", label: "Sedan" },
  { value: "suv", label: "SUV" },
  { value: "mpv", label: "MPV" },
  { value: "luxury", label: "Luxury" },
];

export const SEAT_OPTIONS = ["", "4", "5", "6", "7", "8"];

export const FUEL_OPTIONS = [
  { value: "", label: "Any fuel" },
  { value: "petrol", label: "Petrol" },
  { value: "diesel", label: "Diesel" },
  { value: "electric", label: "Electric" },
  { value: "cng", label: "CNG" },
];

export const TRANSMISSION_OPTIONS = [
  { value: "", label: "Any transmission" },
  { value: "manual", label: "Manual" },
  { value: "automatic", label: "Automatic" },
];

const FILTER_KEYS = [
  "cityId",
  "pickupPlace",
  "from",
  "to",
  "rentalType",
  "type",
  "seats",
  "fuel",
  "transmission",
  "minPrice",
  "maxPrice",
  "sort",
  "packageId",
  "dropBranchId",
  "terminalId",
  "flightNumber",
  "waitMinutes",
  "estimatedKm",
];

export function parseFleetFilters(searchParams) {
  const get = (key) => searchParams.get(key) || "";
  return {
    cityId: get("cityId"),
    pickupPlace: get("pickupPlace"),
    from: get("from"),
    to: get("to"),
    rentalType: get("rentalType") || "SELF_DRIVE",
    type: get("type"),
    seats: get("seats"),
    fuel: get("fuel"),
    transmission: get("transmission"),
    minPrice: get("minPrice"),
    maxPrice: get("maxPrice"),
    sort: get("sort"),
    packageId: get("packageId"),
    dropBranchId: get("dropBranchId"),
    terminalId: get("terminalId"),
    flightNumber: get("flightNumber"),
    waitMinutes: get("waitMinutes"),
    estimatedKm: get("estimatedKm"),
  };
}

export function filtersToSearchParams(filters) {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value != null && String(value).trim() !== "") {
      params.set(key, String(value).trim());
    }
  }
  return params;
}

/** Params forwarded to car detail (FE.W.03). */
export function detailPreserveParams(filters) {
  const params = new URLSearchParams();
  if (filters.cityId) params.set("cityId", filters.cityId);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.rentalType) params.set("rentalType", filters.rentalType);
  if (filters.packageId) params.set("packageId", filters.packageId);
  if (filters.dropBranchId) params.set("dropBranchId", filters.dropBranchId);
  if (filters.terminalId) params.set("terminalId", filters.terminalId);
  if (filters.flightNumber) params.set("flightNumber", filters.flightNumber);
  if (filters.waitMinutes) params.set("waitMinutes", filters.waitMinutes);
  if (filters.estimatedKm) params.set("estimatedKm", filters.estimatedKm);
  return params;
}

export function carDetailPath(slug, filters) {
  const qs = detailPreserveParams(filters).toString();
  return `/cars/${slug}${qs ? `?${qs}` : ""}`;
}

export function isoToDatetimeLocal(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function addHoursIso(iso, hours) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  return new Date(d.getTime() + Number(hours) * 3_600_000).toISOString();
}

export function tripHourCount(fromIso, toIso) {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from)) return 0;
  return Math.round((to - from) / 3_600_000);
}

export function datetimeLocalToIso(local) {
  if (!local) return "";
  const d = new Date(local);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString();
}

export function validateDateRange(fromIso, toIso, maxDays = 30) {
  if (!fromIso || !toIso) return "";
  const from = new Date(fromIso);
  const to = new Date(toIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return "Enter valid pickup and return dates.";
  }
  if (to <= from) {
    return "Return date must be after pickup date.";
  }
  if (from.getTime() < Date.now()) {
    return "Pickup cannot be in the past.";
  }
  const days = Math.ceil((to.getTime() - from.getTime()) / 86_400_000);
  if (maxDays && days > maxDays) {
    return `Maximum rental length is ${maxDays} days.`;
  }
  return "";
}

export function buildApiSearchParams(filters) {
  const params = new URLSearchParams();
  if (filters.cityId) params.set("cityId", filters.cityId);
  if (filters.rentalType) params.set("rentalType", filters.rentalType);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.type) params.set("type", filters.type);
  if (filters.seats) params.set("seats", filters.seats);
  if (filters.fuel) params.set("fuel", filters.fuel);
  if (filters.transmission) params.set("transmission", filters.transmission);
  if (filters.minPrice) params.set("minPrice", filters.minPrice);
  if (filters.maxPrice) params.set("maxPrice", filters.maxPrice);
  if (filters.sort) params.set("sort", filters.sort);
  return params;
}

/** UI rupees → API paise string. */
export function rupeesToPaiseString(rupees) {
  if (rupees === "" || rupees == null) return "";
  const n = Number(rupees);
  if (!Number.isFinite(n) || n < 0) return "";
  return String(Math.round(n * 100));
}

export function paiseToRupeesInput(paise) {
  if (!paise) return "";
  const n = Number(paise);
  if (!Number.isFinite(n)) return "";
  return String(n / 100);
}

function isUnavailable(car) {
  return car?.available === false;
}

export function sortCars(cars, sort) {
  const list = [...cars];
  list.sort((a, b) => {
    const availability = Number(isUnavailable(a)) - Number(isUnavailable(b));
    if (availability !== 0) return availability;
    if (sort === "price-asc") return (a.pricePaise ?? 0) - (b.pricePaise ?? 0);
    if (sort === "price-desc") return (b.pricePaise ?? 0) - (a.pricePaise ?? 0);
    if (sort === "popularity") return (b.bookingCount ?? 0) - (a.bookingCount ?? 0);
    return (b.featured ? 1 : 0) - (a.featured ? 1 : 0);
  });
  return list;
}

export function monthKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function shiftMonth(key, delta) {
  const [y, m] = String(key || monthKey()).split("-").map(Number);
  const d = new Date(y, (m || 1) - 1 + delta, 1);
  return monthKey(d);
}

export function isoDate(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local calendar YYYY-MM-DD, optionally offset from today. */
export function localDateYmd(offsetDays = 0, from = new Date()) {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offsetDays);
  return isoDate(d);
}

/**
 * Next full local hour at or after `from` (ceil).
 * e.g. 1:45 PM → 2:00 PM; rolls to the next day after 11:xx PM.
 */
export function nextAvailableHour(from = new Date()) {
  const d = new Date(from);
  d.setMinutes(0, 0, 0);
  if (d.getTime() <= from.getTime()) {
    d.setHours(d.getHours() + 1);
  }
  return d;
}

export function formatHourLabel(hour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  const suffix = h >= 12 ? "PM" : "AM";
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${String(twelve).padStart(2, "0")}:00 ${suffix}`;
}

export const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => ({
  value: hour,
  label: formatHourLabel(hour),
}));

export function hourFromIso(iso, fallback = 10) {
  if (!iso) return fallback;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return fallback;
  return d.getHours();
}

/** Set local hour on an existing ISO timestamp (minutes cleared). */
export function setIsoHour(iso, hour) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  d.setHours(Number(hour), 0, 0, 0);
  return d.toISOString();
}

/**
 * Hourly options for a calendar day.
 * Filters out past hours for today; optionally requires after `minIso` (pickup).
 */
export function availableHourOptions(dateStr, { minIso } = {}, now = new Date()) {
  if (!dateStr) return HOUR_OPTIONS;
  const today = isoDate(now);
  if (dateStr < today) return [];

  let minHour = 0;
  if (dateStr === today) {
    const next = nextAvailableHour(now);
    if (isoDate(next) !== dateStr) return [];
    minHour = next.getHours();
  }
  if (minIso) {
    const minD = new Date(minIso);
    if (!Number.isNaN(minD.getTime()) && isoDate(minD) === dateStr) {
      minHour = Math.max(minHour, minD.getHours() + 1);
    }
  }
  return HOUR_OPTIONS.filter((o) => o.value >= minHour);
}

/** Clamp a chosen hour so it stays bookable for that date. */
export function clampHourForDate(dateStr, hour, now = new Date()) {
  const options = availableHourOptions(dateStr, {}, now);
  if (!options.length) return defaultHourForDate(dateStr, now);
  const n = Number(hour);
  if (options.some((o) => o.value === n)) return n;
  return options[0].value;
}

/**
 * ISO pickup for a YYYY-MM-DD: next available hour if today (may roll to tomorrow
 * after 11 PM), else 10:00 on that date.
 */
export function defaultIsoForDate(dateStr, now = new Date()) {
  if (!dateStr) return "";
  const today = isoDate(now);
  if (dateStr < today) return "";
  if (dateStr === today) {
    const next = nextAvailableHour(now);
    return dateToIsoAtHour(isoDate(next), next.getHours());
  }
  return dateToIsoAtHour(dateStr, 10);
}

/** Hour to use for a YYYY-MM-DD: next available if today, else 10. */
export function defaultHourForDate(dateStr, now = new Date()) {
  if (dateStr && dateStr === isoDate(now)) {
    return nextAvailableHour(now).getHours();
  }
  return 10;
}

/** Default search trip: pickup = next available hour today, return = +2 days same hour. */
export function defaultSearchDates(returnOffsetDays = 2) {
  const pickup = nextAvailableHour();
  const fromDate = isoDate(pickup);
  const toDate = localDateYmd(Math.max(1, returnOffsetDays), pickup);
  const hour = pickup.getHours();
  return {
    fromDate,
    toDate,
    from: dateToIsoAtHour(fromDate, hour),
    to: dateToIsoAtHour(toDate, hour),
  };
}

export function dateToIsoAtHour(dateStr, hour = 10) {
  if (!dateStr) return "";
  const d = new Date(`${dateStr}T${String(hour).padStart(2, "0")}:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString();
}

export function primaryImageUrl(car) {
  const images = car?.images;
  if (!Array.isArray(images) || !images.length) return "";
  const sorted = [...images].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  );
  return sorted[0]?.url || "";
}

export function formatInr(paise) {
  if (paise == null) return "—";
  return `₹${(paise / 100).toLocaleString("en-IN")}`;
}

/** Token collected now. Defaults to ₹500 and never exceeds the trip total. */
export function tokenDuePaise(tokenPaise, amountPaise) {
  const configured = tokenPaise > 0 ? tokenPaise : 50000;
  return Math.min(configured, Math.max(0, amountPaise || 0));
}

export function sortedCarImages(car) {
  const images = car?.images;
  if (!Array.isArray(images)) return [];
  return [...images].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

export function pricingRuleForType(pricingRules, rentalType, atIso) {
  if (!Array.isArray(pricingRules) || !rentalType) return null;
  const at = atIso ? new Date(atIso) : null;
  const typed = pricingRules.filter((r) => r.rentalType === rentalType);
  const pool = typed.length ? typed : pricingRules;
  if (!pool.length) return null;
  if (at && !Number.isNaN(at.getTime())) {
    const seasonal = pool.filter((r) => {
      if (!r.startsOn && !r.endsOn) return false;
      if (r.startsOn && at < new Date(r.startsOn)) return false;
      if (r.endsOn && at > new Date(r.endsOn)) return false;
      return true;
    });
    if (seasonal.length) return seasonal[0];
  }
  return pool.find((r) => !r.startsOn && !r.endsOn) ?? pool[0] ?? null;
}

/**
 * Live trip estimate from a pricing rule + pickup/return ISO times.
 * ≤12h → under-12 package; >12h → N × 24h day rate.
 */
export function estimateTripPrice(rule, fromIso, toIso, rentalType = "SELF_DRIVE", doorstep = {}) {
  if (!rule || !fromIso || !toIso) return null;
  const from = new Date(fromIso);
  const to = new Date(toIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || !(to > from)) {
    return null;
  }
  const ms = to.getTime() - from.getTime();
  const hours = Math.max(1, Math.ceil(ms / 3_600_000));
  const days = Math.max(1, Math.ceil(ms / 86_400_000));
  const under12Paise =
    rule.under12Paise != null && rule.under12Paise > 0
      ? rule.under12Paise
      : Math.round((rule.dailyPaise || 0) * 0.55);
  const dailyPaise = rule.dailyPaise || 0;
  const depositPaise = rule.depositPaise || 0;
  const extraKmPaise = rule.extraKmPaise;
  const pickupFeePaise = doorstep.pickup ? Math.max(0, Number(doorstep.pickupPaise) || 0) : 0;
  const dropFeePaise = doorstep.drop ? Math.max(0, Number(doorstep.dropPaise) || 0) : 0;

  let mode = "daily";
  let rentalPaise = 0;
  let label = "";

  if (rentalType === "AIRPORT" && rule.hourlyPaise && hours <= 8) {
    mode = "hourly";
    rentalPaise = rule.hourlyPaise * hours;
    label = `Airport transfer · ${hours}h`;
  } else if (hours <= 12) {
    mode = "under12";
    rentalPaise = under12Paise;
    label = `Under 12 hours · ${hours}h`;
  } else if (rentalType === "WITH_DRIVER_LOCAL" && rule.hourlyPaise) {
    mode = "hourly";
    rentalPaise = rule.hourlyPaise * hours;
    label = `Chauffeur · ${hours}h`;
  } else {
    mode = "daily";
    rentalPaise = dailyPaise * days;
    label = `${days} × 24h day${days === 1 ? "" : "s"}`;
  }

  return {
    hours,
    days,
    mode,
    label,
    under12Paise,
    dailyPaise,
    rentalPaise,
    pickupFeePaise,
    dropFeePaise,
    depositPaise,
    extraKmPaise,
    // Trip total is rental plus doorstep fees. Deposit is due at pickup, not in trip total.
    totalPaise: rentalPaise + pickupFeePaise + dropFeePaise,
    breakdown: [
      { label, amountPaise: rentalPaise },
      ...(doorstep.pickup ? [{ label: "Doorstep pickup", amountPaise: pickupFeePaise }] : []),
      ...(doorstep.drop ? [{ label: "Doorstep drop", amountPaise: dropFeePaise }] : []),
      ...(depositPaise > 0
        ? [{ label: "Security deposit (due at pickup)", amountPaise: depositPaise }]
        : []),
    ],
  };
}

/** Detail-page query sync (preserves cityId + booking context). */
export function syncDetailSearchParams(filters) {
  return detailPreserveParams(filters);
}
