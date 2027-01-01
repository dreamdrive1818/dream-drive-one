"use client";

import { useEffect, useState } from "react";
import { api, peekApi } from "./api";

/** Returns `can(...roles)` for the signed-in staff member. Super admins can do everything. */
export function useCan() {
  const [roles, setRoles] = useState(() => peekApi("/v1/me")?.roles || []);
  useEffect(() => {
    let live = true;
    api("/v1/me")
      .then((me) => live && setRoles(me?.roles || []))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return (...allowed) => roles.includes("SUPER_ADMIN") || allowed.some((role) => roles.includes(role));
}
