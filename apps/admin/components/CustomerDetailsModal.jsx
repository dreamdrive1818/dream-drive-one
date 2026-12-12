"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import Modal from "./Modal";

function rupees(paise) {
  return `₹${((paise || 0) / 100).toLocaleString("en-IN")}`;
}

export default function CustomerDetailsModal({ open, userId, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !userId) return;
    let cancelled = false;
    setBusy(true);
    setError("");
    setData(null);
    api(`/v1/admin/customers/${userId}`)
      .then((row) => {
        if (!cancelled) setData(row);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, userId]);

  return (
    <Modal open={open} title="Customer details" onClose={onClose} wide>
      {busy && !data ? <p className="muted">Loading…</p> : null}
      {error ? <p className="err">{error}</p> : null}
      {data ? (
        <div className="stack">
          <div className="grid">
            <div>
              <h4 style={{ margin: "0 0 4px" }}>{data.fullName || data.profile?.fullName || "—"}</h4>
              <p className="muted" style={{ margin: 0 }}>{data.email}</p>
              <p className="muted" style={{ margin: 0 }}>{data.phone || "No phone"}</p>
            </div>
            <div>
              <p className="muted" style={{ margin: 0 }}>KYC</p>
              <strong>{data.kycStatus || data.profile?.kycStatus || "—"}</strong>
            </div>
            <div>
              <p className="muted" style={{ margin: 0 }}>Wallet</p>
              <strong>{rupees(data.wallet?.balancePaise ?? data.walletBalancePaise)}</strong>
            </div>
          </div>
          {(data.addresses || []).length > 0 && (
            <div>
              <h4>Addresses</h4>
              {(data.addresses || []).map((a) => (
                <p key={a.id || a.line1} className="muted">
                  {[a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).join(", ")}
                </p>
              ))}
            </div>
          )}
          {(data.notes || data.adminNotes || []).length > 0 && (
            <div>
              <h4>Notes</h4>
              {(data.notes || data.adminNotes || []).slice(0, 5).map((n) => (
                <p key={n.id || n.createdAt} className="muted">
                  {n.note || n.body || String(n)}
                </p>
              ))}
            </div>
          )}
          {(data.kyc || data.kycCases || []).length > 0 && (
            <div>
              <h4>KYC cases</h4>
              {(data.kyc || data.kycCases || []).slice(0, 3).map((k) => (
                <p key={k.id} className="muted">
                  {k.status}
                  {k.aadhaarLast4 ? ` · ID ****${k.aadhaarLast4}` : ""}
                  {k.booking?.publicId ? ` · ${k.booking.publicId}` : ""}
                </p>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </Modal>
  );
}
