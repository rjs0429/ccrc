import type { DisplayItem, SessionSummary } from "../../broker/src/protocol.ts";
import type { Me } from "./api.ts";
import { getPrefs } from "./prefs.ts";
import {
  AUTO_LIMITS,
  COPY_IDLE_MINUTES,
  Contact,
  PIN_LIMITS,
  PIN_MAX,
  autoCount,
  confirmByOf,
  copied,
  copyRows,
  copyUntil,
  dropped,
  grown,
  passwordChanged,
  readPins,
  usable,
  type CopyLimits,
  type CopyLogin,
  type CopyPin,
  type CopyRow,
  type SavedChat,
} from "./offlineCopy.ts";
import type { Chat } from "./state.ts";

// The phone's copy of recent conversations in IndexedDB, and in localStorage until when it may show and which
// conversations are pinned. It belongs to the login it was made under: whatever ends that login, or sets its password
// again, drops it, the pins too.
const DB = "ccrc-copy";
const STORE = "chats";
const BY_TIME = "savedAt";
const LOGIN_KEY = "ccrc.copyLogin";
const PINS_KEY = "ccrc.copyPins";
// Each answer of the broker moves the copy's end; writing it down at most this often leaves it a little short of the
// login's.
const WRITE_MS = 30_000;
const END_CHECK_MAX_MS = 3_600_000;

let db: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  if (!db) {
    db = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "sessionId" }).createIndex(BY_TIME, BY_TIME);
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => {
          d.close();
          db = undefined;
        };
        resolve(d);
      };
      req.onerror = () => reject(req.error);
    });
    db.catch(() => (db = undefined));
  }
  return db;
}

function finished(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = t.onabort = () => reject(t.error);
  });
}

function answer<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// Saves, reads and clears go one at a time in the order asked: a clear comes after every save asked before it.
let queue: Promise<unknown> = Promise.resolve();
function queued<T>(op: () => Promise<T>): Promise<T> {
  const next = queue.then(op, op);
  queue = next.catch(() => {});
  return next;
}

const watchers = new Set<() => void>();

