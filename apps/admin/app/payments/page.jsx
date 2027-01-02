"use client";
import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { api, openPdf } from "../../lib/api";
import { PAY_METHODS, dateTime, isOfflinePayment, label, paymentMethod, rupees as INR, toPaise } from "../../lib/format";
import { notify } from "../../lib/toast";
import { ConfirmModal } from "../../components/Modal";
import PaymentEditPanel from "../../components/PaymentEditPanel";
import SidePanel from "../../components/SidePanel";

function Tabs({ active, onChange }) {
  const tabs = [["payments", "Payments"], ["invoices", "Invoices"], ["deposits", "Deposits"], ["recon", "Reconciliation"]];
  return (
    <div className="tabs">
      {tabs.map(([id, name]) => (
        <button key={id} type="button" className={active === id ? "active" : ""} onClick={() => onChange(id)}>{name}</button>
      ))}
    </div>
  );
}

function BookingLink({ row }) {
  if (!row.bookingId) return row.booking?.publicId || "—";
  return <Link className="dd-id" href={`/bookings/${row.bookingId}?tab=payments`}>{row.booking?.publicId || "Booking"}</Link>;
}

function Empty({ cols, text }) {
  return <tr><td colSpan={cols} className="muted">{text}</td></tr>;
}

function RefundModal({ payment, onClose, onDone }) {
  const refunded = (payment.refunds || []).reduce((s, r) => s + r.amountPaise, 0);
  const max = (payment.amountPaise - refunded) / 100;
  const [amount, setAmount] = useState(max);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      await api(`/v1/admin/payments/${payment.id}/refund`, { method: "POST", body: { amountPaise: toPaise(amount) } });
      await onDone();
      notify.success(`Refund of ${INR(toPaise(amount))} issued`);
    } catch (e) {
      notify.error(e);
      setBusy(false);
    }
  }

  return (
    <ConfirmModal open title="Issue refund" confirmLabel="Refund" danger busy={busy} disabled={!(Number(amount) > 0) || Number(amount) > max} onConfirm={submit} onClose={onClose}>
      <p className="muted">Booking {payment.booking?.publicId} · Paid {INR(payment.amountPaise)}{refunded ? ` · Already refunded ${INR(refunded)}` : ""}</p>
      <label>
        Refund amount (₹)
        <input type="number" min="1" max={max} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
    </ConfirmModal>
  );
}

function OfflineModal({ onClose, onDone }) {
  const [bookingId, setBookingId] = useState("");
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState("TOKEN");
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      await api("/v1/admin/payments/offline", {
        method: "POST",
        body: { bookingId: bookingId.trim(), amountPaise: toPaise(amount), kind, method, reference: reference || undefined },
      });
      await onDone();
      notify.success("Offline payment recorded");
    } catch (e) {
      notify.error(e);
      setBusy(false);
    }
  }

  return (
    <SidePanel
      open
      title="Payment received"
      subtitle="Record cash, UPI, card, or bank transfer"
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" disabled={busy || !bookingId.trim() || !(Number(amount) > 0)} onClick={submit}>{busy ? "Saving…" : "Save payment received"}</button>
        </>
      }
    >
      <div className="dd-form-grid">
        <label className="span-2">Booking ID<input value={bookingId} onChange={(e) => setBookingId(e.target.value)} placeholder="Booking ID starting with DD" autoFocus /></label>
        <label>Amount received (₹)<input type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label>
          Payment type
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {["TOKEN", "BALANCE", "DEPOSIT", "EXTRA", "PENALTY"].map((k) => <option key={k} value={k}>{label(k)}</option>)}
          </select>
        </label>
        <label>
          Received via
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {PAY_METHODS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </label>
        <label>Reference (optional)<input value={reference} onChange={(e) => setReference(e.target.value)} /></label>
      </div>
    </SidePanel>
  );
}

