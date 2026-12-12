"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faIdCard,
  faAddressCard,
  faCamera,
  faFileLines,
  faCloudArrowUp,
  faCheck,
  faArrowRight,
  faEye,
} from "@fortawesome/free-solid-svg-icons";
import { api } from "../../api";
import { useAuth } from "../../AuthContext";
import { formatDay, prettyStatus, statusTone } from "./format";

const KINDS = [
  {
    kind: "DL",
    label: "Driving licence",
    accept: ".pdf,.jpg,.jpeg,.png,.webp",
    required: true,
    icon: faIdCard,
    capture: "environment",
  },
  {
    kind: "AADHAAR_FRONT",
    label: "ID card front",
    accept: ".pdf,.jpg,.jpeg,.png,.webp",
    required: true,
    icon: faAddressCard,
    capture: "environment",
  },
  {
    kind: "AADHAAR_BACK",
    label: "ID card back",
    accept: ".pdf,.jpg,.jpeg,.png,.webp",
    required: true,
    icon: faAddressCard,
    capture: "environment",
  },
  {
    kind: "PAN",
    label: "PAN",
    accept: ".pdf,.jpg,.jpeg,.png,.webp",
    required: false,
    icon: faIdCard,
    capture: "environment",
  },
  {
    kind: "SELFIE",
    label: "Selfie with ID",
    accept: ".jpg,.jpeg,.png,.webp",
    required: true,
    icon: faCamera,
    capture: "user",
  },
  {
    kind: "ADDRESS",
    label: "Address proof",
    accept: ".pdf,.jpg,.jpeg,.png,.webp",
    required: false,
    icon: faFileLines,
    capture: "environment",
  },
];

function kindLabel(kind) {
  const key = String(kind || "").trim().toUpperCase();
  if (key === "AADHAAR") return "ID card";
  if (key === "AADHAAR_FRONT" || key === "AADHAR_FRONT") return "ID card front";
  if (key === "AADHAAR_BACK" || key === "AADHAR_BACK") return "ID card back";
  return KINDS.find((item) => item.kind === key)?.label || key.replace(/_/g, " ") || "Document";
}

function isPdf(mime, name = "", url = "") {
  return (
    mime === "application/pdf" ||
    /\.pdf(\?|$)/i.test(name) ||
    /\.pdf(\?|$)/i.test(url) ||
    /cloudinary\.com\/[^/]+\/raw\/upload\//i.test(url)
  );
}

function isImage(mime, name = "", url = "") {
  if (Boolean(mime?.startsWith("image/"))) return true;
  if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(name)) return true;
  if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(url)) return true;
  // Cloudinary image-pipeline URLs (may not end with an extension)
  if (
    /cloudinary\.com\/[^/]+\/image\/upload\//i.test(url) &&
    !isPdf(mime, name, url)
  )
    return true;
  return false;
}

