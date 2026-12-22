import { useEffect, type RefObject } from "react";
import { NO_AUTOFILL } from "./fields.ts";
import { note } from "./trail.ts";

// Mirrors the visual viewport into CSS variables. The keyboard shrinks only the visual viewport, as the page's viewport
// asks for no interactive-widget (index.html).
const KEYBOARD_MIN_PX = 120;
// The tiny variant's 15rem, for a visible area the keyboard leaves that short.
const TINY_PX = 240;
// Above this scale a pinch zoom shows only part of the page.
const ZOOMED_SCALE = 1.01;
// Within this time of the page getting its focus back, iOS gives it its whole height if the keyboard went away.
const SETTLE_MS = 500;

let keyboardChangedAt = -Infinity;
export const sinceKeyboardChange = (): number => performance.now() - keyboardChangedAt;

export function trackViewport(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  let last = "";
  // iOS takes the keyboard down while another window, such as a screenshot's preview, has the focus, but keeps the page
  // scrolled for it until the next touch gives the focus back; the bar above it stays even after the field is let go of.
  // Meanwhile the page scrolls back and lays out without the keyboard, and lets go of the field once the focus is back.
  let away = false;
  const update = () => {
    const height = `${Math.round(vv.height)}px`;
    const top = `${Math.max(0, Math.round(vv.offsetTop))}px`;
    const shrunk = root.clientHeight - vv.height * vv.scale > KEYBOARD_MIN_PX;
    if (away && !shrunk && document.hasFocus()) {
      away = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    }
    const keyboard = shrunk && !away;
    const tiny = keyboard && vv.height * vv.scale < TINY_PX;
    const zoomed = vv.scale > ZOOMED_SCALE;
    const key = `${height} ${top} ${keyboard} ${tiny} ${zoomed}`;
    if (key === last) return;
    last = key;
    if (keyboard !== root.hasAttribute("data-keyboard")) {
      keyboardChangedAt = performance.now();
      note(keyboard ? "keyboard" : "keyboard-down", vv.height);
    }
    root.style.setProperty("--vv-height", height);
    root.style.setProperty("--vv-top", top);
    root.toggleAttribute("data-keyboard", keyboard);
    root.toggleAttribute("data-tiny", tiny);
    root.toggleAttribute("data-zoomed", zoomed);
  };
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  window.addEventListener("blur", () => {
    const field = document.activeElement;
    if (!root.hasAttribute("data-keyboard") || !(field instanceof HTMLElement) || field.getAttribute("name") !== NO_AUTOFILL.name) return;
    // The window may be the one that fills a password in, which goes to the field with the focus.
    if (field.getAttribute("type") === "password") return;
    away = true;
    update();
    // A Home Screen web app's page rests 1px down and goes back there by itself (topTap.ts).
    window.scrollTo(0, 0);
  });
  window.addEventListener("focus", () => {
    update();
    window.setTimeout(() => {
      if (!away || !document.hasFocus()) return;
      away = false;
      update();
    }, SETTLE_MS);
  });
  update();
}

// A scroll box carries data-fits while all of its content shows: an up-and-down drag there goes to the page, which
// with the iOS keyboard up moves the visible area (styles.css).
export function markFits(el: Element): void {
  el.toggleAttribute("data-fits", el.scrollHeight - el.clientHeight < 1);
}

// Keeps a box's mark as the box, its children or their sizes change; as a ref callback, while the box is there.
export function watchFits(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return;
  const sizes = new ResizeObserver(() => markFits(el));
  const watch = () => {
    sizes.disconnect();
    for (const box of [el, ...el.children]) sizes.observe(box);
  };
  const kids = new MutationObserver(watch);
  kids.observe(el, { childList: true });
  watch();
  return () => {
    sizes.disconnect();
    kids.disconnect();
    el.removeAttribute("data-fits");
  };
}

// The same for a box held in a ref, watched anew when key changes (a box that comes and goes). Observers report in the
// order they were made and this one must report after those that resize its box in their callbacks (the composer's),
// so watching starts in a passive effect.
export function useFits(ref: RefObject<HTMLElement | null>, key?: unknown): void {
  useEffect(() => watchFits(ref.current), [ref, key]);
}