function PaymentsTab() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [refunding, setRefunding] = useState(null);
  const [editing, setEditing] = useState(null);
  const [showOffline, setShowOffline] = useState(false);
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");

  const load = () => api("/v1/admin/payments").then(setRows).catch((e) => { setError(e.message); setRows([]); });
  useEffect(() => {
    load();
    function onMutated(event) {
      if (!event.detail?.failed) load();
    }
    window.addEventListener("dd-mutated", onMutated);
    return () => window.removeEventListener("dd-mutated", onMutated);
  }, []);

  const shown = useMemo(() => (rows || []).filter((p) => (!status || p.status === status) && (!q.trim() || String(p.booking?.publicId || "").toLowerCase().includes(q.trim().toLowerCase()))), [rows, status, q]);
  const collected = (rows || []).filter((p) => p.status === "SUCCESS" || p.status === "PARTIALLY_REFUNDED").reduce((s, p) => s + p.amountPaise - (p.refunds || []).reduce((a, r) => a + r.amountPaise, 0), 0);

  return (
    <>
      <div className="dd-facts" style={{ marginBottom: 16 }}>
        <div><span>Net collected</span><b className="ok-text">{INR(collected)}</b></div>
        <div><span>Payments</span><b>{(rows || []).length}</b></div>
        <div><span>Failed</span><b className="danger-text">{(rows || []).filter((p) => p.status === "FAILED").length}</b></div>
        <div><span>Offline</span><b>{(rows || []).filter((p) => String(p.razorpayOrderId || "").startsWith("offline_")).length}</b></div>
      </div>
      <div className="row dd-toolbar">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search booking ID" style={{ maxWidth: 240 }} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ maxWidth: 180 }} aria-label="Filter by status">
          <option value="">All statuses</option>
          {["SUCCESS", "CREATED", "PENDING", "FAILED", "REFUNDED", "PARTIALLY_REFUNDED"].map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </select>
        <button type="button" style={{ marginLeft: "auto" }} onClick={() => setShowOffline(true)}>+ Payment received</button>
      </div>
      {error && <p className="err">{error}</p>}
      <table>
        <thead>
          <tr><th>Booking</th><th>Type</th><th>Method</th><th>Status</th><th>Amount</th><th>Refunds</th><th>Date</th><th></th></tr>
        </thead>
        <tbody>
          {rows === null ? <Empty cols={8} text="Loading payments…" /> : !shown.length ? <Empty cols={8} text="No payments found." /> : null}
          {shown.map((p) => (
            <tr key={p.id}>
              <td><BookingLink row={p} /></td>
              <td>{label(p.kind)}</td>
              <td>{paymentMethod(p)}</td>
              <td><span className={`status-pill status-${p.status}`}>{label(p.status)}</span></td>
              <td>{INR(p.amountPaise)}</td>
              <td>{(p.refunds || []).length ? p.refunds.map((r) => INR(r.amountPaise)).join(", ") : "—"}</td>
              <td className="muted">{dateTime(p.createdAt)}</td>
              <td>
                <div className="row">
                  {isOfflinePayment(p) && (p.status === "SUCCESS" || p.status === "PARTIALLY_REFUNDED") ? (
                    <button type="button" className="ghost sm" onClick={() => setEditing(p)}>Edit</button>
                  ) : null}
                  {(p.status === "SUCCESS" || p.status === "PARTIALLY_REFUNDED") && (
                    <button type="button" className="ghost sm danger-text" onClick={() => setRefunding(p)}>Refund</button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {refunding && <RefundModal payment={refunding} onClose={() => setRefunding(null)} onDone={async () => { await load(); setRefunding(null); }} />}
      {editing && <PaymentEditPanel payment={editing} onClose={() => setEditing(null)} onDone={async () => { await load(); setEditing(null); }} />}
      {showOffline && <OfflineModal onClose={() => setShowOffline(false)} onDone={async () => { await load(); setShowOffline(false); }} />}
    </>
  );
}

function InvoicesTab() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api("/v1/admin/invoices").then(setRows).catch((e) => { setError(e.message); setRows([]); });
  }, []);
  return (
    <>
      {error && <p className="err">{error}</p>}
      <table>
        <thead>
          <tr><th>Number</th><th>Booking</th><th>Amount</th><th>GST</th><th>CGST</th><th>SGST</th><th>IGST</th><th>State</th><th></th></tr>
        </thead>
        <tbody>
          {rows === null ? <Empty cols={9} text="Loading invoices…" /> : !rows.length ? <Empty cols={9} text="No invoices yet." /> : null}
          {(rows || []).map((inv) => (
            <tr key={inv.id}>
              <td>{inv.number}</td>
              <td><BookingLink row={inv} /></td>
              <td>{INR(inv.amountPaise)}</td>
              <td>{INR(inv.gstPaise)}</td>
              <td>{INR(inv.cgstPaise || 0)}</td>
              <td>{INR(inv.sgstPaise || 0)}</td>
              <td>{INR(inv.igstPaise || 0)}</td>
              <td className="muted">{inv.supplierState || "—"} → {inv.customerState || "—"}</td>
              <td><button type="button" className="ghost sm" onClick={() => openPdf(`/v1/admin/invoices/${inv.id}/pdf`).catch(notify.error)}>View PDF</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function DepositsTab() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);
  const load = () => api("/v1/admin/deposits").then(setRows).catch((e) => { setError(e.message); setRows([]); });
  useEffect(() => {
    load();
    function onMutated(event) {
      if (!event.detail?.failed) load();
    }
    window.addEventListener("dd-mutated", onMutated);
    return () => window.removeEventListener("dd-mutated", onMutated);
  }, []);

  async function action(id, type) {
    setBusy(id);
    try {
      await api(`/v1/admin/deposits/${id}/${type}`, { method: "POST" });
      await load();
      notify.success(type === "capture" ? "Deposit captured" : "Deposit released");
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {error && <p className="err">{error}</p>}
      <table>
        <thead><tr><th>Booking</th><th>Amount</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {rows === null ? <Empty cols={4} text="Loading deposits…" /> : !rows.length ? <Empty cols={4} text="No security deposits." /> : null}
          {(rows || []).map((d) => (
            <tr key={d.id}>
              <td><BookingLink row={d} /></td>
              <td>{INR(d.amountPaise)}</td>
              <td>
                <span className={`status-pill status-${d.released ? "COMPLETED" : d.held ? "AWAITING_PAYMENT" : "DRAFT"}`}>
                  {d.released ? "Released" : d.held ? "Held" : "Not captured"}
                </span>
              </td>
              <td>
                {!d.held && !d.released && <button type="button" className="ghost sm" onClick={() => action(d.id, "capture")} disabled={busy === d.id}>Capture</button>}
                {d.held && !d.released && <button type="button" className="sm" onClick={() => action(d.id, "release")} disabled={busy === d.id}>Release</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function ReconTab() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/v1/admin/payments/reconcile").then(setRows).catch((e) => { setError(e.message); setRows([]); });
  }, []);

  async function run() {
    setBusy(true);
    try {
      const res = await api("/v1/admin/payments/reconcile", { method: "POST" });
      setRows(res.rows || []);
      notify.success(`${res.mock ? "Test" : "Live"} reconciliation finished: ${res.count} rows`);
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }

  const tone = { MATCHED: "CONFIRMED", MISMATCH: "CANCELLED", UNMATCHED_RAZORPAY: "RETURN_PENDING", UNMATCHED_INTERNAL: "AWAITING_PAYMENT" };
  return (
    <>
      <div className="row dd-toolbar" style={{ justifyContent: "space-between" }}>
        <span className="muted">Compare Razorpay settlements with recorded payments.</span>
        <button type="button" onClick={run} disabled={busy}>{busy ? "Running…" : "Run reconciliation"}</button>
      </div>
      {error && <p className="err">{error}</p>}
      <table>
        <thead><tr><th>Razorpay payment</th><th>Settlement</th><th>Amount</th><th>Fee</th><th>Status</th><th>Notes</th></tr></thead>
        <tbody>
          {rows === null ? <Empty cols={6} text="Loading…" /> : !rows.length ? <Empty cols={6} text="No reconciliation data yet." /> : null}
          {(rows || []).map((r) => (
            <tr key={r.id}>
              <td className="muted">{r.razorpayPaymentId}</td>
              <td className="muted">{r.razorpaySettlementId || "—"}</td>
              <td>{INR(r.amountPaise)}</td>
              <td>{INR(r.feePaise || 0)}</td>
              <td><span className={`status-pill status-${tone[r.status] || "DRAFT"}`}>{label(r.status)}</span></td>
              <td className="muted">{r.notes || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

const TABS = ["payments", "invoices", "deposits", "recon"];

function PaymentsInner() {
  const params = useSearchParams();
  const requested = String(params.get("tab") || "payments").toLowerCase();
  const [tab, setTab] = useState(TABS.includes(requested) ? requested : "payments");
  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Payments</h2>
          <p className="muted">Collections, invoices, deposits and reconciliation.</p>
        </div>
      </div>
      <Tabs active={tab} onChange={setTab} />
      <div className="card dd-table-wrap">
        {tab === "payments" && <PaymentsTab />}
        {tab === "invoices" && <InvoicesTab />}
        {tab === "deposits" && <DepositsTab />}
        {tab === "recon" && <ReconTab />}
      </div>
    </div>
  );
}

export default function PaymentsPage() {
  return <Suspense fallback={<p className="muted">Loading…</p>}><PaymentsInner /></Suspense>;
}
