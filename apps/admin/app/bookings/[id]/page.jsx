"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import SidePanel from "../../../components/SidePanel";
import { api, openPdf } from "../../../lib/api";
import { dateOnly, dateTime, fromPaise, isoDay, label, rupees, toLocalInput as toLocal, toPaise } from "../../../lib/format";
import { subscribeBookingStatus } from "../../../lib/socket";
import { notify } from "../../../lib/toast";
import { useCan } from "../../../lib/use-roles";
import AgreementActions, { AgreementPill, isSigned } from "../../../components/AgreementActions";
import BookingKyc from "../../../components/BookingKyc";
import BookingPayments, { paymentSummary } from "../../../components/BookingPayments";
import BookingRefundModal from "../../../components/BookingRefundModal";
import BookingTaskPanel, { bookingChecklist } from "../../../components/BookingTaskPanel";
import CustomerDetailsModal from "../../../components/CustomerDetailsModal";
import CustomerFields, { EMPTY_ADDRESS, addressPayload } from "../../../components/CustomerFields";
import ImageLightbox from "../../../components/ImageLightbox";
import Modal, { ConfirmModal } from "../../../components/Modal";

const CLOSED = ["COMPLETED", "CANCELLED", "NO_SHOW"];
const ON_TRIP = ["HANDOVER", "ONGOING", "RETURN_PENDING"];
const TAB_IDS = ["overview", "customer", "payments", "kyc", "agreement", "assign", "trip", "handover", "status", "timeline"];

function essentialsFrom(row) {
  const u = row.user || {};
  const a = u.addresses?.[0];
  return {
    fullName: u.profile?.fullName || "",
    email: u.email || "",
    phone: u.phone || "",
    dateOfBirth: isoDay(u.profile?.dateOfBirth),
    address: a ? { line1: a.line1 || "", line2: a.line2 || "", city: a.city || "", state: a.state || "", zip: a.zip || "" } : { ...EMPTY_ADDRESS },
    termsAccepted: Boolean(row.termsAcceptedAt),
  };
}

function bookingNextAction(booking) {
  if (!booking || CLOSED.includes(booking.status)) return null;
  const self = booking.rentalType === "SELF_DRIVE";
  const pay = paymentSummary(booking);
  const current = (booking.agreements || []).find((a) => a.status !== "VOID");
  const s = booking.status;
  if (s === "AWAITING_PAYMENT" || s === "HOLD") return { title: "Collect the booking payment", text: "Record an offline payment or email the customer a payment link.", tab: "payments", cta: "Open payments" };
  if (s === "AWAITING_KYC") return { title: booking.kycCase ? "Review the customer’s KYC" : "Get the customer’s KYC documents", text: booking.kycCase ? "Check the documents and approve or reject them." : "Send an upload link or upload documents collected at the counter.", tab: "kyc", cta: booking.kycCase ? "Review KYC" : "Open KYC" };
  if (s === "AWAITING_SIGNATURE") return { title: "Get the rental agreement signed", text: current ? "Send it for e-sign or mark it signed offline." : "Create the agreement for this booking.", tab: "agreement", cta: "Open agreement" };
  if (s === "CONFIRMED" && !booking.vehicleId) return { title: "Assign a vehicle", text: "A vehicle is needed before handover.", tab: "assign", cta: "Assign vehicle" };
  if (s === "CONFIRMED" && !self && !booking.driverAssignment) return { title: "Assign a driver", text: "This trip needs a chauffeur.", tab: "assign", cta: "Assign driver" };
  if (s === "CONFIRMED" && self && !isSigned(current)) return { title: "Agreement still needs signing", text: "Handover requires a signed agreement.", tab: "agreement", cta: "Open agreement" };
  if (s === "CONFIRMED") return { title: "Ready for handover", text: "Record the inspection when the customer collects the car.", tab: "handover", cta: "Start handover" };
  if (s === "HANDOVER" || s === "ONGOING") return { title: "Trip in progress", text: "Record the return inspection when the car comes back.", tab: "handover", cta: "Record return" };
  if (s === "RETURN_PENDING") return { title: "Close the return", text: "Settle damages and close the return inspection.", tab: "handover", cta: "Open return" };
  if (!pay.hasToken && !pay.waived) return { title: "Collect the booking payment", text: "Record an offline payment or email the customer a payment link.", tab: "payments", cta: "Open payments" };
  return null;
}

function statusFlow(self) {
  return self
    ? ["AWAITING_PAYMENT", "AWAITING_KYC", "AWAITING_SIGNATURE", "CONFIRMED", "HANDOVER", "ONGOING", "RETURN_PENDING", "COMPLETED"]
    : ["AWAITING_PAYMENT", "CONFIRMED", "HANDOVER", "ONGOING", "RETURN_PENDING", "COMPLETED"];
}

