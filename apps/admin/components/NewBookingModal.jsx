"use client";

import { useEffect, useMemo, useState } from "react";
import { api, getOpsBranch } from "../lib/api";
import { PAY_METHODS, fromPaise, label, rupees, toLocalInput, toPaise } from "../lib/format";
import { notify } from "../lib/toast";
import { useCan } from "../lib/use-roles";
import CustomerFields, { EMPTY_ADDRESS, addressPayload } from "./CustomerFields";
import SidePanel from "./SidePanel";

const RENTAL_TYPES = ["SELF_DRIVE", "WITH_DRIVER_LOCAL", "WITH_DRIVER_INTERCITY", "AIRPORT", "OUTSTATION", "ONE_WAY"];
const STEPS = ["Customer", "Trip", "Payment"];

function defaults(offline) {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + (offline ? 0 : 2));
  const end = new Date(start.getTime() + 86_400_000);
  return {
    offline,
    userId: "",
    email: "",
    fullName: "",
    phone: "",
    dateOfBirth: "",
    address: { ...EMPTY_ADDRESS },
    termsAccepted: false,
    carModelId: "",
    vehicleId: "",
    rentalType: "SELF_DRIVE",
    startsAt: toLocalInput(start),
    endsAt: toLocalInput(end),
    pickupBranchId: getOpsBranch(),
    dropBranchId: "",
    doorstepPickup: false,
    doorstepDrop: false,
    pickupAddress: "",
    dropAddress: "",
    flightNumber: "",
    offerCode: "",
    notes: "",
    amount: "",
    deposit: "",
    token: "",
    payMode: offline ? "offline" : "online",
    payKind: "TOKEN",
    payAmount: "",
    payMethod: "CASH",
    payRef: "",
    invite: !offline,
  };
}

