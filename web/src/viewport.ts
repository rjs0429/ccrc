import { useEffect, type RefObject } from "react";
import { note } from "./trail.ts";

// Mirrors the visual viewport into CSS variables. The keyboard shrinks only the visual viewport, as the page's viewport
// asks for no interactive-widget (index.html).
const KEYBOARD_MIN_PX = 120;
// The tiny variant's 15rem, for a visible area the keyboard leaves that short.
const TINY_PX = 240;
// Above this scale a pinch zoom shows only part of the page.
const ZOOMED_SCALE = 1.01;

export function trackViewport(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  let last = "";
  // iOS takes the keyboard down while a screenshot is on screen and may leave the field focused when the page has focus
  // again, showing only the bar above the keyboard; letting go of the field takes that bar down too.
  let away = false;
  const back = () => {
    if (!away || !document.hasFocus() || root.hasAttribute("data-keyboard")) return;
    away = false;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };
  const update = () => {
    const height = `${Math.round(vv.height)}px`;
    const top = `${Math.max(0, Math.round(vv.offsetTop))}px`;
    const keyboard = root.clientHeight - vv.height * vv.scale > KEYBOARD_MIN_PX;
    const tiny = keyboard && vv.height * vv.scale < TINY_PX;
    const zoomed = vv.scale > ZOOMED_SCALE;
    const key = `${height} ${top} ${keyboard} ${tiny} ${zoomed}`;
    if (key === last) return;
    last = key;
    if (keyboard !== root.hasAttribute("data-keyboard")) note(keyboard ? "keyboard" : "keyboard-down", vv.height);
    root.style.setProperty("--vv-height", height);
    root.style.setProperty("--vv-top", top);
    root.toggleAttribute("data-keyboard", keyboard);
    root.toggleAttribute("data-tiny", tiny);
    root.toggleAttribute("data-zoomed", zoomed);
    back();
  };
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  window.addEventListener("blur", () => {
    if (root.hasAttribute("data-keyboard")) away = true;
  });
  window.addEventListener("focus", back);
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
