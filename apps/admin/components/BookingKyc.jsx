"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { isoDay, kycKindLabel } from "../lib/format";
import { notify } from "../lib/toast";
import { useCan } from "../lib/use-roles";
import KycReview from "./KycReview";

const SLOTS = ["DL", "AADHAAR_FRONT", "AADHAAR_BACK", "SELFIE", "PAN", "ADDRESS"];

export default function BookingKyc({ booking, data, onChanged, onInvite }) {
  const can = useCan();
  const canUpload = can("SUPPORT", "SALES", "CITY_MANAGER");
  const kyc = data?.kyc || null;
  const linked = Boolean(data?.linked);
  const [showUpload, setShowUpload] = useState(false);
  const [files, setFiles] = useState({});
  const [expiry, setExpiry] = useState(isoDay(kyc?.dlExpiresOn));
  const [busy, setBusy] = useState(false);

  useEffect(() => setExpiry(isoDay(kyc?.dlExpiresOn)), [kyc?.id, kyc?.dlExpiresOn]);

  async function link() {
    const res = await api(`/v1/admin/bookings/${booking.id}/kyc/link`, { method: "POST", body: {} });
    return res?.kyc?.id;
  }

  async function linkNow() {
    setBusy(true);
    try {
      await link();
      await onChanged();
      notify.success("KYC linked to this booking");
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }

  async function upload(e) {
    e.preventDefault();
    setBusy(true);
    try {
      if (kyc && !linked && kyc.status !== "APPROVED") await link();
      const documents = [];
      for (const [kind, file] of Object.entries(files)) {
        if (!file) continue;
        const body = new FormData();
        body.append("kind", kind);
        body.append("file", file);
        const up = await api("/v1/kyc/uploads", { method: "POST", body });
        documents.push({ kind, url: up.url, publicId: up.publicId, mimeType: up.mimeType || file.type, bytes: up.bytes || file.size });
      }
      await api(`/v1/admin/bookings/${booking.id}/kyc`, {
        method: "POST",
        body: { documents, dlExpiresOn: expiry || undefined },
      });
      setFiles({});
      setShowUpload(false);
      await onChanged();
      notify.success("KYC documents saved");
    } catch (err) {
      notify.error(err);
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <p className="muted">Loading KYC…</p>;

  const uploadable = canUpload && !(linked && kyc?.status === "APPROVED");
  const hasFiles = Object.values(files).some(Boolean);
  const expiryChanged = expiry && expiry !== isoDay(kyc?.dlExpiresOn);

  return (
    <div className="stack">
      {!kyc ? (
        <div className="dd-empty">
          <b>No KYC documents yet</b>
          <p className="muted">Ask the customer to upload online, or upload the documents collected at the counter.</p>
          <div className="row">
            {onInvite ? <button type="button" onClick={onInvite}>Email customer a link</button> : null}
            {canUpload ? <button type="button" className="ghost" onClick={() => setShowUpload(true)}>Upload documents</button> : null}
          </div>
        </div>
      ) : null}

      {kyc && !linked ? (
        <div className="dd-note row" style={{ justifyContent: "space-between" }}>
          <span>
            {kyc.status === "APPROVED"
              ? "This customer already has approved KYC on file."
              : "This customer has a KYC submission that isn't linked to this booking."}
          </span>
          {canUpload ? <button type="button" disabled={busy} onClick={linkNow}>Use for this booking</button> : null}
        </div>
      ) : null}

      {kyc ? (
        <KycReview
          kyc={kyc}
          history={data.history}
          onChanged={onChanged}
          beforeAction={!linked && kyc.status !== "APPROVED" ? link : undefined}
        />
      ) : null}

      {kyc && uploadable && !showUpload ? (
        <div>
          <button type="button" className="ghost" onClick={() => setShowUpload(true)}>Add or replace documents</button>
        </div>
      ) : null}

      {showUpload && uploadable ? (
        <form className="dd-subpanel" onSubmit={upload}>
          <h4 className="dd-subhead">Upload KYC documents</h4>
          <p className="muted">JPG, PNG, WEBP or PDF up to 8 MB. Self-drive needs a driving licence, ID card front and back, and a selfie.</p>
          <div className="dd-form-grid">
            {SLOTS.map((kind) => (
              <label key={kind}>
                {kycKindLabel(kind)}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => setFiles((f) => ({ ...f, [kind]: e.target.files?.[0] || null }))}
                />
              </label>
            ))}
            <label>
              Driving licence expiry
              <input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
            </label>
          </div>
          <div className="row">
            <button type="submit" disabled={busy || (!hasFiles && !(expiryChanged && kyc))}>{busy ? "Uploading…" : "Save documents"}</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => setShowUpload(false)}>Cancel</button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