export default function AccountKyc() {
  const { user, refresh } = useAuth();
  const [params] = useSearchParams();
  const bookingRef = params.get("booking") || "";
  const [payload, setPayload] = useState({
    cases: [],
    reusable: false,
    kycValidUntil: null,
    kycStatus: "NOT_STARTED",
  });
  const [files, setFiles] = useState({});
  const [aadhaarNumber, setAadhaarNumber] = useState("");
  const [panNumber, setPanNumber] = useState("");
  const [dlExpiresOn, setDlExpiresOn] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);
  const [reviewCase, setReviewCase] = useState(null);
  const localUrls = useRef({});

  const cases = payload.cases || [];
  const latest = cases[0];
  const needs = useMemo(() => {
    const docs = latest?.documents || [];
    return docs.filter((d) => d.status === "NEEDS_REUPLOAD").map((d) => d.kind);
  }, [latest]);

  function load() {
    api("/v1/me/documents")
      .then((data) => {
        const list = Array.isArray(data.kyc) ? data.kyc : data.kyc?.cases || data.cases || [];
        setPayload({
          cases: list,
          reusable: Boolean(data.reusable),
          kycValidUntil: data.kycValidUntil,
          kycStatus: data.kycStatus || user?.kycStatus,
        });
      })
      .catch((e) => setError(e.message));
  }

  useEffect(load, []);

  useEffect(() => {
    const urls = localUrls.current;
    return () => {
      Object.values(urls).forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  function rememberFile(kind, list) {
    const file = list?.[0];
    if (localUrls.current[kind]) {
      URL.revokeObjectURL(localUrls.current[kind]);
      delete localUrls.current[kind];
    }
    if (file) localUrls.current[kind] = URL.createObjectURL(file);
    setFiles((prev) => ({ ...prev, [kind]: file || undefined }));
  }

  function openPreview({ title, kind, file, url, mimeType, name }) {
    if (file) {
      const local = localUrls.current[kind] || URL.createObjectURL(file);
      setPreview({
        title,
        url: local,
        mime: file.type,
        name: file.name,
      });
      return;
    }
    if (url) {
      setPreview({ title, url, mime: mimeType || "", name: name || url });
    }
  }

  async function uploadOne(kind, file) {
    const body = new FormData();
    body.append("kind", kind);
    body.append("file", file);
    return api("/v1/kyc/uploads", { method: "POST", body });
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const documents = [];
      for (const item of KINDS) {
        const file = files[item.kind];
        if (!file) continue;
        const uploaded = await uploadOne(item.kind, file);
        documents.push({
          kind: uploaded.kind || item.kind,
          url: uploaded.url,
          publicId: uploaded.publicId,
          mimeType: uploaded.mimeType || file.type,
          bytes: uploaded.bytes || file.size,
        });
      }
      if (needs.length && needs.some((kind) => !documents.find((d) => d.kind === kind))) {
        throw new Error(`Please re-upload: ${needs.map(kindLabel).join(", ")}`);
      }
      const saved = latest?.documents || [];
      const hasSide = (kind) =>
        documents.some((d) => d.kind === kind) ||
        saved.some((d) => d.kind === kind && d.status !== "NEEDS_REUPLOAD");
      const hasLegacyAadhaar = saved.some(
        (d) => d.kind === "AADHAAR" && d.status !== "NEEDS_REUPLOAD"
      );
      if (
        !hasLegacyAadhaar &&
        !(hasSide("AADHAAR_FRONT") && hasSide("AADHAAR_BACK"))
      ) {
        throw new Error("Upload both the front and the back of your ID card.");
      }
      const result = await api("/v1/kyc/submit", {
        method: "POST",
        body: {
          bookingId: bookingRef || undefined,
          documents,
          aadhaarNumber: aadhaarNumber.replace(/\s+/g, "") || undefined,
          panNumber: panNumber.trim() || undefined,
          dlExpiresOn: dlExpiresOn || undefined,
        },
      });
      setMessage(
        result.status === "APPROVED"
          ? "Approved KYC reused for this booking. You can sign the agreement next."
          : "KYC submitted. Our team will review it."
      );
      setFiles({});
      Object.keys(localUrls.current).forEach((kind) => {
        URL.revokeObjectURL(localUrls.current[kind]);
        delete localUrls.current[kind];
      });
      setAadhaarNumber("");
      setPanNumber("");
      await refresh();
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const locked = payload.reusable && !needs.length && latest?.status === "APPROVED";
  const rejected = latest?.status === "REJECTED";
  const status = payload.kycStatus || user?.kycStatus;

  return (
    <>
      <header className="account-header">
        <p className="account-eyebrow">Verification</p>
        <h1>KYC</h1>
        <p className="account-lead">
          {bookingRef
            ? `Token received for ${bookingRef}. Upload your licence and ID to finish this booking.`
            : "Upload your IDs once — we reuse approved KYC for future self-drive trips."}
        </p>
      </header>

      <div className="kyc-status-bar">
        <span className="kyc-status-label">Current status</span>
        <span className={`account-pill ${statusTone(status)}`}>{prettyStatus(status)}</span>
        {payload.kycValidUntil && (
          <span className="kyc-status-meta">Valid until {formatDay(payload.kycValidUntil)}</span>
        )}
      </div>

      {error && <p className="account-msg err">{error}</p>}
      {rejected && latest?.notes && (
        <p className="account-msg err">
          Rejected: {latest.notes}. Re-upload the requested documents.
        </p>
      )}
      {needs.length > 0 && (
        <p className="account-msg err">
          Re-upload required: {needs.map(kindLabel).join(", ")}
        </p>
      )}

      {locked ? (
        <div className="account-card">
          <h2>Approved</h2>
          <p className="account-hint">
            This KYC can be reused for 12 months unless a document expires. Self-drive
            bookings skip a new upload when the driving licence still covers drop-off.
          </p>
          <ul className="kyc-approved-meta">
            {latest?.aadhaarLast4 && <li>ID card ending {latest.aadhaarLast4}</li>}
            {latest?.panLast4 && <li>PAN ending {latest.panLast4}</li>}
            {latest?.dlExpiresOn && <li>DL expires {formatDay(latest.dlExpiresOn)}</li>}
          </ul>
          {(latest?.documents || []).some((d) => d.url) && (
            <div className="kyc-approved-docs">
              {(latest.documents || [])
                .filter((d) => d.url)
                .map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className="kyc-preview-chip"
                    onClick={() =>
                      openPreview({
                        title: kindLabel(d.kind),
                        url: d.url,
                        mimeType: d.mimeType,
                        name: d.url,
                      })
                    }
                  >
                    <FontAwesomeIcon icon={faEye} />
                    View {kindLabel(d.kind)}
                  </button>
                ))}
            </div>
          )}
          <p className="account-hint">
            Need to replace a file? Contact support to reset KYC.
          </p>
          {message && (
            <p className="account-msg ok" role="status">
              {message}
            </p>
          )}
        </div>
      ) : (
        <div className="account-card">
          <h2>{rejected ? "Re-submit documents" : "Submit documents"}</h2>
          <p className="account-hint">
            PDF, JPG, PNG or WebP · max 8 MB. Use Camera for a new photo, or Upload to
            pick one from your phone. Tap a file name to preview the photo or PDF.
            Your government ID card needs the front and the back. Numbers are hashed;
            we only keep the last 4 digits.
          </p>
          <form onSubmit={submit}>
            <div className="kyc-grid">
              {KINDS.map((item) => {
                const must = needs.includes(item.kind) || (item.required && !needs.length);
                const current = (latest?.documents || []).find((d) => d.kind === item.kind);
                const selected = files[item.kind];
                const cameraId = `kyc-camera-${item.kind}`;
                const fileId = `kyc-file-${item.kind}`;
                const canPreview = Boolean(selected || current?.url);
                return (
                  <div
                    key={item.kind}
                    className={`kyc-drop ${needs.includes(item.kind) ? "needs" : ""} ${
                      selected || current ? "has-file" : ""
                    } ${canPreview ? "has-preview" : ""}`}
                    onClick={(e) => {
                      if (e.target.closest(".kyc-action")) return;
                      if (!canPreview) return;
                      openPreview({
                        title: item.label,
                        kind: item.kind,
                        file: selected,
                        url: current?.url,
                        mimeType: selected?.type || current?.mimeType,
                        name: selected?.name || current?.url,
                      });
                    }}
                  >
                    <span className="kyc-drop-icon" aria-hidden="true">
                      <FontAwesomeIcon icon={selected || current ? faCheck : item.icon} />
                    </span>
                    <strong>
                      {item.label}
                      {must ? " *" : ""}
                    </strong>
                    {canPreview ? (
                      <button
                        type="button"
                        className="kyc-drop-file kyc-drop-file--preview"
                        onClick={(e) => {
                          e.stopPropagation();
                          openPreview({
                            title: item.label,
                            kind: item.kind,
                            file: selected,
                            url: current?.url,
                            mimeType: selected?.type || current?.mimeType,
                            name: selected?.name || current?.url,
                          });
                        }}
                      >
                        <FontAwesomeIcon icon={faEye} />
                        {selected?.name || `${prettyStatus(current.status)} on file`}
                        <span>Tap to preview</span>
                      </button>
                    ) : (
                      <span className="kyc-drop-file">No photo yet</span>
                    )}
                    <div className="kyc-drop-actions">
                      <label htmlFor={cameraId} className="kyc-action">
                        <FontAwesomeIcon icon={faCamera} />
                        Camera
                      </label>
                      <label htmlFor={fileId} className="kyc-action">
                        <FontAwesomeIcon icon={faCloudArrowUp} />
                        Upload
                      </label>
                    </div>
                    <input
                      id={cameraId}
                      className="kyc-file-input"
                      type="file"
                      accept="image/*"
                      capture={item.capture}
                      onChange={(e) => rememberFile(item.kind, e.target.files)}
                    />
                    <input
                      id={fileId}
                      className="kyc-file-input"
                      type="file"
                      accept={item.accept}
                      onChange={(e) => rememberFile(item.kind, e.target.files)}
                    />
                  </div>
                );
              })}
            </div>

            <div className="kyc-fields">
              <div className="account-field">
                <label htmlFor="aadhaar">ID number</label>
                <input
                  id="aadhaar"
                  inputMode="numeric"
                  autoComplete="off"
                  value={aadhaarNumber}
                  onChange={(e) => setAadhaarNumber(e.target.value)}
                  placeholder={
                    latest?.aadhaarLast4
                      ? `Saved ending ${latest.aadhaarLast4}`
                      : "12 digits on your ID card"
                  }
                />
              </div>
              <div className="account-field">
                <label htmlFor="pan">PAN</label>
                <input
                  id="pan"
                  autoComplete="off"
                  value={panNumber}
                  onChange={(e) => setPanNumber(e.target.value.toUpperCase())}
                  placeholder={
                    latest?.panLast4 ? `Saved ending ${latest.panLast4}` : "ABCDE1234F"
                  }
                />
              </div>
              <div className="account-field">
                <label htmlFor="dlExpiry">Driving licence expiry</label>
                <input
                  id="dlExpiry"
                  type="date"
                  value={dlExpiresOn}
                  onChange={(e) => setDlExpiresOn(e.target.value)}
                  required={!latest?.dlExpiresOn}
                />
              </div>
            </div>

            <button className="account-btn" type="submit" disabled={busy}>
              {busy ? "Uploading…" : "Submit for review"}
              {!busy && <FontAwesomeIcon icon={faArrowRight} />}
            </button>
            {message && (
              <p className="account-msg ok" role="status">
                {message}
              </p>
            )}
          </form>
        </div>
      )}

      <div className="account-card">
        <h2>History</h2>
        {cases.length === 0 && <p className="account-empty">No KYC cases yet.</p>}
        <div className="account-list">
          {cases.map((c) => {
            const hasViewable = (c.documents || []).some((d) => d.url);
            return (
              <button
                key={c.id}
                type="button"
                className={`account-item kyc-history-row${hasViewable ? " kyc-history-row--clickable" : ""}`}
                onClick={() => hasViewable && setReviewCase(c)}
                aria-label={hasViewable ? `Review documents for ${prettyStatus(c.status)}` : undefined}
              >
                <div className="kyc-history-info">
                  <h3>{prettyStatus(c.status)}</h3>
                  <p>
                    {c.booking?.publicId ? `Booking ${c.booking.publicId}` : "Account KYC"}
                    {c.notes ? ` · ${c.notes}` : ""}
                  </p>
                  <p className="kyc-history-kinds">
                    {(c.documents || []).map((d) => kindLabel(d.kind)).join(" · ") || "No files"}
                    {c.dlExpiresOn ? ` · DL ${formatDay(c.dlExpiresOn)}` : ""}
                  </p>
                </div>
                <div className="kyc-history-right">
                  <span className={`account-pill ${statusTone(c.status)}`}>
                    {prettyStatus(c.status)}
                  </span>
                  {hasViewable && (
                    <span className="kyc-history-hint">
                      <FontAwesomeIcon icon={faEye} /> Review docs
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
        <p className="account-hint" style={{ marginTop: 12 }}>
          After approval, open the booking to sign the agreement.{" "}
          <Link to="/account/bookings">My bookings</Link>
        </p>
      </div>
      {reviewCase && (
        <KycCaseReviewModal
          kycCase={reviewCase}
          onClose={() => setReviewCase(null)}
          onPreview={(doc) => {
            openPreview({
              title: kindLabel(doc.kind),
              url: doc.url,
              mimeType: doc.mimeType,
              name: doc.url,
            });
          }}
        />
      )}
      {preview && <KycPreviewModal preview={preview} onClose={() => setPreview(null)} />}
    </>
  );
}

function KycCaseReviewModal({ kycCase, onClose, onPreview }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      if (document.querySelectorAll(".kyc-preview-modal").length > 1) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  if (typeof document === "undefined" || !kycCase) return null;

  const docs = Array.isArray(kycCase.documents) ? kycCase.documents : [];
  const title = kycCase.booking?.publicId
    ? `Booking ${kycCase.booking.publicId}`
    : "Account KYC";

  return createPortal(
    <div
      className="kyc-preview-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kyc-case-review-title"
    >
      <button
        type="button"
        className="kyc-preview-backdrop"
        aria-label="Close review"
        onClick={onClose}
      />
      <div className="kyc-preview-panel kyc-case-review-panel">
        <header className="kyc-preview-head">
          <div>
            <p className="kyc-preview-eyebrow">Submitted documents</p>
            <h2 id="kyc-case-review-title">{title}</h2>
          </div>
          <button type="button" className="kyc-preview-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <div className="kyc-case-review-meta">
          <span className={`account-pill ${statusTone(kycCase.status)}`}>
            {prettyStatus(kycCase.status)}
          </span>
          {kycCase.createdAt ? (
            <span className="kyc-case-review-meta-item">{formatDay(kycCase.createdAt)}</span>
          ) : null}
          {kycCase.dlExpiresOn ? (
            <span className="kyc-case-review-meta-item">
              DL expires {formatDay(kycCase.dlExpiresOn)}
            </span>
          ) : null}
          {kycCase.notes ? (
            <span className="kyc-case-review-meta-item kyc-case-review-notes">{kycCase.notes}</span>
          ) : null}
        </div>
        {docs.length === 0 ? (
          <p className="account-hint" style={{ padding: "1.4rem 1.5rem" }}>
            No files on this submission.
          </p>
        ) : (
          <div className="kyc-case-review-grid">
            {docs.map((doc) => {
              const label = kindLabel(doc.kind);
              const pdf = isPdf(doc.mimeType, "", doc.url || "");
              const image = !pdf && isImage(doc.mimeType, "", doc.url || "");
              const canOpen = Boolean(doc.url);
              return (
                <button
                  key={doc.id || `${doc.kind}-${label}`}
                  type="button"
                  className="kyc-case-doc-card"
                  disabled={!canOpen}
                  onClick={() => canOpen && onPreview(doc)}
                >
                  {image ? (
                    <img className="kyc-case-doc-thumb" src={doc.url} alt="" />
                  ) : (
                    <span className="kyc-case-doc-thumb kyc-case-doc-thumb--pdf">
                      {pdf ? "PDF" : "FILE"}
                    </span>
                  )}
                  <span className="kyc-case-doc-label">
                    <strong>{label}</strong>
                    <span>{canOpen ? "Tap to open" : prettyStatus(doc.status) || "Unavailable"}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

function KycPreviewModal({ preview, onClose }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  if (typeof document === "undefined") return null;

  const pdf = isPdf(preview.mime, preview.name, preview.url);
  const image = isImage(preview.mime, preview.name, preview.url);

  return createPortal(
    <div className="kyc-preview-modal" role="dialog" aria-modal="true" aria-labelledby="kyc-preview-title">
      <button type="button" className="kyc-preview-backdrop" aria-label="Close preview" onClick={onClose} />
      <div className="kyc-preview-panel">
        <header className="kyc-preview-head">
          <div>
            <p className="kyc-preview-eyebrow">Confirm document</p>
            <h2 id="kyc-preview-title">{preview.title}</h2>
          </div>
          <button type="button" className="kyc-preview-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <div className="kyc-preview-body">
          {image && <img src={preview.url} alt={preview.title} />}
          {pdf && <iframe title={preview.title} src={preview.url} />}
          {!image && !pdf && (
            <p className="account-hint">This file type cannot be previewed here.</p>
          )}
        </div>
        <a className="kyc-preview-open" href={preview.url} target="_blank" rel="noreferrer">
          Open in new tab
        </a>
      </div>
    </div>,
    document.body
  );
}