// Called after the copy changed: a conversation saved or the whole copy dropped.
export function onCopies(fn: () => void): () => void {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

function changed(): void {
  for (const fn of watchers) fn();
}

let signedIn = false;
// The items and title last kept, so a chat that changed only in what the copy leaves out is not written again.
let lastKept: { items: Chat["items"]; title: string; pinned: boolean } | undefined;
// The copy last written, which the next one of the same conversation goes on from.
let held: SavedChat | undefined;
let pins = loadPins();
let idleMinutes = COPY_IDLE_MINUTES;
// When a passkey has to confirm the login again, by this page's clock.
let confirmBy: number | undefined;
let stamp: string | undefined;
const contact = new Contact();
let written = 0;
// The copy went because its time ran out: its end is not written again until the next contact or /api/me clears this.
let ended = false;
let endTimer: number | undefined;

function readLogin(): CopyLogin | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(LOGIN_KEY) ?? "null") as Partial<CopyLogin> | null;
    return v && typeof v.until === "number" ? { until: v.until, ...(typeof v.stamp === "string" ? { stamp: v.stamp } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

function writeLogin(): void {
  if (!signedIn || !contact.at || ended) return;
  written = Date.now();
  try {
    localStorage.setItem(LOGIN_KEY, JSON.stringify({ until: copyUntil(contact.at, idleMinutes, confirmBy), ...(stamp ? { stamp } : {}) }));
  } catch {}
  checkEnd();
}

// Until when the copy may show: from this page's contact while it knows its login, else as written down.
function login(): CopyLogin | undefined {
  return signedIn && contact.at ? { until: copyUntil(contact.at, idleMinutes, confirmBy) } : readLogin();
}

// When the copy stops showing; undefined when there is none to show.
export function copyEnd(): number | undefined {
  return login()?.until;
}

function shows(): boolean {
  return getPrefs().keepCopies && usable(login());
}

// The copy went because its time ran out.
export function copyEnded(): boolean {
  return ended;
}

// The copy goes once its end comes, also while a screen shows it, and is looked at again whenever the page shows: a
// page the phone suspended runs its timers late.
function checkEnd(): void {
  clearTimeout(endTimer);
  endTimer = undefined;
  const l = login();
  if (!l || ended) return;
  const left = l.until - Date.now();
  if (left > 0) {
    endTimer = window.setTimeout(checkEnd, Math.min(left, END_CHECK_MAX_MS));
    return;
  }
  ended = true;
  void forgetCopies();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkEnd();
});
window.addEventListener("pageshow", checkEnd);
checkEnd();

// What /api/me said of this browser's login.
export function copyLogin(me: Me): void {
  if (!me.loggedIn) return copyLoggedOut();
  if (passwordChanged(readLogin(), me.loginSetAt)) void forgetCopies();
  idleMinutes = me.leaseIdleMinutes ?? COPY_IDLE_MINUTES;
  stamp = me.loginSetAt;
  confirmBy = confirmByOf(me, Date.now());
  if (!signedIn) contact.answered(Date.now());
  signedIn = true;
  ended = false;
  writeLogin();
}

// Whether this page knows its login, and when a passkey has to confirm it next: once one has, /api/me tells again.
export function copySignedIn(): boolean {
  return signedIn && (confirmBy === undefined || confirmBy > Date.now());
}

// The login waits for a passkey: the copy goes, as the phone could not show it otherwise while the laptop is away.
export function copyPasskeyDue(): void {
  confirmBy = Date.now();
  if (signedIn) writeLogin();
  else void forgetCopies();
}

export function copyLoggedOut(): void {
  signedIn = false;
  contact.reset();
  confirmBy = undefined;
  ended = false;
  void forgetCopies();
}

function moved(): void {
  ended = false;
  if (contact.at - written >= WRITE_MS) writeLogin();
}

export function noteAnswered(madeAt: number): void {
  if (signedIn && contact.answered(madeAt)) moved();
}

// Something went on the socket, or it opened.
export function noteSent(): void {
  if (signedIn) contact.sent(Date.now());
}

export function noteHeard(): void {
  if (signedIn && contact.heard()) moved();
}

export function noteLost(): void {
  contact.lost();
}

export function flushContact(): void {
  writeLogin();
}

// Pins go with the login written down beside them: without it they are dropped.
function loadPins(): CopyPin[] {
  try {
    if (readLogin()) return readPins(localStorage.getItem(PINS_KEY));
    localStorage.removeItem(PINS_KEY);
  } catch {}
  return [];
}

// Another tab of this browser pinned or unpinned a conversation, or dropped the copy.
window.addEventListener("storage", (e) => {
  if (e.key !== PINS_KEY && e.key !== null && !(e.key === LOGIN_KEY && e.newValue === null)) return;
  pins = loadPins();
  lastKept = undefined;
  held = undefined;
  changed();
});

function savePins(next: CopyPin[]): void {
  pins = next;
  try {
    if (next.length) localStorage.setItem(PINS_KEY, JSON.stringify(next));
    else localStorage.removeItem(PINS_KEY);
  } catch {}
}

export function copyPinned(sessionId: string): boolean {
  return pins.some((p) => p.sessionId === sessionId);
}

export function copyPinsFull(): boolean {
  return pins.length >= PIN_MAX;
}

// Deletes, in the transaction, the copies beyond the device's count of those not pinned.
async function trimIn(store: IDBObjectStore): Promise<string[]> {
  const keys = (await answer(store.index(BY_TIME).getAllKeys())) as string[];
  const gone = dropped(keys, new Set(pins.map((p) => p.sessionId)), autoCount(getPrefs().copySessions));
  for (const key of gone) store.delete(key);
  return gone;
}

function forgot(ids: readonly string[]): void {
  if (!ids.length) return;
  if (held && ids.includes(held.sessionId)) held = undefined;
  lastKept = undefined;
}

// Keeps the end of the chat on screen, as the newest of the copy; a pinned chat keeps more of it. A temporary session
// is never kept.
export function keepCopy(chat: Chat, summary?: SessionSummary): Promise<void> {
  if (!signedIn || !shows() || !chat.loaded || summary?.temp || chat.state?.temp) return Promise.resolve();
  const pinned = copyPinned(chat.sessionId);
  if (!pinned && !autoCount(getPrefs().copySessions)) return Promise.resolve();
  const title = summary?.title || chat.state?.title || "";
  if (lastKept?.items === chat.items && lastKept.title === title && lastKept.pinned === pinned) return Promise.resolve();
  lastKept = { items: chat.items, title, pinned };
  const limits = pinned ? PIN_LIMITS : AUTO_LIMITS;
  const fresh = copied(chat.items, { hasMore: chat.hasMore, gapBefore: chat.gap?.before }, limits);
  if (!fresh.items.length) return Promise.resolve();
  return write({ sessionId: chat.sessionId, title, cwd: chat.state?.cwd ?? summary?.cwd ?? "", ...(summary?.branch ? { branch: summary.branch } : {}) }, fresh, limits);
}

// Keeps the end of a pinned conversation the phone does not show, as the broker gave it. asked: when it was asked for;
// a copy saved since then is newer and stays.
export function keepPinned(meta: CopyMeta, items: DisplayItem[], hasMore: boolean, asked: number): Promise<void> {
  if (!signedIn || !shows() || !copyPinned(meta.sessionId)) return Promise.resolve();
  const fresh = copied(items, { hasMore }, PIN_LIMITS);
  if (!fresh.items.length) return Promise.resolve();
  return write(meta, fresh, PIN_LIMITS, asked);
}

type CopyMeta = Pick<SavedChat, "sessionId" | "title" | "cwd" | "branch">;

function write(meta: CopyMeta, fresh: Pick<SavedChat, "items" | "cut">, limits: CopyLimits, since?: number): Promise<void> {
  writeLogin();
  return queued(async () => {
    const t = (await open()).transaction(STORE, "readwrite");
    const store = t.objectStore(STORE);
    const prev = held?.sessionId === meta.sessionId ? held : await answer(store.get(meta.sessionId) as IDBRequest<SavedChat | undefined>);
    if (since !== undefined && prev && prev.savedAt >= since) return false;
    const rec: SavedChat = { ...meta, savedAt: Date.now(), ...grown(prev, fresh, limits) };
    store.put(rec);
    const gone = await trimIn(store);
    await finished(t);
    held = rec;
    forgot(gone);
    return true;
  })
    .then((wrote) => {
      if (wrote) changed();
    })
    .catch(() => {});
}

// Drops the copies beyond the device's count of those not pinned, as after the count or a pin changed.
export function trimCopies(): Promise<void> {
  return queued(async () => {
    const t = (await open()).transaction(STORE, "readwrite");
    const gone = await trimIn(t.objectStore(STORE));
    await finished(t);
    return gone;
  })
    .then((gone) => {
      forgot(gone);
      if (gone.length) changed();
    })
    .catch(() => {});
}

// Pins a conversation so it stays in the copy besides the device's count and is written again each time it shows, or
// lets it go back among the others; false when PIN_MAX are pinned already or it is a temporary session.
export function setCopyPinned(session: { id: string; title?: string; cwd?: string; temp?: unknown }, on: boolean): boolean {
  if (on === copyPinned(session.id)) return true;
  if (on && (copyPinsFull() || session.temp)) return false;
  if (on) writeLogin();
  savePins(on ? [{ sessionId: session.id, title: session.title ?? "", cwd: session.cwd ?? "", at: Date.now() }, ...pins] : pins.filter((p) => p.sessionId !== session.id));
  lastKept = undefined;
  changed();
  if (!on) void trimCopies();
  return true;
}

// Deletes one conversation's copy; a pinned one is written again when it next shows.
export function forgetCopy(sessionId: string): Promise<void> {
  return queued(async () => {
    const t = (await open()).transaction(STORE, "readwrite");
    t.objectStore(STORE).delete(sessionId);
    await finished(t);
  })
    .then(() => {
      forgot([sessionId]);
      changed();
    })
    .catch(() => {});
}

// A copy that may no longer show goes when it is asked for. The watchers are not told: they are the ones asking.
function gone<T>(none: T): Promise<T> {
  const l = login();
  if (l && !usable(l)) ended = true;
  return drop().then(() => none);
}

// The conversations kept, newest first; none once the copy may no longer show, which then goes.
export function savedCopies(): Promise<SavedChat[]> {
  if (!shows()) return gone([]);
  return queued(async () => {
    const all = await answer((await open()).transaction(STORE).objectStore(STORE).getAll() as IDBRequest<SavedChat[]>);
    return all.sort((a, b) => b.savedAt - a.savedAt);
  }).catch(() => []);
}

export function savedCopy(sessionId: string): Promise<SavedChat | undefined> {
  if (!shows()) return gone(undefined);
  return queued(async () => {
    const found = await answer((await open()).transaction(STORE).objectStore(STORE).get(sessionId) as IDBRequest<SavedChat | undefined>);
    return found ?? undefined;
  }).catch(() => undefined);
}

// The conversations kept and pinned with their size in bytes, for the settings screen.
export function copyList(): Promise<CopyRow[]> {
  return queued(async () => {
    const all = await answer((await open()).transaction(STORE).objectStore(STORE).getAll() as IDBRequest<SavedChat[]>);
    return copyRows(
      all.map((c) => ({ ...c, bytes: new Blob([JSON.stringify(c)]).size })),
      pins,
    );
  }).catch(() => copyRows([], pins));
}

function drop(): Promise<void> {
  try {
    localStorage.removeItem(LOGIN_KEY);
  } catch {}
  savePins([]);
  written = 0;
  lastKept = undefined;
  held = undefined;
  return queued(async () => {
    held = undefined;
    const t = (await open()).transaction(STORE, "readwrite");
    t.objectStore(STORE).clear();
    await finished(t);
  }).catch(() => {});
}

export function forgetCopies(): Promise<void> {
  return drop().then(changed);
}
