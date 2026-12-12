"use client";

import { useState } from "react";
import { api, prefetch, seedApi, setToken } from "../lib/api";
import { isStaff } from "../lib/rbac";
import Modal from "./Modal";

export default function StaffLoginModal({ open, onSuccess, title = "Sign in to continue" }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await api("/v1/auth/staff-login", {
        method: "POST",
        body: { email: email.trim().toLowerCase(), password },
        retries: 0,
      });
      setToken(res.token);
      const me = res.user;
      if (!me || !isStaff(me.roles)) {
        localStorage.removeItem("dd_token");
        setError("This account is not staff.");
        return;
      }
      seedApi("/v1/me", me);
      prefetch([
        "/v1/admin/dashboard",
        "/v1/admin/cities",
        "/v1/admin/bookings?page=1&pageSize=100",
      ]);
      window.dispatchEvent(new CustomEvent("dd-auth", { detail: { user: me } }));
      onSuccess?.(me);
    } catch (err) {
      localStorage.removeItem("dd_token");
      setError(err.message || "Could not sign in");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={title} onClose={() => undefined} busy={busy} closable={false}>
      <p className="muted" style={{ marginTop: 0 }}>
        Staff email and password required to open this booking task.
      </p>
      <form onSubmit={submit} className="login-form">
        <label>
          Email
          <input
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
        <label>
          Password
          <span className="login-pass">
            <input
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <button type="button" className="ghost login-eye" onClick={() => setShowPassword((v) => !v)}>
              {showPassword ? "Hide" : "Show"}
            </button>
          </span>
        </label>
        {error && <p className="err">{error}</p>}
        <button type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </Modal>
  );
}
