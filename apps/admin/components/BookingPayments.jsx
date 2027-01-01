"use client";

import { useState } from "react";
import { api, openPdf } from "../lib/api";
import { dateTime, fromPaise, label, paymentMethod, rupees, toPaise } from "../lib/format";
import { notify } from "../lib/toast";
import { useCan } from "../lib/use-roles";

export const PAY_METHODS = [
  ["CASH", "Cash"],
  ["UPI", "UPI"],
  ["CARD", "Card"],
  ["BANK", "Bank transfer"],
  ["OTHER", "Other"],
];

export function paymentSummary(booking) {
  const paid = (booking.payments || []).filter((p) => p.status === "SUCCESS" || p.status === "PARTIALLY_REFUNDED");
  const net = (p) => p.amountPaise - (p.refunds || []).reduce((s, r) => s + r.amountPaise, 0);
  const hire = paid.filter((p) => ["TOKEN", "BALANCE", "WALLET"].includes(p.kind)).reduce((s, p) => s + net(p), 0);
  const deposit = paid.filter((p) => p.kind === "DEPOSIT").reduce((s, p) => s + net(p), 0);
  const total = paid.reduce((s, p) => s + net(p), 0);
  const waived = (booking.history || []).some((h) => String(h.reason || "").startsWith("admin-comped"));
  return { hire, deposit, total, due: Math.max(0, (booking.amountPaise || 0) - hire), waived, hasToken: hire > 0 };
}

export default function BookingPayments({ booking, onChanged, onInvite, canRefund, onRefund }) {
  const can = useCan();
  const canRecord = can("FINANCE", "BRANCH_MANAGER");
  const sum = paymentSummary(booking);
  const refundedTotal = (booking.payments || []).reduce((s, p) => s + (p.refunds || []).reduce((n, r) => n + r.amountPaise, 0), 0);
  const defaultKind = sum.hasToken ? "BALANCE" : "TOKEN";
  const [kind, setKind] = useState(defaultKind);
  const [amount, setAmount] = useState(fromPaise(sum.hasToken ? sum.due : booking.tokenPaise));
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const closed = ["CANCELLED", "NO_SHOW"].includes(booking.status);

  function pickKind(next) {
    setKind(next);
    const suggested = { TOKEN: booking.tokenPaise, BALANCE: sum.due, DEPOSIT: booking.depositPaise }[next];
    setAmount(suggested ? fromPaise(suggested) : "");
  }

  async function record(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/v1/admin/payments/offline", {
        method: "POST",
        body: { bookingId: booking.id, kind, amountPaise: toPaise(amount), method, reference: reference || undefined },
      });
      setReference("");
      setAmount("");
      await onChanged();
      notify.success(`${label(kind)} payment of ${rupees(toPaise(amount))} recorded`);
    } catch (err) {
      notify.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="dd-facts">
        <div><span>Hire amount</span><b>{rupees(booking.amountPaise)}</b></div>
        <div><span>Received</span><b className="ok-text">{rupees(sum.hire)}</b></div>
        <div><span>Balance due</span><b className={sum.due ? "warn-text" : ""}>{rupees(sum.due)}</b></div>
        <div><span>Deposit</span><b>{rupees(sum.deposit)} / {rupees(booking.depositPaise)}</b></div>
        <div><span>Refunded</span><b>{rupees(refundedTotal)}</b></div>
        <div><span>Token</span><b>{sum.waived && !sum.hasToken ? "Waived" : rupees(booking.tokenPaise)}</b></div>
      </div>

      {canRefund && onRefund && (booking.payments || []).some((p) => ["SUCCESS", "PARTIALLY_REFUNDED"].includes(p.status) && (p.refunds || []).reduce((s, r) => s + r.amountPaise, 0) < p.amountPaise) ? (
        <div className="row">
          <button type="button" onClick={() => onRefund()}>Refund booking</button>
        </div>
      ) : null}

      {(booking.payments || []).length ? (
        <div className="dd-table-wrap">
          <table>
            <thead><tr><th>Type</th><th>Method</th><th>Amount</th><th>Refunded</th><th>Status</th><th>Date</th><th></th></tr></thead>
            <tbody>
              {booking.payments.map((p) => {
                const refunded = (p.refunds || []).reduce((s, r) => s + r.amountPaise, 0);
                const canRow = canRefund && onRefund && ["SUCCESS", "PARTIALLY_REFUNDED"].includes(p.status) && refunded < p.amountPaise;
                return (
                <tr key={p.id}>
                  <td>{label(p.kind)}</td>
                  <td>{paymentMethod(p)}</td>
                  <td>{rupees(p.amountPaise)}</td>
                  <td>{refunded ? rupees(refunded) : "—"}</td>
                  <td><span className={`status-pill status-${p.status}`}>{label(p.status)}</span></td>
                  <td className="muted">{dateTime(p.createdAt)}</td>
                  <td>{canRow ? <button type="button" className="ghost sm" onClick={() => onRefund(p.id)}>Refund</button> : null}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="dd-empty">
          <b>No payments yet</b>
          <p className="muted">Record a payment collected at the counter, or send the customer a link to pay online.</p>
          {onInvite && !closed ? <button type="button" className="ghost" onClick={onInvite}>Email payment link</button> : null}
        </div>
      )}

      {(booking.invoices || []).length ? (
        <div className="dd-subpanel">
          <h4 className="dd-subhead">Receipts</h4>
          <div className="dd-list">
            {booking.invoices.map((inv) => (
              <div key={inv.id} className="dd-list-row">
                <span>{inv.number} · {rupees(inv.amountPaise)} · {dateTime(inv.createdAt)}</span>
                <button type="button" className="ghost sm" onClick={() => openPdf(`/v1/me/invoices/${inv.id}/pdf`).catch(notify.error)}>View receipt</button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {!closed && canRecord ? (
        <form className="dd-subpanel" onSubmit={record}>
          <h4 className="dd-subhead">Record offline payment</h4>
          <div className="dd-form-grid">
            <label>
              Type
              <select value={kind} onChange={(e) => pickKind(e.target.value)}>
                {["TOKEN", "BALANCE", "DEPOSIT", "EXTRA", "PENALTY"].map((k) => <option key={k} value={k}>{label(k)}</option>)}
              </select>
            </label>
            <label>
              Amount (₹)
              <input type="number" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </label>
            <label>
              Method
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                {PAY_METHODS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
              </select>
            </label>
            <label>
              Reference (optional)
              <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Receipt or UTR no." />
            </label>
          </div>
          <button type="submit" disabled={busy || !(Number(amount) > 0)}>{busy ? "Recording…" : "Record payment"}</button>
        </form>
      ) : null}
      {!closed && !canRecord ? <p className="muted">Finance, branch managers and super admins can record offline payments.</p> : null}
    </div>
  );
}
