"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";

const stack = [];

/** Centered overlay dialog — Escape / backdrop closes unless `busy`. */
export default function Modal({ open, title, onClose, children, wide = false, busy = false, closable = true }) {
  const latest = useRef({ onClose, busy, closable });
  latest.current = { onClose, busy, closable };

  useEffect(() => {
    if (!open) return undefined;
    const token = {};
    stack.push(token);
    function onKey(e) {
      const cur = latest.current;
      if (e.key === "Escape" && stack[stack.length - 1] === token && !cur.busy && cur.closable) cur.onClose?.();
    }
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(token), 1);
      if (!stack.length) document.body.style.overflow = "";
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="dd-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy && closable) onClose?.();
      }}
    >
      <div
        className={`dd-modal${wide ? " is-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title || "Dialog"}
      >
        <div className="dd-modal-head">
          <h3>{title}</h3>
          {closable ? (
            <button type="button" className="dd-icon-btn" disabled={busy} onClick={onClose} aria-label="Close">
              <Icon name="close" size={16} />
            </button>
          ) : (
            <span />
          )}
        </div>
        <div className="dd-modal-body">{children}</div>
      </div>
    </div>,
    document.body
  );
}

/** Small confirmation / reason prompt used instead of browser dialogs. */
export function ConfirmModal({ open, title, children, confirmLabel = "Confirm", danger, busy, disabled, onConfirm, onClose }) {
  return (
    <Modal open={open} title={title} onClose={onClose} busy={busy}>
      <div className="stack">
        {children}
        <div className="row dd-modal-foot">
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className={danger ? "danger" : ""} disabled={busy || disabled} onClick={onConfirm}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
