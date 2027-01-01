"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { label, timeAgo } from "../lib/format";
import { NAV } from "../lib/rbac";
import { Icon, NAV_ICONS } from "./icons";

const AlertsContext = createContext({ data: null, refresh: () => undefined });
const EMPTY = { sections: {}, items: [], activity: [] };

export function AlertsProvider({ enabled, scope, children }) {
  const [data, setData] = useState(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const timer = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const next = await api("/v1/admin/alerts", { cache: false });
      setData(next || EMPTY);
      setLoaded(true);
    } catch {
      /* Keep the last known alerts when the network blips. */
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    refresh();
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 45_000);
    const soon = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(refresh, 1200);
    };
    const onVisible = () => document.visibilityState === "visible" && soon();
    window.addEventListener("dd-mutated", soon);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(poll);
      clearTimeout(timer.current);
      window.removeEventListener("dd-mutated", soon);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, scope, refresh]);

  return <AlertsContext.Provider value={{ data, loaded, refresh }}>{children}</AlertsContext.Provider>;
}

export function useAlerts() {
  return useContext(AlertsContext);
}

export function NavBadge({ href }) {
  const { data } = useAlerts();
  const row = data?.sections?.[href];
  if (!row?.count) return null;
  return (
    <span className={`nav-badge is-${row.tone}`} title={`${row.count} item${row.count === 1 ? "" : "s"} need attention`}>
      {row.count > 99 ? "99+" : row.count}
    </span>
  );
}

/** Lets an already-open page react to a query-string link from an alert. */
function followAlert(href) {
  window.dispatchEvent(new CustomEvent("dd-alert-link", { detail: href }));
}

function sectionName(href) {
  return NAV.find(([h]) => h === href)?.[1] || "Admin";
}

export function NotificationBell() {
  const { data, loaded, refresh } = useAlerts();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("todo");
  const [seen, setSeen] = useState({});
  const box = useRef(null);
  const items = data?.items || [];
  const urgent = items.filter((i) => i.tone !== "info");
  const unread = urgent.filter((i) => (seen[i.key] ?? 0) < i.count).length;

  useEffect(() => {
    try {
      setSeen(JSON.parse(localStorage.getItem("dd_alerts_seen") || "{}"));
    } catch {
      setSeen({});
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (box.current && !box.current.contains(e.target)) setOpen(false);
    };
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  function markRead() {
    const next = Object.fromEntries(items.map((i) => [i.key, i.count]));
    setSeen(next);
    try {
      localStorage.setItem("dd_alerts_seen", JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }

  const rank = { danger: 0, warn: 1, info: 2 };
  const sorted = [...items].sort((a, b) => rank[a.tone] - rank[b.tone]);

  return (
    <div className="dd-bell" ref={box}>
      <button
        type="button"
        className="dd-icon-btn"
        aria-label={`Notifications${unread ? `, ${unread} new` : ""}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          if (!open) refresh();
        }}
      >
        <Icon name="bell" size={18} />
        {unread > 0 ? <span className="dd-bell-count">{unread > 9 ? "9+" : unread}</span> : null}
      </button>
      {open ? (
        <div className="dd-bell-panel" role="dialog" aria-label="Notifications">
          <div className="dd-bell-head">
            <strong>Notifications</strong>
            <button type="button" className="link-btn" onClick={markRead}>Mark all read</button>
          </div>
          <div className="dd-seg">
            <button type="button" className={tab === "todo" ? "is-active" : ""} onClick={() => setTab("todo")}>
              Needs attention ({items.length})
            </button>
            <button type="button" className={tab === "activity" ? "is-active" : ""} onClick={() => setTab("activity")}>
              Recent activity
            </button>
          </div>
          <div className="dd-bell-list">
            {!loaded ? <p className="muted dd-bell-empty">Loading…</p> : null}
            {loaded && tab === "todo" && !sorted.length ? <p className="muted dd-bell-empty">All caught up.</p> : null}
            {tab === "todo"
              ? sorted.map((item) => (
                  <Link
                    key={item.key}
                    href={item.href}
                    className={`dd-bell-item is-${item.tone}${(seen[item.key] ?? 0) < item.count ? " is-new" : ""}`}
                    onClick={() => {
                      followAlert(item.href);
                      setOpen(false);
                    }}
                  >
                    <span className="dd-bell-icon"><Icon name={NAV_ICONS[item.section] || "bell"} size={15} /></span>
                    <span>
                      <span className="dd-bell-text">{item.label}</span>
                      <span className="muted">{sectionName(item.section)}</span>
                    </span>
                  </Link>
                ))
              : null}
            {loaded && tab === "activity" && !(data?.activity || []).length ? (
              <p className="muted dd-bell-empty">No booking activity in the last two days.</p>
            ) : null}
            {tab === "activity"
              ? (data?.activity || []).map((row) => (
                  <Link key={row.id} href={row.href} className="dd-bell-item is-info" onClick={() => setOpen(false)}>
                    <span className="dd-bell-icon"><Icon name="calendar" size={15} /></span>
                    <span>
                      <span className="dd-bell-text">{row.publicId} · {label(row.to)}</span>
                      <span className="muted">{row.customer} · {timeAgo(row.at)}</span>
                    </span>
                  </Link>
                ))
              : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Summary of pending work for the section currently open. */
export function SectionAlerts({ section }) {
  const { data } = useAlerts();
  const [hidden, setHidden] = useState({});
  const items = (data?.items || []).filter((i) => i.section === section);
  if (!items.length || hidden[section]) return null;
  const tone = items.some((i) => i.tone === "danger") ? "danger" : items.some((i) => i.tone === "warn") ? "warn" : "info";
  return (
    <div className={`dd-section-alerts is-${tone}`} role="status">
      <Icon name={tone === "info" ? "bell" : "alert"} size={16} />
      <div className="dd-section-alerts-list">
        {items.map((item) =>
          item.href !== section ? (
            <Link key={item.key} href={item.href} className={`dd-alert-chip is-${item.tone}`} onClick={() => followAlert(item.href)}>{item.label} →</Link>
          ) : (
            <span key={item.key} className={`dd-alert-chip is-${item.tone}`}>{item.label}</span>
          )
        )}
      </div>
      <button type="button" className="dd-toast-close" aria-label="Hide alerts" onClick={() => setHidden((h) => ({ ...h, [section]: true }))}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
