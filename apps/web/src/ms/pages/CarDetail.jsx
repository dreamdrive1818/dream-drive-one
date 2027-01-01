"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCarSide, faArrowLeft } from "@fortawesome/free-solid-svg-icons";
import { api } from "../api";
import { useAuth } from "../AuthContext";
import {
  RENTAL_TYPES,
  RENTAL_TYPE_LABELS,
  parseFleetFilters,
  detailPreserveParams,
  syncDetailSearchParams,
  isoToDatetimeLocal,
  datetimeLocalToIso,
  validateDateRange,
  sortedCarImages,
  pricingRuleForType,
  estimateTripPrice,
  formatInr,
  tokenDuePaise,
  monthKey,
  shiftMonth,
  dateToIsoAtHour,
  defaultIsoForDate,
  isoDate,
  defaultSearchDates,
  localDateYmd,
  addHoursIso,
  tripHourCount,
  setIsoHour,
  buildApiSearchParams,
  carDetailPath,
  primaryImageUrl,
} from "../fleetSearch";
import TripTimeSelect from "../TripTimeSelect";
import { saveQuoteHandoff } from "../quoteStorage";
import { CarDetailSkeleton } from "../../components/Skeleton/Skeleton";
import AuthModal from "../AuthModal";
import "./CarDetail.css";

function formatTripWhen(iso, { withTime = true } = {}) {
  if (!iso) return "Select date";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Select date";
  return date.toLocaleString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(withTime
      ? { hour: "2-digit", minute: "2-digit" }
      : {}),
  });
}

