"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "../../lib/api";
import { agreementLabel, dateOnly, label } from "../../lib/format";
import { notify } from "../../lib/toast";
import { useCan } from "../../lib/use-roles";
import AgreementActions, { AgreementPill } from "../../components/AgreementActions";
import SidePanel from "../../components/SidePanel";

const FILTERS = ["ALL", "DRAFT", "SENT", "SIGNED", "WAIVED", "VOID"];
const RENTAL_TYPES = ["", "SELF_DRIVE", "WITH_DRIVER_LOCAL", "WITH_DRIVER_INTERCITY", "AIRPORT", "OUTSTATION", "SUBSCRIPTION"];

export default function AgreementsPage() {
  const can = useCan();
  const [tab, setTab] = useState("agreements");
  const [rows, setRows] = useState([]);
  const [waiting, setWaiting] = useState([]);
  const [loading, setLoading] = useState(true);
  const [templates, setTemplates] = useState([]);
  const [cities, setCities] = useState([]);
  const [status, setStatus] = useState("ALL");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [bookingId, setBookingId] = useState("");
  const [form, setForm] = useState({
    id: "",
    name: "",
    html: "",
    cityId: "",
    rentalType: "",
    active: true,
  });
  const [showTemplate, setShowTemplate] = useState(false);
  const [showGenerate, setShowGenerate] = useState(false);

  async function loadAgreements() {
    try {
      const [list, pending] = await Promise.all([
        api("/v1/admin/agreements"),
        api("/v1/admin/bookings?status=AWAITING_SIGNATURE&page=1&pageSize=50").catch(() => ({ items: [] })),
      ]);
      setRows(list);
      const covered = new Set(list.filter((a) => a.status !== "VOID").map((a) => a.bookingId));
      setWaiting((pending.items || []).filter((b) => !covered.has(b.id)));
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  function loadTemplates() {
    return api("/v1/admin/agreement-templates")
      .then(setTemplates)
      .catch((e) => setError(e.message));
  }

  useEffect(() => {
    api("/v1/public/cities")
      .then((data) => setCities(Array.isArray(data) ? data : data.cities || []))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (tab === "agreements") loadAgreements();
    else loadTemplates();
  }, [tab]);

  useEffect(() => {
    let timer;
    function onMutated(event) {
      if (event.detail?.failed || /uploads/i.test(event.detail?.path || "")) return;
      clearTimeout(timer);
      timer = setTimeout(() => (tab === "agreements" ? loadAgreements() : loadTemplates()), 200);
    }
    window.addEventListener("dd-mutated", onMutated);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("dd-mutated", onMutated);
    };
  }, [tab]);

  async function act(key, fn, message = "Saved") {
    setBusy(key);
    setError("");
    try {
      await fn();
      if (tab === "agreements") await loadAgreements();
      else await loadTemplates();
      notify.success(message);
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy("");
    }
  }

  const generate = (id) =>
    act(`generate-${id}`, async () => {
      await api("/v1/agreements/generate", { method: "POST", body: { bookingId: id } });
      setBookingId("");
      setShowGenerate(false);
    }, "Agreement draft created");

  const shown = status === "ALL" ? rows : rows.filter((r) => r.status === status);

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Agreements</h2>
          <p className="muted">Create, send and track rental agreements. Drafts are created automatically after KYC approval.</p>
        </div>
        {tab === "agreements" && can("SUPPORT", "SALES") ? (
          <button type="button" onClick={() => setShowGenerate(true)}>Create for a booking</button>
        ) : null}
      </div>
      {error && <p className="err">{error}</p>}
      <div className="tabs">
        <button className={tab === "agreements" ? "active" : ""} onClick={() => setTab("agreements")}>
          Agreements
        </button>
        <button className={tab === "templates" ? "active" : ""} onClick={() => setTab("templates")}>
          Templates
        </button>
      </div>

      {tab === "agreements" && (
        <>
          {waiting.length ? (
            <div className="card" style={{ marginBottom: 16 }}>
              <h3>Bookings waiting for an agreement</h3>
              <div className="dd-list">
                {waiting.map((b) => (
                  <div key={b.id} className="dd-list-row">
                    <span>
                      <Link className="dd-id" href={`/bookings/${b.id}?tab=agreement`}>{b.publicId}</Link>{" "}
                      <span className="muted">{b.user?.profile?.fullName || b.user?.email}</span>
                    </span>
                    {can("SUPPORT", "SALES") ? (
                      <button type="button" className="sm" disabled={Boolean(busy)} onClick={() => generate(b.id)}>
                        {busy === `generate-${b.id}` ? "Creating…" : "Create agreement"}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {can("SUPPORT", "SALES") ? (
            <SidePanel
              open={showGenerate}
              title="Create agreement"
              subtitle="For a booking that already passed KYC"
              busy={Boolean(busy)}
              onClose={() => setShowGenerate(false)}
              actions={
                <>
                  <button type="button" className="ghost" disabled={Boolean(busy)} onClick={() => setShowGenerate(false)}>Cancel</button>
                  <button type="submit" form="agreement-generate-form" disabled={Boolean(busy) || !bookingId.trim()}>
                    {String(busy).startsWith("generate") ? "Creating…" : "Create"}
                  </button>
                </>
              }
            >
              <form id="agreement-generate-form" onSubmit={(e) => { e.preventDefault(); if (bookingId.trim()) generate(bookingId.trim()); }}>
                <label>
                  Booking ID
                  <input
                    placeholder="Booking ID starting with DD"
                    value={bookingId}
                    onChange={(e) => setBookingId(e.target.value)}
                    autoFocus
                  />
                </label>
              </form>
            </SidePanel>
          ) : null}
          <div className="row dd-toolbar">
            <div className="dd-seg">
              {FILTERS.map((s) => (
                <button key={s} type="button" className={status === s ? "is-active" : ""} onClick={() => setStatus(s)}>
                  {s === "ALL" ? "All" : agreementLabel(s)} <span className="dd-count">{s === "ALL" ? rows.length : rows.filter((r) => r.status === s).length}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="card dd-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Booking</th>
                  <th>Customer</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading ? <tr><td colSpan={5} className="muted">Loading agreements…</td></tr> : null}
                {!loading && shown.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">No agreements.</td>
                  </tr>
                )}
                {shown.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link className="dd-id" href={`/bookings/${row.booking?.id || row.bookingId}?tab=agreement`}>{row.booking?.publicId || row.bookingId}</Link>
                      <div className="muted">{label(row.booking?.status)}</div>
                    </td>
                    <td>
                      {row.booking?.user?.profile?.fullName || row.booking?.user?.email || "—"}
                      {row.envelope?.inviteEmail ? <div className="muted">Sent to {row.envelope.inviteEmail}</div> : null}
                    </td>
                    <td>
                      <AgreementPill status={row.status} />
                      {row.signedBy ? <div className="muted">by {row.signedBy}</div> : null}
                      {row.voidReason ? <div className="muted">{row.voidReason}</div> : null}
                    </td>
                    <td className="muted">{dateOnly(row.createdAt)}</td>
                    <td><AgreementActions agreement={row} onChanged={loadAgreements} compact /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "templates" && (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            <button type="button" onClick={() => { setForm({ id: "", name: "", html: "", cityId: "", rentalType: "", active: true }); setShowTemplate(true); }}>New template</button>
          </div>
          <SidePanel
            open={showTemplate}
            wide
            title={form.id ? "Edit template" : "New template"}
            subtitle="Agreement HTML"
            onClose={() => { setShowTemplate(false); setForm({ id: "", name: "", html: "", cityId: "", rentalType: "", active: true }); }}
            busy={Boolean(busy)}
            actions={
              <>
                <button type="button" className="ghost" onClick={() => { setShowTemplate(false); setForm({ id: "", name: "", html: "", cityId: "", rentalType: "", active: true }); }}>Cancel</button>
                <button
                  type="button"
                  disabled={Boolean(busy) || !form.name || !form.html}
                  onClick={() =>
                    act("save", async () => {
                      const body = {
                        name: form.name,
                        html: form.html,
                        cityId: form.cityId || null,
                        rentalType: form.rentalType || null,
                        active: form.active,
                      };
                      if (form.id) await api(`/v1/admin/agreement-templates/${form.id}`, { method: "PATCH", body });
                      else await api("/v1/admin/agreement-templates", { method: "POST", body });
                      setForm({ id: "", name: "", html: "", cityId: "", rentalType: "", active: true });
                      setShowTemplate(false);
                    })
                  }
                >
                  Save
                </button>
              </>
            }
          >
          <div className="card">
            <h3>{form.id ? "Edit template" : "New template"}</h3>
            <label>
              Name
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              City
              <select value={form.cityId} onChange={(e) => setForm({ ...form, cityId: e.target.value })}>
                <option value="">All cities</option>
                {cities.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.state})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Product
              <select value={form.rentalType} onChange={(e) => setForm({ ...form, rentalType: e.target.value })}>
                {RENTAL_TYPES.map((t) => (
                  <option key={t || "all"} value={t}>
                    {t ? label(t) : "All products"}
                  </option>
                ))}
              </select>
            </label>
            <label>
              HTML
              <textarea
                value={form.html}
                onChange={(e) => setForm({ ...form, html: e.target.value })}
                placeholder="Use {{publicId}} {{customer}} {{vehicle}} {{registration}} {{startsAt}} {{endsAt}} {{amount}} {{deposit}} {{city}} {{state}} {{jurisdiction}}"
              />
            </label>
          </div>
          </SidePanel>
          <div className="card">
            <h3>Saved templates</h3>
            {templates.length === 0 && <p className="muted">None yet — generate uses the built-in default.</p>}
            {templates.map((t) => (
              <div key={t.id} style={{ borderBottom: "1px solid var(--line)", padding: "10px 0" }}>
                <strong>{t.name}</strong>
                <p className="muted">
                  {t.city?.name || "All cities"} · {t.rentalType ? label(t.rentalType) : "All products"} · {t.active ? "active" : "inactive"}
                </p>
                <div className="row">
                  <button className="ghost" onClick={() => { setShowTemplate(true); setForm({
                    id: t.id,
                    name: t.name,
                    html: t.html,
                    cityId: t.cityId || "",
                    rentalType: t.rentalType || "",
                    active: t.active,
                  }); }}>
                    Edit
                  </button>
                  {t.active && (
                    <button
                      className="danger"
                      onClick={() => act(`del-${t.id}`, () => api(`/v1/admin/agreement-templates/${t.id}`, { method: "DELETE" }))}
                    >
                      Disable
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
