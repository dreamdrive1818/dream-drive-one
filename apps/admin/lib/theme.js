const KEY = "dd_admin_theme";

export function getTheme() {
  if (typeof window === "undefined") return "dark";
  const saved = window.localStorage.getItem(KEY);
  return saved === "light" ? "light" : "dark";
}

export function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  if (typeof document === "undefined") return next;
  document.documentElement.setAttribute("data-theme", next);
  document.documentElement.style.colorScheme = next;
  try {
    window.localStorage.setItem(KEY, next);
  } catch {
    /* Private mode can block storage; the current page still switches. */
  }
  window.dispatchEvent(new CustomEvent("dd-theme", { detail: next }));
  return next;
}

export function toggleTheme() {
  return applyTheme(getTheme() === "light" ? "dark" : "light");
}
