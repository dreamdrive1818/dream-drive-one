"use client";

import { useEffect, useState } from "react";
import { applyTheme, getTheme } from "../lib/theme";
import { Icon } from "./icons";

export default function ThemeToggle({ compact = false }) {
  const [theme, setTheme] = useState(null);

  useEffect(() => {
    const current = getTheme();
    setTheme(current);
    applyTheme(current);
    function onTheme(event) {
      setTheme(event.detail === "light" ? "light" : "dark");
    }
    window.addEventListener("dd-theme", onTheme);
    return () => window.removeEventListener("dd-theme", onTheme);
  }, []);

  const light = theme === "light";
  const ready = theme != null;
  return (
    <button
      type="button"
      className={compact ? "dd-icon-btn" : "ghost theme-toggle"}
      aria-label={!ready ? "Toggle color theme" : light ? "Switch to dark mode" : "Switch to light mode"}
      title={!ready ? "Theme" : light ? "Dark mode" : "Light mode"}
      onClick={() => setTheme(applyTheme(light ? "dark" : "light"))}
    >
      <Icon name={light ? "moon" : "sun"} size={17} />
      {compact ? null : <span>{light ? "Dark" : "Light"}</span>}
    </button>
  );
}
