import type { DisplayItem } from "../../broker/src/protocol.ts";

// What the phone keeps of the conversations it showed, to read while the broker cannot be reached: the end of the last
// few, their words only. Tool input and output, diffs, command output and thinking stay on the laptop, as do pictures.
// The conversations pinned from their menu stay besides the last few, with more of their end.
export const COPY_SESSIONS = 5;
export const COPY_SESSIONS_MAX = 20;
export const PIN_MAX = 10;
export const COPY_ITEMS = 80;
export const COPY_CHARS = 160 * 1024;
export const PIN_ITEMS = 200;
export const PIN_CHARS = 400 * 1024;

export interface CopyLimits {
  items: number;
  chars: number;
}

export const AUTO_LIMITS: CopyLimits = { items: COPY_ITEMS, chars: COPY_CHARS };
export const PIN_LIMITS: CopyLimits = { items: PIN_ITEMS, chars: PIN_CHARS };
// The login's idle time when the broker does not say (its default).
export const COPY_IDLE_MINUTES = 720;
const TEXT_MAX = 20_000;
const MESSAGE_MAX = 4000;
// Calls whose input is what was said: a question, a plan, files sent with their caption.
const SAID = new Set(["AskUserQuestion", "ExitPlanMode", "SendUserFile"]);

export interface SavedChat {
  sessionId: string;
  title: string;
  cwd: string;
  branch?: string;
  savedAt: number;
  items: DisplayItem[];
  // The conversation goes on before the first item kept.
  cut: boolean;
}

// A conversation pinned to stay in the copy; its title and place show in the list until it is first saved.
export interface CopyPin {
  sessionId: string;
  title: string;
  cwd: string;
  at: number;
}

// A line of the settings' list of what the copy holds: a pinned conversation not opened since has no savedAt.
export interface CopyRow {
  sessionId: string;
  title: string;
  cwd: string;
  savedAt?: number;
  bytes: number;
  pinned: boolean;
}

// Until when the copy may show: as long as the login would last without activity. stamp: when the login's password was
// set, so a change made anywhere drops what was kept before it.
export interface CopyLogin {
  until: number;
  stamp?: string;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

export function keptItem(item: DisplayItem): DisplayItem | undefined {
  switch (item.kind) {
    case "thinking":
      return undefined;
    case "user":
    case "assistant":
      return { ...item, text: clip(item.text, TEXT_MAX) };
    case "message":
      return { ...item, text: clip(item.text, MESSAGE_MAX) };
    case "tool": {
      const { kind, id, ts, name, summary, file, reply, sent, sentCut, by, result, sub } = item;
      return {
        kind,
        id,
        ...(ts ? { ts } : {}),
        name,
        summary,
        input: SAID.has(name) ? item.input : null,
        ...(result ? { result: { text: "", isError: result.isError, truncated: false } } : {}),
        ...(file ? { file } : {}),
        ...(sub ? { sub: { tools: sub.tools, recent: [], ...(sub.ended ? { ended: sub.ended } : {}) } } : {}),
        ...(reply ? { reply } : {}),
        ...(sent ? { sent } : {}),
        ...(sentCut ? { sentCut } : {}),
        ...(by ? { by } : {}),
      };
    }
    case "command": {
      const { kind, id, ts, name, args } = item;
      return { kind, id, ...(ts ? { ts } : {}), ...(name ? { name } : {}), ...(args ? { args } : {}), text: "" };
    }
    case "shell": {
      const { kind, id, ts, command } = item;
      return { kind, id, ...(ts ? { ts } : {}), command };
    }
    case "task": {
      const { kind, id, ts, status, summary } = item;
      return { kind, id, ...(ts ? { ts } : {}), ...(status ? { status } : {}), summary };
    }
    case "note":
      return item.text ? { ...item, text: clip(item.text, TEXT_MAX) } : item;
    case "notice":
      return { ...item, text: clip(item.text, MESSAGE_MAX), ...(item.detail ? { detail: clip(item.detail, MESSAGE_MAX) } : {}) };
  }
}

const chars = (item: DisplayItem) => JSON.stringify(item).length;

// The end of a conversation as the copy keeps it, from the latest part when a gap splits what the phone holds
// (gapBefore: the first item after the gap).
export function copied(items: DisplayItem[], o: { hasMore: boolean; gapBefore?: string }, limits = AUTO_LIMITS): { items: DisplayItem[]; cut: boolean } {
  const start = o.gapBefore ? Math.max(0, items.findIndex((i) => i.id === o.gapBefore)) : 0;
  const out: DisplayItem[] = [];
  let size = 0;
  let at = items.length;
  for (; at > start && out.length < limits.items; at--) {
    const item = keptItem(items[at - 1]);
    if (!item) continue;
    const n = chars(item);
    if (out.length && size + n > limits.chars) break;
    size += n;
    out.push(item);
  }
  const cut = o.hasMore || start > 0 || items.slice(start, at).some((i) => i.kind !== "thinking");
  return { items: out.reverse(), cut };
}

// A copy written again goes on into what the last copy held before its first item, within the limits, so that a
// conversation opened with less of it on the phone keeps what was saved. They meet at the new one's first item, the next
// item the same where both have one; the part taken never repeats an item of the new one.
export function grown(prev: { items: DisplayItem[]; cut: boolean } | undefined, next: { items: DisplayItem[]; cut: boolean }, limits = AUTO_LIMITS): { items: DisplayItem[]; cut: boolean } {
  if (!prev || !next.cut || !next.items.length || next.items.length >= limits.items) return next;
  const at = prev.items.findIndex((i) => i.id === next.items[0].id);
  if (at < 1) return next;
  const after = prev.items[at + 1];
  if (after && next.items.length > 1 && after.id !== next.items[1].id) return next;
  const ids = new Set(next.items.map((i) => i.id));
  let size = next.items.reduce((n, i) => n + chars(i), 0);
  let from = at;
  while (from > 0 && next.items.length + at - from < limits.items && !ids.has(prev.items[from - 1].id)) {
    const n = chars(prev.items[from - 1]);
    if (size + n > limits.chars) break;
    size += n;
    from--;
  }
  if (from === at) return next;
  return { items: [...prev.items.slice(from, at), ...next.items], cut: from > 0 || prev.cut };
}

// How many conversations the copy keeps besides the pinned ones, as the device's setting says.
export function autoCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(COPY_SESSIONS_MAX, Math.max(0, Math.round(v))) : COPY_SESSIONS;
}