export default function CarDetail() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, ready: authReady } = useAuth();

  const [car, setCar] = useState(null);
  const [carLoading, setCarLoading] = useState(true);
  const [carError, setCarError] = useState("");
  const [activeImage, setActiveImage] = useState(0);
  const [availability, setAvailability] = useState(null);
  const [availabilityChecking, setAvailabilityChecking] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [doorstepPickup, setDoorstepPickup] = useState(false);
  const [doorstepDrop, setDoorstepDrop] = useState(false);
  const [pickupAddress, setPickupAddress] = useState("");
  const [dropAddress, setDropAddress] = useState("");
  const [month, setMonth] = useState(() => {
    const from = searchParams.get("from");
    const parsed = from ? new Date(from) : null;
    if (parsed && !Number.isNaN(parsed.getTime())) return monthKey(parsed);
    return monthKey();
  });
  const [calSlide, setCalSlide] = useState("");
  const swipeX = useRef(null);
  const [busyDays, setBusyDays] = useState([]);
  const [cities, setCities] = useState([]);
  const [airports, setAirports] = useState([]);
  const [packages, setPackages] = useState([]);
  const [reviews, setReviews] = useState(null);
  const [otherCars, setOtherCars] = useState([]);
  const [otherCarsLoading, setOtherCarsLoading] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [myBookings, setMyBookings] = useState([]);
  const pendingQuoteAfterAuth = useRef(false);

  const context = useMemo(
    () => parseFleetFilters(searchParams),
    [searchParams]
  );

  useEffect(() => {
    const source = context.from || context.to;
    if (!source) return;
    const parsed = new Date(source);
    if (Number.isNaN(parsed.getTime())) return;
    const next = monthKey(parsed);
    setMonth((current) => (current === next ? current : next));
  }, [context.from, context.to]);

  const dateError = useMemo(
    () =>
      validateDateRange(
        context.from,
        context.to,
        car?.maxDaysByType?.[context.rentalType] || car?.maxRentalDays || 30
      ),
    [context.from, context.to, context.rentalType, car]
  );

  const images = useMemo(() => sortedCarImages(car), [car]);
  const pricingRule = useMemo(
    () => pricingRuleForType(car?.pricingRules, context.rentalType, context.from),
    [car?.pricingRules, context.rentalType, context.from]
  );

  const tripEstimate = useMemo(() => {
    if (context.rentalType === "TOUR_PACKAGE") return null;
    return estimateTripPrice(
      pricingRule,
      context.from,
      context.to,
      context.rentalType,
      {
        pickup: doorstepPickup && car?.doorstepPickup !== false,
        drop: doorstepDrop && car?.doorstepDrop !== false,
        pickupPaise: car?.pickupPaise,
        dropPaise: car?.dropPaise,
      }
    );
  }, [pricingRule, context.from, context.to, context.rentalType, doorstepPickup, doorstepDrop, car]);

  const under12Rate = useMemo(() => {
    if (!pricingRule) return null;
    if (pricingRule.under12Paise != null && pricingRule.under12Paise > 0) {
      return pricingRule.under12Paise;
    }
    return Math.round((pricingRule.dailyPaise || 0) * 0.55);
  }, [pricingRule]);

  const updateContext = useCallback(
    (patch) => {
      const next = { ...parseFleetFilters(searchParams), ...patch };
      setSearchParams(syncDetailSearchParams(next), { replace: true });
    },
    [searchParams, setSearchParams]
  );

  // Default pickup = next available hour today, return = +2 days when missing;
  // also bump a stale past pickup (e.g. leftover 10 AM) forward.
  useEffect(() => {
    if (!car) return;
    const current = parseFleetFilters(searchParams);
    const dates = defaultSearchDates();
    const patch = {};
    if (!current.from) {
      patch.from = dates.from;
    } else {
      const fromMs = new Date(current.from).getTime();
      if (!Number.isNaN(fromMs) && fromMs < Date.now()) {
        patch.from = dates.from;
        const spanMs =
          current.to && !Number.isNaN(new Date(current.to).getTime())
            ? Math.max(
                2 * 86_400_000,
                new Date(current.to).getTime() - fromMs
              )
            : 2 * 86_400_000;
        patch.to = new Date(
          new Date(dates.from).getTime() + spanMs
        ).toISOString();
      }
    }
    if (!current.to && !patch.to) patch.to = dates.to;
    if (!current.cityId && car.cityId) patch.cityId = car.cityId;
    if (Object.keys(patch).length) {
      setSearchParams(syncDetailSearchParams({ ...current, ...patch }), {
        replace: true,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [car?.id]);

  useEffect(() => {
    let cancelled = false;
    setCarLoading(true);
    setCarError("");
    setCar(null);
    setReviews(null);
    setActiveImage(0);

    api(`/v1/public/cars/${slug}`, { cache: false })
      .then((data) => {
        if (!cancelled) setCar(data);
        if (data?.id || data?.slug) {
          api(`/v1/public/cars/${data.slug || data.id}/reviews`)
            .then((rev) => {
              if (!cancelled) setReviews(rev);
            })
            .catch(() => {
              if (!cancelled) setReviews({ count: 0, average: 0, reviews: [] });
            });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setCarError(err.message || "Could not load this car.");
        }
      })
      .finally(() => {
        if (!cancelled) setCarLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [slug]);

  useEffect(() => {
    api("/v1/public/cities").then(setCities).catch(() => {});
    api("/v1/public/packages").then(setPackages).catch(() => {});
  }, []);

  useEffect(() => {
    const cityId = car?.city?.id || context.cityId;
    const params = cityId ? `?cityId=${encodeURIComponent(cityId)}` : "";
    api(`/v1/public/airports${params}`).then(setAirports).catch(() => setAirports([]));
  }, [car?.city?.id, context.cityId]);

  useEffect(() => {
    if (!car?.id) {
      setOtherCars([]);
      return undefined;
    }

    const cityId = car.city?.id || context.cityId;
    if (!cityId) {
      setOtherCars([]);
      return undefined;
    }

    let cancelled = false;
    setOtherCarsLoading(true);

    const filters = {
      cityId,
      rentalType: context.rentalType || "SELF_DRIVE",
      from: !dateError && context.from ? context.from : "",
      to: !dateError && context.to ? context.to : "",
    };

    api(`/v1/public/search?${buildApiSearchParams(filters)}`)
      .then((rows) => {
        if (cancelled) return;
        const list = Array.isArray(rows) ? rows : [];
        const currentType = (car.type || "").toLowerCase();
        const others = list
          .filter((row) => row.id !== car.id && row.slug !== car.slug)
          .sort((a, b) => {
            const aMatch = (a.type || "").toLowerCase() === currentType ? 0 : 1;
            const bMatch = (b.type || "").toLowerCase() === currentType ? 0 : 1;
            if (aMatch !== bMatch) return aMatch - bMatch;
            return (b.featured ? 1 : 0) - (a.featured ? 1 : 0);
          })
          .slice(0, 6);
        setOtherCars(others);
      })
      .catch(() => {
        if (!cancelled) setOtherCars([]);
      })
      .finally(() => {
        if (!cancelled) setOtherCarsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    car?.id,
    car?.slug,
    car?.type,
    car?.city?.id,
    context.cityId,
    context.rentalType,
    context.from,
    context.to,
    dateError,
  ]);

  useEffect(() => {
    if (!car?.id) {
      setAvailability(null);
      setBusyDays([]);
      setAvailabilityError("");
      setAvailabilityChecking(false);
      return undefined;
    }

    let cancelled = false;
    setAvailabilityChecking(true);
    setAvailabilityError("");

    const timer = setTimeout(() => {
      const params = new URLSearchParams({ month });
      if (context.from && context.to && !dateError) {
        params.set("from", context.from);
        params.set("to", context.to);
      }
      api(`/v1/public/cars/${car.id}/availability?${params}`)
        .then((res) => {
          if (cancelled) return;
          setAvailability(res);
          setBusyDays(Array.isArray(res.busyDays) ? res.busyDays : []);
          setAvailabilityError("");
        })
        .catch((err) => {
          if (!cancelled) {
            setAvailability(null);
            setBusyDays([]);
            setAvailabilityError(
              err.message || "Could not check availability for these dates."
            );
          }
        })
        .finally(() => {
          if (!cancelled) setAvailabilityChecking(false);
        });
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [car?.id, context.from, context.to, dateError, month]);

  useEffect(() => {
    if (!user?.id || !authReady) {
      setMyBookings([]);
      return undefined;
    }
    let cancelled = false;
    api("/v1/me/bookings")
      .then((rows) => {
        if (!cancelled) setMyBookings(Array.isArray(rows) ? rows : rows?.items || []);
      })
      .catch(() => {
        if (!cancelled) setMyBookings([]);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, authReady]);

  const fleetBackHref = useMemo(() => {
    const qs = detailPreserveParams(context).toString();
    return `/fleet${qs ? `?${qs}` : ""}`;
  }, [context]);

  const selectedPackage = packages.find((p) => p.id === context.packageId);

  const pendingBooking = useMemo(() => {
    if (!car?.id || !myBookings.length) return null;
    const now = Date.now();
    const fromMs = context.from ? Date.parse(context.from) : NaN;
    const toMs = context.to ? Date.parse(context.to) : NaN;
    const hasRange = !Number.isNaN(fromMs) && !Number.isNaN(toMs) && toMs > fromMs;

    const candidates = myBookings.filter((b) => {
      if (b.status !== "HOLD" && b.status !== "AWAITING_PAYMENT") return false;
      const modelId = b.carModelId || b.carModel?.id;
      if (modelId !== car.id) return false;
      const paid = b.paidPaise || 0;
      const tokenDue = Math.max(0, tokenDuePaise(b.tokenPaise, b.amountPaise) - paid);
      if (tokenDue <= 0) return false;
      const holdLive = paid > 0 || !b.holdExpiresAt || Date.parse(b.holdExpiresAt) > now;
      if (!holdLive) return false;
      const starts = Date.parse(b.startsAt);
      if (!Number.isNaN(starts) && starts <= now) return false;
      return true;
    });

    if (!candidates.length) return null;

    const overlapping = hasRange
      ? candidates.filter((b) => {
          const starts = Date.parse(b.startsAt);
          const ends = Date.parse(b.endsAt);
          if (Number.isNaN(starts) || Number.isNaN(ends)) return false;
          return fromMs < ends && starts < toMs;
        })
      : [];

    const pick = overlapping[0] || candidates[0];
    const paid = pick.paidPaise || 0;
    const tokenDue = Math.max(0, tokenDuePaise(pick.tokenPaise, pick.amountPaise) - paid);
    return {
      id: pick.id,
      publicId: pick.publicId,
      tokenDue,
      payHref: `/checkout/pay?booking=${encodeURIComponent(pick.publicId || pick.id)}`,
      overlapsSelection: overlapping.length > 0,
    };
  }, [car?.id, myBookings, context.from, context.to]);

  const canQuote =
    Boolean(context.from && context.to && !dateError) &&
    (Boolean(pricingRule) || context.rentalType === "TOUR_PACKAGE") &&
    (context.rentalType !== "TOUR_PACKAGE" || Boolean(context.packageId)) &&
    (context.rentalType !== "ONE_WAY" || Boolean(context.dropBranchId)) &&
    availability?.available === true &&
    !availabilityChecking &&
    !availabilityError &&
    !submitting &&
    !pendingBooking;

  const calendarDays = useMemo(() => {
    const [y, m] = month.split("-").map(Number);
    const first = new Date(y, m - 1, 1);
    const startPad = first.getDay();
    const lastDate = new Date(y, m, 0).getDate();
    const cells = [];
    for (let i = 0; i < startPad; i += 1) cells.push(null);
    for (let d = 1; d <= lastDate; d += 1) {
      cells.push(new Date(y, m - 1, d));
    }
    return cells;
  }, [month]);

  const selectedFromDay = context.from ? isoDate(new Date(context.from)) : "";
  const selectedToDay = context.to ? isoDate(new Date(context.to)) : "";
  const todayKey = isoDate(new Date());

  function goMonth(delta) {
    setCalSlide(delta > 0 ? "is-next" : "is-prev");
    setMonth((current) => shiftMonth(current, delta));
  }

  function onCalTouchStart(event) {
    swipeX.current = event.changedTouches[0]?.clientX ?? null;
  }

  function onCalTouchEnd(event) {
    if (swipeX.current == null) return;
    const dx = (event.changedTouches[0]?.clientX ?? swipeX.current) - swipeX.current;
    swipeX.current = null;
    if (Math.abs(dx) < 48) return;
    goMonth(dx < 0 ? 1 : -1);
  }

  function pickDay(day) {
    const key = isoDate(day);
    if (busyDays.includes(key) || key < todayKey) return;
    if (!context.from || (context.from && context.to) || key <= selectedFromDay) {
      updateContext({ from: defaultIsoForDate(key), to: "" });
      return;
    }
    const returnHour = context.from
      ? new Date(context.from).getHours()
      : 10;
    updateContext({ to: dateToIsoAtHour(key, returnHour) });
    setCalendarOpen(false);
  }

  async function createQuoteAndCheckout() {
    if (!pricingRule && context.rentalType !== "TOUR_PACKAGE") {
      setQuoteError("This rental type is not available for this car.");
      return;
    }
    if (context.rentalType === "TOUR_PACKAGE" && !context.packageId) {
      setQuoteError("Choose a tour package first.");
      return;
    }
    if (context.rentalType === "ONE_WAY" && !context.dropBranchId) {
      setQuoteError("Pick a drop branch in a different city for one-way.");
      return;
    }
    if (doorstepPickup && pickupAddress.trim().length < 5) {
      setQuoteError("Enter the doorstep pickup address.");
      return;
    }
    if (doorstepDrop && dropAddress.trim().length < 5) {
      setQuoteError("Enter the doorstep drop address.");
      return;
    }

    setSubmitting(true);
    try {
      const params = new URLSearchParams({
        from: context.from,
        to: context.to,
      });
      const avail = await api(
        `/v1/public/cars/${car.id}/availability?${params}`
      );
      setAvailability(avail);
      if (!avail.available) {
        if (pendingBooking?.payHref) {
          navigate(pendingBooking.payHref);
          return;
        }
        setQuoteError("This car is not available for the selected dates.");
        return;
      }

      const quote = await api("/v1/quotes", {
        method: "POST",
        body: {
          carModelId: car.id,
          rentalType: context.rentalType,
          startsAt: context.from,
          endsAt: context.to,
          dropBranchId: context.dropBranchId || undefined,
          packageId: context.packageId || undefined,
          terminalId: context.terminalId || undefined,
          flightNumber: context.flightNumber || undefined,
          waitMinutes: context.waitMinutes ? Number(context.waitMinutes) : undefined,
          estimatedKm: context.estimatedKm ? Number(context.estimatedKm) : undefined,
          doorstepPickup,
          doorstepDrop,
          pickupAddress: doorstepPickup ? pickupAddress.trim() : undefined,
          dropAddress: doorstepDrop ? dropAddress.trim() : undefined,
        },
      });

      const handoff = saveQuoteHandoff(quote, car);
      navigate(`/checkout/${quote.id}`, { state: { quote: handoff } });
    } catch (err) {
      setQuoteError(err.message || "Could not create quote. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuote(e) {
    e.preventDefault();
    setQuoteError("");

    if (!context.from || !context.to) {
      setQuoteError("Please select pickup and return dates.");
      return;
    }
    if (dateError) return;

    if (!user) {
      pendingQuoteAfterAuth.current = true;
      setAuthOpen(true);
      return;
    }

    await createQuoteAndCheckout();
  }

  async function handleAuthSuccess() {
    setAuthOpen(false);
    if (pendingQuoteAfterAuth.current) {
      pendingQuoteAfterAuth.current = false;
      await createQuoteAndCheckout();
    }
  }

  if (carLoading) {
    return <CarDetailSkeleton />;
  }

  if (carError || !car) {
    return (
      <div className="car-detail-page">
        <div className="car-detail-inner">
          <div className="car-detail-state-error" role="alert">
            <p>{carError || "Car not found."}</p>
            <Link to="/fleet" className="car-detail-back" style={{ marginTop: 16 }}>
              Back to search
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const mainImage = images[activeImage]?.url || "";

  return (
    <div className="car-detail-page">
      <div className="car-detail-inner">
        <Link to={fleetBackHref} className="car-detail-back">
          <FontAwesomeIcon icon={faArrowLeft} />
          Back to search
        </Link>

        <div className="car-detail-layout">
          <section className="car-detail-gallery" aria-label="Car gallery">
            <div className="car-detail-gallery-main">
              {mainImage ? (
                <img src={mainImage} alt={car.name} />
              ) : (
                <div className="car-detail-gallery-placeholder">
                  <FontAwesomeIcon icon={faCarSide} />
                  <span>No image</span>
                </div>
              )}
            </div>
            {images.length > 1 && (
              <div className="car-detail-thumbs" role="list">
                {images.map((img, index) => (
                  <button
                    key={img.id || img.url}
                    type="button"
                    className={`car-detail-thumb${activeImage === index ? " is-active" : ""}`}
                    onClick={() => setActiveImage(index)}
                    aria-label={`View image ${index + 1}`}
                  >
                    <img src={img.url} alt="" />
                  </button>
                ))}
              </div>
            )}
          </section>

          <div>
            <div className="car-detail-info">
              <h1>{car.name}</h1>
              {car.city?.name && (
                <p className="car-detail-city">
                  {car.city.name}
                  {car.city.state ? `, ${car.city.state}` : ""}
                </p>
              )}

              <dl className="car-detail-specs">
                <div className="car-detail-spec">
                  <dt>Seats</dt>
                  <dd>{car.seats}</dd>
                </div>
                <div className="car-detail-spec">
                  <dt>Fuel</dt>
                  <dd>{car.fuel}</dd>
                </div>
                <div className="car-detail-spec">
                  <dt>Transmission</dt>
                  <dd>{car.transmission}</dd>
                </div>
                {car.type && (
                  <div className="car-detail-spec">
                    <dt>Type</dt>
                    <dd>{car.type}</dd>
                  </div>
                )}
              </dl>
            </div>

            <form id="car-detail-book" className="car-detail-panel" onSubmit={handleQuote} noValidate>
              <h2>Book this car</h2>

              <div className="car-detail-field">
                <label htmlFor="detail-rental">Rental type</label>
                <select
                  id="detail-rental"
                  value={context.rentalType}
                  onChange={(e) => updateContext({ rentalType: e.target.value })}
                  disabled={submitting}
                >
                  {RENTAL_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="car-detail-field car-detail-field--clock">
                <label htmlFor="detail-from">Pickup</label>
                <input
                  id="detail-from"
                  type="datetime-local"
                  min={isoToDatetimeLocal(new Date().toISOString())}
                  value={isoToDatetimeLocal(context.from)}
                  onChange={(e) =>
                    updateContext({ from: datetimeLocalToIso(e.target.value) })
                  }
                  disabled={submitting}
                />
              </div>

              <div className="car-detail-field car-detail-field--clock">
                <label htmlFor="detail-to">Return</label>
                <input
                  id="detail-to"
                  type="datetime-local"
                  min={isoToDatetimeLocal(context.from) || `${localDateYmd(0)}T00:00`}
                  value={isoToDatetimeLocal(context.to)}
                  onChange={(e) =>
                    updateContext({ to: datetimeLocalToIso(e.target.value) })
                  }
                  disabled={submitting}
                />
              </div>

              {context.rentalType === "AIRPORT" && (
                <>
                  <div className="car-detail-field">
                    <label htmlFor="detail-terminal">Airport terminal</label>
                    <select
                      id="detail-terminal"
                      value={context.terminalId}
                      onChange={(e) => updateContext({ terminalId: e.target.value })}
                      disabled={submitting}
                    >
                      <option value="">Select terminal</option>
                      {airports.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="car-detail-field">
                    <label htmlFor="detail-flight">Flight number (optional)</label>
                    <input
                      id="detail-flight"
                      value={context.flightNumber}
                      onChange={(e) => updateContext({ flightNumber: e.target.value })}
                      placeholder="6E 123"
                      disabled={submitting}
                    />
                  </div>
                  <div className="car-detail-field">
                    <label htmlFor="detail-wait">Expected wait (minutes)</label>
                    <input
                      id="detail-wait"
                      type="number"
                      min="0"
                      value={context.waitMinutes}
                      onChange={(e) => updateContext({ waitMinutes: e.target.value })}
                      disabled={submitting}
                    />
                  </div>
                </>
              )}

              {context.rentalType === "OUTSTATION" && (
                <div className="car-detail-field">
                  <label htmlFor="detail-km">Estimated kilometres</label>
                  <input
                    id="detail-km"
                    type="number"
                    min="0"
                    value={context.estimatedKm}
                    onChange={(e) => updateContext({ estimatedKm: e.target.value })}
                    disabled={submitting}
                  />
                </div>
              )}

              {context.rentalType === "ONE_WAY" && (
                <div className="car-detail-field">
                  <label htmlFor="detail-drop">Drop branch (other city)</label>
                  <select
                    id="detail-drop"
                    value={context.dropBranchId}
                    onChange={(e) => updateContext({ dropBranchId: e.target.value })}
                    disabled={submitting}
                  >
                    <option value="">Select drop branch</option>
                    {cities.flatMap((c) =>
                      (c.branches || [])
                        .filter((b) => c.id !== car.city?.id)
                        .map((b) => (
                          <option key={b.id} value={b.id}>
                            {c.name} · {b.name}
                          </option>
                        ))
                    )}
                  </select>
                </div>
              )}

              {context.rentalType === "TOUR_PACKAGE" && (
                <div className="car-detail-field">
                  <label htmlFor="detail-pack">Tour package</label>
                  <select
                    id="detail-pack"
                    value={context.packageId}
                    onChange={(e) => updateContext({ packageId: e.target.value })}
                    disabled={submitting}
                  >
                    <option value="">Select package</option>
                    {packages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.days}d)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {dateError && (
                <p className="car-detail-validation" role="alert">
                  {dateError}
                </p>
              )}

              <div className="car-detail-duration" role="group" aria-label="Trip length">
                {[12, 24].map((hours) => (
                  <button
                    key={hours}
                    type="button"
                    className={tripHourCount(context.from, context.to) === hours ? "is-on" : ""}
                    disabled={submitting || !context.from}
                    onClick={() => updateContext({ to: addHoursIso(context.from, hours) })}
                  >
                    {hours} hours
                  </button>
                ))}
              </div>

              <div className="car-detail-dates" aria-label="Selected trip dates and times">
                <div className="car-detail-date-card">
                  <button
                    type="button"
                    className="car-detail-date-card__pick"
                    onClick={() => setCalendarOpen(true)}
                  >
                    <span>Start</span>
                    <strong>{formatTripWhen(context.from, { withTime: false })}</strong>
                  </button>
                  <TripTimeSelect
                    id="detail-from-time"
                    label="Time"
                    iso={context.from}
                    dateStr={selectedFromDay}
                    disabled={submitting || !context.from}
                    className="car-detail-date-card__time"
                    onChange={(hour) => {
                      const nextFrom = setIsoHour(context.from, hour);
                      const patch = { from: nextFrom };
                      if (
                        context.to &&
                        new Date(context.to).getTime() <=
                          new Date(nextFrom).getTime()
                      ) {
                        const bumped = new Date(nextFrom);
                        bumped.setHours(bumped.getHours() + 1);
                        patch.to = bumped.toISOString();
                      }
                      updateContext(patch);
                    }}
                  />
                </div>
                <div className="car-detail-date-card">
                  <button
                    type="button"
                    className="car-detail-date-card__pick"
                    onClick={() => setCalendarOpen(true)}
                  >
                    <span>End</span>
                    <strong>{formatTripWhen(context.to, { withTime: false })}</strong>
                  </button>
                  <TripTimeSelect
                    id="detail-to-time"
                    label="Time"
                    iso={context.to}
                    dateStr={selectedToDay}
                    minIso={context.from}
                    disabled={submitting || !context.to}
                    className="car-detail-date-card__time"
                    onChange={(hour) =>
                      updateContext({ to: setIsoHour(context.to, hour) })
                    }
                  />
                </div>
              </div>

              <button
                type="button"
                className="car-detail-cal-toggle"
                aria-expanded={calendarOpen}
                onClick={() => setCalendarOpen((open) => !open)}
              >
                {calendarOpen ? "Hide calendar" : "Change dates"}
              </button>

              {calendarOpen && (
              <div
                className="car-detail-calendar"
                aria-label="Availability calendar. Swipe sideways to change month."
                onTouchStart={onCalTouchStart}
                onTouchEnd={onCalTouchEnd}
              >
                <div className="car-detail-calendar-nav">
                  <button
                    type="button"
                    className="car-detail-cal-btn"
                    onClick={() => goMonth(-1)}
                  >
                    ‹
                  </button>
                  <strong>
                    {new Date(`${month}-01`).toLocaleString("en-IN", {
                      month: "long",
                      year: "numeric",
                    })}
                  </strong>
                  <button
                    type="button"
                    className="car-detail-cal-btn"
                    onClick={() => goMonth(1)}
                  >
                    ›
                  </button>
                </div>
                <div className="car-detail-cal-week">
                  {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
                    <span key={`${d}-${i}`}>{d}</span>
                  ))}
                </div>
                <div
                  key={`${month}-${calSlide}`}
                  className={`car-detail-cal-grid${calSlide ? ` ${calSlide}` : ""}`}
                >
                  {calendarDays.map((day, i) => {
                    if (!day) return <span key={`e-${i}`} className="car-detail-cal-empty" />;
                    const key = isoDate(day);
                    const busy = busyDays.includes(key);
                    const past = key < todayKey;
                    const selected =
                      key === selectedFromDay ||
                      key === selectedToDay ||
                      (selectedFromDay &&
                        selectedToDay &&
                        key > selectedFromDay &&
                        key < selectedToDay);
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={busy || past || submitting}
                        className={[
                          "car-detail-cal-day",
                          busy ? "is-busy" : "",
                          past ? "is-past" : "",
                          selected ? "is-selected" : "",
                          key === selectedFromDay ? "is-start" : "",
                          key === selectedToDay ? "is-end" : "",
                        ].join(" ")}
                        onClick={() => pickDay(day)}
                      >
                        {day.getDate()}
                      </button>
                    );
                  })}
                </div>
                <p className="car-detail-cal-legend">
                  <span className="dot ok" /> Available
                  <span className="dot busy" /> Unavailable / blocked
                  <span className="dot sel" /> Selected
                </p>
              </div>
              )}

              <div className="car-detail-price-block">
                {context.rentalType === "TOUR_PACKAGE" && selectedPackage ? (
                  <>
                    <p className="from-price">
                      {formatInr(selectedPackage.pricePaise)}{" "}
                      <span>fixed · {selectedPackage.days} day{selectedPackage.days === 1 ? "" : "s"}</span>
                    </p>
                    <p className="car-detail-price-meta">{selectedPackage.name}</p>
                  </>
                ) : pricingRule ? (
                  <>
                    <div className="car-detail-rate-grid" aria-label="Rate card">
                      <div
                        className={`car-detail-rate-card${
                          tripEstimate?.mode === "under12" ? " is-active" : ""
                        }`}
                      >
                        <span className="car-detail-rate-label">Under 12 hours</span>
                        <strong>{formatInr(under12Rate)}</strong>
                        <span className="car-detail-rate-note">flat package</span>
                      </div>
                      <div
                        className={`car-detail-rate-card${
                          tripEstimate?.mode === "daily" ? " is-active" : ""
                        }`}
                      >
                        <span className="car-detail-rate-label">24 hours</span>
                        <strong>{formatInr(pricingRule.dailyPaise)}</strong>
                        <span className="car-detail-rate-note">per day</span>
                      </div>
                    </div>
                    <p className="car-detail-price-meta">
                      {RENTAL_TYPE_LABELS[context.rentalType] || context.rentalType}
                      {pricingRule.extraKmPaise != null &&
                        ` · Extra km ${formatInr(pricingRule.extraKmPaise)}`}
                    </p>
                  </>
                ) : (
                  <p className="car-detail-warning" role="status">
                    This rental type is not currently offered for this car.
                  </p>
                )}
              </div>

              {(car?.doorstepPickup !== false || car?.doorstepDrop !== false) && (
                <div className="car-detail-doorstep">
                  <h3>Pickup and drop</h3>
                  <p>Choose branch collection, or doorstep service. The doorstep amount is added to the trip total.</p>
                  {car?.doorstepPickup !== false ? (
                    <label className={`car-detail-doorstep-option${doorstepPickup ? " is-on" : ""}`}>
                      <input
                        type="checkbox"
                        checked={doorstepPickup}
                        onChange={(e) => setDoorstepPickup(e.target.checked)}
                      />
                      <span>
                        <b>Doorstep pickup</b>
                        <small>{car?.pickupPaise ? `+ ${formatInr(car.pickupPaise)}` : "Free"}</small>
                      </span>
                    </label>
                  ) : null}
                  {doorstepPickup ? (
                    <label className="car-detail-doorstep-address">
                      Pickup address
                      <input
                        value={pickupAddress}
                        onChange={(e) => setPickupAddress(e.target.value)}
                        placeholder="House, street, area"
                      />
                    </label>
                  ) : null}
                  {car?.doorstepDrop !== false ? (
                    <label className={`car-detail-doorstep-option${doorstepDrop ? " is-on" : ""}`}>
                      <input
                        type="checkbox"
                        checked={doorstepDrop}
                        onChange={(e) => setDoorstepDrop(e.target.checked)}
                      />
                      <span>
                        <b>Doorstep drop</b>
                        <small>{car?.dropPaise ? `+ ${formatInr(car.dropPaise)}` : "Free"}</small>
                      </span>
                    </label>
                  ) : null}
                  {doorstepDrop ? (
                    <label className="car-detail-doorstep-address">
                      Drop address
                      <input
                        value={dropAddress}
                        onChange={(e) => setDropAddress(e.target.value)}
                        placeholder="Where the car should be collected"
                      />
                    </label>
                  ) : null}
                </div>
              )}

              {tripEstimate && !dateError && (
                <div className="car-detail-estimate" aria-live="polite">
                  <h3>Your trip total</h3>
                  <dl className="car-detail-estimate-rows">
                    <div>
                      <dt>Pickup</dt>
                      <dd>
                        {new Date(context.from).toLocaleString("en-IN", {
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </dd>
                    </div>
                    <div>
                      <dt>Return</dt>
                      <dd>
                        {new Date(context.to).toLocaleString("en-IN", {
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </dd>
                    </div>
                    <div>
                      <dt>Duration</dt>
                      <dd>
                        {tripEstimate.hours}h
                        {tripEstimate.mode === "daily"
                          ? ` · ${tripEstimate.days} day${tripEstimate.days === 1 ? "" : "s"}`
                          : ""}
                      </dd>
                    </div>
                    <div>
                      <dt>Pricing</dt>
                      <dd>{tripEstimate.label}</dd>
                    </div>
                    <div>
                      <dt>Rental</dt>
                      <dd>{formatInr(tripEstimate.rentalPaise)}</dd>
                    </div>
                    {tripEstimate.pickupFeePaise || doorstepPickup ? (
                      <div>
                        <dt>Doorstep pickup</dt>
                        <dd>{tripEstimate.pickupFeePaise ? formatInr(tripEstimate.pickupFeePaise) : "Free"}</dd>
                      </div>
                    ) : null}
                    {tripEstimate.dropFeePaise || doorstepDrop ? (
                      <div>
                        <dt>Doorstep drop</dt>
                        <dd>{tripEstimate.dropFeePaise ? formatInr(tripEstimate.dropFeePaise) : "Free"}</dd>
                      </div>
                    ) : null}
                    {tripEstimate.depositPaise > 0 && (
                      <div>
                        <dt>Deposit (at pickup)</dt>
                        <dd>{formatInr(tripEstimate.depositPaise)}</dd>
                      </div>
                    )}
                    <div className="car-detail-estimate-total">
                      <dt>Trip total</dt>
                      <dd>{formatInr(tripEstimate.totalPaise)}</dd>
                    </div>
                  </dl>
                  <p className="car-detail-estimate-hint">
                    {tripEstimate.mode === "under12"
                      ? "Trips of 12 hours or less use the under-12 package price."
                      : "Trips over 12 hours are billed in 24-hour day blocks."}
                    {tripEstimate.depositPaise > 0
                      ? " Security deposit is not included in the trip total and must be submitted at the time of pickup."
                      : ""}
                    {" "}
                    Final amount is confirmed when you continue.
                  </p>
                </div>
              )}

              {calendarOpen && (
                <p className="car-detail-hint">
                  Grey dates are fully booked or blocked (including a {car.bufferHours ?? 3}-hour
                  buffer between trips). Tap a start date, then an end date — then set pickup
                  and return times on the cards above.
                </p>
              )}

              {quoteError && (
                <p className="car-detail-error" role="alert">
                  {quoteError}
                </p>
              )}

              {!user && authReady && (
                <p className="car-detail-hint" style={{ marginTop: 12 }}>
                  You can browse freely. Sign in is required only when you
                  continue to checkout.
                </p>
              )}
            </form>
          </div>
        </div>

        {reviews && (
          <section className="car-detail-reviews" aria-label="Customer reviews">
            <h2>Customer reviews</h2>
            {reviews.count > 0 ? (
              <p className="car-detail-review-avg">
                {reviews.average} / 5 · {reviews.count} review{reviews.count === 1 ? "" : "s"}
              </p>
            ) : (
              <p className="car-detail-hint">No published reviews yet.</p>
            )}
            <div className="car-detail-review-list">
              {(reviews.reviews || []).map((r) => (
                <article key={r.id} className="car-detail-review">
                  <strong>
                    {r.rating}/5 · {r.author}
                  </strong>
                  {r.body ? <p>{r.body}</p> : null}
                </article>
              ))}
            </div>
          </section>
        )}

        {(otherCarsLoading || otherCars.length > 0) && (
          <section className="car-detail-others" aria-label="Other cars">
            <div className="car-detail-others-head">
              <div>
                <h2>Other cars</h2>
                <p className="car-detail-hint">
                  More options
                  {car.city?.name ? ` in ${car.city.name}` : ""}
                  {car.type ? ` · similar to ${car.type}` : ""}
                </p>
              </div>
              <Link to={fleetBackHref} className="car-detail-others-all">
                View all
              </Link>
            </div>

            {otherCarsLoading ? (
              <div className="car-detail-others-grid" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="car-detail-others-skeleton" />
                ))}
              </div>
            ) : (
              <div className="car-detail-others-grid">
                {otherCars.map((row) => {
                  const img = primaryImageUrl(row);
                  const available = row.available !== false;
                  const card = (
                    <>
                      <div className="car-detail-others-media">
                        {img ? (
                          <img src={img} alt={row.name || "Vehicle"} loading="lazy" />
                        ) : (
                          <div className="car-detail-others-placeholder" aria-hidden="true">
                            <FontAwesomeIcon icon={faCarSide} />
                          </div>
                        )}
                      </div>
                      <div className="car-detail-others-body">
                        <h3>{row.name || "—"}</h3>
                        <p>
                          {[row.type, row.seats ? `${row.seats} seats` : "", row.fuel]
                            .filter(Boolean)
                            .join(" · ") || "—"}
                        </p>
                        <div className="car-detail-others-footer">
                          <span className="car-detail-others-price">
                            {formatInr(row.pricePaise)}
                            <small>/ day</small>
                          </span>
                          <span className="car-detail-others-link">
                            {available ? "View" : "Unavailable"}
                          </span>
                        </div>
                      </div>
                    </>
                  );

                  if (!available) {
                    return (
                      <div
                        key={row.id}
                        className="car-detail-others-card car-detail-others-card--disabled"
                        aria-disabled="true"
                      >
                        {card}
                      </div>
                    );
                  }

                  return (
                    <Link
                      key={row.id}
                      to={carDetailPath(row.slug, context)}
                      className="car-detail-others-card"
                    >
                      {card}
                    </Link>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>

      {typeof document !== "undefined"
        ? createPortal(
            <div className="car-detail-paybar" role="region" aria-label="Trip price">
              <div className="car-detail-paybar-price">
                <span>{tripEstimate ? "Trip price" : "From"}</span>
                <strong>
                  {tripEstimate
                    ? formatInr(tripEstimate.rentalPaise)
                    : pricingRule
                      ? formatInr(pricingRule.dailyPaise)
                      : "—"}
                </strong>
                <small>
                  {context.from && context.to
                    ? `${formatTripWhen(context.from)} – ${formatTripWhen(context.to)}`
                    : "Select start and end"}
                </small>
              </div>
              <div className="car-detail-paybar-actions">
                {pendingBooking ? (
                  <p className="car-detail-availability car-detail-availability--pending car-detail-paybar-avail">
                    Already a booking pending
                    {pendingBooking.tokenDue > 0
                      ? ` · Token ${formatInr(pendingBooking.tokenDue)}`
                      : ""}
                  </p>
                ) : null}
                {!pendingBooking && availabilityChecking ? (
                  <p className="car-detail-availability car-detail-availability--checking car-detail-paybar-avail">
                    Checking availability…
                  </p>
                ) : null}
                {!pendingBooking && !availabilityChecking && availabilityError ? (
                  <p
                    className="car-detail-availability car-detail-availability--bad car-detail-paybar-avail"
                    role="alert"
                  >
                    {availabilityError}
                  </p>
                ) : null}
                {!pendingBooking &&
                !availabilityChecking &&
                !availabilityError &&
                availability?.available === true ? (
                  <p className="car-detail-availability car-detail-availability--ok car-detail-paybar-avail">
                    Available for your selected dates
                  </p>
                ) : null}
                {!pendingBooking &&
                !availabilityChecking &&
                !availabilityError &&
                availability?.available === false ? (
                  <p className="car-detail-availability car-detail-availability--bad car-detail-paybar-avail">
                    Unavailable for your selected dates
                  </p>
                ) : null}
                {!pendingBooking &&
                !availabilityChecking &&
                !availabilityError &&
                !availability &&
                context.from &&
                context.to &&
                !dateError ? (
                  <p className="car-detail-availability car-detail-availability--checking car-detail-paybar-avail">
                    Checking availability…
                  </p>
                ) : null}
                {pendingBooking ? (
                  <Link
                    to={pendingBooking.payHref}
                    className="car-detail-cta car-detail-paybar-cta"
                  >
                    Pay now
                  </Link>
                ) : (
                  <button
                    type="submit"
                    form="car-detail-book"
                    className="car-detail-cta car-detail-paybar-cta"
                    disabled={!canQuote && Boolean(user)}
                  >
                    {submitting
                      ? "Please wait…"
                      : user
                        ? "Confirm Ride"
                        : "Sign in to book"}
                  </button>
                )}
              </div>
            </div>,
            document.body
          )
        : null}

      <AuthModal
        open={authOpen}
        onClose={() => {
          pendingQuoteAfterAuth.current = false;
          setAuthOpen(false);
        }}
        onSuccess={handleAuthSuccess}
        initialMode="password"
      />
    </div>
  );
}
