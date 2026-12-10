import { saveDraft } from "./components/Composer.tsx";
import { clearAttachments } from "./components/composer/attachments.ts";
import { forgetMcpAuth } from "./components/sheets/Mcp.tsx";
import { liveThought } from "./components/thoughts.ts";
import { t } from "./i18n/index.ts";
import { nav } from "./nav.ts";
import { forgetCopy, setCopyPinned } from "./offline.ts";
import { forgetSide } from "./sideQuestions.ts";
import { getState, onSessions, toast } from "./state.ts";

// The temporary sessions of the lists this tab was given, by id only: one missing from a later list was erased, by
// this device or another or a reboot, and is forgotten here too, after a reload as well.
const SEEN_KEY = "ccrc.temps";

function seen(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function keep(ids: string[]): void {
  try {
    if (ids.length) sessionStorage.setItem(SEEN_KEY, JSON.stringify(ids));
    else sessionStorage.removeItem(SEEN_KEY);
  } catch {}
}

// What the phone keeps of a temporary session once it is erased: nothing. Its draft, the files attached to its next
// message, its side questions, the start of a thought it streamed, a sign-in under way, a pin and a copy go.
function forgetTemp(sessionId: string): void {
  saveDraft(sessionId, "");
  clearAttachments(sessionId);
  forgetSide(sessionId);
  liveThought(sessionId, "", undefined);
  forgetMcpAuth(sessionId);
  setCopyPinned({ id: sessionId }, false);
  void forgetCopy(sessionId);
  keep(seen().filter((id) => id !== sessionId));
}

// A temporary session erased: forgotten, and its chat, when on screen, goes home saying so.
export function tempGone(sessionId: string): void {
  forgetTemp(sessionId);
  const r = getState().route;
  if (r.name !== "chat" || r.sessionId !== sessionId) return;
  nav.open({ name: "home" });
  toast(t("임시 세션을 삭제했습니다"));
}

export function watchTemps(): void {
  onSessions((sessions) => {
    const listed = new Set(sessions.map((s) => s.id));
    for (const id of seen()) if (!listed.has(id)) tempGone(id);
    keep(sessions.filter((s) => s.temp).map((s) => s.id));
  });
}
