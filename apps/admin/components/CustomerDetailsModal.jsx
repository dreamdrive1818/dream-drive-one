"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { dateOnly, label, rupees } from "../lib/format";
import SidePanel from "./SidePanel";

function noteText(n) {
  const p = n?.payload || {};
  if (p.note) return p.note;
  if (p.notes) return p.notes;
  if (p.fullName) return `Name changed to ${p.fullName}`;
  if (p.phone) return `Phone changed to ${p.phone}`;
  return n?.note || n?.body || label(String(n?.action || "").replace(/\./g, "_"));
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

  const kyc = data?.documents?.kyc || data?.kyc || [];
  const notes = data?.notes || [];

  return (
    <SidePanel
      open={open}
      wide
      title="Customer details"
      subtitle={data?.fullName || data?.email || "Profile, KYC, and recent trips"}
      onClose={onClose}
      actions={userId ? <Link href={`/customers/${userId}`} className="btn ghost" onClick={onClose}>Open full profile</Link> : null}
    >
      {busy && !data ? <p className="muted">Loading…</p> : null}
      {error ? <p className="err">{error}</p> : null}
      {data ? (
        <div className="stack">
          <div className="dd-facts">
            <div><span>Name</span><b>{data.fullName || "—"}</b></div>
            <div><span>Email</span><b>{data.email}</b></div>
            <div><span>Phone</span><b>{data.phone || "Not added"}</b></div>
            <div><span>Date of birth</span><b>{data.dateOfBirth ? dateOnly(data.dateOfBirth) : "Not added"}</b></div>
            <div><span>KYC</span><b>{label(data.kycStatus)}</b></div>
            <div><span>Wallet</span><b>{rupees(data.wallet?.balancePaise)}</b></div>
          </div>
          {(data.addresses || []).length > 0 && (
            <div>
              <h4 className="dd-subhead">Address</h4>
              {data.addresses.map((a) => (
                <p key={a.id || a.line1} className="muted">
                  {[a.line1, a.line2, a.city, a.state, a.zip].filter(Boolean).join(", ")}
                </p>
              ))}
            </div>
          )}
          {(data.bookings || []).length > 0 && (
            <div>
              <h4 className="dd-subhead">Recent bookings</h4>
              <div className="dd-list">
                {data.bookings.slice(0, 5).map((b) => (
                  <Link key={b.id} href={`/bookings/${b.id}`} className="dd-list-row" onClick={onClose}>
                    <b>{b.publicId}</b>
                    <span className="muted">{dateOnly(b.startsAt)}</span>
                    <span className={`status-pill status-${b.status}`}>{label(b.status)}</span>
                  </Link>
                ))}
              </div>
            </div>
          )}
          {kyc.length > 0 && (
            <div>
              <h4 className="dd-subhead">KYC cases</h4>
              {kyc.slice(0, 3).map((k) => (
                <p key={k.id} className="muted">
                  {label(k.status)}
                  {k.aadhaarLast4 ? ` · ID ****${k.aadhaarLast4}` : ""}
                  {k.booking?.publicId ? ` · ${k.booking.publicId}` : ""}
                </p>
              ))}
            </div>
          )}
          {notes.length > 0 && (
            <div>
              <h4 className="dd-subhead">Notes</h4>
              {notes.slice(0, 5).map((n) => (
                <p key={n.id || n.createdAt} className="muted">
                  {noteText(n)} <span>· {dateOnly(n.createdAt)}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </SidePanel>
  );
}
