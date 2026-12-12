"use client";

import { useMemo, useState } from "react";
import Modal from "./Modal";
import ImageLightbox from "./ImageLightbox";
import CustomerDetailsModal from "./CustomerDetailsModal";

function kindLabel(kind) {
  const key = String(kind || "").trim().toUpperCase();
  switch (key) {
    case "AADHAAR":
      return "ID card";
    case "AADHAAR_FRONT":
    case "AADHAR_FRONT":
      return "ID card front";
    case "AADHAAR_BACK":
    case "AADHAR_BACK":
      return "ID card back";
    case "DL":
      return "Driving licence";
    case "PAN":
      return "PAN";
    case "SELFIE":
      return "Selfie with ID";
    case "ADDRESS":
      return "Address proof";
    default:
      return key.replace(/_/g, " ") || "Document";
  }
}

function rupees(paise) {
  return `₹${((paise || 0) / 100).toLocaleString("en-IN")}`;
}

export default function BookingTaskPanel({ booking }) {
  const [customerOpen, setCustomerOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [agreeOpen, setAgreeOpen] = useState(false);
  const [preview, setPreview] = useState(null);

  const checklist = useMemo(() => {
    if (!booking) return [];
    const payments = booking.payments || [];
    const paid = payments.some((p) => p.status === "SUCCESS");
    const kyc = booking.kycCase;
    const kycOk = kyc?.status === "APPROVED";
    const agreements = booking.agreements || [];
    const signed = agreements.some((a) => a.status === "SIGNED" || a.status === "WAIVED");
    const needsDriver = booking.rentalType !== "SELF_DRIVE";
    const vehicleOk = Boolean(booking.vehicleId || booking.vehicle?.id);
    const driverOk = Boolean(booking.driverAssignment?.driverId || booking.driverAssignment?.driver?.id);
    const handover = (booking.inspections || []).some((i) => i.type === "HANDOVER");
    const ret = (booking.inspections || []).some((i) => i.type === "RETURN");
    const done = ["COMPLETED", "CANCELLED", "NO_SHOW"].includes(booking.status);

    return [
      { ok: paid || booking.status === "CONFIRMED" || done, label: "Payment", detail: paid ? "Paid" : "Pending" },
      {
        ok: booking.rentalType !== "SELF_DRIVE" || kycOk || done,
        label: "KYC",
        detail: booking.rentalType === "SELF_DRIVE" ? kyc?.status?.replace(/_/g, " ") || "Not started" : "Skip",
      },
      {
        ok: booking.rentalType !== "SELF_DRIVE" || signed || done,
        label: "Agreement",
        detail: signed ? "Done" : agreements[0]?.status?.replace(/_/g, " ") || "Pending",
      },
      { ok: vehicleOk, label: "Vehicle", detail: booking.vehicle?.registration || "Assign" },
      {
        ok: !needsDriver || driverOk || done,
        label: "Driver",
        detail: needsDriver ? booking.driverAssignment?.driver?.fullName || "Assign" : "Self-drive",
      },
      { ok: handover || done, label: "Handover", detail: handover ? "Done" : "Pending" },
      { ok: ret || done, label: "Return", detail: ret ? "Done" : "Pending" },
    ];
  }, [booking]);

  const docs = booking?.kycCase?.documents || [];
  const doneCount = checklist.filter((c) => c.ok).length;
  const nextStep = checklist.find((c) => !c.ok);
  const progress = checklist.length ? Math.round((doneCount / checklist.length) * 100) : 0;

  if (!booking) return null;

  return (
    <>
      <section className="bd-progress card">
        <div className="bd-progress-top">
          <div>
            <p className="bd-kicker">Trip checklist</p>
            <h3 className="bd-progress-title">
              {nextStep ? (
                <>
                  Next: <span>{nextStep.label}</span>
                </>
              ) : (
                "All steps complete"
              )}
            </h3>
            <p className="muted bd-progress-sub">
              {doneCount} of {checklist.length} done
              {nextStep?.detail ? ` · ${nextStep.detail}` : ""}
            </p>
          </div>
          <div className="bd-progress-ring" style={{ "--p": `${progress}%` }} aria-label={`${progress}% complete`}>
            <span>{progress}%</span>
          </div>
        </div>

        <ol className="bd-steps">
          {checklist.map((item, i) => (
            <li key={item.label} className={`bd-step${item.ok ? " is-done" : ""}${!item.ok && item === nextStep ? " is-next" : ""}`}>
              <span className="bd-step-index">{item.ok ? "✓" : i + 1}</span>
              <span className="bd-step-label">{item.label}</span>
              <span className="bd-step-detail">{item.detail}</span>
            </li>
          ))}
        </ol>

        <div className="bd-quick-actions">
          <button type="button" className="bd-chip" onClick={() => setCustomerOpen(true)} disabled={!booking.user?.id}>
            Customer
          </button>
          <button type="button" className="bd-chip" onClick={() => setDocsOpen(true)}>
            KYC docs
          </button>
          <button type="button" className="bd-chip" onClick={() => setPayOpen(true)}>
            Payments
          </button>
          <button type="button" className="bd-chip" onClick={() => setAgreeOpen(true)}>
            Agreement
          </button>
        </div>
      </section>

      <CustomerDetailsModal
        open={customerOpen}
        userId={booking.user?.id}
        onClose={() => setCustomerOpen(false)}
      />

      <Modal open={docsOpen} title="KYC documents" onClose={() => setDocsOpen(false)} wide>
        {!booking.kycCase ? (
          <p className="muted">No KYC case on this booking yet.</p>
        ) : (
          <div className="stack">
            <p>
              Status: <strong>{booking.kycCase.status}</strong>
              {booking.kycCase.aadhaarLast4 ? (
                <span className="muted"> · ID ****{booking.kycCase.aadhaarLast4}</span>
              ) : null}
            </p>
            {docs.length === 0 && <p className="muted">No files attached.</p>}
            <div className="dd-doc-grid">
              {docs.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  className="dd-doc-tile"
                  onClick={() => doc.url && setPreview({ src: doc.url, alt: kindLabel(doc.kind) })}
                >
                  {doc.url ? (
                    <img src={doc.url} alt={kindLabel(doc.kind)} />
                  ) : (
                    <span className="muted">No preview</span>
                  )}
                  <strong>{kindLabel(doc.kind)}</strong>
                  <span className="muted">{doc.status}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </Modal>

      <Modal open={payOpen} title="Payments" onClose={() => setPayOpen(false)}>
        {(booking.payments || []).length === 0 && <p className="muted">No payments yet.</p>}
        <ul className="dd-checklist">
          {(booking.payments || []).map((p) => (
            <li key={p.id}>
              <strong>{p.kind}</strong> · {p.status} · {rupees(p.amountPaise)}
            </li>
          ))}
        </ul>
        <p className="muted">
          Hire {rupees(booking.amountPaise)} · Token {rupees(booking.tokenPaise)} · Deposit{" "}
          {rupees(booking.depositPaise)}
        </p>
      </Modal>

      <Modal open={agreeOpen} title="Agreements" onClose={() => setAgreeOpen(false)}>
        {(booking.agreements || []).length === 0 && <p className="muted">No agreement generated yet.</p>}
        {(booking.agreements || []).map((a) => (
          <p key={a.id}>
            <strong>{a.status}</strong>
            {a.pdfUrl ? (
              <>
                {" "}
                ·{" "}
                <a href={a.pdfUrl} target="_blank" rel="noreferrer">
                  PDF
                </a>
              </>
            ) : null}
          </p>
        ))}
      </Modal>

      <ImageLightbox
        open={Boolean(preview?.src)}
        src={preview?.src}
        alt={preview?.alt}
        onClose={() => setPreview(null)}
      />
    </>
  );
}