// The copies to drop, of those saved oldest first: the oldest beyond `auto` of those not pinned.
export function dropped(oldestFirst: readonly string[], pinned: ReadonlySet<string>, auto: number): string[] {
  const loose = oldestFirst.filter((id) => !pinned.has(id));
  return loose.slice(0, Math.max(0, loose.length - auto));
}

// The pins as kept in the browser; what does not read as one is left out.
export function readPins(raw: string | null): CopyPin[] {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const out: CopyPin[] = [];
  for (const p of v as Partial<CopyPin>[]) {
    if (!p || typeof p.sessionId !== "string" || !p.sessionId || out.some((o) => o.sessionId === p.sessionId)) continue;
    out.push({ sessionId: p.sessionId, title: typeof p.title === "string" ? p.title : "", cwd: typeof p.cwd === "string" ? p.cwd : "", at: typeof p.at === "number" ? p.at : 0 });
  }
  return out.slice(0, PIN_MAX);
}

// The settings' list: the pinned first, a pin not saved yet after those saved, then the rest, the last saved first.
export function copyRows(saved: readonly (Pick<SavedChat, "sessionId" | "title" | "cwd" | "savedAt"> & { bytes: number })[], pins: readonly CopyPin[]): CopyRow[] {
  const pinned = new Set(pins.map((p) => p.sessionId));
  const rows: CopyRow[] = saved.map((c) => ({ sessionId: c.sessionId, title: c.title, cwd: c.cwd, savedAt: c.savedAt, bytes: c.bytes, pinned: pinned.has(c.sessionId) }));
  for (const p of pins) if (!rows.some((r) => r.sessionId === p.sessionId)) rows.push({ sessionId: p.sessionId, title: p.title, cwd: p.cwd, bytes: 0, pinned: true });
  return rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.savedAt ?? -1) - (a.savedAt ?? -1));
}

export function usable(login: CopyLogin | undefined, now = Date.now()): boolean {
  return Boolean(login && now < login.until);
}

// The password was set again since the copy was kept.
export function passwordChanged(login: CopyLogin | undefined, stamp: string | undefined): boolean {
  return Boolean(login?.stamp && stamp && login.stamp !== stamp);
}

// The broker moves a login's last activity at most once a minute, so the login may end up to a minute before its idle
// time counted from the phone's last contact.
const LAST_SEEN_STEP_MS = 60_000;

export function untilAfter(contact: number, idleMinutes = COPY_IDLE_MINUTES): number {
  return contact + idleMinutes * 60_000 - LAST_SEEN_STEP_MS;
}

// What /api/me said at `now` of when a passkey has to confirm the login again, by the phone's clock: at once while one
// is due, else a minute early for the time the answer took on its way.
const ANSWER_MARGIN_MS = 60_000;

export function confirmByOf(me: { passkey?: string; passkeyLeftMs?: number }, now: number): number | undefined {
  if (me.passkey) return now;
  return me.passkeyLeftMs === undefined ? undefined : now + Math.max(0, me.passkeyLeftMs - ANSWER_MARGIN_MS);
}

// Until when the copy may show: the login's idle time after the last contact, and no later than a passkey's
// confirmation, which the phone could not give while the laptop is away.
export function copyUntil(contact: number, idleMinutes: number, confirmBy?: number): number {
  const until = untilAfter(contact, idleMinutes);
  return confirmBy === undefined ? until : Math.min(until, confirmBy);
}

// When the broker last took in something the phone sent, which is what it counts the login's idle time from: a request
// from when it was made, once answered; what went on the socket, and the socket's opening, once the broker's next
// message shows that the connection carried it. The broker's own messages say nothing of the phone's activity.
export class Contact {
  at = 0;
  private unheard = 0;

  // Whether the contact moved.
  answered(madeAt: number): boolean {
    if (madeAt <= this.at) return false;
    this.at = madeAt;
    return true;
  }

  sent(at: number): void {
    this.unheard = at;
  }

  heard(): boolean {
    const sent = this.unheard;
    this.unheard = 0;
    return sent ? this.answered(sent) : false;
  }

  // The socket closed: what it did not answer may not have arrived.
  lost(): void {
    this.unheard = 0;
  }

  reset(): void {
    this.at = 0;
    this.unheard = 0;
  }
}