export default function BookingDetailPage() {
  const { id } = useParams();
  const router = useRouter();
  const can = useCan();
  const [booking, setBooking] = useState(null);
  const [kycData, setKycData] = useState(null);
  const [vehicles, setVehicles] = useState([]);
  const [drivers, setDrivers] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [notes, setNotes] = useState("");
  const [flightNumber, setFlightNumber] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [hire, setHire] = useState("");
  const [deposit, setDeposit] = useState("");
  const [token, setToken] = useState("");
  const [carModelId, setCarModelId] = useState("");
  const [rentalType, setRentalType] = useState("SELF_DRIVE");
  const [pickupBranchId, setPickupBranchId] = useState("");
  const [dropBranchId, setDropBranchId] = useState("");
  const [doorstepPickup, setDoorstepPickup] = useState(false);
  const [doorstepDrop, setDoorstepDrop] = useState(false);
  const [pickupAddress, setPickupAddress] = useState("");
  const [dropAddress, setDropAddress] = useState("");
  const [options, setOptions] = useState({ cars: [], branches: [] });
  const [quote, setQuote] = useState(null);
  const [vehicleId, setVehicleId] = useState("");
  const [driverId, setDriverId] = useState("");
  const [overrideCity, setOverrideCity] = useState(false);
  const [statusAsk, setStatusAsk] = useState(null);
  const [refundAsk, setRefundAsk] = useState(null);
  const [comped, setComped] = useState(false);
  const [reason, setReason] = useState("");
  const [extraLabel, setExtraLabel] = useState("");
  const [extraRupees, setExtraRupees] = useState("");
  const [extraEdits, setExtraEdits] = useState({});
  const [customer, setCustomer] = useState(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [invite, setInvite] = useState(null);
  const [handover, setHandover] = useState({
    odometerKm: "",
    fuelUnit: "EIGHTHS",
    fuelLevel: "8",
    notes: "",
    signatureUrl: "",
    photos: [],
    items: [
      { label: "Spare tyre", present: true },
      { label: "Jack & tools", present: true },
      { label: "First-aid kit", present: true },
      { label: "Fire extinguisher", present: true },
      { label: "Floor mats", present: true },
      { label: "Music system", present: true },
      { label: "RC / insurance copy", present: true },
    ],
  });
  const [ret, setRet] = useState({
    odometerKm: "",
    fuelUnit: "EIGHTHS",
    fuelLevel: "8",
    notes: "",
    signatureUrl: "",
    photos: [],
    damages: [{ description: "", amountRupees: "" }],
  });
  const [newDamage, setNewDamage] = useState({ description: "", amountRupees: "" });
  const [preview, setPreview] = useState(null);
  const [tab, setTabState] = useState("overview");
  const tabsRef = useRef(null);
  const loadSeq = useRef(0);
  const opened = useRef(false);

  const setTab = useCallback((next, scroll = false) => {
    setTabState(next);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    window.history.replaceState(null, "", url);
    if (scroll) requestAnimationFrame(() => tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, []);

  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("tab");
    if (TAB_IDS.includes(wanted)) setTabState(wanted);
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    const [row, kyc] = await Promise.all([
      api(`/v1/bookings/${id}`, { cache: false }),
      api(`/v1/admin/bookings/${id}/kyc`, { cache: false }).catch(() => ({ kyc: null, linked: false, history: [] })),
    ]);
    if (seq !== loadSeq.current) return row;
    setBooking(row);
    setKycData(kyc);
    setCustomer(essentialsFrom(row));
    setNotes(row.notes || "");
    setFlightNumber(row.flightNumber || "");
    setStartsAt(toLocal(row.startsAt));
    setEndsAt(toLocal(row.endsAt));
    setHire(fromPaise(row.amountPaise));
    setDeposit(fromPaise(row.depositPaise));
    setToken(fromPaise(row.tokenPaise));
    setVehicleId(row.vehicleId || "");
    setDriverId(row.driverAssignment?.driverId || "");
    setCarModelId(row.carModelId || "");
    setRentalType(row.rentalType || "SELF_DRIVE");
    setPickupBranchId(row.pickupBranchId || "");
    setDropBranchId(row.dropBranchId || "");
    setDoorstepPickup(Boolean(row.doorstepPickup));
    setDoorstepDrop(Boolean(row.doorstepDrop));
    setPickupAddress(row.pickupAddress || "");
    setDropAddress(row.dropAddress || "");
    setQuote(null);
    setExtraEdits(Object.fromEntries((row.extras || []).map((ex) => [ex.id, { label: ex.label, amount: fromPaise(ex.amountPaise) }])));
    if (row.vehicle?.odometerKm != null) {
      setHandover((h) => (h.odometerKm ? h : { ...h, odometerKm: String(row.vehicle.odometerKm) }));
    }
    const lastHandover = (row.inspections || []).find((i) => i.type === "HANDOVER");
    if (lastHandover) {
      setRet((prev) => ({
        ...prev,
        fuelUnit: lastHandover.fuelUnit || "EIGHTHS",
        odometerKm: prev.odometerKm || String(lastHandover.odometerKm || ""),
      }));
    }
    return row;
  }, [id]);

  useEffect(() => {
    load().catch((e) => setError(e.message));
    api("/v1/admin/vehicles").then(setVehicles).catch(() => undefined);
    api("/v1/admin/bookings/options").then(setOptions).catch(() => undefined);
  }, [load]);

  useEffect(() => {
    if (!booking?.id || booking.rentalType === "SELF_DRIVE") return;
    const params = new URLSearchParams({
      from: new Date(booking.startsAt).toISOString(),
      to: new Date(booking.endsAt).toISOString(),
    });
    api(`/v1/admin/drivers/availability?${params}`)
      .then(setDrivers)
      .catch(() => api("/v1/admin/drivers").then(setDrivers).catch(() => undefined));
  }, [booking?.id, booking?.startsAt, booking?.endsAt, booking?.rentalType]);

  useEffect(() => {
    if (!booking?.id) return undefined;
    return subscribeBookingStatus(booking.publicId || booking.id, (payload) => {
      if (payload?.status && payload.status === booking.status) return;
      load().catch(() => undefined);
    });
  }, [booking?.id, booking?.publicId, booking?.status, load]);

  useEffect(() => {
    let timer;
    function onMutated(event) {
      if (event.detail?.failed || /uploads/i.test(event.detail?.path || "")) return;
      clearTimeout(timer);
      timer = setTimeout(() => load().catch(() => undefined), 200);
    }
    window.addEventListener("dd-mutated", onMutated);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("dd-mutated", onMutated);
    };
  }, [load]);

  useEffect(() => {
    if (!booking || opened.current) return;
    opened.current = true;
    const wanted = new URLSearchParams(window.location.search).get("tab");
    if (TAB_IDS.includes(wanted)) return;
    const next = bookingNextAction(booking);
    if (next?.tab) setTab(next.tab);
  }, [booking, setTab]);

  useEffect(() => {
    if (!booking?.id || CLOSED.includes(booking.status) || ON_TRIP.includes(booking.status)) {
      setQuote(null);
      return undefined;
    }
    const tripChanged =
      carModelId !== booking.carModelId ||
      rentalType !== booking.rentalType ||
      pickupBranchId !== booking.pickupBranchId ||
      dropBranchId !== booking.dropBranchId ||
      doorstepPickup !== Boolean(booking.doorstepPickup) ||
      doorstepDrop !== Boolean(booking.doorstepDrop) ||
      pickupAddress !== (booking.pickupAddress || "") ||
      dropAddress !== (booking.dropAddress || "") ||
      startsAt !== toLocal(booking.startsAt) ||
      endsAt !== toLocal(booking.endsAt);
    if (!tripChanged || !carModelId || !startsAt || !endsAt) {
      setQuote(null);
      return undefined;
    }
    const timer = setTimeout(() => {
      api("/v1/admin/bookings/preview", {
        method: "POST",
        body: {
          carModelId,
          rentalType,
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
          pickupBranchId: pickupBranchId || undefined,
          dropBranchId: dropBranchId || undefined,
          doorstepPickup,
          doorstepDrop,
          pickupAddress: doorstepPickup ? pickupAddress : undefined,
          dropAddress: doorstepDrop ? dropAddress : undefined,
          offline: true,
        },
      })
        .then(setQuote)
        .catch((e) => setQuote({ error: e.message }));
    }, 350);
    return () => clearTimeout(timer);
  }, [booking, carModelId, rentalType, pickupBranchId, dropBranchId, doorstepPickup, doorstepDrop, pickupAddress, dropAddress, startsAt, endsAt]);

  // Pick up customer-side progress (payment, KYC upload, e-sign) without a manual refresh.
  useEffect(() => {
    if (!booking?.id || CLOSED.includes(booking.status)) return undefined;
    const t = setInterval(async () => {
      if (document.visibilityState !== "visible" || busy) return;
      const fresh = await api(`/v1/bookings/${id}`, { cache: false }).catch(() => null);
      if (!fresh) return;
      const sig = (b) => [b.status, b.kycCase?.status, b.kycCase?.documents?.length, b.agreements?.[0]?.status, b.payments?.length].join("|");
      if (sig(fresh) !== sig(booking)) load().catch(() => undefined);
    }, 30_000);
    return () => clearInterval(t);
  }, [booking, busy, id, load]);

  async function act(key, fn, message, follow = false) {
    if (busy) return false;
    setBusy(key);
    setError("");
    try {
      const res = await fn();
      const fresh = await load();
      notify.success(typeof message === "function" ? message(res, fresh) : message || "Saved");
      if (follow) {
        const next = bookingNextAction(fresh);
        if (next?.tab) setTab(next.tab, true);
      }
      return true;
    } catch (e) {
      notify.error(e);
      load().catch(() => undefined);
      return false;
    } finally {
      setBusy("");
    }
  }

  async function uploadFiles(files, folder = "inspections") {
    const urls = [];
    for (const file of files) {
      const body = new FormData();
      body.append("file", file);
      body.append("folder", folder);
      const uploaded = await api("/v1/uploads", { method: "POST", body });
      const url = uploaded.url || uploaded.secure_url;
      if (url) urls.push(url);
    }
    return urls;
  }

  function fuelHint(unit) {
    return unit === "PERCENT" ? "0–100" : "0–8 or FULL";
  }

  if (!booking && !error) {
    return (
      <SidePanel open wide title="Booking" subtitle="Loading trip details" onClose={() => router.push("/bookings")}>
        <div className="bd-page">
          <div className="bd-loading card">
            <i className="dd-spinner" />
            <p className="muted">Loading booking…</p>
          </div>
        </div>
      </SidePanel>
    );
  }
  if (!booking) {
    return (
      <SidePanel open wide title="Booking" onClose={() => router.push("/bookings")}>
      <div className="card dd-empty">
        <b>Couldn’t open this booking</b>
        <p className="err">{error}</p>
        <div className="row">
          <button type="button" onClick={() => { setError(""); load().catch((e) => setError(e.message)); }}>Try again</button>
          <Link href="/bookings" className="btn ghost">All bookings</Link>
        </div>
      </div>
      </SidePanel>
    );
  }

  const self = booking.rentalType === "SELF_DRIVE";
  const closed = CLOSED.includes(booking.status);
  const canEdit = can("SALES", "SUPPORT", "CITY_MANAGER");
  const canStatus = can("SALES", "FLEET_OPS", "CITY_MANAGER");
  const canRefund = can("SALES", "FLEET_OPS", "CITY_MANAGER", "BRANCH_MANAGER", "FINANCE");
  const refundablePaise = (booking.payments || []).reduce((sum, p) => {
    if (!["SUCCESS", "PARTIALLY_REFUNDED"].includes(p.status)) return sum;
    const refunded = (p.refunds || []).reduce((inner, row) => inner + row.amountPaise, 0);
    return sum + Math.max(0, p.amountPaise - refunded);
  }, 0);
  const canFleet = can("FLEET_OPS", "BRANCH_MANAGER", "CITY_MANAGER");
  const canAgree = can("SUPPORT", "SALES");
  const pay = paymentSummary(booking);
  const modelVehicles = vehicles.filter((v) => v.carModelId === booking.carModelId);
  const customerName = booking.user?.profile?.fullName || booking.user?.email || "Customer";
  const carName = booking.vehicle?.carModel?.name || booking.carModel?.name || "Car";
  const agreements = booking.agreements || [];
  const current = agreements.find((a) => a.status !== "VOID");
  const kycOk = booking.kycCase?.status === "APPROVED" || (!kycData?.linked && kycData?.kyc?.status === "APPROVED");
  const staffCreated = (booking.history || []).some((h) => h.reason === "staff booking");
  const checklist = bookingChecklist(booking);
  const next = closed ? null : checklist.find((c) => !c.ok);

  async function sendInvite() {
    if (busy) return;
    setBusy("invite");
    try {
      const res = await api(`/v1/admin/bookings/${booking.id}/online-invite`, { method: "POST", body: {} });
      setInvite(res);
      if (res.ok) notify.success(`Link emailed to ${res.to}`);
      else notify.error(`Email failed: ${res.error || "unknown error"}. You can copy the link instead.`);
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy("");
    }
  }

  function changeStatus(to, opts = {}) {
    return act(
      "status",
      () => api(`/v1/admin/bookings/${booking.id}/status`, { method: "POST", body: { status: to, reason: opts.reason || undefined, comped: Boolean(opts.comped) } }),
      (_r, fresh) => `Booking is now ${label(fresh?.status || to).toLowerCase()}`
    ).then((ok) => {
      if (ok) {
        setStatusAsk(null);
        setReason("");
        setComped(false);
        const nextTab = {
          AWAITING_PAYMENT: "payments",
          AWAITING_KYC: "kyc",
          AWAITING_SIGNATURE: "agreement",
          CONFIRMED: "assign",
        }[to];
        if (nextTab) setTab(nextTab, true);
      }
    });
  }

  function askStatus(to) {
    if (to === "CANCELLED") {
      setRefundAsk({ cancel: true });
      return;
    }
    setReason("");
    setComped(false);
    setStatusAsk(to);
  }

  const generate = () =>
    act("agreement", () => api("/v1/agreements/generate", { method: "POST", body: { bookingId: booking.id } }), "Agreement draft created");

  const TABS = [
    { id: "overview", label: "Overview" },
    { id: "customer", label: "Customer" },
    { id: "payments", label: "Payments", dot: !closed && !pay.hasToken && !pay.waived },
    { id: "kyc", label: "KYC", dot: !closed && self && booking.kycCase?.status !== "APPROVED" },
    { id: "agreement", label: "Agreement", dot: !closed && self && !isSigned(current) },
    { id: "assign", label: "Assign", dot: !closed && (!booking.vehicleId || (!self && !booking.driverAssignment)) },
    { id: "trip", label: "Trip" },
    { id: "handover", label: "Handover" },
    { id: "status", label: "Status" },
    { id: "timeline", label: "Timeline" },
  ];

  const statusOptions = (() => {
    if (closed) return [];
    if (ON_TRIP.includes(booking.status)) {
      return [
        booking.status === "HANDOVER" && { to: "ONGOING", hint: "Mark the trip as started" },
        { to: "COMPLETED", hint: "Finish the trip and release the vehicle" },
      ].filter(Boolean);
    }
    const flow = self ? ["AWAITING_PAYMENT", "AWAITING_KYC", "AWAITING_SIGNATURE", "CONFIRMED"] : ["AWAITING_PAYMENT", "CONFIRMED"];
    const hints = {
      AWAITING_PAYMENT: "Waiting for the customer to pay",
      AWAITING_KYC: "Payment done, waiting for documents",
      AWAITING_SIGNATURE: "KYC approved, waiting for the agreement",
      CONFIRMED: "Ready for handover",
    };
    return [
      ...flow.filter((s) => s !== booking.status).map((to) => ({ to, hint: hints[to] })),
      { to: "NO_SHOW", hint: "Customer didn’t arrive", danger: true },
      { to: "CANCELLED", hint: "Cancel and choose the refund", danger: true },
    ];
  })();

  const needsPayment = ["AWAITING_KYC", "AWAITING_SIGNATURE", "CONFIRMED"].includes(statusAsk) && !pay.hasToken && !pay.waived;
  const statusBlocked =
    statusAsk === "AWAITING_SIGNATURE" && self && !kycOk
      ? "Approve KYC before moving to signature."
      : "";
  const datesChanged = startsAt !== toLocal(booking.startsAt) || endsAt !== toLocal(booking.endsAt);
  const tripChanged =
    datesChanged ||
    carModelId !== booking.carModelId ||
    rentalType !== booking.rentalType ||
    pickupBranchId !== booking.pickupBranchId ||
    dropBranchId !== booking.dropBranchId ||
    doorstepPickup !== Boolean(booking.doorstepPickup) ||
    doorstepDrop !== Boolean(booking.doorstepDrop) ||
    pickupAddress !== (booking.pickupAddress || "") ||
    dropAddress !== (booking.dropAddress || "");
  const onTrip = ON_TRIP.includes(booking.status);
  const moneyChanged =
    toPaise(hire) !== booking.amountPaise ||
    toPaise(deposit) !== booking.depositPaise ||
    toPaise(token) !== booking.tokenPaise;
  const selectedCar = (options.cars || []).find((c) => c.id === carModelId) || booking.carModel;
  const rentalChoices = [...new Set([
    booking.rentalType,
    ...((options.cars || []).find((c) => c.id === carModelId)?.pricingRules || []).map((r) => r.rentalType),
  ].filter(Boolean))];
  const carChoices = [...(options.cars || [])];
  if (booking.carModelId && !carChoices.some((c) => c.id === booking.carModelId)) {
    carChoices.unshift({ id: booking.carModelId, name: booking.carModel?.name || "Current car", pricingRules: [] });
  }

  function extendBy(hours) {
    const end = new Date(endsAt || booking.endsAt);
    end.setHours(end.getHours() + hours);
    setEndsAt(toLocal(end));
  }

  function saveBookingDetails() {
    return act("patch", () => api(`/v1/admin/bookings/${booking.id}`, {
      method: "PATCH",
      body: {
        notes,
        flightNumber,
        ...(!closed && tripChanged ? {
          carModelId,
          rentalType,
          pickupBranchId,
          dropBranchId,
          doorstepPickup,
          doorstepDrop,
          pickupAddress: doorstepPickup ? pickupAddress : "",
          dropAddress: doorstepDrop ? dropAddress : "",
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
        } : onTrip && datesChanged ? { endsAt: new Date(endsAt).toISOString() } : {}),
        ...(!closed && moneyChanged ? { amountPaise: toPaise(hire), depositPaise: toPaise(deposit), tokenPaise: toPaise(token) } : {}),
      },
    }), tripChanged ? (onTrip ? "Trip extended" : "Booking updated") : moneyChanged ? "Booking amount updated" : "Booking details saved");
  }

  const nextAction = bookingNextAction(booking) || (next ? { title: `Next: ${next.label}`, text: next.detail, tab: next.tab, cta: "Open" } : null);

  return (
    <SidePanel
      open
      wide
      title={booking.publicId || "Booking"}
      subtitle={`${label(booking.status)} · ${booking.carModel?.name || "Car"}`}
      onClose={() => router.push("/bookings")}
      actions={
        <>
          {canEdit ? <button type="button" className="ghost sm" onClick={() => setTab("overview", true)}>Edit booking</button> : null}
          {canEdit && !closed ? <button type="button" className="ghost sm" onClick={() => setTab("payments", true)}>Payment received</button> : null}
          {canStatus ? <button type="button" className="ghost sm" onClick={() => setTab("status", true)}>Change status</button> : null}
          {canEdit && !closed ? <button type="button" className="ghost sm" disabled={Boolean(busy)} onClick={sendInvite}>Send online link</button> : null}
          {canRefund && refundablePaise > 0 ? <button type="button" className="ghost sm" onClick={() => setRefundAsk({ cancel: false })}>Refund</button> : null}
        </>
      }
    >
    <div className="bd-page">
      <header className="bd-hero">
        <div className="bd-hero-top">
          <Link href="/bookings" className="bd-back">← All bookings</Link>
          <div className="row">
            {busy ? <span className="bd-busy muted"><i className="dd-spinner" /> Saving…</span> : null}
            {canEdit ? (
              <button type="button" className="ghost sm" onClick={() => setTab("overview", true)}>Edit booking</button>
            ) : null}
            {canEdit && !closed ? (
              <button type="button" className="ghost sm" onClick={() => setTab("payments", true)}>Payment received</button>
            ) : null}
            {canEdit && !closed ? (
              <button type="button" className="ghost sm" disabled={Boolean(busy)} onClick={sendInvite}>Send online link</button>
            ) : null}
            {canStatus ? (
              <button type="button" className="ghost sm" onClick={() => setTab("status", true)}>Change status</button>
            ) : null}
            {canRefund && refundablePaise > 0 ? (
              <button type="button" className="ghost sm" onClick={() => setRefundAsk({ cancel: false })}>Refund</button>
            ) : null}
          </div>
        </div>
        <div className="bd-hero-main">
          <div className="bd-hero-copy">
            <p className="bd-kicker">{staffCreated ? "Staff booking" : "Online booking"}</p>
            <h1 className="bd-title">{booking.publicId}</h1>
            <p className="bd-lead">
              <button type="button" className="bd-inline-edit" onClick={() => setTab("customer", true)}>{customerName}</button>
              <span className="muted"> · </span>
              <button type="button" className="bd-inline-edit" onClick={() => setTab(canEdit ? "overview" : "trip", true)}>{label(booking.rentalType)}</button>
            </p>
            <p className="bd-when muted">
              <button type="button" className="bd-inline-edit" onClick={() => setTab(canEdit ? "overview" : "trip", true)}>
                {dateTime(booking.startsAt)} → {dateTime(booking.endsAt)}
                {booking.pickupBranch?.name ? ` · ${booking.pickupBranch.name}` : ""}
                {booking.pickupBranch?.city?.name ? `, ${booking.pickupBranch.city.name}` : ""}
              </button>
            </p>
          </div>
          <div className="bd-hero-status">
            <button type="button" className={`status-pill status-${booking.status}`} onClick={() => canStatus && setTab("status", true)}>{label(booking.status)}</button>
            <p className="bd-car-name"><button type="button" className="bd-inline-edit" onClick={() => setTab(canEdit ? "overview" : "assign", true)}>{carName}</button></p>
            <p className="muted"><button type="button" className="bd-inline-edit" onClick={() => setTab("customer", true)}>{booking.user?.email || "Add email"}</button></p>
            {booking.user?.phone ? <p className="muted"><a href={`tel:${booking.user.phone}`}>{booking.user.phone}</a> · <button type="button" className="bd-inline-edit" onClick={() => setTab("customer", true)}>Edit</button></p> : <p className="muted"><button type="button" className="bd-inline-edit" onClick={() => setTab("customer", true)}>Add mobile</button></p>}
          </div>
        </div>
        <div className="bd-stat-row">
          <button type="button" className="bd-stat" onClick={() => setTab(canEdit && !closed ? "payments" : "trip", true)}>
            <span className="bd-stat-label">Hire</span>
            <strong>{rupees(booking.amountPaise)}</strong>
            <span className="muted">Token {rupees(booking.tokenPaise || 50000)}{canEdit && !closed ? " · Edit" : ""}</span>
          </button>
          <button type="button" className="bd-stat" onClick={() => setTab("payments", true)}>
            <span className="bd-stat-label">Paid</span>
            <strong>{rupees(pay.hire)}</strong>
            <span className="muted">{pay.due ? `${rupees(pay.due)} due` : "Fully paid"}{canEdit && !closed ? " · Payment received" : ""}</span>
          </button>
          <button type="button" className="bd-stat" onClick={() => setTab("payments", true)}>
            <span className="bd-stat-label">Deposit</span>
            <strong>{rupees(booking.depositPaise)}</strong>
            <span className="muted">{pay.deposit ? `${rupees(pay.deposit)} collected` : "Not collected"}</span>
          </button>
          <button type="button" className="bd-stat" onClick={() => setTab("assign", true)}>
            <span className="bd-stat-label">Vehicle</span>
            <strong className="bd-stat-text">{booking.vehicle?.registration || "Unassigned"}</strong>
            {!self ? <span className="muted">Driver: {booking.driverAssignment?.driver?.fullName || "Unassigned"}</span> : null}
          </button>
        </div>
      </header>

      {error && <p className="err bd-error">{error}</p>}

      {nextAction ? (
        <div className="bd-next">
          <div>
            <b>{nextAction.title}</b>
            <p className="muted">{nextAction.text}</p>
          </div>
          <button type="button" onClick={() => setTab(nextAction.tab, true)}>{nextAction.cta}</button>
        </div>
      ) : null}

      <BookingTaskPanel booking={booking} onOpen={(t) => setTab(t, true)} />

      <nav className="bd-tabs" aria-label="Booking sections" ref={tabsRef}>
        {TABS.map((t) => (
          <button key={t.id} type="button" className={`bd-tab${tab === t.id ? " is-active" : ""}`} onClick={() => setTab(t.id)}>
            {t.label}
            {t.dot ? <i className="bd-tab-dot" aria-label="Needs attention" /> : null}
          </button>
        ))}
      </nav>

      {tab === "overview" && (
        <div className="card bd-section bd-overview-hint">
          <div className="dd-section-head">
            <div>
              <h3>Booking details</h3>
              <p className="muted bd-section-lead">{canEdit && !closed ? "Edit the trip, amounts, pickup, drop, and notes here. Customer and payments have their own tabs." : canEdit && closed ? "This booking is closed. Notes and flight number can still be updated." : "You can view this booking. Sales or support can edit the details."}</p>
            </div>
            {canEdit ? <button type="button" className="ghost" onClick={() => setTab("customer", true)}>Edit customer</button> : null}
          </div>
          <fieldset disabled={!canEdit} className="dd-fieldset">
            <div className="dd-form-grid">
              <label>
                Car
                <select value={carModelId} disabled={!canEdit || closed || onTrip} onChange={(e) => {
                  setCarModelId(e.target.value);
                  const next = (options.cars || []).find((c) => c.id === e.target.value);
                  const types = (next?.pricingRules || []).map((r) => r.rentalType);
                  if (types.length && !types.includes(rentalType)) setRentalType(types[0]);
                }}>
                  {carChoices.map((c) => <option key={c.id} value={c.id}>{c.name}{c.city?.name ? ` · ${c.city.name}` : ""}</option>)}
                </select>
              </label>
              <label>
                Rental type
                <select value={rentalType} disabled={!canEdit || closed || onTrip} onChange={(e) => setRentalType(e.target.value)}>
                  {rentalChoices.map((t) => <option key={t} value={t}>{label(t)}</option>)}
                </select>
              </label>
              <label>
                Pickup branch
                <select value={pickupBranchId} disabled={!canEdit || closed || onTrip} onChange={(e) => setPickupBranchId(e.target.value)}>
                  {(options.branches || []).map((b) => <option key={b.id} value={b.id}>{b.name}{b.city?.name ? ` · ${b.city.name}` : ""}</option>)}
                </select>
              </label>
              <label>
                Return branch
                <select value={dropBranchId} disabled={!canEdit || closed || onTrip} onChange={(e) => setDropBranchId(e.target.value)}>
                  {(options.branches || []).map((b) => <option key={b.id} value={b.id}>{b.name}{b.city?.name ? ` · ${b.city.name}` : ""}</option>)}
                </select>
              </label>
              <label>Pickup<input type="datetime-local" value={startsAt} disabled={!canEdit || closed || onTrip} onChange={(e) => setStartsAt(e.target.value)} /></label>
              <label>Return<input type="datetime-local" value={endsAt} disabled={!canEdit || closed} onChange={(e) => setEndsAt(e.target.value)} /></label>
              <label>Flight number<input value={flightNumber} disabled={!canEdit} onChange={(e) => setFlightNumber(e.target.value)} placeholder="Optional" /></label>
              <label>Hire (₹)<input type="number" min="0" value={hire} disabled={!canEdit || closed} onChange={(e) => setHire(e.target.value)} /></label>
              <label>Deposit (₹)<input type="number" min="0" value={deposit} disabled={!canEdit || closed} onChange={(e) => setDeposit(e.target.value)} /></label>
              <label>Token (₹)<input type="number" min="0" value={token} disabled={!canEdit || closed} onChange={(e) => setToken(e.target.value)} /></label>
            </div>
            {(selectedCar?.doorstepPickup !== false || selectedCar?.doorstepDrop !== false || booking.doorstepPickup || booking.doorstepDrop) ? (
              <div className="dd-subpanel" style={{ marginBottom: 12 }}>
                <h4 className="dd-subhead">Pickup and drop</h4>
                {selectedCar?.doorstepPickup !== false || booking.doorstepPickup ? (
                  <label className="dd-check">
                    <input type="checkbox" checked={doorstepPickup} disabled={!canEdit || closed || onTrip} onChange={(e) => setDoorstepPickup(e.target.checked)} />
                    Doorstep pickup · {selectedCar?.pickupPaise ? rupees(selectedCar.pickupPaise) : rupees(booking.pickupFeePaise || 0)}
                  </label>
                ) : null}
                {doorstepPickup ? (
                  <label>Pickup address<input value={pickupAddress} disabled={!canEdit || closed || onTrip} onChange={(e) => setPickupAddress(e.target.value)} placeholder="House, street, area" /></label>
                ) : null}
                {selectedCar?.doorstepDrop !== false || booking.doorstepDrop ? (
                  <label className="dd-check">
                    <input type="checkbox" checked={doorstepDrop} disabled={!canEdit || closed || onTrip} onChange={(e) => setDoorstepDrop(e.target.checked)} />
                    Doorstep drop · {selectedCar?.dropPaise ? rupees(selectedCar.dropPaise) : rupees(booking.dropFeePaise || 0)}
                  </label>
                ) : null}
                {doorstepDrop ? (
                  <label>Drop address<input value={dropAddress} disabled={!canEdit || closed || onTrip} onChange={(e) => setDropAddress(e.target.value)} placeholder="Where the car should be collected" /></label>
                ) : null}
              </div>
            ) : null}
            <label>Notes<textarea className="short" value={notes} disabled={!canEdit} onChange={(e) => setNotes(e.target.value)} /></label>
          </fieldset>
          <div className="dd-facts" style={{ margin: "0 0 16px" }}>
            <div><span>Created</span><b>{dateTime(booking.createdAt)}</b></div>
            <div><span>Terms</span><b>{booking.termsAcceptedAt ? `Accepted ${dateOnly(booking.termsAcceptedAt)}` : "Not accepted yet"}</b></div>
            <div><span>Paid</span><b><button type="button" className="bd-inline-edit" onClick={() => setTab("payments", true)}>{rupees(pay.hire)}</button></b><small className="muted">{pay.due ? `${rupees(pay.due)} due` : "Fully paid"}</small></div>
            <div><span>Vehicle</span><b><button type="button" className="bd-inline-edit" onClick={() => setTab("assign", true)}>{booking.vehicle?.registration || "Unassigned"}</button></b></div>
          </div>
          {canEdit ? (
            <div className="row" style={{ marginBottom: 16 }}>
              <button type="button" disabled={Boolean(busy) || (closed && notes === (booking.notes || "") && flightNumber === (booking.flightNumber || ""))} onClick={saveBookingDetails}>
                {busy === "patch" ? "Saving…" : "Save booking details"}
              </button>
              <button type="button" className="ghost" onClick={() => setTab("payments", true)}>Edit payments</button>
              <button type="button" className="ghost" onClick={() => setTab("assign", true)}>Edit vehicle</button>
            </div>
          ) : null}
          <div className="bd-overview-grid">
            {[
              ["customer", "Customer", "Edit contact and essentials"],
              ["payments", "Payments", pay.due ? `${rupees(pay.due)} due · edit` : "Fully paid · edit"],
              ["kyc", "KYC", booking.kycCase ? label(booking.kycCase.status) : self ? "Not uploaded" : "Optional"],
              ["agreement", "Agreement", current ? (isSigned(current) ? "Signed" : label(current.status)) : "Not created"],
              ["assign", "Assign", booking.vehicle?.registration || "No vehicle"],
              ["trip", "Trip", "Dates, extras and extensions"],
              ["handover", "Handover", "Inspect and return"],
              ["status", "Status", label(booking.status)],
            ].map(([t, title, hint]) => (
              <button key={t} type="button" className="bd-jump" onClick={() => setTab(t)}>
                <strong>{title}</strong>
                <span className="muted">{hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {tab === "customer" && customer && (
        <div className="card bd-section">
          <div className="dd-section-head">
            <div>
              <h3>Customer details</h3>
              <p className="muted bd-section-lead">Edit the customer on staff and online bookings, including email, mobile, and address.</p>
            </div>
            {canEdit ? <button type="button" className="ghost" onClick={() => setProfileOpen(true)}>View profile</button> : null}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              act("customer", () => api(`/v1/admin/bookings/${booking.id}/essentials`, {
                method: "POST",
                body: {
                  fullName: customer.fullName || undefined,
                  email: customer.email || undefined,
                  phone: customer.phone || undefined,
                  dateOfBirth: customer.dateOfBirth || undefined,
                  address: addressPayload(customer.address),
                  termsAccepted: customer.termsAccepted,
                },
              }), "Customer details saved", true);
            }}
          >
            <fieldset disabled={!canEdit} className="dd-fieldset">
              <label>
                Email
                <input type="email" value={customer.email || ""} onChange={(e) => setCustomer({ ...customer, email: e.target.value })} placeholder="customer@email.com" />
              </label>
              <CustomerFields value={customer} onChange={setCustomer} />
              <label className="dd-check">
                <input
                  type="checkbox"
                  checked={customer.termsAccepted}
                  disabled={Boolean(booking.termsAcceptedAt)}
                  onChange={(e) => setCustomer({ ...customer, termsAccepted: e.target.checked })}
                />
                Customer has accepted the rental terms
              </label>
            </fieldset>
            {canEdit ? <button type="submit" disabled={Boolean(busy)}>{busy === "customer" ? "Saving…" : "Save customer details"}</button> : null}
          </form>
        </div>
      )}

      {tab === "payments" && (
        <div className="card bd-section">
          <h3>Payments</h3>
          <p className="muted bd-section-lead">Online and counter payments for this booking.</p>
          <BookingPayments
            key={`${booking.id}-${pay.total}-${refundablePaise}-${booking.amountPaise}`}
            booking={booking}
            canRefund={canRefund}
            canEditAmounts={canEdit}
            onRefund={(paymentId) => setRefundAsk({ cancel: false, paymentId })}
            onChanged={async () => {
              const fresh = await load();
              const next = bookingNextAction(fresh);
              if (next?.tab && next.tab !== "payments") setTab(next.tab, true);
            }}
            onInvite={canEdit ? sendInvite : undefined}
          />
        </div>
      )}

      {tab === "kyc" && (
        <div className="card bd-section">
          <h3>KYC verification</h3>
          <p className="muted bd-section-lead">{self ? "Approving KYC moves this booking to the agreement step." : "KYC is optional for chauffeur bookings."}</p>
          <BookingKyc
            booking={booking}
            data={kycData}
            onChanged={async () => {
              const fresh = await load();
              if (fresh?.status === "AWAITING_SIGNATURE" || fresh?.kycCase?.status === "APPROVED") setTab("agreement", true);
            }}
            onInvite={canEdit && !closed ? sendInvite : undefined}
          />
        </div>
      )}

      {tab === "agreement" && (
        <div className="card bd-section">
          <h3>Rental agreement</h3>
          <p className="muted bd-section-lead">Create the agreement, send it for e-sign, or record an offline signature.</p>
          <ol className="dd-flow">
            <li className={!self || kycOk ? "is-done" : "is-active"}>KYC approved</li>
            <li className={current ? "is-done" : !self || kycOk ? "is-active" : ""}>Draft created</li>
            <li className={current && current.status !== "DRAFT" ? "is-done" : current ? "is-active" : ""}>Sent to customer</li>
            <li className={isSigned(current) ? "is-done" : current?.status === "SENT" ? "is-active" : ""}>Signed</li>
          </ol>

          {current ? (
            <div className="dd-subpanel">
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
                <AgreementPill status={current.status} />
                <span className="muted">Created {dateTime(current.createdAt)}</span>
              </div>
              {current.envelope ? (
                <div className="dd-facts" style={{ marginBottom: 12 }}>
                  <div><span>Sent to</span><b>{current.envelope.inviteEmail || booking.user?.email}</b></div>
                  <div><span>Signature status</span><b>{label(current.envelope.status)}</b></div>
                  <div><span>Method</span><b>{String(current.envelope.leegalityId || "").startsWith("lg_manual") ? "Offline" : String(current.envelope.leegalityId || "").startsWith("lg_mock") ? "Email (e-sign not connected)" : "Leegality e-sign"}</b></div>
                  {current.envelope.signUrl ? (
                    <div><span>Signing link</span><button type="button" className="link-btn" onClick={() => navigator.clipboard.writeText(current.envelope.signUrl).then(() => notify.success("Signing link copied"))}>Copy link</button></div>
                  ) : null}
                </div>
              ) : (
                <p className="muted">The draft uses the latest customer, vehicle and trip details when you send or sign it.</p>
              )}
              <AgreementActions
                agreement={current}
                onChanged={async () => {
                  const fresh = await load();
                  if (fresh?.status === "CONFIRMED") setTab(fresh.vehicleId ? "handover" : "assign", true);
                }}
              />
            </div>
          ) : self && !kycOk ? (
            <div className="dd-empty">
              <b>KYC approval comes first</b>
              <p className="muted">Once KYC is approved, the agreement draft is created automatically.</p>
              <button type="button" onClick={() => setTab("kyc")}>Go to KYC</button>
            </div>
          ) : (
            <div className="dd-empty">
              <b>No agreement yet</b>
              <p className="muted">Create a draft from the booking details.</p>
              {canAgree && !closed ? <button type="button" disabled={Boolean(busy)} onClick={generate}>{busy === "agreement" ? "Creating…" : "Create agreement"}</button> : null}
            </div>
          )}

          {agreements.some((a) => a.status === "VOID") ? (
            <div style={{ marginTop: 16 }}>
              <h4 className="dd-subhead">Previous agreements</h4>
              <div className="dd-list">
                {agreements.filter((a) => a.status === "VOID").map((a) => (
                  <div key={a.id} className="dd-list-row">
                    <span><AgreementPill status="VOID" /> <span className="muted">{a.voidReason || ""} · {dateOnly(a.voidedAt || a.createdAt)}</span></span>
                    <AgreementActions agreement={a} compact />
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {tab === "trip" && (
        <div className="card bd-section">
          <h3>Edit booking</h3>
          <p className="muted bd-section-lead">
            {closed
              ? "This booking is closed. You can still update notes. Reopen a cancelled booking from Status if it was closed by mistake."
              : onTrip
                ? "The trip has started. You can extend the return, change amounts, and update notes."
                : "Staff and online bookings can be changed here: car, rental type, branches, dates, amounts, and notes. Saving re-checks the car is free."}
          </p>
          <div className="dd-form-grid">
            <label>
              Car
              <select value={carModelId} disabled={!canEdit || closed || onTrip} onChange={(e) => {
                setCarModelId(e.target.value);
                const next = (options.cars || []).find((c) => c.id === e.target.value);
                const types = (next?.pricingRules || []).map((r) => r.rentalType);
                if (types.length && !types.includes(rentalType)) setRentalType(types[0]);
              }}>
                {carChoices.map((c) => <option key={c.id} value={c.id}>{c.name}{c.city?.name ? ` · ${c.city.name}` : ""}</option>)}
              </select>
            </label>
            <label>
              Rental type
              <select value={rentalType} disabled={!canEdit || closed || onTrip} onChange={(e) => setRentalType(e.target.value)}>
                {rentalChoices.map((t) => <option key={t} value={t}>{label(t)}</option>)}
              </select>
            </label>
            <label>
              Pickup branch
              <select value={pickupBranchId} disabled={!canEdit || closed || onTrip} onChange={(e) => setPickupBranchId(e.target.value)}>
                {(options.branches || []).map((b) => <option key={b.id} value={b.id}>{b.name}{b.city?.name ? ` · ${b.city.name}` : ""}</option>)}
              </select>
            </label>
            <label>
              Return branch
              <select value={dropBranchId} disabled={!canEdit || closed || onTrip} onChange={(e) => setDropBranchId(e.target.value)}>
                {(options.branches || []).map((b) => <option key={b.id} value={b.id}>{b.name}{b.city?.name ? ` · ${b.city.name}` : ""}</option>)}
              </select>
            </label>
            <label>Pickup<input type="datetime-local" value={startsAt} disabled={!canEdit || closed || onTrip} onChange={(e) => setStartsAt(e.target.value)} /></label>
            <label>Return<input type="datetime-local" value={endsAt} disabled={!canEdit || closed} onChange={(e) => setEndsAt(e.target.value)} /></label>
            <label>Flight number<input value={flightNumber} disabled={!canEdit} onChange={(e) => setFlightNumber(e.target.value)} placeholder="Optional" /></label>
            <label>Hire (₹)<input type="number" min="0" value={hire} disabled={!canEdit || closed} onChange={(e) => setHire(e.target.value)} /></label>
            <label>Deposit (₹)<input type="number" min="0" value={deposit} disabled={!canEdit || closed} onChange={(e) => setDeposit(e.target.value)} /></label>
            <label>Token (₹)<input type="number" min="0" value={token} disabled={!canEdit || closed} onChange={(e) => setToken(e.target.value)} /></label>
          </div>
          {(selectedCar?.doorstepPickup !== false || selectedCar?.doorstepDrop !== false || booking.doorstepPickup || booking.doorstepDrop) ? (
            <div className="dd-subpanel" style={{ marginBottom: 12 }}>
              <h4 className="dd-subhead">Pickup and drop</h4>
              <p className="muted">Doorstep amounts are added to the calculated trip total.</p>
              {selectedCar?.doorstepPickup !== false || booking.doorstepPickup ? (
                <label className="dd-check">
                  <input type="checkbox" checked={doorstepPickup} disabled={!canEdit || closed || onTrip} onChange={(e) => setDoorstepPickup(e.target.checked)} />
                  Doorstep pickup · {selectedCar?.pickupPaise ? rupees(selectedCar.pickupPaise) : rupees(booking.pickupFeePaise || 0)}
                </label>
              ) : null}
              {doorstepPickup ? (
                <label>Pickup address<input value={pickupAddress} disabled={!canEdit || closed || onTrip} onChange={(e) => setPickupAddress(e.target.value)} placeholder="House, street, area" /></label>
              ) : null}
              {selectedCar?.doorstepDrop !== false || booking.doorstepDrop ? (
                <label className="dd-check">
                  <input type="checkbox" checked={doorstepDrop} disabled={!canEdit || closed || onTrip} onChange={(e) => setDoorstepDrop(e.target.checked)} />
                  Doorstep drop · {selectedCar?.dropPaise ? rupees(selectedCar.dropPaise) : rupees(booking.dropFeePaise || 0)}
                </label>
              ) : null}
              {doorstepDrop ? (
                <label>Drop address<input value={dropAddress} disabled={!canEdit || closed || onTrip} onChange={(e) => setDropAddress(e.target.value)} placeholder="Where the car should be collected" /></label>
              ) : null}
            </div>
          ) : null}
          {quote?.error ? <p className="err">{quote.error}</p> : null}
          {quote && !quote.error ? (
            <div className="dd-quote">
              <div><span>Calculated hire</span><b>{rupees(quote.amountPaise)}</b></div>
              <div><span>Deposit</span><b>{rupees(quote.depositPaise)}</b></div>
              <div><span>Token</span><b>{rupees(quote.tokenPaise)}</b></div>
              {canEdit && !closed ? (
                <button type="button" className="ghost sm" onClick={() => {
                  setHire(fromPaise(quote.amountPaise));
                  setDeposit(fromPaise(quote.depositPaise));
                  setToken(fromPaise(quote.tokenPaise));
                }}>Use calculated price</button>
              ) : null}
            </div>
          ) : null}
          {selectedCar && tripChanged && !onTrip ? <p className="muted">Changing the car or dates releases the current vehicle and holds a free {selectedCar.name || "car"}.</p> : null}
          {canEdit && !closed ? (
            <div className="row" style={{ marginBottom: 12 }}>
              <button type="button" className="ghost" onClick={() => extendBy(12)}>+12 hours</button>
              <button type="button" className="ghost" onClick={() => extendBy(24)}>+24 hours</button>
            </div>
          ) : null}
          <label>Notes<textarea className="short" value={notes} disabled={!canEdit} onChange={(e) => setNotes(e.target.value)} /></label>
          {canEdit ? (
            <button
              type="button"
              disabled={Boolean(busy) || (closed && notes === (booking.notes || "") && flightNumber === (booking.flightNumber || ""))}
              onClick={saveBookingDetails}
            >
              {busy === "patch" ? "Saving…" : tripChanged ? (onTrip ? "Save extension" : "Save and re-check availability") : moneyChanged ? "Save amount" : "Save details"}
            </button>
          ) : null}

          <div className="bd-divider" />
          <h3>Extras</h3>
          <p className="muted bd-section-lead">Additional charges such as extra kilometres or hours.</p>
          {(booking.extras || []).length ? (
            <div className="dd-list" style={{ marginBottom: 12 }}>
              {booking.extras.map((ex) => {
                const draft = extraEdits[ex.id] || { label: ex.label, amount: fromPaise(ex.amountPaise) };
                const changed = draft.label !== ex.label || toPaise(draft.amount) !== ex.amountPaise;
                return (
                  <div key={ex.id} className="dd-list-row" style={{ alignItems: "flex-end" }}>
                    {can("SALES", "FLEET_OPS", "CITY_MANAGER") && !closed ? (
                      <>
                        <label>Description<input value={draft.label} onChange={(e) => setExtraEdits({ ...extraEdits, [ex.id]: { ...draft, label: e.target.value } })} /></label>
                        <label>Amount (₹)<input type="number" min="1" value={draft.amount} onChange={(e) => setExtraEdits({ ...extraEdits, [ex.id]: { ...draft, amount: e.target.value } })} /></label>
                        <button type="button" className="ghost sm" disabled={Boolean(busy) || !changed || !draft.label.trim() || !(Number(draft.amount) > 0)} onClick={() => act(`extra-${ex.id}`, () => api(`/v1/admin/bookings/${booking.id}/extras/${ex.id}`, { method: "PATCH", body: { label: draft.label.trim(), amountPaise: toPaise(draft.amount) } }), "Extra updated")}>Save</button>
                        <button type="button" className="ghost sm" disabled={Boolean(busy)} onClick={() => act(`extra-del-${ex.id}`, () => api(`/v1/admin/bookings/${booking.id}/extras/${ex.id}`, { method: "DELETE" }), "Extra removed")}>Remove</button>
                      </>
                    ) : (
                      <>
                        <span>{ex.label}</span>
                        <b>{rupees(ex.amountPaise)}</b>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}
          {can("SALES", "FLEET_OPS", "CITY_MANAGER") ? (
            <div className="dd-inline-form">
              <label>Description<input value={extraLabel} onChange={(e) => setExtraLabel(e.target.value)} placeholder="Extra km" /></label>
              <label>Amount (₹)<input type="number" min="1" value={extraRupees} onChange={(e) => setExtraRupees(e.target.value)} /></label>
              <button
                type="button"
                className="ghost"
                disabled={Boolean(busy) || !extraLabel.trim() || !(Number(extraRupees) > 0)}
                onClick={() => act("extras", async () => {
                  await api(`/v1/admin/bookings/${booking.id}/extras`, { method: "POST", body: { extras: [{ label: extraLabel.trim(), amountPaise: toPaise(extraRupees) }] } });
                  setExtraLabel("");
                  setExtraRupees("");
                }, "Extra added")}
              >
                Add extra
              </button>
            </div>
          ) : null}
        </div>
      )}

      {tab === "assign" && (
        <div className="card bd-section">
          <h3>Assign vehicle{self ? "" : " and driver"}</h3>
          <p className="muted bd-section-lead">Pick an available {carName}{self ? "" : " and a driver"} for this trip.</p>
          {!canFleet ? <p className="dd-note">Fleet ops and managers handle assignments. Current vehicle: {booking.vehicle?.registration || "none"}.</p> : (
            <>
              <div className="dd-inline-form">
                <label>
                  Vehicle
                  <select value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                    <option value="">Select a vehicle</option>
                    {modelVehicles.map((v) => {
                      const insured = (v.documents || []).some((d) => String(d.kind).toUpperCase() === "INSURANCE" && d.expiresAt);
                      return (
                        <option key={v.id} value={v.id} disabled={v.status !== "AVAILABLE" && v.id !== booking.vehicleId}>
                          {v.registration} · {label(v.status)}{insured ? "" : " · no insurance"}
                        </option>
                      );
                    })}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={Boolean(busy) || !vehicleId || vehicleId === booking.vehicleId}
                  onClick={() => act("vehicle", () => api(`/v1/admin/bookings/${booking.id}/assign-vehicle`, { method: "POST", body: { vehicleId } }), "Vehicle assigned", true)}
                >
                  {busy === "vehicle" ? "Assigning…" : "Assign vehicle"}
                </button>
              </div>
              {!modelVehicles.length ? <p className="muted">No vehicles of this model in the selected location.</p> : null}
              {!self && (
                <>
                  <div className="dd-inline-form">
                    <label>
                      Driver
                      <select value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                        <option value="">Select a driver</option>
                        {drivers.map((d) => {
                          const why = [];
                          if (d.available === false) why.push((d.reasons || []).join(", ") || "unavailable");
                          if (d.active === false) why.push("inactive");
                          return (
                            <option key={d.id} value={d.id}>
                              {d.fullName}{d.branch?.city?.name ? ` · ${d.branch.city.name}` : ""}{why.length ? ` (${why.join("; ")})` : ""}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={Boolean(busy) || !driverId}
                      onClick={() => act("driver", () => api(`/v1/admin/bookings/${booking.id}/assign-driver`, { method: "POST", body: { driverId, overrideCity } }), "Driver assigned", true)}
                    >
                      {busy === "driver" ? "Assigning…" : "Assign driver"}
                    </button>
                  </div>
                  {can("CITY_MANAGER") ? (
                    <label className="dd-check">
                      <input type="checkbox" checked={overrideCity} onChange={(e) => setOverrideCity(e.target.checked)} />
                      Allow a driver from another city
                    </label>
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      )}

      {tab === "status" && (
        <div className="card bd-section">
          <h3>Booking status</h3>
          <p className="muted bd-section-lead">
            Follow the highlighted next step. Status also moves on its own when payment, KYC, or the agreement is completed. Use the list below only to correct a mistake.
          </p>
          <ol className="bd-status-flow">
            {statusFlow(self).map((step) => {
              const idx = statusFlow(self).indexOf(step);
              const currentIdx = statusFlow(self).indexOf(booking.status);
              const done = currentIdx > idx || booking.status === "COMPLETED";
              const currentStep = booking.status === step;
              return (
                <li key={step} className={`${done && !currentStep ? "is-done" : ""}${currentStep ? " is-current" : ""}`}>
                  <span>{label(step)}</span>
                </li>
              );
            })}
          </ol>
          {closed && booking.status !== "COMPLETED" && canStatus ? (
            <div className="bd-status-now">
              <b>This booking is {label(booking.status).toLowerCase()}.</b>
              <p className="muted">Reopen it if it was cancelled by mistake. The car is held again if it is still free.</p>
              <button type="button" disabled={Boolean(busy)} onClick={() => askStatus("AWAITING_PAYMENT")}>Reopen booking</button>
            </div>
          ) : null}
          {closed && booking.status === "COMPLETED" ? <p className="dd-note">This trip is complete.</p> : null}
          {canRefund && refundablePaise > 0 ? (
            <div className="bd-status-now">
              <b>Refund this booking</b>
              <p className="muted">Issue a policy, full, or custom refund. Completed partner trips update the final ledger.</p>
              <button type="button" disabled={Boolean(busy)} onClick={() => setRefundAsk({ cancel: false })}>Request refund</button>
            </div>
          ) : null}
          {!closed && nextAction ? (
            <div className="bd-status-now">
              <b>{nextAction.title}</b>
              <p className="muted">{nextAction.text}</p>
              <button type="button" onClick={() => setTab(nextAction.tab, true)}>{nextAction.cta}</button>
            </div>
          ) : null}
          {!closed && !canStatus ? <p className="dd-note">Your role can’t change booking status.</p> : null}
          {!closed && canStatus ? (
            <>
              <h4 className="dd-subhead">Correct the status</h4>
              <div className="dd-choice-grid">
                {statusOptions.map((o) => {
                  const blocked =
                    (["AWAITING_KYC", "AWAITING_SIGNATURE", "CONFIRMED"].includes(o.to) && !pay.hasToken && !pay.waived)
                      ? "Record or waive the token first"
                      : o.to === "AWAITING_SIGNATURE" && self && !kycOk
                        ? "Approve KYC first"
                        : "";
                  return (
                    <button key={o.to} type="button" className={`dd-choice${o.danger ? " is-danger" : ""}`} disabled={Boolean(busy)} onClick={() => askStatus(o.to)}>
                      <span className={`status-pill status-${o.to}`}>{label(o.to)}</span>
                      <span>{blocked || o.hint}</span>
                    </button>
                  );
                })}
                {ON_TRIP.includes(booking.status) ? (
                  <button type="button" className="dd-choice is-danger" disabled={Boolean(busy)} onClick={() => setRefundAsk({ cancel: true })}>
                    <b>Cancel booking</b>
                    <span>Choose no refund, policy, full, or a custom amount</span>
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
          {booking.status === "CONFIRMED" ? <p className="muted" style={{ marginTop: 12 }}>To start the trip, record the <button type="button" className="link-btn" onClick={() => setTab("handover")}>handover inspection</button>. Status cannot skip that step.</p> : null}
          {ON_TRIP.includes(booking.status) ? <p className="muted" style={{ marginTop: 12 }}>The usual way to finish is the <button type="button" className="link-btn" onClick={() => setTab("handover")}>return inspection</button>.</p> : null}
        </div>
      )}

      {tab === "handover" && (
      <div className="card bd-section">
        <h3>Handover & return</h3>
        <p className="muted bd-section-lead">Record inspections, photos, and damages without leaving this booking.</p>
        {(booking.inspections || []).length === 0 && !(booking.status === "CONFIRMED" && booking.vehicleId) && (
          <p className="dd-note">Handover opens once the booking is confirmed and a vehicle is assigned{self ? ", with approved KYC and a signed agreement" : ""}.</p>
        )}
        {(booking.inspections || []).map((ins) => (
          <div key={ins.id} className="dd-subpanel" style={{ marginBottom: 12 }}>
            <p>
              <b>{label(ins.type)}</b> · {label(ins.status)} · {ins.odometerKm} km · fuel {ins.fuelLevel}
              {ins.fuelUnit === "PERCENT" ? "%" : "/8"}
            </p>
            {ins.notes ? <p className="muted">{ins.notes}</p> : null}
            {(ins.items || []).length > 0 && (
              <p className="muted">
                Accessories:{" "}
                {ins.items.map((it) => `${it.label}${it.present ? "" : " (missing)"}`).join(", ")}
              </p>
            )}
            {(ins.damages || []).map((d) => (
              <p key={d.id} className="muted">
                Damage: {d.description} · {rupees(d.amountPaise)} · {label(d.status)}
                {d.status === "OPEN" ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="ghost"
                      disabled={Boolean(busy)}
                      onClick={() =>
                        act("waive", () =>
                          api(`/v1/admin/inspections/${ins.id}/damages/${d.id}/waive`, { method: "POST", body: {} })
                        )
                      }
                    >
                      Waive
                    </button>
                  </>
                ) : null}
              </p>
            ))}
            <div className="row" style={{ marginTop: 8 }}>
              {(ins.photos || []).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="ghost"
                  style={{ padding: 0 }}
                  onClick={() => setPreview({ src: p.url, alt: `${ins.type} photo` })}
                >
                  <img src={p.url} alt="" style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8 }} />
                </button>
              ))}
              {ins.signatureUrl ? (
                <button
                  type="button"
                  className="ghost"
                  style={{ padding: 0 }}
                  onClick={() => setPreview({ src: ins.signatureUrl, alt: "signature" })}
                >
                  <img src={ins.signatureUrl} alt="signature" style={{ width: 72, height: 72, objectFit: "contain", borderRadius: 8 }} />
                </button>
              ) : null}
            </div>
            {ins.type === "RETURN" && ins.status === "OPEN" ? (
              <div className="row" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => act("close", () => api(`/v1/admin/inspections/${ins.id}/close`, { method: "POST", body: {} }), "Return closed and trip completed")}
                >
                  Close return (release deposit)
                </button>
              </div>
            ) : null}
          </div>
        ))}

        {!canFleet && ["CONFIRMED", "HANDOVER", "ONGOING"].includes(booking.status) ? (
          <p className="dd-note">Fleet ops and managers record handover and return inspections.</p>
        ) : null}
        {canFleet && booking.status === "CONFIRMED" && booking.vehicleId && self && (booking.kycCase?.status !== "APPROVED" || !isSigned(current)) ? (
          <div className="dd-empty">
            <b>Not ready for handover</b>
            <p className="muted">Approved KYC and a signed agreement are required first.</p>
            <button type="button" onClick={() => setTab(booking.kycCase?.status !== "APPROVED" ? "kyc" : "agreement")}>Complete the pending step</button>
          </div>
        ) : null}
        {canFleet && booking.status === "CONFIRMED" && booking.vehicleId && (!self || (booking.kycCase?.status === "APPROVED" && isSigned(current))) ? (
          <div style={{ marginTop: 12 }}>
            <h3>Start handover</h3>
            <div className="row">
              <label>
                Odometer (km)
                <input
                  type="number"
                  value={handover.odometerKm}
                  onChange={(e) => setHandover({ ...handover, odometerKm: e.target.value })}
                />
              </label>
              <label>
                Fuel unit
                <select
                  value={handover.fuelUnit}
                  onChange={(e) => setHandover({ ...handover, fuelUnit: e.target.value })}
                >
                  <option value="EIGHTHS">Eighths</option>
                  <option value="PERCENT">Percent</option>
                </select>
              </label>
              <label>
                Fuel ({fuelHint(handover.fuelUnit)})
                <input
                  value={handover.fuelLevel}
                  onChange={(e) => setHandover({ ...handover, fuelLevel: e.target.value })}
                />
              </label>
            </div>
            <div className="dd-check-grid">
            {(handover.items || []).map((it, i) => (
              <label key={it.label} className="dd-check">
                <input
                  type="checkbox"
                  checked={it.present}
                  onChange={(e) => {
                    const items = [...handover.items];
                    items[i] = { ...it, present: e.target.checked };
                    setHandover({ ...handover, items });
                  }}
                  style={{ width: "auto" }}
                />
                {it.label}
              </label>
            ))}
            </div>
            <label>
              Notes
              <textarea value={handover.notes} onChange={(e) => setHandover({ ...handover, notes: e.target.value })} />
            </label>
            <div className="row">
              <label>
                Photos
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={async (e) => {
                    const files = [...(e.target.files || [])];
                    if (!files.length) return;
                    try {
                      const urls = await uploadFiles(files);
                      setHandover((h) => ({ ...h, photos: [...h.photos, ...urls] }));
                    } catch (err) {
                      notify.error(err);
                    }
                  }}
                />
              </label>
              <label>
                Customer signature
                <input
                  type="file"
                  accept="image/*"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const [url] = await uploadFiles([file]);
                      setHandover((h) => ({ ...h, signatureUrl: url || "" }));
                    } catch (err) {
                      notify.error(err);
                    }
                  }}
                />
              </label>
            </div>
            <div className="row">
              {handover.photos.map((url) => (
                <img key={url} src={url} alt="" style={{ width: 64, height: 64, objectFit: "cover", borderRadius: 8 }} />
              ))}
            </div>
            <button
              type="button"
              disabled={Boolean(busy) || !handover.odometerKm}
              onClick={() =>
                act("handover", () =>
                  api(`/v1/admin/bookings/${booking.id}/handover`, {
                    method: "POST",
                    body: {
                      odometerKm: Number(handover.odometerKm),
                      fuelLevel: handover.fuelLevel,
                      fuelUnit: handover.fuelUnit,
                      notes: handover.notes || undefined,
                      photos: handover.photos,
                      items: handover.items,
                      signatureUrl: handover.signatureUrl || undefined,
                    },
                  }),
                  "Handover recorded. The trip has started."
                )
              }
            >
              Record handover
            </button>
          </div>
        ) : null}

        {canFleet && ["HANDOVER", "ONGOING"].includes(booking.status) ? (
          <div style={{ marginTop: 16 }}>
            <h3>Start return</h3>
            <div className="row">
              <label>
                Odometer (km)
                <input
                  type="number"
                  value={ret.odometerKm}
                  onChange={(e) => setRet({ ...ret, odometerKm: e.target.value })}
                />
              </label>
              <label>
                Fuel unit
                <select value={ret.fuelUnit} onChange={(e) => setRet({ ...ret, fuelUnit: e.target.value })}>
                  <option value="EIGHTHS">Eighths</option>
                  <option value="PERCENT">Percent</option>
                </select>
              </label>
              <label>
                Fuel ({fuelHint(ret.fuelUnit)})
                <input value={ret.fuelLevel} onChange={(e) => setRet({ ...ret, fuelLevel: e.target.value })} />
              </label>
            </div>
            <label>
              Notes
              <textarea value={ret.notes} onChange={(e) => setRet({ ...ret, notes: e.target.value })} />
            </label>
            {(ret.damages || []).map((d, i) => (
              <div className="row" key={i}>
                <label>
                  Damage
                  <input
                    value={d.description}
                    onChange={(e) => {
                      const damages = [...ret.damages];
                      damages[i] = { ...d, description: e.target.value };
                      setRet({ ...ret, damages });
                    }}
                    placeholder="Rear bumper scratch"
                  />
                </label>
                <label>
                  Amount (₹)
                  <input
                    type="number"
                    value={d.amountRupees}
                    onChange={(e) => {
                      const damages = [...ret.damages];
                      damages[i] = { ...d, amountRupees: e.target.value };
                      setRet({ ...ret, damages });
                    }}
                  />
                </label>
              </div>
            ))}
            <button
              type="button"
              className="ghost"
              onClick={() => setRet({ ...ret, damages: [...ret.damages, { description: "", amountRupees: "" }] })}
            >
              Add damage line
            </button>
            <div className="row" style={{ marginTop: 8 }}>
              <label>
                Photos
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={async (e) => {
                    const files = [...(e.target.files || [])];
                    if (!files.length) return;
                    try {
                      const urls = await uploadFiles(files);
                      setRet((r) => ({ ...r, photos: [...r.photos, ...urls] }));
                    } catch (err) {
                      notify.error(err);
                    }
                  }}
                />
              </label>
              <label>
                Customer signature
                <input
                  type="file"
                  accept="image/*"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const [url] = await uploadFiles([file]);
                      setRet((r) => ({ ...r, signatureUrl: url || "" }));
                    } catch (err) {
                      notify.error(err);
                    }
                  }}
                />
              </label>
            </div>
            <button
              type="button"
              disabled={Boolean(busy) || !ret.odometerKm}
              onClick={() =>
                act("return", () =>
                  api(`/v1/admin/bookings/${booking.id}/return`, {
                    method: "POST",
                    body: {
                      odometerKm: Number(ret.odometerKm),
                      fuelLevel: ret.fuelLevel,
                      fuelUnit: ret.fuelUnit,
                      notes: ret.notes || undefined,
                      photos: ret.photos,
                      signatureUrl: ret.signatureUrl || undefined,
                      damages: ret.damages
                        .filter((d) => d.description && Number(d.amountRupees) > 0)
                        .map((d) => ({
                          description: d.description,
                          amountPaise: Math.round(Number(d.amountRupees) * 100),
                        })),
                    },
                  }),
                  "Return recorded"
                )
              }
            >
              Record return
            </button>
          </div>
        ) : null}

        {canFleet && booking.status === "RETURN_PENDING" ? (
          <div style={{ marginTop: 16 }}>
            <h3>Add damage</h3>
            <div className="row">
              <label>
                Description
                <input
                  value={newDamage.description}
                  onChange={(e) => setNewDamage({ ...newDamage, description: e.target.value })}
                />
              </label>
              <label>
                Amount (₹)
                <input
                  type="number"
                  value={newDamage.amountRupees}
                  onChange={(e) => setNewDamage({ ...newDamage, amountRupees: e.target.value })}
                />
              </label>
              <button
                type="button"
                className="ghost"
                disabled={Boolean(busy) || !newDamage.description || !Number(newDamage.amountRupees)}
                onClick={() => {
                  const returnIns = [...(booking.inspections || [])].reverse().find((i) => i.type === "RETURN");
                  if (!returnIns) {
                    notify.error("Return inspection missing");
                    return;
                  }
                  return act("damage", () =>
                    api(`/v1/admin/inspections/${returnIns.id}/damages`, {
                      method: "POST",
                      body: {
                        description: newDamage.description,
                        amountPaise: Math.round(Number(newDamage.amountRupees) * 100),
                      },
                    }).then(() => setNewDamage({ description: "", amountRupees: "" }))
                  );
                }}
              >
                Invoice damage
              </button>
            </div>
          </div>
        ) : null}
      </div>
      )}

      {tab === "timeline" && (
        <div className="card bd-section">
          <h3>Timeline</h3>
          <p className="muted bd-section-lead">Every status change on this booking.</p>
          <ol className="bd-timeline">
            {[...(booking.history || [])].reverse().map((h) => (
              <li key={h.id}>
                <span className="bd-timeline-dot" aria-hidden />
                <div>
                  <b>{h.from ? `${label(h.from)} → ` : ""}{label(h.to)}</b>
                  {h.reason ? <p className="muted" style={{ margin: "2px 0 0" }}>{h.reason}</p> : null}
                  <p className="muted" style={{ margin: "2px 0 0" }}>{dateTime(h.createdAt)}</p>
                </div>
              </li>
            ))}
          </ol>
          {(booking.history || []).length === 0 && <p className="muted">No history yet.</p>}
        </div>
      )}

      <BookingRefundModal
        booking={booking}
        open={Boolean(refundAsk)}
        cancel={Boolean(refundAsk?.cancel)}
        paymentId={refundAsk?.paymentId}
        onClose={() => setRefundAsk(null)}
        onDone={async () => {
          const fresh = await load();
          const next = bookingNextAction(fresh);
          if (next?.tab) setTab(next.tab, true);
        }}
      />

      <ConfirmModal
        open={Boolean(statusAsk)}
        title={`Move to ${label(statusAsk)}`}
        confirmLabel="Update status"
        danger={["CANCELLED", "NO_SHOW"].includes(statusAsk)}
        busy={busy === "status" || busy === "cancel"}
        disabled={(needsPayment && !comped) || Boolean(statusBlocked)}
        onClose={() => setStatusAsk(null)}
        onConfirm={() => changeStatus(statusAsk, { reason, comped })}
      >
        {statusAsk === "AWAITING_PAYMENT" && ["CANCELLED", "NO_SHOW"].includes(booking.status) ? <p className="dd-note">This reopens the booking so staff can continue from payment.</p> : null}
        {statusAsk === "CONFIRMED" && self && !isSigned(current) ? <p className="dd-note">Handover will still need approved KYC and a signed agreement.</p> : null}
        {statusBlocked ? <p className="err">{statusBlocked}</p> : null}
        {needsPayment ? (
          <>
            <p className="dd-note">No token payment is recorded yet. Record it on Payments, or waive it here.</p>
            <label className="dd-check">
              <input type="checkbox" checked={comped} onChange={(e) => setComped(e.target.checked)} />
              Waive the token for this booking.
            </label>
            <button type="button" className="ghost" onClick={() => { setStatusAsk(null); setTab("payments", true); }}>Open payments</button>
          </>
        ) : null}
        <label>
          Reason (optional)
          <input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </label>
      </ConfirmModal>

      <Modal open={Boolean(invite)} title="Online link for the customer" onClose={() => setInvite(null)}>
        {invite ? (
          <div className="stack">
            <p className={invite.ok ? "ok" : "err"}>{invite.ok ? `Emailed to ${invite.to}.` : `The email could not be sent (${invite.error || "unknown error"}).`}</p>
            <p className="muted">Next step for the customer: {invite.nextStep}. They sign in with {invite.to}.</p>
            <input readOnly value={invite.actionUrl} onFocus={(e) => e.target.select()} />
            <div className="row dd-modal-foot">
              <button type="button" onClick={() => navigator.clipboard.writeText(invite.actionUrl).then(() => notify.success("Link copied"))}>Copy link</button>
            </div>
          </div>
        ) : null}
      </Modal>

      <CustomerDetailsModal open={profileOpen} userId={booking.user?.id} onClose={() => setProfileOpen(false)} />
      <ImageLightbox open={Boolean(preview?.src)} src={preview?.src} alt={preview?.alt} onClose={() => setPreview(null)} />
    </div>
    </SidePanel>
  );
}
