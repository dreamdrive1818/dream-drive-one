"use client";

export const EMPTY_ADDRESS = { line1: "", line2: "", city: "", state: "", zip: "" };

export function maxDob() {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 18);
  return d.toISOString().slice(0, 10);
}

export function addressPayload(address) {
  if (!address || !Object.values(address).some((v) => String(v || "").trim())) return undefined;
  return address;
}

/** Customer essentials shared by the new-booking form and booking detail. */
export default function CustomerFields({ value, onChange, required = false, showAddress = true }) {
  const set = (key) => (e) => onChange({ ...value, [key]: e.target.value });
  const address = value.address || EMPTY_ADDRESS;
  const setAddr = (key) => (e) => onChange({ ...value, address: { ...address, [key]: e.target.value } });
  return (
    <>
      <div className="dd-form-grid">
        <label>
          Full name{required ? " *" : ""}
          <input value={value.fullName || ""} onChange={set("fullName")} placeholder="As on ID" required={required} />
        </label>
        <label>
          Mobile number{required ? " *" : ""}
          <input type="tel" inputMode="numeric" value={value.phone || ""} onChange={set("phone")} placeholder="10-digit mobile" required={required} />
        </label>
        <label>
          Date of birth{required ? " *" : ""}
          <input type="date" max={maxDob()} value={value.dateOfBirth || ""} onChange={set("dateOfBirth")} required={required} />
        </label>
      </div>
      {showAddress ? (
        <div className="dd-form-grid">
          <label className="span-2">
            Address line 1
            <input value={address.line1 || ""} onChange={setAddr("line1")} placeholder="House no., street" />
          </label>
          <label>
            Address line 2
            <input value={address.line2 || ""} onChange={setAddr("line2")} placeholder="Area, landmark" />
          </label>
          <label>City<input value={address.city || ""} onChange={setAddr("city")} /></label>
          <label>State<input value={address.state || ""} onChange={setAddr("state")} /></label>
          <label>PIN code<input inputMode="numeric" maxLength={6} value={address.zip || ""} onChange={setAddr("zip")} /></label>
        </div>
      ) : null}
    </>
  );
}
