"use client";

import { useState } from "react";
import { api, openPdf } from "../lib/api";
import { agreementLabel } from "../lib/format";
import { notify } from "../lib/toast";
import { useCan } from "../lib/use-roles";
import { ConfirmModal } from "./Modal";

export function AgreementPill({ status }) {
  return <span className={`status-pill status-${status}`}>{agreementLabel(status)}</span>;
}

export function isSigned(a) {
  return a?.status === "SIGNED" || a?.status === "WAIVED";
}

/** Shared agreement controls for the booking page and the agreements list. */
export default function AgreementActions({ agreement, onChanged, compact = false }) {
  const can = useCan();
  const [busy, setBusy] = useState("");
  const [dialog, setDialog] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState(null);
  const [reissue, setReissue] = useState(true);

  const a = agreement;
  const open = a.status === "DRAFT" || a.status === "SENT";
  const canSend = can("SUPPORT", "SALES");
  const canSign = can("SUPPORT");
  const canVoid = can();

  async function run(key, fn, message) {
    setBusy(key);
    try {
      const res = await fn();
      setDialog("");
      setText("");
      setFile(null);
      await onChanged?.();
      notify.success(typeof message === "function" ? message(res) : message);
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy("");
    }
  }

  function pdf(signed) {
    openPdf(`/v1/me/agreements/${a.id}/${signed ? "signed-pdf" : "pdf"}`).catch(notify.error);
  }

  function send() {
    run(
      "send",
      () => api(`/v1/agreements/${a.id}/send-leegality`, { method: "POST", body: {} }),
      (res) => (res?.mock ? `Agreement emailed to ${res.inviteEmail}. E-sign isn't connected, so mark it signed once you have it.` : `E-sign invite sent to ${res?.inviteEmail}`)
    );
  }

  function sign() {
    run("sign", async () => {
      let signedPdfUrl;
      if (file) {
        const body = new FormData();
        body.append("folder", "agreements");
        body.append("file", file);
        const up = await api("/v1/uploads", { method: "POST", body });
        signedPdfUrl = up.url || up.secure_url;
      }
      return api(`/v1/admin/agreements/${a.id}/mark-signed`, { method: "POST", body: { signedPdfUrl, notes: text || undefined } });
    }, "Agreement marked as signed");
  }

  function voidIt() {
    run("void", () => api(`/v1/admin/agreements/${a.id}/void`, { method: "POST", body: { reason: text, reissue } }), reissue ? "Agreement voided and a new draft created" : "Agreement voided");
  }

  function ask(kind) {
    setText("");
    setFile(null);
    setDialog(kind);
  }

  return (
    <>
      <div className="row">
        <button type="button" className="ghost" onClick={() => pdf(isSigned(a))}>
          {isSigned(a) ? "View signed PDF" : "View PDF"}
        </button>
        {open && canSend ? (
          <button type="button" className={a.status === "SENT" ? "ghost" : ""} disabled={Boolean(busy)} onClick={send}>
            {busy === "send" ? "Sending…" : a.status === "SENT" ? "Resend" : "Send for e-sign"}
          </button>
        ) : null}
        {open && canSign ? (
          <button type="button" className={a.status === "SENT" ? "" : "ghost"} disabled={Boolean(busy)} onClick={() => ask("sign")}>
            Mark signed
          </button>
        ) : null}
        {a.status === "DRAFT" && canSend && !compact ? (
          <button
            type="button"
            className="ghost"
            disabled={Boolean(busy)}
            onClick={() => run("refresh", () => api("/v1/agreements/generate", { method: "POST", body: { bookingId: a.bookingId } }), "Draft updated with the latest booking details")}
          >
            Refresh draft
          </button>
        ) : null}
        {a.status !== "VOID" && canVoid ? (
          <button type="button" className="ghost danger-text" disabled={Boolean(busy)} onClick={() => ask("void")}>Void</button>
        ) : null}
      </div>

      <ConfirmModal open={dialog === "sign"} title="Mark agreement as signed" confirmLabel="Mark signed" busy={busy === "sign"} onConfirm={sign} onClose={() => setDialog("")}>
        <p className="muted">Use this when the customer signed on paper or at the counter. The booking will be confirmed.</p>
        <label>
          Signed copy (optional PDF)
          <input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </label>
        <label>
          Note (optional)
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Signed at the branch" />
        </label>
      </ConfirmModal>

      <ConfirmModal open={dialog === "void"} title="Void agreement" confirmLabel="Void agreement" danger busy={busy === "void"} disabled={!text.trim()} onConfirm={voidIt} onClose={() => setDialog("")}>
        <label>
          Reason
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Trip dates changed" autoFocus />
        </label>
        <label className="dd-check">
          <input type="checkbox" checked={reissue} onChange={(e) => setReissue(e.target.checked)} />
          Create a replacement draft
        </label>
      </ConfirmModal>
    </>
  );
}
