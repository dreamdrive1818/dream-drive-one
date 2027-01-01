"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { api, clearApiCache, getOpsBranch, getOpsCity, getToken, peekApi, prefetch, setOpsScope, setToken } from "../lib/api";
import { AlertsProvider, NavBadge, NotificationBell, SectionAlerts } from "./Alerts";
import Feedback from "./Feedback";
import { notify } from "../lib/toast";
import { useEffect, useMemo, useState } from "react";
import { NAV, canAccessPath, groupedNav, isStaff, roleLabel } from "../lib/rbac";
import { GROUP_ICONS, Icon, NAV_ICONS } from "./icons";
import StaffLoginModal from "./StaffLoginModal";
import ThemeToggle from "./ThemeToggle";
import {
  GuideFab,
  GuideIntro,
  GuideLaunchButton,
  GuideOverlay,
  GuideProvider,
  SectionGuideBar,
} from "./GuideTour";

export default function Shell({ children }) {
  const path = usePathname();
  const router = useRouter();
  const [me, setMe] = useState(() => peekApi("/v1/me") || null);
  const [cities, setCities] = useState(() => peekApi("/v1/admin/cities") || []);
  const [cityId, setCityId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState({});
  const [loginGate, setLoginGate] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [navQuery, setNavQuery] = useState("");

  const roles = me?.roles || [];
  const isSuper = roles.includes("SUPER_ADMIN");
  const isCityManager = Boolean(me?.canSwitchBranch && !me?.canSwitchCity);
  const isBranchLocked = !isSuper && !isCityManager;
  const canSwitch = isSuper || isCityManager;
  const isBookingDeepLink = Boolean(path?.startsWith("/bookings/") && path !== "/bookings");

  useEffect(() => {
    if (path === "/login") return;
    if (getToken()) {
      setLoginGate(false);
      return;
    }
    if (isBookingDeepLink) {
      setLoginGate(true);
      return;
    }
    const next = path && path !== "/" ? `?next=${encodeURIComponent(path)}` : "";
    router.replace(`/login${next}`);
  }, [path, router, isBookingDeepLink]);

  useEffect(() => {
    function onAuth(event) {
      if (event.detail?.user) setMe(event.detail.user);
      setLoginGate(false);
    }
    window.addEventListener("dd-auth", onAuth);
    return () => window.removeEventListener("dd-auth", onAuth);
  }, []);

  useEffect(() => {
    if (path === "/login") return;
    if (!getToken()) return;
    let cancelled = false;
    api("/v1/me")
      .then((user) => {
        if (cancelled) return;
        if (!isStaff(user.roles || [])) {
          localStorage.removeItem("dd_token");
          if (isBookingDeepLink) setLoginGate(true);
          else router.replace("/login");
          return;
        }
        setMe(user);
        setLoginGate(false);
        const savedCity = getOpsCity();
        const savedBranch = getOpsBranch();
        if ((user.roles || []).includes("SUPER_ADMIN")) {
          setCityId(savedCity);
          setBranchId(savedBranch);
        } else if ((user.roles || []).includes("CITY_MANAGER")) {
          setCityId(user.cityId || "");
          setBranchId(savedBranch);
          if (user.cityId && savedCity !== user.cityId) {
            setOpsScope(user.cityId, savedBranch);
          }
        } else {
          setCityId(user.cityId || "");
          setBranchId(user.branchId || "");
          if (savedCity !== (user.cityId || "") || savedBranch !== (user.branchId || "")) {
            setOpsScope(user.cityId || "", user.branchId || "");
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err?.status !== 401 && err?.status !== 403) {
          notify.error(err?.message || "Could not load your account");
          return;
        }
        setToken("");
        if (isBookingDeepLink) setLoginGate(true);
        else router.replace("/login");
      });
    return () => {
      cancelled = true;
    };
  }, [router, path, isBookingDeepLink]);

  useEffect(() => {
    if (path === "/login" || !me || loginGate) return;
    const ownProfile = me.id && (path === `/staff/${me.id}` || path.startsWith(`/staff/${me.id}/`));
    if (!canAccessPath(path, me.roles || []) && !ownProfile) {
      router.replace("/");
    }
  }, [me, path, router, loginGate]);

  useEffect(() => {
    if (!me?.id) return;
    api("/v1/admin/cities")
      .then((rows) => setCities(Array.isArray(rows) ? rows : []))
      .catch(() => setCities([]));
    prefetch([
      "/v1/admin/dashboard",
      "/v1/admin/bookings?page=1&pageSize=100",
      "/v1/admin/bookings/calendar",
      "/v1/admin/car-models",
      "/v1/admin/vehicles",
      "/v1/admin/branches",
    ]);
  }, [me?.id]);

  useEffect(() => {
    function onScope(event) {
      setCityId(event.detail?.cityId || "");
      setBranchId(event.detail?.branchId || "");
    }
    window.addEventListener("dd-ops-scope", onScope);
    return () => window.removeEventListener("dd-ops-scope", onScope);
  }, []);

  const branches = useMemo(() => {
    const city = cities.find((c) => c.id === cityId);
    return city?.branches || cities.flatMap((c) => c.branches || []);
  }, [cities, cityId]);

  const lockedLabel = useMemo(() => {
    const named = [me?.cityName, me?.branchName].filter(Boolean).join(" · ");
    if (named) return named;
    const city = cities.find((c) => c.id === cityId);
    const branch = (city?.branches || cities.flatMap((c) => c.branches || [])).find((b) => b.id === branchId);
    if (branch) return `${city?.name || me?.cityName || ""} · ${branch.name}`.trim();
    if (city) return city.name;
    return "No location assigned";
  }, [cities, cityId, branchId, me]);

  useEffect(() => {
    setNavOpen(false);
  }, [path]);

  useEffect(() => {
    const active = groupedNav(me?.roles || []).find((group) =>
      group.items.some(([href]) => path === href || (href !== "/" && path.startsWith(href)))
    );
    if (!active?.key) return;
    setCollapsed((prev) => (prev[active.key] ? { ...prev, [active.key]: false } : prev));
  }, [path, me]);

  function applyScope(nextCity, nextBranch) {
    setCityId(nextCity);
    setBranchId(nextBranch);
    setOpsScope(nextCity, nextBranch);
  }

  const activeNav =
    NAV.find(([href]) => href !== "/" && path.startsWith(href)) ||
    (path === "/" ? NAV[0] : null);
  const pageTitle = activeNav?.[1] || "Admin";
  const pageIcon = NAV_ICONS[activeNav?.[0]] || "layout";
  const roleNames = roles.filter((r) => r !== "CUSTOMER").map(roleLabel).join(" · ");
  const query = navQuery.trim().toLowerCase();
  const navGroups = groupedNav(roles)
    .map((group) => (query ? { ...group, items: group.items.filter(([, name]) => name.toLowerCase().includes(query)) } : group))
    .filter((group) => group.items.length);

  function refreshPage() {
    clearApiCache();
    setRefreshKey((k) => k + 1);
    window.dispatchEvent(new CustomEvent("dd-mutated", { detail: { path: "", failed: true } }));
  }

  function toggleGroup(key) {
    if (!key) return;
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function linkActive(href) {
    return path === href || (href !== "/" && path.startsWith(href));
  }

  if (path === "/login" || path === "/500" || path === "/404" || path === "/_error") {
    return children;
  }

  if (loginGate) {
    return (
      <>
        <div className="login-screen">
          <div className="login-theme">
            <ThemeToggle />
          </div>
          <p className="muted">Booking task — sign in to continue</p>
        </div>
        <StaffLoginModal open title="Sign in to open this booking" onSuccess={() => setLoginGate(false)} />
      </>
    );
  }

  return (
    <GuideProvider path={path}>
    <AlertsProvider enabled={Boolean(me?.id)} scope={`${cityId}-${branchId}`}>
    <div className={`shell${navOpen ? " is-nav-open" : ""}`}>
      <header className="topbar">
        <button
          type="button"
          className="menu-btn"
          aria-label="Open menu"
          aria-expanded={navOpen}
          onClick={() => setNavOpen(true)}
        >
          <Icon name="menu" size={18} />
          <span>Menu</span>
        </button>
        <strong className="topbar-title">
          <Icon name={pageIcon} size={16} />
          <span>{pageTitle}</span>
        </strong>
        <div className="topbar-actions">
          <button type="button" className="dd-icon-btn" aria-label="Refresh this page" title="Refresh this page" onClick={refreshPage}>
            <Icon name="refresh" size={17} />
          </button>
          <NotificationBell />
          <ThemeToggle compact />
          <GuideLaunchButton compact />
          <span className="muted topbar-email">{me?.email || ""}</span>
        </div>
      </header>
      <button
        type="button"
        className="aside-backdrop"
        aria-label="Close menu"
        onClick={() => setNavOpen(false)}
      />
      <aside>
        <div className="aside-brand">
          <h1>Dream-Drive</h1>
          <button type="button" className="ghost menu-close" onClick={() => setNavOpen(false)}>
            <Icon name="close" size={16} />
            <span>Close</span>
          </button>
        </div>
        <p className="muted">{me?.email || "Operations"}</p>
        {roleNames ? <p className="aside-role">{roleNames}</p> : null}
        <div className="scope-switch" data-guide="location">
          <span className="muted">Location</span>
          {canSwitch ? (
            <>
              <select
                value={cityId}
                disabled={isCityManager}
                onChange={(e) => applyScope(e.target.value, "")}
              >
                {isSuper && <option value="">All cities</option>}
                {cities.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                value={branchId}
                onChange={(e) => applyScope(cityId, e.target.value)}
                disabled={isCityManager && !cityId}
              >
                <option value="">All branches</option>
                {(cityId ? branches.filter((b) => b.cityId === cityId || !b.cityId) : branches).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <p className="scope-lock">{isBranchLocked ? lockedLabel : "All locations"}</p>
          )}
        </div>
        <input
          className="nav-search"
          type="search"
          placeholder="Find a section…"
          aria-label="Find a section"
          value={navQuery}
          onChange={(e) => setNavQuery(e.target.value)}
          onKeyDown={(e) => {
            const first = navGroups[0]?.items[0]?.[0];
            if (e.key === "Enter" && query && first) {
              router.push(first);
              setNavQuery("");
            }
          }}
        />
        <nav data-guide="nav">
          {query && !navGroups.length ? <p className="muted">No section matches.</p> : null}
          {navGroups.map((group) => {
            const current = group.items.some(([href]) => linkActive(href));
            const open = Boolean(query) || !group.key || !collapsed[group.key] || current;
            return (
              <div
                key={group.key || "home"}
                className={`nav-group${open ? " is-open" : ""}${current ? " is-active" : ""}`}
              >
                {group.label ? (
                  <button
                    type="button"
                    className={`nav-cat${current ? " is-active" : ""}`}
                    onClick={() => toggleGroup(group.key)}
                    aria-expanded={open}
                    aria-current={current ? "true" : undefined}
                  >
                    <span className="nav-cat-label">
                      <Icon name={GROUP_ICONS[group.key] || "layout"} size={14} />
                      <span>{group.label}</span>
                    </span>
                  </button>
                ) : null}
                {open
                  ? group.items.map(([href, label]) => (
                      <Link key={href} href={href} className={linkActive(href) ? "active" : ""}>
                        <Icon name={NAV_ICONS[href] || "layout"} size={16} />
                        <span>{label}</span>
                        <NavBadge href={href} />
                      </Link>
                    ))
                  : null}
              </div>
            );
          })}
        </nav>
        <div className="aside-actions">
          <GuideLaunchButton />
          {me?.id ? (
            <Link
              href={`/staff/${me.id}`}
              className={`ghost aside-foot${path === `/staff/${me.id}` ? " active" : ""}`}
            >
              <Icon name="user" size={16} />
              <span>My profile</span>
            </Link>
          ) : null}
          <button
            className="ghost aside-foot"
            onClick={() => {
              setToken("");
              setMe(null);
              router.replace("/login");
            }}
          >
            <Icon name="logout" size={16} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>
      <main key={`${cityId}-${branchId}-${refreshKey}`}>
        <SectionGuideBar />
        {activeNav && path === activeNav[0] ? <SectionAlerts section={activeNav[0]} /> : null}
        {children}
      </main>
      <GuideFab />
      <GuideIntro />
      <GuideOverlay />
      <Feedback />
    </div>
    </AlertsProvider>
    </GuideProvider>
  );
}
