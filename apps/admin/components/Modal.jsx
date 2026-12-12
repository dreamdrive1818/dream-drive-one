"use client";

import { useEffect } from "react";

/** Centered overlay dialog — Escape / backdrop closes unless `busy`. */
export default function Modal({ open, title, onClose, children, wide = false, busy = false, closable = true }) {
  useEffect(() => {
    if (!open) return undefined;
    function onKey(e) {
      if (e.key === "Escape" && !busy && closable) onClose?.();
    }
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, busy, onClose, closable]);

  if (!open) return null;

  return (
    <div
      className="dd-modal-backdrop"
      role="presentation"
      onClick={() => {
        if (!busy && closable) onClose?.();
      }}
    >
      <div
        className={`dd-modal${wide ? " is-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title || "Dialog"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dd-modal-head">
          <h3>{title}</h3>
          {closable ? (
            <button type="button" className="ghost" disabled={busy} onClick={onClose} aria-label="Close">
              Close
            </button>
          ) : (
            <span />
          )}
        </div>
        <div className="dd-modal-body">{children}</div>
      </div>
    </div>
  );
}