export default function NewBookingModal({ open, offline = false, onClose, onCreated }) {
  const can = useCan();
  const canRecord = can("SALES", "CITY_MANAGER", "FINANCE", "BRANCH_MANAGER");
  const [form, setForm] = useState(() => defaults(offline));
  const [step, setStep] = useState(0);
  const [options, setOptions] = useState({ cars: [], vehicles: [], branches: [] });
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState([]);
  const [picked, setPicked] = useState(null);
  const [showAddress, setShowAddress] = useState(false);
  const [quote, setQuote] = useState(null);
  const [quoteError, setQuoteError] = useState("");
  const [quoting, setQuoting] = useState(false);
  const [custom, setCustom] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    if (!open) return;
    const next = defaults(offline);
    if (next.payMode === "offline" && !canRecord) next.payMode = "later";
    setForm(next);
    setStep(0);
    setSearch("");
    setPicked(null);
    setQuote(null);
    setCustom(false);
    setShowAddress(false);
    setError("");
    api("/v1/admin/bookings/options").then(setOptions).catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, offline]);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setMatches([]);
      return undefined;
    }
    let live = true;
    const t = setTimeout(() => {
      api(`/v1/admin/users?customers=1&take=6&q=${encodeURIComponent(q)}`)
        .then((rows) => live && setMatches(Array.isArray(rows) ? rows : []))
        .catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [search]);

  const car = options.cars.find((c) => c.id === form.carModelId);
  const vehicles = options.vehicles.filter((v) => v.carModelId === form.carModelId);
  const pickupBranches = car ? options.branches.filter((b) => b.cityId === car.cityId) : options.branches;
  const pricedTypes = useMemo(() => new Set((car?.pricingRules || []).map((r) => r.rentalType)), [car]);

  const trip = {
    carModelId: form.carModelId,
    rentalType: form.rentalType,
    startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : "",
    endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : "",
    pickupBranchId: form.pickupBranchId || undefined,
    dropBranchId: form.dropBranchId || undefined,
    offerCode: form.offerCode.trim() || undefined,
    offline: form.offline,
    doorstepPickup: Boolean(form.doorstepPickup),
    doorstepDrop: Boolean(form.doorstepDrop),
    pickupAddress: form.doorstepPickup ? form.pickupAddress.trim() : undefined,
    dropAddress: form.doorstepDrop ? form.dropAddress.trim() : undefined,
  };
  const tripKey = JSON.stringify(trip);

  useEffect(() => {
    if (!open || !trip.carModelId || !trip.startsAt || !trip.endsAt) {
      setQuote(null);
      setQuoteError("");
      return undefined;
    }
    let live = true;
    setQuoting(true);
    const t = setTimeout(() => {
      api("/v1/admin/bookings/preview", { method: "POST", body: JSON.parse(tripKey) })
        .then((q) => {
          if (!live) return;
          setQuote(q);
          setQuoteError("");
        })
        .catch((e) => {
          if (!live) return;
          setQuote(null);
          setQuoteError(e.message);
        })
        .finally(() => live && setQuoting(false));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tripKey]);

  const amountPaise = custom && form.amount !== "" ? toPaise(form.amount) : quote?.amountPaise;
  const depositPaise = custom && form.deposit !== "" ? toPaise(form.deposit) : quote?.depositPaise;
  const tokenPaise = custom && form.token !== "" ? toPaise(form.token) : quote?.tokenPaise;
  const payAmount = form.payAmount !== "" ? form.payAmount : fromPaise(form.payKind === "BALANCE" ? amountPaise : tokenPaise);

  function pickCustomer(c) {
    setPicked(c);
    setSearch("");
    setMatches([]);
    set({ userId: c.id, email: c.email, fullName: c.fullName || "", phone: c.phone || "", dateOfBirth: c.dateOfBirth || "" });
  }

  function clearCustomer() {
    setPicked(null);
    set({ userId: "", email: "", fullName: "", phone: "", dateOfBirth: "", address: { ...EMPTY_ADDRESS } });
  }

  function pickCar(id) {
    const next = options.cars.find((c) => c.id === id);
    const types = new Set((next?.pricingRules || []).map((r) => r.rentalType));
    const branch = options.branches.find((b) => b.id === form.pickupBranchId);
    set({
      carModelId: id,
      vehicleId: "",
      rentalType: types.size && !types.has(form.rentalType) ? RENTAL_TYPES.find((t) => types.has(t)) || form.rentalType : form.rentalType,
      pickupBranchId: branch && next && branch.cityId === next.cityId ? branch.id : options.branches.find((b) => b.cityId === next?.cityId)?.id || "",
    });
  }

  function validate(index) {
    if (index === 0) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return "Enter a valid customer email";
      if (form.fullName.trim().length < 2) return "Enter the customer's full name";
      const digits = form.phone.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
      if (!/^[6-9]\d{9}$/.test(digits)) return "Enter a valid 10-digit mobile number";
      if (!form.dateOfBirth) return "Enter the customer's date of birth";
      if (!form.termsAccepted) return "Confirm the customer has accepted the rental terms";
      const a = addressPayload(form.address);
      if (a && ![a.line1, a.city, a.state, a.zip].every((v) => String(v || "").trim())) return "Address needs line 1, city, state and PIN code";
    }
    if (index === 1) {
      if (!form.carModelId) return "Select a car";
      if (quoting) return "Still calculating the price…";
      if (quoteError) return quoteError;
      if (!quote) return "Choose the trip dates";
      if (form.doorstepPickup && form.pickupAddress.trim().length < 5) return "Enter the doorstep pickup address";
      if (form.doorstepDrop && form.dropAddress.trim().length < 5) return "Enter the doorstep drop address";
    }
    if (index === 2 && form.payMode === "offline" && !(Number(payAmount) > 0)) return "Enter the amount collected";
    return "";
  }

  function go(next) {
    if (next > step) {
      for (let i = step; i < next; i += 1) {
        const problem = validate(i);
        if (problem) {
          setStep(i);
          setError(problem);
          return;
        }
      }
    }
    setError("");
    setStep(next);
  }

  async function submit(e) {
    e.preventDefault();
    if (step < 2) return go(step + 1);
    for (let i = 0; i < 3; i += 1) {
      const problem = validate(i);
      if (problem) {
        setStep(i);
        setError(problem);
        return;
      }
    }
    setError("");
    setBusy("Creating booking…");
    let created;
    try {
      created = await api("/v1/admin/bookings", {
        method: "POST",
        body: {
          ...trip,
          userId: form.userId || undefined,
          customerEmail: form.email.trim(),
          customerName: form.fullName.trim(),
          customerPhone: form.phone,
          dateOfBirth: form.dateOfBirth,
          address: addressPayload(form.address),
          termsAccepted: form.termsAccepted,
          vehicleId: form.vehicleId || undefined,
          flightNumber: form.flightNumber || undefined,
          notes: form.notes || undefined,
          comped: form.payMode === "waive",
          ...(custom ? { amountPaise: toPaise(form.amount), depositPaise: toPaise(form.deposit), tokenPaise: toPaise(form.token) } : {}),
        },
      });
    } catch (err) {
      setError(err.message);
      setBusy("");
      return;
    }

    const warnings = [];
    if (form.payMode === "offline") {
      setBusy("Recording payment…");
      await api("/v1/admin/payments/offline", {
        method: "POST",
        body: { bookingId: created.id, kind: form.payKind, amountPaise: toPaise(payAmount), method: form.payMethod, reference: form.payRef || undefined },
      }).catch((err) => warnings.push(`Payment not recorded: ${err.message}`));
    }
    if (form.payMode === "online" || form.invite) {
      setBusy("Emailing the customer…");
      const res = await api(`/v1/admin/bookings/${created.id}/online-invite`, { method: "POST", body: {} }).catch((err) => ({ ok: false, error: err.message }));
      if (!res.ok) warnings.push(`Email not sent: ${res.error || "unknown error"}`);
    }
    setBusy("");
    notify.success(`Booking ${created.publicId} created`);
    warnings.forEach((w) => notify.error(w));
    onCreated(created);
  }

  const modes = [
    canRecord && ["offline", "Paid at the counter", "Record cash, UPI, card or bank payment now"],
    ["online", "Customer pays online", "Email a secure link to pay and finish online"],
    ["later", "Collect later", "Hold the booking for 48 hours"],
    ["waive", "Waive token", "Move ahead without a token payment"],
  ].filter(Boolean);

  return (
    <SidePanel
      open={open}
      wide
      title={form.offline ? "New offline booking" : "New booking"}
      subtitle={form.offline ? "Walk-in and counter payment" : "Send the customer through the online flow"}
      busy={Boolean(busy)}
      onClose={onClose}
    >
      <form onSubmit={submit} noValidate>
        <div className="dd-seg" style={{ marginBottom: 14 }}>
          <button type="button" className={!form.offline ? "is-active" : ""} onClick={() => set({ offline: false, payMode: "online", invite: true })}>Online process</button>
          <button type="button" className={form.offline ? "is-active" : ""} onClick={() => set({ offline: true, payMode: canRecord ? "offline" : "later", invite: false })}>Offline / walk-in</button>
        </div>
        <ol className="dd-wizard">
          {STEPS.map((s, i) => (
            <li key={s} className={i === step ? "is-active" : i < step ? "is-done" : ""}>
              <button type="button" onClick={() => go(i)}><span>{i < step ? "✓" : i + 1}</span>{s}</button>
            </li>
          ))}
        </ol>

        {step === 0 ? (
          <div className="dd-wizard-body">
            {picked ? (
              <div className="dd-note row" style={{ justifyContent: "space-between" }}>
                <span><b>{picked.fullName || picked.email}</b> · existing customer · KYC {label(picked.kycStatus).toLowerCase()}</span>
                <button type="button" className="link-btn" onClick={clearCustomer}>Change</button>
              </div>
            ) : (
              <div className="dd-search">
                <label>
                  Find an existing customer
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, email or mobile" />
                </label>
                {matches.length ? (
                  <div className="dd-search-results">
                    {matches.map((c) => (
                      <button type="button" key={c.id} onClick={() => pickCustomer(c)}>
                        <b>{c.fullName || c.email}</b>
                        <span className="muted">{c.email}{c.phone ? ` · ${c.phone}` : ""}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
                <p className="muted">Or fill in the details below to create a new customer account.</p>
              </div>
            )}
            <label>
              Email *
              <input type="email" value={form.email} disabled={Boolean(picked)} onChange={(e) => set({ email: e.target.value })} placeholder="customer@example.com" />
              <small className="muted">The customer signs in with this email to pay, upload KYC and sign the agreement.</small>
            </label>
            <CustomerFields value={form} onChange={setForm} required showAddress={showAddress} />
            {!showAddress ? <button type="button" className="link-btn" onClick={() => setShowAddress(true)}>+ Add address</button> : null}
            <label className="dd-check" style={{ marginTop: 12 }}>
              <input type="checkbox" checked={form.termsAccepted} onChange={(e) => set({ termsAccepted: e.target.checked })} />
              Customer has accepted the rental terms
            </label>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="dd-wizard-body">
            <div className="dd-form-grid">
              <label>
                Car *
                <select value={form.carModelId} onChange={(e) => pickCar(e.target.value)}>
                  <option value="">Select a car</option>
                  {options.cars.map((c) => <option key={c.id} value={c.id}>{c.name}{c.city?.name ? ` · ${c.city.name}` : ""}</option>)}
                </select>
              </label>
              <label>
                Rental type
                <select value={form.rentalType} onChange={(e) => set({ rentalType: e.target.value })}>
                  {RENTAL_TYPES.map((t) => (
                    <option key={t} value={t} disabled={Boolean(car) && pricedTypes.size > 0 && !pricedTypes.has(t)}>
                      {label(t)}{car && pricedTypes.size > 0 && !pricedTypes.has(t) ? " (no price)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Vehicle
                <select value={form.vehicleId} onChange={(e) => set({ vehicleId: e.target.value })} disabled={!car}>
                  <option value="">Assign automatically</option>
                  {vehicles.map((v) => <option key={v.id} value={v.id}>{v.registration}</option>)}
                </select>
              </label>
              <label>
                Pickup *
                <input
                  type="datetime-local"
                  value={form.startsAt}
                  onChange={(e) => {
                    const startsAt = e.target.value;
                    const hours = Math.round((new Date(form.endsAt) - new Date(form.startsAt)) / 3_600_000);
                    const end = new Date(startsAt);
                    if (hours === 12 || hours === 24) end.setHours(end.getHours() + hours);
                    set({ startsAt, ...(hours === 12 || hours === 24 ? { endsAt: toLocalInput(end) } : {}) });
                  }}
                />
              </label>
              <label>
                Return *
                <input type="datetime-local" value={form.endsAt} min={form.startsAt} onChange={(e) => set({ endsAt: e.target.value })} />
              </label>
              <div className="row" style={{ alignItems: "end" }}>
                {[12, 24].map((hours) => (
                  <button
                    key={hours}
                    type="button"
                    className="ghost"
                    onClick={() => {
                      const end = new Date(form.startsAt);
                      end.setHours(end.getHours() + hours);
                      set({ endsAt: toLocalInput(end) });
                    }}
                  >
                    {hours} hours
                  </button>
                ))}
              </div>
              <label>
                Pickup branch
                <select value={form.pickupBranchId} onChange={(e) => set({ pickupBranchId: e.target.value })}>
                  <option value="">Default branch</option>
                  {pickupBranches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.city?.name ? ` · ${b.city.name}` : ""}</option>)}
                </select>
              </label>
              <label>
                Return branch
                <select value={form.dropBranchId} onChange={(e) => set({ dropBranchId: e.target.value })}>
                  <option value="">Same as pickup</option>
                  {options.branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.city?.name ? ` · ${b.city.name}` : ""}</option>)}
                </select>
              </label>
              {form.rentalType === "AIRPORT" ? (
                <label>Flight number<input value={form.flightNumber} onChange={(e) => set({ flightNumber: e.target.value })} /></label>
              ) : null}
              <label>Offer code<input value={form.offerCode} onChange={(e) => set({ offerCode: e.target.value.toUpperCase() })} placeholder="Optional" /></label>
            </div>
            {car && (car.doorstepPickup !== false || car.doorstepDrop !== false) ? (
              <div className="dd-subpanel" style={{ marginTop: 12 }}>
                <h4 className="dd-subhead">Pickup and drop</h4>
                <p className="muted">Doorstep amounts are added to the trip total.</p>
                {car.doorstepPickup !== false ? (
                  <label className="dd-check">
                    <input type="checkbox" checked={Boolean(form.doorstepPickup)} onChange={(e) => set({ doorstepPickup: e.target.checked })} />
                    Doorstep pickup · {car.pickupPaise ? rupees(car.pickupPaise) : "Free"}
                  </label>
                ) : null}
                {form.doorstepPickup ? (
                  <label>Pickup address<input value={form.pickupAddress} onChange={(e) => set({ pickupAddress: e.target.value })} placeholder="House, street, area" /></label>
                ) : null}
                {car.doorstepDrop !== false ? (
                  <label className="dd-check">
                    <input type="checkbox" checked={Boolean(form.doorstepDrop)} onChange={(e) => set({ doorstepDrop: e.target.checked })} />
                    Doorstep drop · {car.dropPaise ? rupees(car.dropPaise) : "Free"}
                  </label>
                ) : null}
                {form.doorstepDrop ? (
                  <label>Drop address<input value={form.dropAddress} onChange={(e) => set({ dropAddress: e.target.value })} placeholder="Where the car should be collected" /></label>
                ) : null}
              </div>
            ) : null}
            <label>Notes<textarea className="short" value={form.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Anything the team should know" /></label>
            {form.offline ? <p className="muted">Offline bookings can start in the past, so you can enter trips already handed over.</p> : null}
          </div>
        ) : null}

        {step === 2 ? (
          <div className="dd-wizard-body">
            <div className="dd-choice-grid">
              {modes.map(([id, title, hint]) => (
                <button type="button" key={id} className={`dd-choice${form.payMode === id ? " is-active" : ""}`} onClick={() => set({ payMode: id })}>
                  <b>{title}</b>
                  <span>{hint}</span>
                </button>
              ))}
            </div>
            {form.payMode === "offline" ? (
              <div className="dd-form-grid" style={{ marginTop: 12 }}>
                <label>
                  Payment for
                  <select value={form.payKind} onChange={(e) => set({ payKind: e.target.value, payAmount: "" })}>
                    <option value="TOKEN">Token</option>
                    <option value="BALANCE">Full / part hire</option>
                  </select>
                </label>
                <label>Amount collected (₹)<input type="number" min="1" value={payAmount} onChange={(e) => set({ payAmount: e.target.value })} /></label>
                <label>
                  Method
                  <select value={form.payMethod} onChange={(e) => set({ payMethod: e.target.value })}>
                    {PAY_METHODS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
                  </select>
                </label>
                <label>Reference<input value={form.payRef} onChange={(e) => set({ payRef: e.target.value })} placeholder="Optional" /></label>
              </div>
            ) : null}
            {form.payMode !== "online" ? (
              <label className="dd-check" style={{ marginTop: 12 }}>
                <input type="checkbox" checked={form.invite} onChange={(e) => set({ invite: e.target.checked })} />
                Also send the customer an online link to finish KYC and the agreement
              </label>
            ) : null}
            <label className="dd-check" style={{ marginTop: 12 }}>
              <input
                type="checkbox"
                checked={custom}
                onChange={(e) => {
                  setCustom(e.target.checked);
                  if (e.target.checked && quote) set({ amount: fromPaise(quote.amountPaise), deposit: fromPaise(quote.depositPaise), token: fromPaise(quote.tokenPaise) });
                }}
              />
              Override the calculated price
            </label>
            {custom ? (
              <div className="dd-form-grid">
                <label>Hire (₹)<input type="number" min="0" value={form.amount} onChange={(e) => set({ amount: e.target.value })} /></label>
                <label>Deposit (₹)<input type="number" min="0" value={form.deposit} onChange={(e) => set({ deposit: e.target.value })} /></label>
                <label>Token (₹)<input type="number" min="1" value={form.token} onChange={(e) => set({ token: e.target.value })} /></label>
              </div>
            ) : null}
          </div>
        ) : null}

        {step > 0 ? (
          <div className="dd-quote">
            {quoting ? <span className="muted">Calculating price…</span> : quoteError ? <span className="err">{quoteError}</span> : quote ? (
              <>
                <div><span>Hire</span><b>{rupees(amountPaise)}</b></div>
                <div><span>Deposit</span><b>{rupees(depositPaise)}</b></div>
                <div><span>Token</span><b>{rupees(tokenPaise)}</b></div>
                <div><span>Duration</span><b>{quote.hours <= 24 ? `${quote.hours}h` : `${quote.days} days`}</b></div>
              </>
            ) : <span className="muted">Select a car and dates to see the price.</span>}
          </div>
        ) : null}

        {error ? <p className="err">{error}</p> : null}
        <div className="row dd-modal-foot">
          {step > 0 ? <button type="button" className="ghost" disabled={Boolean(busy)} onClick={() => go(step - 1)}>Back</button> : <button type="button" className="ghost" onClick={onClose}>Cancel</button>}
          <button type="submit" disabled={Boolean(busy)}>{busy || (step < 2 ? "Continue" : "Create booking")}</button>
        </div>
      </form>
    </SidePanel>
  );
}
