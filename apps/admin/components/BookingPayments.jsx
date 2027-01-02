"use client";

import { useEffect, useState } from "react";
import { api, openPdf } from "../lib/api";
import { PAY_METHODS, dateTime, fromPaise, isOfflinePayment, label, paymentMethod, rupees, toPaise } from "../lib/format";
import { notify } from "../lib/toast";
import { useCan } from "../lib/use-roles";
import PaymentEditPanel from "./PaymentEditPanel";

export { PAY_METHODS };

const PAY_KINDS = ["TOKEN", "BALANCE", "DEPOSIT", "EXTRA", "PENALTY"];

export function paymentSummary(booking) {
  const paid = (booking.payments || []).filter((p) => p.status === "SUCCESS" || p.status === "PARTIALLY_REFUNDED");
  const net = (p) => p.amountPaise - (p.refunds || []).reduce((s, r) => s + r.amountPaise, 0);
  const hire = paid.filter((p) => ["TOKEN", "BALANCE", "WALLET"].includes(p.kind)).reduce((s, p) => s + net(p), 0);
  const deposit = paid.filter((p) => p.kind === "DEPOSIT").reduce((s, p) => s + net(p), 0);
  const total = paid.reduce((s, p) => s + net(p), 0);
  const waived = (booking.history || []).some((h) => String(h.reason || "").startsWith("admin-comped"));
  return { hire, deposit, total, due: Math.max(0, (booking.amountPaise || 0) - hire), waived, hasToken: hire > 0 };
}

