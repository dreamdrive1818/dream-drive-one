"use client";

import { useState } from "react";
import { api } from "../lib/api";
import { dateOnly, dateTime, duplicateKycKinds, isPdf, kycKindLabel, label, sortKycDocs } from "../lib/format";
import { notify } from "../lib/toast";
import { useCan } from "../lib/use-roles";
import ImageLightbox from "./ImageLightbox";
import { ConfirmModal } from "./Modal";

const HISTORY = {
  "kyc.approved": "Approved",
  "kyc.rejected": "Rejected",
  "kyc.review": "Started review",
  "kyc.reset": "Reset",
  "kyc.request_reupload": "Requested re-upload",
  "kyc.staff_upload": "Uploaded documents",
  "kyc.link": "Linked to booking",
};

export function KycPill({ status }) {
  return <span className={`status-pill status-${status}`}>{label(status)}</span>;
}

/** Full KYC review surface: documents, reviewer, and every decision action. */
export default function KycReview({ kyc, history = [], onChanged, beforeAction }) {
  const can = useCan();
  const canDecide = can("SUPPORT");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [reason, setReason] = useState("");

  if (!kyc) return null;
  const docs = sortKycDocs(kyc.documents);
  const dupes = duplicateKycKinds(docs);
  const decided = kyc.status === "APPROVED";

  async function run(path, body, message) {
    setBusy(true);
    try {
      const id = beforeAction ? (await beforeAction()) || kyc.id : kyc.id;
      await api(`/v1/admin/kyc/${id}/${path}`, { method: "POST", body });
      setDialog(null);
      setReason("");
      await onChanged?.();
      notify.success(message);
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }

  function ask(kind, doc) {
    setDialog({ kind, doc });
    setReason(kind === "reupload" ? `Please re-upload your ${kycKindLabel(doc.kind).toLowerCase()}` : "");
  }

  function confirm() {
    if (dialog.kind === "reject") return run("decision", { status: "REJECTED", notes: reason }, "KYC rejected and customer notified");
    if (dialog.kind === "reupload") {
      return run("request-reupload", { documentId: dialog.doc.id, kind: dialog.doc.kind, notes: reason }, "Re-upload requested");
    }
    if (dialog.kind === "reset") return run("reset", { notes: reason || undefined }, "KYC reset");
    return run("decision", { status: "APPROVED", notes: reason || undefined }, "KYC approved");
  }

  const titles = {
    approve: "Approve KYC",
    reject: "Reject KYC",
    reupload: `Request new ${dialog?.doc ? kycKindLabel(dialog.doc.kind).toLowerCase() : "document"}`,
    reset: "Reset KYC",
  };
  const needsReason = dialog?.kind === "reject" || dialog?.kind === "reupload";

  return (
    <div className="kyc-review">
      <div className="kyc-review-head">
        <div className="row">
          <KycPill status={kyc.status} />
          <span className="muted">Submitted {dateTime(kyc.createdAt)}</span>
        </div>
        {canDecide ? (
          <div className="row">
            {["SUBMITTED", "REJECTED"].includes(kyc.status) ? (
              <button type="button" className="ghost" disabled={busy} onClick={() => run("review", {}, "Marked as under review")}>
                Start review
              </button>
            ) : null}
            {!decided ? (
              <button type="button" disabled={busy || !docs.length || kyc.dlMissesDropOff} onClick={() => ask("approve")}>
                Approve
              </button>
            ) : null}
            {kyc.status !== "REJECTED" ? (
              <button type="button" className="danger" disabled={busy} onClick={() => ask("reject")}>Reject</button>
            ) : null}
            {kyc.status !== "NOT_STARTED" ? (
              <button type="button" className="ghost" disabled={busy} onClick={() => ask("reset")}>Reset</button>
            ) : null}
          </div>
        ) : (
          <span className="muted">Only Support or a Super admin can approve KYC.</span>
        )}
      </div>

      <div className="dd-facts">
        <div>
          <span>{kyc.status === "APPROVED" ? "Approved by" : kyc.status === "REJECTED" ? "Rejected by" : "Reviewer"}</span>
          <b>{kyc.reviewedBy?.name || "Not reviewed yet"}</b>
          {kyc.reviewedAt ? <small className="muted">{dateTime(kyc.reviewedAt)}</small> : null}
        </div>
        <div>
          <span>Licence expiry</span>
          <b className={kyc.dlExpired || kyc.dlMissesDropOff ? "err" : ""}>{kyc.dlExpiresOn ? dateOnly(kyc.dlExpiresOn) : "Not provided"}</b>
          {kyc.dlExpired ? <small className="err">Expired</small> : kyc.dlMissesDropOff ? <small className="err">Expires before drop-off</small> : kyc.dlExpiring ? <small className="warn-text">Expires within 30 days</small> : null}
        </div>
        <div><span>ID card</span><b>{kyc.aadhaarLast4 ? `•••• ${kyc.aadhaarLast4}` : "—"}</b></div>
        <div><span>PAN</span><b>{kyc.panLast4 ? `•••• ${kyc.panLast4}` : "—"}</b></div>
        <div><span>Valid until</span><b>{kyc.validUntil ? dateOnly(kyc.validUntil) : "—"}</b></div>
      </div>

      {kyc.notes ? <p className={`dd-note${kyc.status === "REJECTED" ? " is-danger" : ""}`}>{kyc.notes}</p> : null}
      {dupes.length ? (
        <p className="dd-note is-danger">
          The same file was used for {dupes.map((kinds) => kinds.map(kycKindLabel).join(" and ")).join("; ")}. Ask for the correct document.
        </p>
      ) : null}

      {docs.length === 0 ? <p className="muted">No documents attached.</p> : null}
      <div className="kyc-docs">
        {docs.map((doc) => (
          <div key={doc.id} className={`kyc-doc${doc.status === "NEEDS_REUPLOAD" ? " is-flagged" : ""}`}>
            {isPdf(doc) ? (
              <a className="kyc-doc-media is-pdf" href={doc.url} target="_blank" rel="noreferrer">PDF · Open</a>
            ) : (
              <button type="button" className="kyc-doc-media" onClick={() => setPreview({ src: doc.url, alt: kycKindLabel(doc.kind) })}>
                <img src={doc.url} alt={kycKindLabel(doc.kind)} loading="lazy" />
              </button>
            )}
            <div className="kyc-doc-body">
              <b>{kycKindLabel(doc.kind)}</b>
              <span className="muted">{label(doc.status)}</span>
              {doc.notes ? <span className="err">{doc.notes}</span> : null}
              <div className="row">
                <a href={doc.url} target="_blank" rel="noreferrer" className="link-btn">Open</a>
                {canDecide && !decided ? (
                  <button type="button" className="link-btn" disabled={busy} onClick={() => ask("reupload", doc)}>Request re-upload</button>
                ) : null}
              </div>
            </div>
          </div>
        ))}
      </div>

      {history.length ? (
        <div>
          <h4 className="dd-subhead">Review history</h4>
          <div className="dd-list">
            {history.map((h) => (
              <div key={h.id} className="dd-list-row">
                <span><b>{HISTORY[h.action] || label(h.action.replace(/\./g, "_"))}</b> by {h.actor}{h.notes ? <span className="muted"> · {h.notes}</span> : null}</span>
                <span className="muted">{dateTime(h.at)}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <ConfirmModal
        open={Boolean(dialog)}
        title={dialog ? titles[dialog.kind] : ""}
        confirmLabel={dialog ? titles[dialog.kind] : ""}
        danger={dialog?.kind === "reject" || dialog?.kind === "reset"}
        busy={busy}
        disabled={needsReason && !reason.trim()}
        onConfirm={confirm}
        onClose={() => setDialog(null)}
      >
        {dialog?.kind === "approve" ? <p className="muted">The booking will move to the agreement step and a draft agreement will be prepared.</p> : null}
        {dialog?.kind === "reset" ? <p className="muted">The customer will need to submit their documents again.</p> : null}
        <label>
          {needsReason ? "Reason sent to the customer" : "Note (optional)"}
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </label>
      </ConfirmModal>

      <ImageLightbox open={Boolean(preview?.src)} src={preview?.src} alt={preview?.alt} onClose={() => setPreview(null)} />
    </div>
  );
}
