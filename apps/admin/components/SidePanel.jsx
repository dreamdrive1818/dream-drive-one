"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";

const stack = [];

/** Right-side panel that slides in over the dashboard. Back / Escape / backdrop closes it. */
export default function SidePanel({
  open,
  title,
  subtitle,
  onClose,
  children,
  actions = null,
  wide = false,
  busy = false,
  closable = true,
}) {
  const latest = useRef({ onClose, busy, closable });
  latest.current = { onClose, busy, closable };
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!open) {
      setShown(false);
      return undefined;
    }
    const frame = requestAnimationFrame(() => setShown(true));
    const token = {};
    stack.push(token);
    function onKey(e) {
      const cur = latest.current;
      if (e.key === "Escape" && stack[stack.length - 1] === token && !cur.busy && cur.closable) cur.onClose?.();
    }
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(token), 1);
      if (!stack.length) document.body.style.overflow = "";
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  function close() {
    if (!busy && closable) onClose?.();
  }

  return createPortal(
    <div
      className={`dd-side-backdrop${shown ? " is-open" : ""}`}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <aside
        className={`dd-side${wide ? " is-wide" : ""}${shown ? " is-open" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title || "Details"}
      >
        <header className="dd-side-head">
          <button type="button" className="dd-side-back" disabled={busy || !closable} onClick={close}>
            <Icon name="back" size={16} />
            Back
          </button>
          <div className="dd-side-title">
            <h3>{title}</h3>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <div className="dd-side-actions">{actions}</div>
        </header>
        <div className="dd-side-body">{children}</div>
      </aside>
    </div>,
    document.body
  );
}
