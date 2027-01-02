"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { api } from "../../lib/api";
import { dateOnly, dateTime, label } from "../../lib/format";
import KycReview, { KycPill } from "../../components/KycReview";
import SidePanel from "../../components/SidePanel";

const FILTERS = ["PENDING", "ALL", "APPROVED", "REJECTED", "NOT_STARTED"];

function matches(row, filter) {
  if (filter === "ALL") return true;
  if (filter === "PENDING") return row.status === "SUBMITTED" || row.status === "UNDER_REVIEW";
  return row.status === filter;
}

export default function KycPage() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("PENDING");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState("");

  async function load() {
    try {
      setRows(await api("/v1/admin/kyc"));
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    let timer;
    function onMutated(event) {
      if (event.detail?.failed || /uploads/i.test(event.detail?.path || "")) return;
      clearTimeout(timer);
      timer = setTimeout(load, 200);
    }
    window.addEventListener("dd-mutated", onMutated);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("dd-mutated", onMutated);
    };
  }, []);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => matches(r, filter) && (!term || [r.user?.email, r.user?.phone, r.user?.profile?.fullName, r.booking?.publicId].some((v) => String(v || "").toLowerCase().includes(term))));
  }, [rows, filter, q]);
  const open = rows.find((r) => r.id === openId);

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>KYC</h2>
          <p className="muted">Review customer identity documents. Support and super admins can approve.</p>
        </div>
      </div>
      {error && <p className="err">{error}</p>}
      <div className="row dd-toolbar">
        <div className="dd-seg">
          {FILTERS.map((f) => (
            <button key={f} type="button" className={filter === f ? "is-active" : ""} onClick={() => setFilter(f)}>
              {f === "PENDING" ? "To review" : f === "ALL" ? "All" : label(f)} <span className="dd-count">{rows.filter((r) => matches(r, f)).length}</span>
            </button>
          ))}
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customer or booking" style={{ maxWidth: 260 }} />
      </div>
      <div className="card dd-table-wrap">
        <table>
          <thead>
            <tr>
              <th>Customer</th>
              <th>Status</th>
              <th>Booking</th>
              <th>Licence expiry</th>
              <th>Reviewer</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {loading ? <tr><td colSpan={6} className="muted">Loading KYC cases…</td></tr> : null}
            {!loading && !shown.length ? <tr><td colSpan={6} className="muted">{filter === "PENDING" ? "Nothing waiting for review." : "No KYC cases."}</td></tr> : null}
            {shown.map((k) => (
              <tr key={k.id} className="is-clickable" onClick={() => setOpenId(k.id)}>
                <td>
                  <div>{k.user?.profile?.fullName || k.user?.email}</div>
                  <div className="muted">{k.user?.email}</div>
                </td>
                <td><KycPill status={k.status} /></td>
                <td>
                  {k.bookingId ? (
                    <Link className="dd-id" href={`/bookings/${k.bookingId}?tab=kyc`} onClick={(e) => e.stopPropagation()}>{k.booking?.publicId || "Booking"}</Link>
                  ) : "—"}
                </td>
                <td>
                  {dateOnly(k.dlExpiresOn)}
                  {k.dlExpired ? <div className="err">Expired</div> : k.dlMissesDropOff ? <div className="err">Before drop-off</div> : k.dlExpiring ? <div className="warn-text">Expires soon</div> : null}
                </td>
                <td>
                  {k.reviewedBy ? <><div>{k.reviewedBy.name}</div><div className="muted">{dateTime(k.reviewedAt)}</div></> : <span className="muted">—</span>}
                </td>
                <td><button type="button" className={matches(k, "PENDING") ? "sm" : "ghost sm"}>{matches(k, "PENDING") ? "Review" : "View"}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <SidePanel
        open={Boolean(open)}
        wide
        title={open ? `KYC · ${open.user?.profile?.fullName || open.user?.email}` : "KYC"}
        subtitle={open?.user?.email || "Review licence and ID papers"}
        onClose={() => setOpenId("")}
        actions={open?.bookingId ? <Link className="btn ghost" href={`/bookings/${open.bookingId}?tab=kyc`}>Open booking</Link> : null}
      >
        {open ? (
          <div className="stack">
            <div className="row muted">
              <span>{open.user?.email}</span>
              {open.user?.phone ? <span>· {open.user.phone}</span> : null}
            </div>
            <KycReview kyc={open} onChanged={load} />
          </div>
        ) : null}
      </SidePanel>
    </div>
  );
}