export default function BookingPayments({ booking, onChanged, onInvite, canRefund, onRefund, canEditAmounts }) {
  const can = useCan();
  const canRecord = can("SALES", "CITY_MANAGER", "FINANCE", "BRANCH_MANAGER");
  const canEditPay = canRecord;
  const sum = paymentSummary(booking);
  const refundedTotal = (booking.payments || []).reduce((s, p) => s + (p.refunds || []).reduce((n, r) => n + r.amountPaise, 0), 0);
  const defaultKind = sum.hasToken ? "BALANCE" : "TOKEN";
  const [kind, setKind] = useState(defaultKind);
  const [amount, setAmount] = useState(fromPaise(sum.hasToken ? sum.due : booking.tokenPaise));
  const [method, setMethod] = useState("CASH");
  const [reference, setReference] = useState("");
  const [hire, setHire] = useState(fromPaise(booking.amountPaise));
  const [deposit, setDeposit] = useState(fromPaise(booking.depositPaise));
  const [token, setToken] = useState(fromPaise(booking.tokenPaise));
  const [busy, setBusy] = useState("");
  const [editing, setEditing] = useState(null);
  const closed = ["CANCELLED", "NO_SHOW"].includes(booking.status);
  const amountsChanged =
    toPaise(hire) !== booking.amountPaise ||
    toPaise(deposit) !== booking.depositPaise ||
    toPaise(token) !== booking.tokenPaise;

  useEffect(() => {
    setHire(fromPaise(booking.amountPaise));
    setDeposit(fromPaise(booking.depositPaise));
    setToken(fromPaise(booking.tokenPaise));
  }, [booking.amountPaise, booking.depositPaise, booking.tokenPaise]);

  function pickKind(next) {
    setKind(next);
    const suggested = { TOKEN: booking.tokenPaise, BALANCE: sum.due, DEPOSIT: booking.depositPaise }[next];
    setAmount(suggested ? fromPaise(suggested) : "");
  }

  async function saveAmounts(e) {
    e.preventDefault();
    setBusy("amounts");
    try {
      await api(`/v1/admin/bookings/${booking.id}`, {
        method: "PATCH",
        body: { amountPaise: toPaise(hire), depositPaise: toPaise(deposit), tokenPaise: toPaise(token) },
      });
      await onChanged();
      notify.success("Booking amounts updated");
    } catch (err) {
      notify.error(err);
    } finally {
      setBusy("");
    }
  }

  async function record(e) {
    e.preventDefault();
    setBusy("record");
    try {
      await api("/v1/admin/payments/offline", {
        method: "POST",
        body: { bookingId: booking.id, kind, amountPaise: toPaise(amount), method, reference: reference || undefined },
      });
      setReference("");
      setAmount("");
      await onChanged();
      notify.success(`${label(kind)} of ${rupees(toPaise(amount))} received via ${PAY_METHODS.find(([v]) => v === method)?.[1] || method}`);
    } catch (err) {
      notify.error(err);
    } finally {
      setBusy("");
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

      {canEditAmounts && !closed ? (
        <form className="dd-subpanel" onSubmit={saveAmounts}>
          <h4 className="dd-subhead">Edit booking amounts</h4>
          <p className="muted">Change the hire, deposit, or token if the trip price was agreed differently.</p>
          <div className="dd-form-grid">
            <label>Hire (₹)<input type="number" min="0" step="0.01" value={hire} onChange={(e) => setHire(e.target.value)} /></label>
            <label>Deposit (₹)<input type="number" min="0" step="0.01" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></label>
            <label>Token (₹)<input type="number" min="0" step="0.01" value={token} onChange={(e) => setToken(e.target.value)} /></label>
          </div>
          <button type="submit" disabled={Boolean(busy) || !amountsChanged}>{busy === "amounts" ? "Saving…" : "Save amounts"}</button>
        </form>
      ) : null}

      {canRefund && onRefund && (booking.payments || []).some((p) => ["SUCCESS", "PARTIALLY_REFUNDED"].includes(p.status) && (p.refunds || []).reduce((s, r) => s + r.amountPaise, 0) < p.amountPaise) ? (
        <div className="row">
          <button type="button" onClick={() => onRefund()}>Refund booking</button>
        </div>
      ) : null}

      {(booking.payments || []).length ? (
        <div className="dd-table-wrap">
          <table>
            <thead><tr><th>Type</th><th>Received via</th><th>Amount</th><th>Refunded</th><th>Status</th><th>Date</th><th></th></tr></thead>
            <tbody>
              {booking.payments.map((p) => {
                const refunded = (p.refunds || []).reduce((s, r) => s + r.amountPaise, 0);
                const canRow = canRefund && onRefund && ["SUCCESS", "PARTIALLY_REFUNDED"].includes(p.status) && refunded < p.amountPaise;
                const canEditRow = canEditPay && isOfflinePayment(p) && ["SUCCESS", "PARTIALLY_REFUNDED"].includes(p.status);
                return (
                <tr key={p.id}>
                  <td>{label(p.kind)}</td>
                  <td>{paymentMethod(p)}</td>
                  <td>{rupees(p.amountPaise)}</td>
                  <td>{refunded ? rupees(refunded) : "—"}</td>
                  <td><span className={`status-pill status-${p.status}`}>{label(p.status)}</span></td>
                  <td className="muted">{dateTime(p.createdAt)}</td>
                  <td>
                    <div className="row">
                      {canEditRow ? <button type="button" className="ghost sm" onClick={() => setEditing(p)}>Edit</button> : null}
                      {canRow ? <button type="button" className="ghost sm" onClick={() => onRefund(p.id)}>Refund</button> : null}
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="dd-empty">
          <b>No payments yet</b>
          <p className="muted">Record a payment received at the counter, or send the customer a link to pay online.</p>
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
          <h4 className="dd-subhead">Payment received</h4>
          <p className="muted">Record money collected at the counter. Choose the payment type and how it was received.</p>
          <div className="dd-form-grid">
            <label>
              Payment type
              <select value={kind} onChange={(e) => pickKind(e.target.value)}>
                {PAY_KINDS.map((k) => <option key={k} value={k}>{label(k)}</option>)}
              </select>
            </label>
            <label>
              Amount received (₹)
              <input type="number" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </label>
            <label>
              Received via
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                {PAY_METHODS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
              </select>
            </label>
            <label>
              Reference (optional)
              <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Receipt or UTR no." />
            </label>
          </div>
          <button type="submit" disabled={Boolean(busy) || !(Number(amount) > 0)}>{busy === "record" ? "Saving…" : "Save payment received"}</button>
        </form>
      ) : null}
      {!closed && !canRecord ? <p className="muted">Sales, finance, city managers, branch managers and super admins can record payments.</p> : null}

      {editing ? (
        <PaymentEditPanel
          payment={{ ...editing, booking: { publicId: booking.publicId } }}
          onClose={() => setEditing(null)}
          onDone={async () => {
            setEditing(null);
            await onChanged();
          }}
        />
      ) : null}
    </div>
  );
}
