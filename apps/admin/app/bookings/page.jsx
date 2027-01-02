"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, peekApi } from "../../lib/api";
import { dateTime, label, rupees } from "../../lib/format";
import { useCan } from "../../lib/use-roles";
import CustomerDetailsModal from "../../components/CustomerDetailsModal";
import NewBookingModal from "../../components/NewBookingModal";

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function shiftMonth(month, delta) {
  const [y, m] = month.split("-").map(Number);
  const next = new Date(y, m - 1 + delta, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(month) {
  return new Date(`${month}-01T12:00:00`).toLocaleString("en-IN", {
    month: "long",
    year: "numeric",
  });
}

function heatClass(count, max) {
  if (!count) return "is-occ-0";
  if (!max) return "is-occ-1";
  const ratio = count / max;
  if (ratio >= 0.75) return "is-occ-3";
  if (ratio >= 0.4) return "is-occ-2";
  return "is-occ-1";
}

const STATUSES = [
  "",
  "HOLD",
  "AWAITING_PAYMENT",
  "AWAITING_KYC",
  "AWAITING_SIGNATURE",
  "CONFIRMED",
  "HANDOVER",
  "ONGOING",
  "RETURN_PENDING",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
];

function customerName(user) {
  return user?.profile?.fullName?.trim() || "";
}

function StatusPill({ status }) {
  if (!status) return "—";
  return <span className={`status-pill status-${status}`}>{label(status)}</span>;
}

function KycHint({ booking }) {
  if (booking.rentalType !== "SELF_DRIVE" || !["AWAITING_KYC", "AWAITING_PAYMENT"].includes(booking.status)) return null;
  const k = booking.kycCase?.status;
  return <div className={`dd-hint${k === "SUBMITTED" ? " warn-text" : ""}`}>KYC: {k ? label(k) : "Not uploaded"}</div>;
}

export default function BookingsPage() {
  const router = useRouter();
  const can = useCan();
  const canCreate = can("SALES", "SUPPORT", "CITY_MANAGER");
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [create, setCreate] = useState("");
  const [month, setMonth] = useState(currentMonth);
  const [calendar, setCalendar] = useState(null);
  const [onDate, setOnDate] = useState("");
  const reqId = useRef(0);
  const [loading, setLoading] = useState(true);
  const [loadingCal, setLoadingCal] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [customerId, setCustomerId] = useState("");
  const [view, setView] = useState("list");
  const pageSize = 100;

  function applyBookings(res, nextPage) {
    const items = Array.isArray(res) ? res : res.items || [];
    setRows(items);
    setTotal(Array.isArray(res) ? items.length : res.total || 0);
    setPages(Array.isArray(res) ? 1 : res.pages || 1);
    setPage(Array.isArray(res) ? 1 : res.page || nextPage);
  }

  function load(nextPage = page) {
    setError("");
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (q.trim()) params.set("q", q.trim());
    if (onDate) params.set("onDate", onDate);
    params.set("page", String(nextPage));
    params.set("pageSize", String(pageSize));
    const path = `/v1/admin/bookings?${params}`;
    const cached = peekApi(path);
    if (cached) {
      applyBookings(cached, nextPage);
      setLoading(false);
    } else {
      setLoading(true);
    }
    const mine = ++reqId.current;
    api(path)
      .then((res) => mine === reqId.current && applyBookings(res, nextPage))
      .catch((e) => mine === reqId.current && setError(e.message))
      .finally(() => mine === reqId.current && setLoading(false));
  }

  function loadCalendar(m = month) {
    const path = `/v1/admin/bookings/calendar?month=${m}`;
    const cached = peekApi(path);
    if (cached) {
      setCalendar(cached);
      setLoadingCal(false);
    } else {
      setLoadingCal(true);
    }
    api(path)
      .then(setCalendar)
      .catch((e) => setError(e.message))
      .finally(() => setLoadingCal(false));
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (STATUSES.includes(params.get("status"))) setStatus(params.get("status"));
    if (params.get("new")) setCreate(params.get("new") === "offline" ? "offline" : "online");
    const phone = window.matchMedia("(max-width: 960px)");
    function apply(mobile) {
      if (mobile) {
        const saved = localStorage.getItem("dd_bookings_view_m");
        setView(saved === "list" ? "list" : "grid");
        return;
      }
      const saved = localStorage.getItem("dd_bookings_view");
      setView(saved === "grid" || saved === "list" ? saved : "list");
    }
    apply(phone.matches);
    function onChange(e) {
      apply(e.matches);
    }
    phone.addEventListener("change", onChange);
    return () => phone.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    function onAlert(e) {
      const url = new URL(e.detail, window.location.origin);
      const next = url.searchParams.get("status");
      if (url.pathname !== "/bookings" || !next || !STATUSES.includes(next)) return;
      setOnDate("");
      setPage(1);
      setStatus(next);
    }
    window.addEventListener("dd-alert-link", onAlert);
    return () => window.removeEventListener("dd-alert-link", onAlert);
  }, []);

  useEffect(() => {
    load(page);
  }, [status, onDate, page]);

  useEffect(() => {
    let timer;
    function onMutated(event) {
      if (event.detail?.failed || /uploads/i.test(event.detail?.path || "")) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        load(page);
        loadCalendar(month);
      }, 200);
    }
    window.addEventListener("dd-mutated", onMutated);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("dd-mutated", onMutated);
    };
  }, [page, status, q, onDate, month]);

  const firstSearch = useRef(true);
  useEffect(() => {
    if (firstSearch.current) {
      firstSearch.current = false;
      return undefined;
    }
    const t = setTimeout(() => (page !== 1 ? setPage(1) : load(1)), 350);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    loadCalendar(month);
  }, [month]);

  const calendarCells = useMemo(() => {
    const key = calendar?.month || month;
    const [y, mo] = key.split("-").map(Number);
    const startPad = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay();
    const byDate = Object.fromEntries((calendar?.days || []).map((d) => [d.date, d]));
    const n = calendar?.days?.length || new Date(y, mo, 0).getDate();
    const cells = [];
    for (let i = 0; i < startPad; i += 1) cells.push(null);
    for (let d = 1; d <= n; d += 1) {
      const date = `${key}-${String(d).padStart(2, "0")}`;
      cells.push(byDate[date] || { date, count: 0, bookings: [] });
    }
    return cells;
  }, [calendar, month]);

  const peakCount = calendar?.peak?.count || 0;

  function pickDay(date) {
    setPage(1);
    setOnDate((cur) => (cur === date ? "" : date));
  }

  function setViewMode(next) {
    setView(next);
    try {
      const key = window.matchMedia("(max-width: 960px)").matches
        ? "dd_bookings_view_m"
        : "dd_bookings_view";
      localStorage.setItem(key, next);
    } catch { /* ignore */ }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Bookings</h2>
          <p className="muted">Track every trip from payment to return.</p>
        </div>
        {canCreate ? (
          <div className="row">
            <button type="button" className="ghost" onClick={() => setCreate("offline")}>+ Offline booking</button>
            <button type="button" onClick={() => setCreate("online")}>+ New booking</button>
          </div>
        ) : null}
      </div>
      {error && <p className="err">{error}</p>}

      <div className="bookings-toolbar">
        <div>
          <div className="row" style={{ marginBottom: 16 }}>
            <select
              aria-label="Filter by status"
              style={{ maxWidth: 200 }}
              value={status}
              onChange={(e) => {
                setPage(1);
                setStatus(e.target.value);
              }}
            >
              {STATUSES.map((s) => (
                <option key={s || "all"} value={s}>{s ? label(s) : "All statuses"}</option>
              ))}
            </select>
            <input
              placeholder="Search id / name / email / phone"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  if (page !== 1) setPage(1);
                  else load(1);
                }
              }}
              style={{ maxWidth: 260 }}
            />
            <button
              className="ghost"
              type="button"
              onClick={() => {
                if (page !== 1) setPage(1);
                else load(1);
              }}
            >
              Search
            </button>
            <div className="view-toggle" role="group" aria-label="Layout">
              <button
                type="button"
                className={view === "list" ? "is-active" : "ghost"}
                onClick={() => setViewMode("list")}
              >
                List
              </button>
              <button
                type="button"
                className={view === "grid" ? "is-active" : "ghost"}
                onClick={() => setViewMode("grid")}
              >
                Grid
              </button>
            </div>
          </div>

          {onDate && (
            <div className="row" style={{ marginBottom: 12 }}>
              <span className="muted">
                Showing bookings on <strong>{onDate}</strong>
              </span>
              <button
                className="ghost"
                type="button"
                onClick={() => {
                  setPage(1);
                  setOnDate("");
                }}
              >
                Clear date
              </button>
            </div>
          )}

          {view === "grid" ? (
            <div className="booking-grid">
              {loading ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <div key={`gskel-${i}`} className="card booking-card">
                    <span className="skel" />
                    <span className="skel" style={{ width: "70%", marginTop: 10 }} />
                    <span className="skel" style={{ width: "50%", marginTop: 10 }} />
                  </div>
                ))
              ) : rows.length ? (
                rows.map((b) => (
                  <div key={b.id} className="card booking-card">
                    <Link href={`/bookings/${b.id}`} style={{ display: "block", color: "inherit" }}>
                      <div className="row" style={{ justifyContent: "space-between", margin: 0 }}>
                        <strong className="booking-card-id">{b.publicId}</strong>
                        <StatusPill status={b.status} />
                      </div>
                      <p className="booking-card-name">{customerName(b.user) || "—"}</p>
                      <p className="muted">{b.user?.email || ""}</p>
                      <p>{b.carModel?.name || "—"}</p>
                      <p className="muted">{label(b.rentalType)}</p>
                      <KycHint booking={b} />
                      <div className="row" style={{ justifyContent: "space-between", margin: "8px 0 0" }}>
                        <span className="muted">{dateTime(b.startsAt)}</span>
                        <span>{rupees(b.amountPaise)}</span>
                      </div>
                    </Link>
                    <div className="row" style={{ marginTop: 10 }}>
                      <button type="button" className="ghost" onClick={() => router.push(`/bookings/${b.id}?tab=overview`)}>Edit</button>
                      <button type="button" className="ghost" onClick={() => router.push(`/bookings/${b.id}?tab=payments`)}>Payment</button>
                      {b.user?.id ? (
                        <button
                          type="button"
                          className="ghost"
                          onClick={(e) => {
                            e.preventDefault();
                            setCustomerId(b.user.id);
                          }}
                        >
                          Customer details
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))
              ) : (
                <p className="muted">No bookings</p>
              )}
            </div>
          ) : (
            <div className="card">
              <table>
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Customer</th>
                    <th>Car</th>
                    <th>Type</th>
                    <th>When</th>
                    <th>Amount</th>
                    <th>Status</th>
                    <th></th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    Array.from({ length: 9 }).map((_, i) => (
                      <tr key={`skel-${i}`}>
                        {Array.from({ length: 9 }).map((__, j) => (
                          <td key={j}><span className="skel" /></td>
                        ))}
                      </tr>
                    ))
                  ) : rows.length ? (
                    rows.map((b) => (
                      <tr key={b.id} className="is-clickable" onClick={() => router.push(`/bookings/${b.id}`)}>
                        <td><Link href={`/bookings/${b.id}`} className="dd-id">{b.publicId}</Link></td>
                        <td>
                          <div>{customerName(b.user) || "—"}</div>
                          <div className="muted">{b.user?.phone || b.user?.email || ""}</div>
                        </td>
                        <td>{b.carModel?.name || "—"}</td>
                        <td>{label(b.rentalType)}</td>
                        <td>{dateTime(b.startsAt)}</td>
                        <td>{rupees(b.amountPaise)}</td>
                        <td><StatusPill status={b.status} /><KycHint booking={b} /></td>
                        <td>
                          <div className="row">
                            <button type="button" className="ghost sm" onClick={(e) => { e.stopPropagation(); router.push(`/bookings/${b.id}?tab=overview`); }}>Edit</button>
                            <button type="button" className="ghost sm" onClick={(e) => { e.stopPropagation(); router.push(`/bookings/${b.id}?tab=payments`); }}>Payment</button>
                          </div>
                        </td>
                        <td>
                          {b.user?.id ? (
                            <button type="button" className="ghost sm" onClick={(e) => { e.stopPropagation(); setCustomerId(b.user.id); }}>
                              Customer
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={9} className="muted">No bookings</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          <div className="pager">
              <span className="muted">
                {loading
                  ? "Loading bookings…"
                  : total
                    ? `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`
                    : "No bookings"}
              </span>
              {pages > 1 && (
                <div className="row" style={{ margin: 0 }}>
                  <button
                    className="ghost"
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    Prev
                  </button>
                  <span className="muted">Page {page} / {pages}</span>
                  <button
                    className="ghost"
                    type="button"
                    disabled={page >= pages}
                    onClick={() => setPage((p) => Math.min(pages, p + 1))}
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          </div>

        <div className="card bookings-cal">
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}>
            <h3 style={{ margin: 0, fontSize: 14, color: "var(--text)" }}>Cars booked</h3>
            <div className="row" style={{ margin: 0 }}>
              <button className="ghost" type="button" onClick={() => setMonth((m) => shiftMonth(m, -1))}>←</button>
              <span style={{ fontWeight: 700, fontSize: 13 }}>{monthLabel(month)}</span>
              <button className="ghost" type="button" onClick={() => setMonth((m) => shiftMonth(m, 1))}>→</button>
            </div>
          </div>
          {loadingCal && !calendar ? (
            <div className="dd-loading"><i className="dd-spinner" /> Loading calendar…</div>
          ) : null}
          {calendar?.peak?.count > 0 && (
            <p className="muted" style={{ marginTop: 0 }}>
              Peak {calendar.peak.date}: {calendar.peak.count} car{calendar.peak.count === 1 ? "" : "s"}
            </p>
          )}
          <div className="avail-cal-week">
            {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
              <span key={`${d}-${i}`}>{d}</span>
            ))}
          </div>
          <div className="avail-cal-grid">
            {calendarCells.map((day, i) => {
              if (!day) return <span key={`e-${i}`} className="avail-cal-empty" />;
              const dayNum = Number(day.date.slice(-2));
              const selected = onDate === day.date;
              const title = day.count
                ? day.bookings.map((b) => `${b.car} · ${b.publicId}`).join("\n")
                : "No cars booked";
              return (
                <button
                  key={day.date}
                  type="button"
                  title={title}
                  className={`avail-cal-day is-toggle ${heatClass(day.count, peakCount)}${selected ? " is-selected" : ""}`}
                  onClick={() => pickDay(day.date)}
                >
                  <span className="avail-cal-num">{dayNum}</span>
                  <span className="avail-cal-status">
                    {day.count ? `${day.count}` : "—"}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="avail-cal-legend">
            <span><i className="dot occ-0" /> None</span>
            <span><i className="dot occ-1" /> Light</span>
            <span><i className="dot occ-2" /> Busy</span>
            <span><i className="dot occ-3" /> Peak</span>
          </div>
        </div>
      </div>

      <NewBookingModal
        open={Boolean(create)}
        offline={create === "offline"}
        onClose={() => setCreate("")}
        onCreated={(b) => {
          setCreate("");
          router.push(`/bookings/${b.id}`);
        }}
      />
      <CustomerDetailsModal
        open={Boolean(customerId)}
        userId={customerId}
        onClose={() => setCustomerId("")}
      />
    </div>
  );
}
