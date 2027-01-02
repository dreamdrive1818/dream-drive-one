"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import MediaPicker from "./MediaPicker";
import SidePanel from "./SidePanel";

const EMPTY = {
  name: "",
  slug: "",
  type: "hatchback",
  seats: 5,
  fuel: "petrol",
  transmission: "manual",
  cityId: "",
  published: true,
  featured: false,
  displayOrder: 999,
  imageUrl: "",
  tokenRupees: 500,
  doorstepPickup: true,
  doorstepDrop: true,
  pickupRupees: 0,
  dropRupees: 0,
};

const RENTAL_TYPES = [
  "SELF_DRIVE",
  "WITH_DRIVER_LOCAL",
  "WITH_DRIVER_INTERCITY",
  "AIRPORT",
  "OUTSTATION",
  "ONE_WAY",
];

export default function CarsManager({ hideTitle = false }) {
  const [rows, setRows] = useState([]);
  const [cities, setCities] = useState([]);
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState("");
  const [images, setImages] = useState([]);
  const [price, setPrice] = useState({
    carModelId: "",
    rentalType: "SELF_DRIVE",
    dailyPaise: 180000,
    under12Paise: 99000,
    extraKmPaise: 1200,
    depositPaise: 500000,
    startsOn: "",
    endsOn: "",
  });
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [q, setQ] = useState("");

  function load() {
    api("/v1/admin/car-models").then(setRows).catch((e) => setError(e.message));
    api("/v1/admin/cities").then(setCities).catch(() => {});
  }
  useEffect(load, []);

  function edit(row) {
    setShowForm(true);
    setEditingId(row.id);
    setForm({
      name: row.name || "",
      slug: row.slug || "",
      type: row.type || "hatchback",
      seats: row.seats || 5,
      fuel: row.fuel || "petrol",
      transmission: row.transmission || "manual",
      cityId: row.cityId || "",
      published: Boolean(row.published),
      featured: Boolean(row.featured),
      displayOrder: row.displayOrder ?? 999,
      imageUrl: "",
      tokenRupees: Math.round((row.tokenPaise ?? 50000) / 100),
      doorstepPickup: row.doorstepPickup !== false,
      doorstepDrop: row.doorstepDrop !== false,
      pickupRupees: Math.round((row.pickupPaise ?? 0) / 100),
      dropRupees: Math.round((row.dropPaise ?? 0) / 100),
    });
    setImages((row.images || []).map((img) => img.url));
    setPrice((p) => ({ ...p, carModelId: row.id }));
  }

  async function save(e) {
    e.preventDefault();
    setError("");
    const body = {
      ...form,
      seats: Number(form.seats),
      displayOrder: Number(form.displayOrder),
      tokenPaise: Math.round(Number(form.tokenRupees) * 100),
      doorstepPickup: Boolean(form.doorstepPickup),
      doorstepDrop: Boolean(form.doorstepDrop),
      pickupPaise: Math.round(Number(form.pickupRupees || 0) * 100),
      dropPaise: Math.round(Number(form.dropRupees || 0) * 100),
      images: images.map((url) => ({ url })),
    };
    try {
      if (editingId) await api(`/v1/admin/car-models/${editingId}`, { method: "PATCH", body });
      else await api("/v1/admin/car-models", { method: "POST", body });
      setForm(EMPTY);
      setImages([]);
      setEditingId("");
      setShowForm(false);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function toggle(row, field) {
    try {
      await api(`/v1/admin/car-models/${row.id}`, {
        method: "PATCH",
        body: { [field]: !row[field] },
      });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function savePrice(e) {
    e.preventDefault();
    if (!price.carModelId) {
      setError("Select a car (Edit) before adding a price rule.");
      return;
    }
    try {
      await api("/v1/admin/pricing-rules", {
        method: "PUT",
        body: {
          ...price,
          dailyPaise: Number(price.dailyPaise),
          under12Paise: Number(price.under12Paise),
          extraKmPaise: Number(price.extraKmPaise),
          depositPaise: Number(price.depositPaise),
          startsOn: price.startsOn || null,
          endsOn: price.endsOn || null,
        },
      });
      setPrice((p) => ({ ...p, startsOn: "", endsOn: "" }));
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function deletePrice(id) {
    if (!window.confirm("Delete this pricing rule?")) return;
    try {
      await api(`/v1/admin/pricing-rules/${id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  const selected = rows.find((r) => r.id === (editingId || price.carModelId));
  const query = q.trim().toLowerCase();
  const visible = rows.filter((c) => !query || String(c.name || "").toLowerCase().includes(query) || String(c.city?.name || "").toLowerCase().includes(query));
  const publishedCount = rows.filter((c) => c.published).length;
  const missingPhotos = rows.filter((c) => !c.images?.[0]?.url).length;

  function startAdd() {
    setEditingId("");
    setForm(EMPTY);
    setImages([]);
    setShowForm(true);
  }

  function closeForm() {
    setEditingId("");
    setForm(EMPTY);
    setImages([]);
    setShowForm(false);
  }

  return (
    <div className="stack">
      {!hideTitle && <h2>Car models</h2>}
      {error && <p className="err">{error}</p>}

      <div className="fleet-summary">
        <div><strong>{visible.length}</strong><span>Models shown</span></div>
        <div><strong>{publishedCount}</strong><span>Published</span></div>
        <div><strong>{missingPhotos}</strong><span>Need a photo</span></div>
        <button type="button" onClick={startAdd}>Add car</button>
      </div>

      <div className="card fleet-board">
        <div className="row fleet-toolbar">
          <input
            placeholder="Search car or city"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ maxWidth: 240 }}
          />
        </div>
        <div className="fleet-grid">
          {visible.map((c) => {
            const photo = c.images?.[0]?.url || "";
            return (
              <article key={c.id} className={`fleet-card${editingId === c.id ? " is-open" : ""}`}>
                <div className="fleet-card-media">
                  {photo ? (
                    <img src={photo} alt={c.name} />
                  ) : (
                    <button type="button" className="fleet-photo-empty" onClick={() => edit(c)}>
                      Add photo
                    </button>
                  )}
                  <span className={`fleet-status ${c.published ? "is-available" : "is-blocked"}`}>
                    {c.published ? "Published" : "Hidden"}
                  </span>
                </div>
                <div className="fleet-card-body">
                  <strong>{c.name}</strong>
                  <p className="muted">{c.city?.name || "No city"} · {c.vehicles?.length ?? 0} plates</p>
                  <p className="muted">
                    Token ₹{Math.round((c.tokenPaise ?? 50000) / 100).toLocaleString("en-IN")}
                    {c.featured ? " · Featured" : ""}
                  </p>
                  <p className="muted">
                    {c.doorstepPickup === false && c.doorstepDrop === false
                      ? "Branch only"
                      : `${c.doorstepPickup === false ? "No pickup" : `Pickup ₹${Math.round((c.pickupPaise ?? 0) / 100)}`} · ${c.doorstepDrop === false ? "No drop" : `Drop ₹${Math.round((c.dropPaise ?? 0) / 100)}`}`}
                  </p>
                  <div className="row fleet-card-actions">
                    <button type="button" className="ghost" onClick={() => toggle(c, "published")}>
                      {c.published ? "Unpublish" : "Publish"}
                    </button>
                    <button type="button" className="ghost" onClick={() => toggle(c, "featured")}>
                      {c.featured ? "Unfeature" : "Feature"}
                    </button>
                    <button type="button" onClick={() => edit(c)}>Edit</button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
        {!visible.length ? <p className="muted">No car models match this search.</p> : null}
      </div>

      <SidePanel
        open={showForm}
        wide
        title={editingId ? "Edit car" : "Add car"}
        subtitle={editingId ? form.name : "Catalog model customers can book"}
        onClose={closeForm}
        actions={
          <>
            <button type="button" className="ghost" onClick={closeForm}>Cancel</button>
            <button type="submit" form="car-model-form">{editingId ? "Update car" : "Add car"}</button>
          </>
        }
      >
      <form id="car-model-form" className="card" onSubmit={save}>
        <h3>{editingId ? "Edit model" : "Add model"}</h3>
        <div className="row">
          <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, slug: form.slug || e.target.value.toLowerCase().replace(/\s+/g, "-") })} /></label>
          <label>Slug<input value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} /></label>
          <label>Type<input value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} /></label>
          <label>City
            <select value={form.cityId} onChange={(e) => setForm({ ...form, cityId: e.target.value })}>
              <option value="">Select</option>
              {cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <div className="row">
          <label>Seats<input type="number" value={form.seats} onChange={(e) => setForm({ ...form, seats: e.target.value })} /></label>
          <label>Fuel<input value={form.fuel} onChange={(e) => setForm({ ...form, fuel: e.target.value })} /></label>
          <label>Transmission<input value={form.transmission} onChange={(e) => setForm({ ...form, transmission: e.target.value })} /></label>
          <label>Order<input type="number" value={form.displayOrder} onChange={(e) => setForm({ ...form, displayOrder: e.target.value })} /></label>
          <label>Token to pay now (₹)
            <input
              type="number"
              min="1"
              step="1"
              value={form.tokenRupees}
              onChange={(e) => setForm({ ...form, tokenRupees: e.target.value })}
            />
          </label>
        </div>
        <p className="muted">Customers pay this token online. The rest of the rental is collected before handover. Default is ₹500.</p>
        <div className="row">
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={Boolean(form.doorstepPickup)} onChange={(e) => setForm({ ...form, doorstepPickup: e.target.checked })} style={{ width: "auto" }} />
            Offer doorstep pickup
          </label>
          <label>Pickup price (₹)
            <input type="number" min="0" step="1" value={form.pickupRupees} onChange={(e) => setForm({ ...form, pickupRupees: e.target.value })} disabled={!form.doorstepPickup} />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={Boolean(form.doorstepDrop)} onChange={(e) => setForm({ ...form, doorstepDrop: e.target.checked })} style={{ width: "auto" }} />
            Offer doorstep drop
          </label>
          <label>Drop price (₹)
            <input type="number" min="0" step="1" value={form.dropRupees} onChange={(e) => setForm({ ...form, dropRupees: e.target.value })} disabled={!form.doorstepDrop} />
          </label>
        </div>
        <p className="muted">These pickup and drop amounts are added to the booking total when the customer or staff selects them.</p>
        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={form.published} onChange={(e) => setForm({ ...form, published: e.target.checked })} style={{ width: "auto" }} />
          Published
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={form.featured} onChange={(e) => setForm({ ...form, featured: e.target.checked })} style={{ width: "auto" }} />
          Featured
        </label>
        <label>Image URL
          <input
            value={form.imageUrl}
            onChange={(e) => setForm({ ...form, imageUrl: e.target.value })}
            placeholder="https://..."
          />
        </label>
        <div className="row">
          <button
            type="button"
            className="ghost"
            onClick={() => {
              if (form.imageUrl) {
                setImages((imgs) => [...imgs, form.imageUrl]);
                setForm({ ...form, imageUrl: "" });
              }
            }}
          >
            Add image URL
          </button>
          <MediaPicker onPick={(url) => setImages((imgs) => [...imgs, url])} />
        </div>
        {images.length ? (
          <div className="row" style={{ marginTop: 8 }}>
            {images.map((url, i) => (
              <button
                key={`${url}-${i}`}
                type="button"
                className="ghost"
                title="Remove"
                onClick={() => setImages((imgs) => imgs.filter((_, idx) => idx !== i))}
                style={{ padding: 4 }}
              >
                <img src={url} alt="" style={{ width: 72, height: 48, objectFit: "cover", borderRadius: 6 }} />
              </button>
            ))}
          </div>
        ) : null}
      </form>

      {editingId ? (
      <form className="card" onSubmit={savePrice} style={{ marginTop: 14 }}>
        <h3>Pricing {selected ? `· ${selected.name}` : ""}</h3>
        <p className="muted">Leave season dates empty for the base rate. Seasonal windows override the base rate while they are active.</p>
        <div className="row">
          <label>Rental
            <select value={price.rentalType} onChange={(e) => setPrice({ ...price, rentalType: e.target.value })}>
              {RENTAL_TYPES.map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label>Daily / 24h (paise)<input type="number" value={price.dailyPaise} onChange={(e) => setPrice({ ...price, dailyPaise: e.target.value })} /></label>
          <label>Under 12h (paise)<input type="number" value={price.under12Paise} onChange={(e) => setPrice({ ...price, under12Paise: e.target.value })} /></label>
          <label>Extra km (paise)<input type="number" value={price.extraKmPaise} onChange={(e) => setPrice({ ...price, extraKmPaise: e.target.value })} /></label>
          <label>Deposit (paise)<input type="number" value={price.depositPaise} onChange={(e) => setPrice({ ...price, depositPaise: e.target.value })} /></label>
        </div>
        <div className="row">
          <label>Season start<input type="date" value={price.startsOn} onChange={(e) => setPrice({ ...price, startsOn: e.target.value })} /></label>
          <label>Season end<input type="date" value={price.endsOn} onChange={(e) => setPrice({ ...price, endsOn: e.target.value })} /></label>
        </div>
        <button type="submit" disabled={!price.carModelId}>Save pricing rule</button>
        {selected?.pricingRules?.length ? (
          <table style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>Type</th>
                <th>24h</th>
                <th>≤12h</th>
                <th>Season</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {selected.pricingRules.map((r) => (
                <tr key={r.id}>
                  <td>{r.rentalType}</td>
                  <td>₹{(r.dailyPaise / 100).toLocaleString("en-IN")}</td>
                  <td>
                    {r.under12Paise != null
                      ? `₹${(r.under12Paise / 100).toLocaleString("en-IN")}`
                      : "—"}
                  </td>
                  <td>
                    {r.startsOn || r.endsOn
                      ? `${r.startsOn ? String(r.startsOn).slice(0, 10) : "…"} → ${r.endsOn ? String(r.endsOn).slice(0, 10) : "…"}`
                      : "base"}
                  </td>
                  <td>
                    <button type="button" className="ghost" onClick={() => deletePrice(r.id)}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </form>
      ) : null}
      </SidePanel>
    </div>
  );
}
