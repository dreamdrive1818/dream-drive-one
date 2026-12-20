"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { guideForPath, guideKeyForPath } from "../lib/guides";
import { Icon } from "./icons";

const GuideContext = createContext(null);
const INTRO_KEY = "dd_admin_guide_intro";
const DONE_PREFIX = "dd_admin_guide_done:";

function readDone(key) {
  try {
    return localStorage.getItem(DONE_PREFIX + key) === "1";
  } catch {
    return false;
  }
}

function writeDone(key) {
  try {
    localStorage.setItem(DONE_PREFIX + key, "1");
  } catch {
    /* ignore */
  }
}

function readIntroSeen() {
  try {
    return localStorage.getItem(INTRO_KEY) === "1";
  } catch {
    return true;
  }
}

function writeIntroSeen() {
  try {
    localStorage.setItem(INTRO_KEY, "1");
  } catch {
    /* ignore */
  }
}

function findTarget(selector) {
  if (!selector || typeof document === "undefined") return null;
  const parts = String(selector)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const node = document.querySelector(part);
    if (node) return node;
  }
  return null;
}

function contentRect(el) {
  const box = el.getBoundingClientRect();
  const tag = el.tagName;
  if (tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4" || tag === "P" || tag === "SPAN" || tag === "STRONG") {
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      if (text.width > 8 && text.height > 8) {
        return {
          top: Math.min(box.top, text.top),
          left: Math.min(box.left, text.left),
          width: Math.min(box.width, Math.max(text.width, 56)),
          height: Math.max(box.height, text.height),
        };
      }
    } catch {
      /* ignore */
    }
  }
  return box;
}

function padRect(rect, pad = 8) {
  const top = Math.max(8, rect.top - pad);
  const left = Math.max(8, rect.left - pad);
  return {
    top,
    left,
    width: Math.min(window.innerWidth - left - 8, rect.width + pad * 2),
    height: Math.min(window.innerHeight - top - 8, rect.height + pad * 2),
  };
}

export function GuideProvider({ path, children }) {
  const guide = useMemo(() => guideForPath(path), [path]);
  const guideKey = useMemo(() => guideKeyForPath(path), [path]);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [done, setDone] = useState(false);
  const [intro, setIntro] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    setDone(readDone(guideKey));
    setOpen(false);
    setIndex(0);
    if (path === "/" && !readIntroSeen()) setIntro(true);
  }, [guideKey, path]);

  const start = useCallback(() => {
    setIntro(false);
    writeIntroSeen();
    setIndex(0);
    setOpen(true);
  }, []);

  const stop = useCallback((markDone = false) => {
    setOpen(false);
    if (markDone) {
      writeDone(guideKey);
      setDone(true);
    }
  }, [guideKey]);

  const value = useMemo(
    () => ({
      path,
      guide,
      guideKey,
      open,
      index,
      done,
      intro,
      mounted,
      start,
      stop,
      setIndex,
      dismissIntro: () => {
        writeIntroSeen();
        setIntro(false);
      },
    }),
    [path, guide, guideKey, open, index, done, intro, mounted, start, stop]
  );

  return <GuideContext.Provider value={value}>{children}</GuideContext.Provider>;
}

export function useGuide() {
  const ctx = useContext(GuideContext);
  if (!ctx) {
    return {
      guide: guideForPath("/"),
      open: false,
      done: false,
      start: () => {},
      stop: () => {},
    };
  }
  return ctx;
}

export function GuideLaunchButton({ compact = false }) {
  const { start, done, open } = useGuide();
  return (
    <button
      type="button"
      className={`guide-launch${compact ? " is-compact" : ""}${open ? " is-on" : ""}`}
      onClick={start}
      data-guide="guide-launch"
    >
      <Icon name="compass" size={16} />
      <span>{done ? "Replay guide" : "Step-by-step guide"}</span>
    </button>
  );
}

export function SectionGuideBar() {
  const { guide, done, start } = useGuide();
  const count = guide?.steps?.length || 0;
  return (
    <section className="section-guide" data-guide="section-guide">
      <div className="section-guide-copy">
        <span className="section-guide-kicker">
          <Icon name="spark" size={14} />
          Interactive guide
        </span>
        <strong>{guide.title}</strong>
        <p>{guide.blurb}</p>
      </div>
      <div className="section-guide-actions">
        <span className="section-guide-meta">{count} steps{done ? " · completed" : ""}</span>
        <button type="button" className="guide-launch" onClick={start}>
          <Icon name="compass" size={16} />
          <span>{done ? "Replay walkthrough" : "Start walkthrough"}</span>
        </button>
      </div>
    </section>
  );
}

export function GuideIntro() {
  const { intro, start, dismissIntro, guide } = useGuide();
  if (!intro) return null;
  return (
    <div className="guide-intro" role="dialog" aria-modal="true" aria-labelledby="guide-intro-title">
      <div className="guide-intro-card">
        <span className="section-guide-kicker">
          <Icon name="spark" size={14} />
          Welcome to Dream-Drive ops
        </span>
        <h3 id="guide-intro-title">Want a guided tour?</h3>
        <p>
          Each section has a step-by-step walkthrough. Start with {guide.title.toLowerCase()}, then open Guide on any page.
        </p>
        <div className="guide-intro-actions">
          <button type="button" onClick={start}>
            Start dashboard guide
          </button>
          <button type="button" className="ghost" onClick={dismissIntro}>
            I’ll explore
          </button>
        </div>
      </div>
    </div>
  );
}

