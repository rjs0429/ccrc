import { useSyncExternalStore } from "react";
import type { LangPref } from "./i18n/index.ts";
import { COPY_SESSIONS } from "./offlineCopy.ts";

// Preferences of this browser, kept in localStorage.
export interface Prefs {
  // Enter sends the message (Shift+Enter adds a line); otherwise Ctrl/Cmd+Enter sends.
  enterToSend: boolean;
  // The end of the last conversations shown stays on this browser, to read while the laptop cannot be reached.
  keepCopies: boolean;
  // How many of the last conversations shown stay, besides the pinned ones (0 to COPY_SESSIONS_MAX).
  copySessions: number;
  // Thinking shows open from the start, as it streams too; a box opened or closed by hand keeps that.
  thinkingOpen: boolean;
  // The message a reply answers stays at the top of the conversation while the reply scrolls by; unset, as VS Code's
  // claudeCode.pinPrompt says.
  pinPrompt?: boolean;
  // The language of the app, here and on the login screen.
  lang: LangPref;
}

const KEY = "ccrc.prefs";
const DEFAULTS: Prefs = { enterToSend: false, keepCopies: true, copySessions: COPY_SESSIONS, thinkingOpen: false, lang: "auto" };
const listeners = new Set<() => void>();

function load(): Prefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>) };
  } catch {
    return DEFAULTS;
  }
}

let prefs = load();

export function getPrefs(): Prefs {
  return prefs;
}

export function setPrefs(patch: Partial<Prefs>): void {
  prefs = { ...prefs, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {}
  for (const l of listeners) l();
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => prefs,
  );
}
