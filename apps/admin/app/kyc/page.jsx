"use client";
import { Fragment, useEffect, useState } from "react";
import { api } from "../../lib/api";
import ImageLightbox from "../../components/ImageLightbox";

const FILTERS = ["ALL", "SUBMITTED", "UNDER_REVIEW", "APPROVED", "REJECTED", "NOT_STARTED"];

const DOC_ORDER = [
  "DL",
  "AADHAAR_FRONT",
  "AADHAAR_BACK",
  "AADHAAR",
  "PAN",
  "SELFIE",
  "ADDRESS",
];

/** Display labels — never show Aadhaar / Adhar / Adhaar in the admin UI. */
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

function sortDocs(docs) {
  return [...(docs || [])].sort((a, b) => {
    const ai = DOC_ORDER.indexOf(String(a.kind || "").toUpperCase());
    const bi = DOC_ORDER.indexOf(String(b.kind || "").toUpperCase());
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
}

function duplicateKinds(docs) {
  const byUrl = new Map();
  for (const doc of docs || []) {
    const url = String(doc.url || "").split("?")[0];
    if (!url) continue;
    if (!byUrl.has(url)) byUrl.set(url, []);
    byUrl.get(url).push(doc.kind);
  }
  return [...byUrl.values()].filter((kinds) => kinds.length > 1);
}

export default function KycPage() {
  const [rows, setRows] = useState([]);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("ALL");
  const [openId, setOpenId] = useState("");
  const [rejectFor, setRejectFor] = useState(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null);

  function load() {
    const q = status === "ALL" ? "" : `?status=${status}`;
    api(`/v1/admin/kyc${q}`).then(setRows).catch((e) => setError(e.message));
  }
  useEffect(load, [status]);

  async function decide(id, next, notes) {
    setBusy(true);
    setError("");
    try {
      await api(`/v1/admin/kyc/${id}/decision`, { method: "POST", body: { status: next, notes } });
      setRejectFor(null);
      setReason("");
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function review(id) {
    try {
      await api(`/v1/admin/kyc/${id}/review`, { method: "POST", body: {} });
      load();
    } catch (e) {
      setError(e.message);
    }
  }

  async function reset(id) {
    try {
      await api(`/v1/admin/kyc/${id}/reset`, { method: "POST", body: {} });
      load();
    } catch (e) {
      setError(e.message);
    }
  }

  async function reupload(id, documentId, kind) {
    const label = kindLabel(kind);
    const notes = window.prompt(`Ask customer to re-upload ${label}?`, `Please re-upload ${label}`) || "";
    if (!notes.trim()) return;
    try {
      await api(`/v1/admin/kyc/${id}/request-reupload`, {
        method: "POST",
        body: { documentId, kind, notes },
      });
      load();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div>
      <h2>KYC</h2>
      <p className="muted">SUPPORT and SUPER_ADMIN can decide. SALES can view the queue.</p>
      {error && <p className="err">{error}</p>}
      <div className="row" style={{ marginBottom: 12 }}>
        {FILTERS.map((s) => (
          <button key={s} className={status === s ? "" : "ghost"} onClick={() => setStatus(s)}>
            {s.replace(/_/g, " ")}
          </button>
        ))}
      </div>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Customer</th>
              <th>Status</th>
              <th>Booking</th>
              <th>DL</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((k) => {
              const docs = sortDocs(k.documents);
              const dupes = duplicateKinds(docs);
              return (
              <Fragment key={k.id}>
                <tr>
                  <td>
                    {k.user?.email}
                    {k.aadhaarLast4 ? <div className="muted">ID ****{k.aadhaarLast4}</div> : null}
                  </td>
                  <td>{k.status}</td>
                  <td>{k.booking?.publicId || "—"}</td>
                  <td>
                    {k.dlExpiresOn ? new Date(k.dlExpiresOn).toLocaleDateString("en-IN") : "—"}
                    {k.dlExpired ? <div className="err">Expired</div> : null}
                    {k.dlMissesDropOff ? <div className="err">Before drop-off</div> : null}
                    {k.dlExpiring && !k.dlExpired ? <div className="muted">Expires in 30 days</div> : null}
                  </td>
                  <td className="row">
                    <button className="ghost" onClick={() => setOpenId(openId === k.id ? "" : k.id)}>
                      {openId === k.id ? "Hide" : "Docs"}
                    </button>
                    {k.status === "SUBMITTED" && (
                      <button className="ghost" onClick={() => review(k.id)} disabled={busy}>
                        Review
                      </button>
                    )}
                    <button onClick={() => decide(k.id, "APPROVED")} disabled={busy}>
                      Approve
                    </button>
                    <button className="danger" onClick={() => { setRejectFor(k.id); setReason(k.notes || ""); }} disabled={busy}>
                      Reject
                    </button>
                    <button className="ghost" onClick={() => reset(k.id)} disabled={busy}>
                      Reset
                    </button>
                  </td>
                </tr>
                {openId === k.id && (
                  <tr key={`${k.id}-docs`}>
                    <td colSpan={5}>
                      <div className="stack">
                        {k.notes && <p className="muted">{k.notes}</p>}
                        {dupes.length > 0 && (
                          <p className="err">
                            Same file used for multiple slots:{" "}
                            {dupes.map((kinds) => kinds.map(kindLabel).join(" + ")).join("; ")}.
                            Request a re-upload for the ID card sides if a driving licence was attached by mistake.
                          </p>
                        )}
                        {docs.length === 0 && <p className="muted">No files attached.</p>}
                        {docs.map((doc) => (
                          <div key={doc.id} className="row" style={{ alignItems: "flex-start" }}>
                            <div style={{ minWidth: 140 }}>
                              <strong>{kindLabel(doc.kind)}</strong>
                              <div className="muted">{doc.status}</div>
                            </div>
                            {doc.url && (
                              <a href={doc.url} target="_blank" rel="noreferrer">
                                Open
                              </a>
                            )}
                            {/\.(png|jpe?g|webp)(\?|$)/i.test(doc.url || "") || String(doc.mimeType || "").startsWith("image/") ? (
                              <button
                                type="button"
                                className="ghost"
                                style={{ padding: 0 }}
                                onClick={() => setPreview({ src: doc.url, alt: kindLabel(doc.kind) })}
                              >
                                <img src={doc.url} alt={kindLabel(doc.kind)} className="kyc-thumb" />
                              </button>
                            ) : null}
                            <button className="ghost" onClick={() => reupload(k.id, doc.id, doc.kind)}>
                              Request re-upload
                            </button>
                          </div>
                        ))}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="muted">No KYC cases.</p>}
      </div>

      {rejectFor && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>Reject KYC</h3>
          <label>
            Reason (required)
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="row">
            <button className="danger" disabled={busy || !reason.trim()} onClick={() => decide(rejectFor, "REJECTED", reason)}>
              Confirm reject
            </button>
            <button className="ghost" onClick={() => setRejectFor(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <ImageLightbox
        open={Boolean(preview?.src)}
        src={preview?.src}
        alt={preview?.alt}
        onClose={() => setPreview(null)}
      />
    </div>
  );
}