export function GuideOverlay() {
  const { open, guide, index, setIndex, stop, mounted } = useGuide();
  const steps = guide?.steps || [];
  const step = steps[index];
  const [box, setBox] = useState(null);
  const [card, setCard] = useState({ top: 24, left: 24 });
  const scrolledStep = useRef(-1);

  const advance = useCallback(() => {
    if (index >= steps.length - 1) stop(true);
    else setIndex(index + 1);
  }, [index, steps.length, setIndex, stop]);

  const sync = useCallback((allowScroll = false) => {
    if (!open || !step) {
      setBox(null);
      return;
    }
    const target = findTarget(step.selector);
    if (!target) {
      setBox(null);
      setCard({
        top: Math.max(24, window.innerHeight / 2 - 140),
        left: Math.max(16, window.innerWidth / 2 - 190),
      });
      return;
    }
    if (allowScroll || scrolledStep.current !== index) {
      target.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
      scrolledStep.current = index;
    }
    const rect = padRect(contentRect(target));
    setBox(rect);
    const cardW = Math.min(380, window.innerWidth - 24);
    const cardH = 250;
    let top = rect.top + rect.height + 14;
    if (top + cardH > window.innerHeight - 12) top = Math.max(12, rect.top - cardH - 14);
    let left = rect.left;
    if (left + cardW > window.innerWidth - 12) left = window.innerWidth - cardW - 12;
    setCard({ top, left: Math.max(12, left) });
  }, [open, step, index]);

  useLayoutEffect(() => {
    if (!open) {
      scrolledStep.current = -1;
      setBox(null);
      return;
    }
    sync(true);
  }, [sync, index, open]);

  useEffect(() => {
    if (!open) return undefined;
    const onWin = () => sync(false);
    window.addEventListener("resize", onWin);
    window.addEventListener("scroll", onWin, true);
    return () => {
      window.removeEventListener("resize", onWin);
      window.removeEventListener("scroll", onWin, true);
    };
  }, [open, sync]);

  useEffect(() => {
    if (!open || !step) return undefined;
    let tries = 0;
    const id = window.setInterval(() => {
      tries += 1;
      sync(false);
      if (findTarget(step.selector) || tries >= 16) window.clearInterval(id);
    }, 140);
    return () => window.clearInterval(id);
  }, [open, step, sync]);

  useEffect(() => {
    if (!open) return undefined;
    function onKey(event) {
      if (event.key === "Escape") stop(false);
      if (event.key === "ArrowRight" || event.key === "Enter") {
        event.preventDefault();
        advance();
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setIndex(Math.max(0, index - 1));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, index, setIndex, stop, advance]);

  useEffect(() => {
    if (!open || !step) return undefined;
    const target = findTarget(step.selector);
    if (!target) return undefined;
    target.classList.add("guide-target-live");
    return () => target.classList.remove("guide-target-live");
  }, [open, step, index]);

  if (!mounted || !open || !step) return null;

  const last = index >= steps.length - 1;
  const ui = (
    <div className="guide-layer" role="dialog" aria-modal="true" aria-labelledby="guide-step-title">
      <button
        type="button"
        className={`guide-scrim${box ? "" : " is-dim"}`}
        aria-label="Close guide"
        onClick={() => stop(false)}
      />
      {box ? (
        <div
          className="guide-spot"
          style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
        />
      ) : null}
      {box ? (
        <button
          type="button"
          className="guide-hole"
          aria-label="Continue guide"
          style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
          onClick={advance}
        />
      ) : null}
      <div className="guide-card" style={{ top: card.top, left: card.left }}>
        <div className="guide-card-top">
          <span className="section-guide-kicker">
            <Icon name="compass" size={14} />
            {guide.title}
          </span>
          <span className="guide-count">
            {index + 1} / {steps.length}
          </span>
        </div>
        <div className="guide-progress" aria-hidden="true">
          <span style={{ width: `${((index + 1) / steps.length) * 100}%` }} />
        </div>
        <h3 id="guide-step-title">{step.title}</h3>
        <p>{step.body}</p>
        {step.tip ? <p className="guide-tip">{step.tip}</p> : null}
        <p className="guide-hint">Click the highlighted area, or use Next. Esc closes.</p>
        <div className="guide-card-actions">
          <button type="button" className="ghost" onClick={() => stop(false)}>
            Skip
          </button>
          <div className="guide-card-nav">
            <button type="button" className="ghost" disabled={index === 0} onClick={() => setIndex(index - 1)}>
              Back
            </button>
            <button type="button" onClick={advance}>
              {last ? "Finish" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(ui, document.body);
}

export function GuideFab() {
  const { start, open } = useGuide();
  if (open) return null;
  return (
    <button type="button" className="guide-fab" onClick={start} aria-label="Open step-by-step guide">
      <Icon name="compass" size={18} />
      <span>Guide</span>
    </button>
  );
}
