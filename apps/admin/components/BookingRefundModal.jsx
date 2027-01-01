"use client";

import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { fromPaise, label, rupees, toPaise } from "../lib/format";
import { notify } from "../lib/toast";
import { ConfirmModal } from "./Modal";

const MODES = [
  ["none", "No refund", "Cancel and keep the money collected"],
  ["policy", "Policy refund", "Use the cancellation window for this trip"],
  ["full", "Full refund", "Return every refundable rupee selected below"],
  ["custom", "Custom amount", "Refund any amount up to the refundable balance"],
];

export default function BookingRefundModal({ booking, open, cancel = false, paymentId, onClose, onDone }) {
  const [preview, setPreview] = useState(null);
  const [mode, setMode] = useState(cancel ? "policy" : "full");
  const [amount, setAmount] = useState("");
  const [includeDeposit, setIncludeDeposit] = useState(Boolean(cancel));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open || !booking?.id) return undefined;
    let live = true;
    setError("");
    setPreview(null);
    setMode(paymentId ? "custom" : cancel ? "policy" : "full");
    setIncludeDeposit(Boolean(cancel));
    setReason("");
    api(`/v1/admin/bookings/${booking.id}/refund-preview`)
      .then((row) => {
        if (!live) return;
        setPreview(row);
        const payment = (row.payments || []).find((p) => p.id === paymentId);
        const max = payment ? payment.refundablePaise : row.refundablePaise;
        setAmount(fromPaise(max));
      })
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [open, booking?.id, cancel, paymentId]);

  const payment = useMemo(
    () => (preview?.payments || []).find((row) => row.id === paymentId) || null,
    [preview, paymentId]
  );
  const maxPaise = payment
    ? payment.refundablePaise
    : includeDeposit
      ? preview?.refundablePaise || 0
      : (preview?.hireRefundablePaise || 0) + ((preview?.payments || []).filter((row) => row.kind === "PENALTY").reduce((sum, row) => sum + row.refundablePaise, 0));
  const plannedPaise = !preview
    ? 0
    : mode === "none"
      ? 0
      : mode === "policy"
        ? preview.policyRefundPaise + (includeDeposit ? preview.depositRefundablePaise : 0)
        : mode === "full"
          ? maxPaise
          : toPaise(amount);
  const canSubmit = Boolean(preview) && !busy && (cancel || plannedPaise > 0) && (mode !== "custom" || (plannedPaise > 0 && plannedPaise <= maxPaise));

  async function submit() {
    setBusy(true);
    try {
      const path = cancel ? `/v1/admin/bookings/${booking.id}/cancel` : `/v1/admin/bookings/${booking.id}/refund`;
      const res = await api(path, {
        method: "POST",
        body: {
          mode: paymentId ? "custom" : mode,
          amountPaise: (paymentId || mode === "custom") ? (paymentId && mode !== "custom" ? payment.refundablePaise : toPaise(amount)) : undefined,
          includeDeposit: payment ? payment.kind === "DEPOSIT" : includeDeposit,
          paymentId: paymentId || undefined,
          reason: reason || (cancel ? "admin cancel" : "admin refund"),
          cancel,
        },
      });
      notify.success(
        cancel
          ? `Booking cancelled. Refunded ${rupees(res?.refundPaise || 0)}`
          : `Refunded ${rupees(res?.refundPaise || 0)}`
      );
      await onDone?.(res);
      onClose?.();
    } catch (err) {
      notify.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmModal
      open={open}
      title={cancel ? "Cancel booking" : payment ? `Refund ${label(payment.kind)}` : "Refund booking"}
      confirmLabel={cancel ? (mode === "none" ? "Cancel booking" : "Cancel and refund") : "Issue refund"}
      danger
      busy={busy}
      disabled={!canSubmit}
      onConfirm={submit}
      onClose={onClose}
    >
      {error ? <p className="err">{error}</p> : null}
      {!preview && !error ? <p className="muted">Checking what can be refunded…</p> : null}
      {preview ? (
        <>
          <div className="dd-facts">
            <div><span>Paid</span><b>{rupees(preview.paidPaise)}</b></div>
            <div><span>Already refunded</span><b>{rupees(preview.refundedPaise)}</b></div>
            <div><span>Can refund</span><b>{rupees(preview.refundablePaise)}</b></div>
            <div><span>Policy now</span><b>{preview.policyPct}% · {rupees(preview.policyRefundPaise)}</b></div>
          </div>
          {!paymentId ? (
            <div className="dd-choice-grid">
              {MODES.filter(([id]) => cancel || id !== "none").map(([id, title, hint]) => (
                <button key={id} type="button" className={`dd-choice${mode === id ? " is-active" : ""}${id === "none" ? " is-danger" : ""}`} onClick={() => setMode(id)}>
                  <b>{title}</b>
                  <span>{id === "policy" ? `${preview.policyPct}% of token, balance and wallet` : hint}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="muted">{label(payment.kind)} · paid {rupees(payment.amountPaise)} · refundable {rupees(payment.refundablePaise)}</p>
          )}
          {(mode === "custom" || paymentId) && mode !== "none" ? (
            <label>
              Refund amount (₹)
              <input type="number" min="0.01" step="0.01" max={fromPaise(maxPaise)} value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
          ) : null}
          {!paymentId && preview.depositRefundablePaise > 0 && mode !== "none" ? (
            <label className="dd-check">
              <input type="checkbox" checked={includeDeposit} onChange={(e) => setIncludeDeposit(e.target.checked)} />
              Also refund the security deposit ({rupees(preview.depositRefundablePaise)})
            </label>
          ) : null}
          <p className="dd-note">
            This refund is {rupees(plannedPaise)}. Online payments go back through Razorpay, wallet payments return to the customer wallet, and a completed partner trip is adjusted on the final ledger.
          </p>
          <label>
            Reason
            <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={cancel ? "Why this booking is cancelled" : "Why this refund is issued"} />
          </label>
        </>
      ) : null}
    </ConfirmModal>
  );
}
