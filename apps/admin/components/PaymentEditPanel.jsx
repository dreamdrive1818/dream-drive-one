"use client";

import { useState } from "react";
import { api } from "../lib/api";
import { PAY_METHODS, fromPaise, label, paymentMethodCode, paymentReference, rupees, toPaise } from "../lib/format";
import { notify } from "../lib/toast";
import SidePanel from "./SidePanel";

const KINDS = ["TOKEN", "BALANCE", "DEPOSIT", "EXTRA", "PENALTY"];

export default function PaymentEditPanel({ payment, onClose, onDone }) {
  const refunded = (payment.refunds || []).reduce((s, r) => s + r.amountPaise, 0);
  const [kind, setKind] = useState(payment.kind || "TOKEN");
  const [amount, setAmount] = useState(fromPaise(payment.amountPaise));
  const [method, setMethod] = useState(paymentMethodCode(payment) || "CASH");
  const [reference, setReference] = useState(paymentReference(payment));
  const [busy, setBusy] = useState(false);
  const min = Math.max(1, refunded / 100);

  async function submit() {
    setBusy(true);
    try {
      await api(`/v1/admin/payments/${payment.id}`, {
        method: "PATCH",
        body: {
          kind,
          amountPaise: toPaise(amount),
          method,
          reference,
        },
      });
      notify.success("Payment updated");
      await onDone();
    } catch (err) {
      notify.error(err);
      setBusy(false);
    }
  }

  return (
    <SidePanel
      open
      title="Edit payment"
      subtitle={`${label(payment.kind)} · ${rupees(payment.amountPaise)}${payment.booking?.publicId ? ` · ${payment.booking.publicId}` : ""}`}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" disabled={busy || !(Number(amount) >= min)} onClick={submit}>{busy ? "Saving…" : "Save payment"}</button>
        </>
      }
    >
      <p className="muted">Correct a counter payment if the amount or payment type was entered wrong.</p>
      <div className="dd-form-grid">
        <label>
          Payment type
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {KINDS.map((k) => <option key={k} value={k}>{label(k)}</option>)}
          </select>
        </label>
        <label>
          Amount received (₹)
          <input type="number" min={min} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          Received via
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            {PAY_METHODS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </label>
        <label>
          Reference
          <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Receipt or UTR no." />
        </label>
      </div>
      {refunded ? <p className="muted">Already refunded {rupees(refunded)}. The received amount cannot go below that.</p> : null}
    </SidePanel>
  );
}
