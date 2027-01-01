"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

/** Toasts for action results plus a slim progress bar while a save is in flight. */
export default function Feedback() {
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(0);
  const lastToast = useRef(0);
  const seq = useRef(0);

  useEffect(() => {
    let fallback;
    function push(message, tone) {
      const id = ++seq.current;
      setItems((prev) => [...prev.slice(-3), { id, message, tone }]);
      setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), tone === "error" ? 6500 : 3800);
    }
    function onToast(e) {
      lastToast.current = Date.now();
      clearTimeout(fallback);
      push(e.detail.message, e.detail.tone);
    }
    function onBusy(e) {
      if (e.detail > 0) clearTimeout(fallback);
      setBusy((n) => Math.max(0, n + e.detail));
    }
    function onMutated(e) {
      const { path, failed } = e.detail || {};
      if (failed || /uploads/.test(path || "")) return;
      const at = Date.now();
      clearTimeout(fallback);
      // Pages that report their own result win; otherwise confirm the save generically.
      fallback = setTimeout(() => {
        if (lastToast.current < at - 50) push("Changes saved", "success");
      }, 1500);
    }
    window.addEventListener("dd-toast", onToast);
    window.addEventListener("dd-busy", onBusy);
    window.addEventListener("dd-mutated", onMutated);
    return () => {
      clearTimeout(fallback);
      window.removeEventListener("dd-toast", onToast);
      window.removeEventListener("dd-busy", onBusy);
      window.removeEventListener("dd-mutated", onMutated);
    };
  }, []);

  return (
    <>
      {busy > 0 ? <div className="dd-busybar" role="progressbar" aria-label="Saving" /> : null}
      <div className="dd-toasts" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`dd-toast is-${t.tone}`} role={t.tone === "error" ? "alert" : "status"}>
            <Icon name={t.tone === "error" ? "alert" : t.tone === "info" ? "bell" : "fileCheck"} size={16} />
            <span>{t.message}</span>
            <button
              type="button"
              className="dd-toast-close"
              aria-label="Dismiss"
              onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
