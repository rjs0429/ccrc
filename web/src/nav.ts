import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { note, trail } from "./trail.ts";

export type SettingsPage = "claude" | "alerts" | "account" | "status";
export type SettingsPart = "permissions";
export type Route =
  | { name: "home" }
  | { name: "chat"; sessionId: string }
  | { name: "new" }
  | { name: "settings"; page?: SettingsPage; part?: SettingsPart };

export function parseRoute(hash: string = location.hash): Route {
  const h = hash.replace(/^#/, "");
  const m = h.match(/^\/s\/([0-9a-f-]{36})$/);
  if (m) return { name: "chat", sessionId: m[1] };
  if (h === "/new") return { name: "new" };
  if (h === "/settings") return { name: "settings" };
  const p = h.match(/^\/settings\/(claude|alerts|account|status)(?:\/(permissions))?$/);
  if (p) return { name: "settings", page: p[1] as SettingsPage, ...(p[2] ? { part: p[2] as SettingsPart } : {}) };
  return { name: "home" };
}

export function routeHash(route: Route): string {
  if (route.name === "chat") return `#/s/${route.sessionId}`;
  if (route.name === "home") return "#/";
  if (route.name === "settings" && route.page) return `#/settings/${route.page}${route.part ? `/${route.part}` : ""}`;
  return `#/${route.name}`;
}

// The screens a route stands on when the app starts there: home, then each level down to it.
export function lineage(route: Route): Route[] {
  if (route.name === "home") return [route];
  if (route.name !== "settings" || !route.page) return [{ name: "home" }, route];
  const page: Route = { name: "settings", page: route.page };
  return [{ name: "home" }, { name: "settings" }, page, ...(route.part ? [route] : [])];
}

// The history is the stack of what is open: home at the bottom, each screen over the one it was opened from, a layer
// (sheet, viewer) over its screen. The browser's back and iOS's edge swipe close the top of it.
interface Entry {
  ccrc: 1;
  // How many of the app's entries lie under this one.
  below: number;
  layer?: string;
  // How many layer entries, this one included, stand over the screen's.
  layers?: number;
  // The first of the app's entries under it is not home, as when the address was set from outside the app.
  base?: true;
  // What the screen kept of itself when it was left.
  keep?: Record<string, unknown>;
  // The state that opened the layer (useLayerState), which opens it again when a step forward comes back to the entry.
  revive?: string;
  // Pushed with no tap or key of the user's within ACTIVE_MS before it.
  bare?: true;
  // The history holds entries of another page before the app's home.
  outside?: true;
}

interface Layer {
  key: string;
  close: () => void;
  // A close asked by the user, waiting for the history to step back over the layer.
  closing: boolean;
  revive?: string;
}

// A history step the app asked for gives up waiting after this long.
const STUCK_MS = 2000;
// A layer state just set names the layer that opens within REVIVE_MS; an entry stepped forward to waits that long for
// its layer to open again before the history steps back over it.
const REVIVE_MS = 1000;
let opening: { revive: string; at: number } | undefined;
let reviving: { key: string; revive: string; timer: number } | undefined;
const revivers = new Map<string, (name: string) => void>();
const LOAD = Math.random().toString(36).slice(2, 8);
let seq = 0;
let cur: Entry = { ccrc: 1, below: 0 };
// The keys of the layer entries over the screen's, up to the entry the page is at.
let stack: string[] = [];
// The layers open on the page, bottom first; one not in the history yet goes in at the next sync.
let live: Layer[] = [];
// The route the app shows, as a hash.
let shown = "";
let moving: { then?: () => void; timer: number } | undefined;
const waiting: (() => void)[] = [];
let syncSoon = false;
const listeners = new Set<() => void>();
const keepers = new Map<string, () => unknown>();
// WebKit marks an entry pushed more than ACTIVE_MS after the user's last tap or key as made without the user; an iOS
// swipe back from a marked entry passes over the entry under it too, and lands under that unless it is the first.
const ACTIVE_MS = 10_000;
let active = -Infinity;
let outside = false;

function isEntry(v: unknown): v is Entry {
  return typeof v === "object" && v !== null && (v as Entry).ccrc === 1 && Number.isInteger((v as Entry).below);
}

const base = (): { base?: true } => (cur.base ? { base: true } : {});
const same = (route: Route) => routeHash(route) === routeHash(parseRoute());
const screenBelow = () => cur.below - stack.length;
const hrefOf = (route: Route) => `${location.pathname}${location.search}${routeHash(route)}`;

// A push is marked when the user has not tapped or typed lately; a replace keeps the mark of the entry it rewrites.
function write(entry: Entry, url: string, push: boolean): boolean {
  const { bare: _, outside: __, ...rest } = entry;
  const bare = push ? performance.now() - active > ACTIVE_MS : cur.bare;
  const next: Entry = { ...rest, ...(bare ? { bare: true } : {}), ...(outside ? { outside: true } : {}) };
  try {
    if (push) history.pushState(next, "", url);
    else history.replaceState(next, "", url);
  } catch {
    return false;
  }
  cur = next;
  return true;
}

// Calls fn whenever the route the address names changes.
export function listen(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function show(again = false): void {
  const hash = routeHash(parseRoute());
  if (!again && hash === shown) return;
  shown = hash;
  for (const fn of listeners) fn();
}

function save(): void {
  if (stack.length || moving || !keepers.size) return;
  const keep = Object.fromEntries([...keepers].map(([k, get]) => [k, get()]));
  if (JSON.stringify(keep) !== JSON.stringify(cur.keep)) write({ ...cur, keep }, location.href, false);
}

function put(route: Route, entry: Entry, push: boolean): void {
  stack = [];
  write(entry, hrefOf(route), push);
  show(true);
}

// Steps through the history, then; anything asked meanwhile waits for it to land.
function step(delta: number, then?: () => void): void {
  if (delta === 0) return void then?.();
  moving = { then, timer: window.setTimeout(() => land(history.state, true), STUCK_MS) };
  go(delta);
}

// A step over the app's own entries: those a page in a frame added (moving itself, pushState) are passed over, as the
// Navigation API counts the top page's entries only. Without it every entry counts.
function go(delta: number): void {
  const n = (window as { navigation?: Navigation }).navigation;
  const at = n?.currentEntry?.index ?? -1;
  const to = at < 0 ? undefined : n!.entries()[at + delta];
  if (!to) return history.go(delta);
  const r = n!.traverseTo(to.key);
  r.committed?.catch(() => {});
  r.finished?.catch(() => {});
}

function busy(op: () => void): boolean {
  if (!moving) return false;
  waiting.push(op);
  return true;
}

function land(state: unknown, stuck = false): void {
  const was = moving;
  moving = undefined;
  if (was) clearTimeout(was.timer);
  clearTimeout(reviving?.timer);
  reviving = undefined;
  const away = routeHash(parseRoute()) !== shown;
  const before = stack;
  if (!isEntry(state)) {
    // An entry the app did not make: an address set from outside, or one from before this version.
    stack = [];
    cur = { ccrc: 1, below: 0 };
    write(parseRoute().name === "home" ? { ccrc: 1, below: 0 } : { ccrc: 1, below: 0, base: true }, location.href, false);
  } else {
    cur = state;
    const n = state.layers ?? 0;
    const known = n <= before.length && (n === 0 || before[n - 1] === state.layer);
    stack = before.slice(0, Math.min(n, before.length));
    if (!known && !stuck && !revive(state, n === before.length + 1 && !away)) {
      // A layer that has closed, or one left by a reload: step on to the entry under it.
      closePopped(before, away);
      step(-1, was?.then);
      return;
    }
  }
  if (!isEntry(state)) {
    for (const l of live.splice(0).reverse()) if (!away) l.close();
  } else closePopped(before, away);
  for (const l of live) l.closing = false;
  was?.then?.();
  show();
  while (!moving && waiting.length) waiting.shift()!();
  sync();
}

// A step forward to the entry of a layer that has closed, right over the layers open: the state that opened the layer
// opens it again, and the layer takes the entry back.
function revive(state: Entry, over: boolean): boolean {
  const at = state.revive?.indexOf(":") ?? -1;
  const open = over && state.layer && at > 0 ? revivers.get(state.revive!.slice(0, at)) : undefined;
  if (!open) return false;
  stack.push(state.layer!);
  reviving = { key: state.layer!, revive: state.revive!, timer: window.setTimeout(() => ((reviving = undefined), sync()), REVIVE_MS) };
  open(state.revive!.slice(at + 1));
  return true;
}

// The layers whose entries the history has stepped back over close; with the screen they go without a word.
function closePopped(before: string[], away: boolean): void {
  const popped = live.filter((l) => before.includes(l.key) && !stack.includes(l.key));
  live = live.filter((l) => !popped.includes(l));
  for (const l of popped.reverse()) if (!away) l.close();
}

function later(): void {
  if (syncSoon) return;
  syncSoon = true;
  queueMicrotask(() => {
    syncSoon = false;
    sync();
  });
}

// Brings the layer entries in line with the layers open: a layer that closes as another opens hands it its entry.
function sync(): void {
  if (moving || reviving) return;
  const want = live.map((l) => l.key);
  let n = 0;
  while (n < stack.length && n < want.length && stack[n] === want[n]) n++;
  const extra = stack.length - n;
  if (extra > 1 || (extra === 1 && n === want.length)) return step(-extra);
  if (extra === 1 && writeLayer(want[n], false)) n++;
  for (const key of want.slice(n)) if (!writeLayer(key, true)) return;
}

function writeLayer(key: string, push: boolean): boolean {
  if (push && !stack.length) save();
  const layers = push ? stack.length + 1 : stack.length;
  const revive = live.find((l) => l.key === key)?.revive;
  if (!write({ ccrc: 1, below: push ? cur.below + 1 : cur.below, layer: key, layers, ...base(), ...(revive ? { revive } : {}) }, location.href, push)) return false;
  if (push) stack.push(key);
  else stack[stack.length - 1] = key;
  return true;
}

function toHome(): void {
  const below = screenBelow();
  live = [];
  if (!cur.base) return step(-below - stack.length);
  step(-below - stack.length, () => put({ name: "home" }, { ccrc: 1, below: 0 }, false));
}

export const nav = {
  // Opens a screen over this one; from a layer, the screen takes the layer's place. Home is the bottom of the stack.
  open(route: Route): void {
    if (busy(() => nav.open(route))) return;
    if (same(route)) return show(true);
    if (route.name === "home") return toHome();
    live = [];
    const below = screenBelow();
    if (stack.length) return step(1 - stack.length, () => put(route, { ccrc: 1, below: below + 1, ...base() }, false));
    save();
    put(route, { ccrc: 1, below: below + 1, ...base() }, true);
  },
  // Puts a screen in place of this one, as a fork's conversation takes its source's; over home it opens.
  replace(route: Route): void {
    if (busy(() => nav.replace(route))) return;
    if (same(route)) return show(true);
    if (route.name === "home") return toHome();
    const below = screenBelow();
    if (!below && !cur.base) return nav.open(route);
    live = [];
    step(-stack.length, () => put(route, { ccrc: 1, below, ...base() }, false));
  },
  // Puts a screen right over home whatever is open, as a notification's conversation.
  top(route: Route): void {
    if (busy(() => nav.top(route))) return;
    if (same(route)) return show(true);
    if (route.name === "home") return toHome();
    const below = screenBelow();
    if (cur.base || below <= 1) return nav.replace(route);
    live = [];
    step(1 - below - stack.length, () => put(route, { ccrc: 1, below: 1 }, false));
  },
  // Leaves this screen, its layers with it, for the one under it; without one of the app's, for its parent.
  back(): void {
    if (busy(() => nav.back())) return;
    const route = parseRoute();
    if (screenBelow() > 0) {
      live = [];
      return step(-1 - stack.length);
    }
    if (route.name === "home") return;
    const up = lineage(route).at(-2) ?? { name: "home" };
    live = [];
    step(-stack.length, () => put(up, up.name === "home" ? { ccrc: 1, below: 0 } : { ccrc: 1, below: 0, base: true }, false));
  },
};

function dismiss(l: Layer): void {
  if (l.closing) return;
  if (!moving && live.at(-1) === l && stack.at(-1) === l.key) {
    l.closing = true;
    step(-1);
  } else l.close();
}

export interface LayerHandle {
  // Closes the layer as the back does.
  dismiss: () => void;
  // The layer is gone from the page; its entry leaves the history unless a back took it already.
  release: () => void;
}

// Gives a layer an entry of its own in the history until it is released: the back and the edge swipe close it with
// close, and so does Escape.
export function openLayer(close: () => void): LayerHandle {
  const revive = opening && performance.now() - opening.at < REVIVE_MS ? opening.revive : undefined;
  opening = undefined;
  const back = revive && reviving?.revive === revive ? reviving : undefined;
  if (back) {
    clearTimeout(back.timer);
    reviving = undefined;
  }
  const layer: Layer = { key: back?.key ?? `${LOAD}.${++seq}`, close, closing: false, ...(revive ? { revive } : {}) };
  live.push(layer);
  later();
  return {
    dismiss: () => dismiss(layer),
    release: () => {
      const i = live.indexOf(layer);
      if (i < 0) return;
      live.splice(i, 1);
      later();
    },
  };
}

// A layer for as long as the component is on the page; what it returns closes it through the history.
export function useLayer(close: () => void): () => void {
  const latest = useRef(close);
  useLayoutEffect(() => {
    latest.current = close;
  });
  const handle = useRef<LayerHandle>(undefined);
  useLayoutEffect(() => {
    const h = openLayer(() => latest.current());
    handle.current = h;
    return h.release;
  }, []);
  return useCallback(() => handle.current?.dismiss(), []);
}

// Names the layer that opens next, within REVIVE_MS, `scope:name` in its history entry: a step forward back to the entry
// once the layer has closed opens it again by that name (useReviver), as the snapshot iOS shows for that step does. A
// scope has no colon and is one layer's on the page.
export function nameLayer(scope: string, name: string): void {
  opening = { revive: `${scope}:${name}`, at: performance.now() };
}

// The open layer of scope goes by name from now on, as a viewer turned to another picture.
export function renameLayer(scope: string, name: string): void {
  const revive = `${scope}:${name}`;
  const l = live.findLast((x) => x.revive?.startsWith(`${scope}:`));
  if (!l || l.revive === revive) return;
  l.revive = revive;
  if (!moving && !reviving && stack.at(-1) === l.key && cur.layer === l.key) write({ ...cur, revive }, location.href, false);
}

// Opens the layer of scope again by its name, for a step forward back to its entry.
export function useReviver(scope: string, open: (name: string) => void): void {
  const latest = useRef(open);
  useLayoutEffect(() => {
    latest.current = open;
  });
  useLayoutEffect(() => {
    const fn = (name: string) => {
      nameLayer(scope, name);
      latest.current(name);
    };
    revivers.set(scope, fn);
    return () => {
      if (revivers.get(scope) === fn) revivers.delete(scope);
    };
  }, [scope]);
}

// The name of the layer a component shows, which a step forward opens again (nameLayer); rename changes it while open.
export function useLayerState<T extends string>(scope: string): [T | null, (name: T | null) => void, (name: T) => void] {
  const [name, setName] = useState<T | null>(null);
  const now = useRef(name);
  now.current = name;
  const set = useCallback(
    (next: T | null) => {
      if (next !== null && next !== now.current) nameLayer(scope, next);
      setName(next);
    },
    [scope],
  );
  const rename = useCallback(
    (next: T) => {
      renameLayer(scope, next);
      setName(next);
    },
    [scope],
  );
  useReviver(scope, (next) => setName(next as T));
  return [name, set, rename];
}

// An entry the app pushed with no tap of the user's lies over the screen under it: the first tap or key after steps
// back to that screen and pushes the entry again, the user's now, so an iOS swipe from it stops on that screen. Without
// an entry of another page under home or a screen between, the swipe stops there already.
function mend(): void {
  if (!cur.bare || cur.base || cur.layers || cur.below < 1 || stack.length || live.length || moving || reviving) return;
  if (!outside && cur.below < 2) return;
  const entry: Entry = { ...cur };
  const url = location.href;
  const key = steps()?.currentEntry?.key;
  step(-1, () => {
    write(entry, url, true);
    note("nav-mend");
    const t = tapped();
    if (t && t.key === key) keepTapped({ ...t, key: steps()?.currentEntry?.key, mended: true });
  });
}

function onActive(e: Event): void {
  if (!e.isTrusted) return;
  const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  if (ua && !ua.isActive) return;
  active = performance.now();
  mend();
}

interface Step {
  key: string;
  sameDocument: boolean;
  url?: string | null;
  index?: number;
}

const steps = () =>
  (globalThis as { navigation?: { entries?: () => Step[]; currentEntry?: Step | null; addEventListener?: (type: string, fn: (e: Event) => void) => void } }).navigation;
// The keys of the home entries the app's pages started from, which the pages of one tab share.
const STARTS_KEY = "ccrc.navStarts";
const STARTS_KEPT = 20;

function starts(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(STARTS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

function noteStart(): void {
  const key = steps()?.currentEntry?.key;
  if (!key) return;
  try {
    sessionStorage.setItem(STARTS_KEY, JSON.stringify([...starts().filter((k) => k !== key), key].slice(-STARTS_KEPT)));
  } catch {}
}

// Came back over a later start of the app on another page, as one a notification opened over what the phone had kept of
// it: the entry after this one is that page's home. Answers how many entries the history holds before this one, -1
// otherwise.
function overLater(): number {
  const list = steps()?.entries?.() ?? [];
  const i = list.findIndex((e) => e.key === steps()?.currentEntry?.key);
  const next = i >= 0 ? list[i + 1] : undefined;
  if (!next || next.sameDocument || !starts().includes(next.key)) return -1;
  return history.length - (list.length - i);
}

function homeOver(before: number): void {
  outside = before > 0;
  cur = { ccrc: 1, below: 0 };
  write({ ccrc: 1, below: 0 }, `${location.pathname}${routeHash({ name: "home" })}`, false);
}

// The search parameter the service worker marks an app it opens from a notification with.
const TAP_PARAM = "tap";
let tapAt: { at: number; hash: string } | undefined;

// Where the address the app started at from a notification took it, and when.
export function tapAddress(): { at: number; hash: string } | undefined {
  return tapAt;
}

// WebKit puts a new page's frames on screen only once it has loaded or looks full, and an entry pushed before then takes
// a blank picture of the screen it leaves, which the swipe back to that screen shows. So a notification's conversation
// goes over home once home has been on screen, or after SHOWN_MAX_MS.
const SHOWN_MAX_MS = 1500;
let onScreen = false;
const showing: (() => void)[] = [];

function whenOnScreen(fn: () => void): void {
  if (onScreen) fn();
  else showing.push(fn);
}

function watchScreen(): void {
  const done = () => {
    if (onScreen) return;
    onScreen = true;
    for (const fn of showing.splice(0)) fn();
  };
  const frame = (fn: () => void) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(fn) : window.setTimeout(fn, 16));
  const frames = () => frame(() => frame(() => frame(done)));
  if (document.readyState === "complete") frames();
  else window.addEventListener("load", frames);
  window.setTimeout(done, SHOWN_MAX_MS);
}

// Takes the app to a notification's conversation right over home, once the page has been on screen; how: the way the tap
// came (the worker's message, or its answer to the app asking as it started), waited: how long the worker waited for
// the app's window.
export function openTapped(route: Route, how: string, waited?: number): void {
  whenOnScreen(() => {
    nav.top(route);
    const opened = () => {
      if (routeHash(parseRoute()) === routeHash(route)) tappedOpen(how, waited);
    };
    if (!busy(opened)) opened();
  });
}

// What a notification's tap opened, for the record of the history around it: how it came, when, the conversation's
// entry, the page that opened it, whether a tap of the user's pushed that entry again, and the worker's wait.
interface Tapped {
  how: string;
  at: number;
  page: string;
  key?: string;
  mended?: true;
  waited?: number;
}
const TAPPED_KEY = "ccrc.navTap";
// A step through the history this long after the tap no longer counts as one around it.
const TAPPED_MS = 30 * 60_000;

function tapped(): Tapped | undefined {
  try {
    const t = JSON.parse(sessionStorage.getItem(TAPPED_KEY) ?? "null") as Partial<Tapped> | null;
    if (!t || typeof t.how !== "string" || typeof t.at !== "number" || typeof t.page !== "string" || !(Date.now() - t.at < TAPPED_MS)) return undefined;
    return t as Tapped;
  } catch {
    return undefined;
  }
}

function keepTapped(t: Tapped | undefined): void {
  try {
    sessionStorage.setItem(TAPPED_KEY, JSON.stringify(t ?? null));
  } catch {}
}

// What the history looks like around a notification's tap: as its conversation opened (open), as a back left it for a
// page of the app (back), or as a step forward came back to it (return). lead: the listed entries before the page's own
// (a: an app page's start, b: a blank page, o: another), hidden: those the Navigation API does not list.
export interface NavNote {
  why: "open" | "back" | "return";
  how: string;
  length: number;
  entries: [number, number];
  hidden: number;
  lead: string;
  age: number;
  ago?: number;
  waited?: number;
  flags: string;
  trail: [string, number, number, number?][];
}

const noteFns = new Set<(n: NavNote) => void>();
const held: NavNote[] = [];

// Hears each NavNote; those made before anyone listened come at once.
export function onNavNote(fn: (n: NavNote) => void): () => void {
  noteFns.add(fn);
  for (const n of held.splice(0)) fn(n);
  return () => noteFns.delete(fn);
}

function tell(why: NavNote["why"], t: Tapped, flags: string[]): void {
  const list = steps()?.entries?.() ?? [];
  const at = list.findIndex((e) => e.key === steps()?.currentEntry?.key);
  const own = list.findIndex((e) => e.sameDocument);
  const known = starts();
  const n: NavNote = {
    why,
    how: t.how,
    length: history.length,
    entries: [list.length, at],
    hidden: list.length ? history.length - list.length : -1,
    lead: list
      .slice(0, Math.max(0, own))
      .map((e) => (known.includes(e.key) ? "a" : e.url === "about:blank" ? "b" : "o"))
      .join("")
      .slice(-20),
    age: Math.round(performance.now()),
    ...(why === "open" ? {} : { ago: Date.now() - t.at }),
    ...(t.waited === undefined ? {} : { waited: t.waited }),
    flags: [...flags, ...(cur.outside ? ["outside"] : []), ...(cur.bare ? ["bare"] : []), ...(t.mended ? ["mended"] : [])].join(" "),
    trail: trail(),
  };
  if (noteFns.size) for (const fn of noteFns) fn(n);
  else if (held.push(n) > 4) held.shift();
}

function tappedOpen(how: string, waited?: number): void {
  const key = steps()?.currentEntry?.key;
  const t: Tapped = { how, at: Date.now(), page: LOAD, ...(key ? { key } : {}), ...(waited === undefined ? {} : { waited }) };
  keepTapped(t);
  note("nav-tap");
  tell("open", t, []);
}

// A back the app did not ask for, from the conversation a notification's tap opened on this page.
function leftTapped(e: Event): void {
  const from = (e as Event & { from?: Step }).from;
  const t = tapped();
  if (moving || !from || !t || t.page !== LOAD || t.key !== from.key) return;
  if ((steps()?.currentEntry?.index ?? 0) >= (from.index ?? 0)) return;
  note("nav-back");
  keepTapped(undefined);
  window.setTimeout(() => tell("back", t, ["same", ...(parseRoute().name === "home" ? ["home"] : [])]), 0);
}

// The page shown by a step through the history from another page (how: cached or loaded): forward to the conversation a
// notification's tap opened (return), or back to a page of the app before it (back; home: the page shows home for it).
function cameBack(how: string, home: boolean): void {
  const t = tapped();
  if (!t) return;
  const key = steps()?.currentEntry?.key;
  if (t.key && t.key === key) return tell("return", t, [how]);
  if (t.page === LOAD) return;
  keepTapped(undefined);
  tell("back", t, [how, ...(home ? ["home"] : [])]);
}

const traversed = () => (performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "back_forward";

// Closes the top layer as a back would.
export function dismissTop(): void {
  const top = live.at(-1);
  if (top) dismiss(top);
}

// Whether a sheet, viewer or menu lies over the screen.
export function layered(): boolean {
  return live.length > 0;
}

// What the screen kept under key when it was left, for the screen coming back to it.
export function kept(key: string): unknown {
  const st: unknown = history.state;
  return isEntry(st) && !st.layers ? st.keep?.[key] : undefined;
}

// Keeps what get gives under key in the screen's entry each time the app leaves it.
export function useKeep(key: string, get: () => unknown): void {
  const latest = useRef(get);
  useLayoutEffect(() => {
    latest.current = get;
  });
  useLayoutEffect(() => {
    const read = () => latest.current();
    keepers.set(key, read);
    return () => {
      if (keepers.get(key) === read) keepers.delete(key);
    };
  }, [key]);
}

// A state of the screen that comes back with it, from what it kept when it was left.
export function useKept<T>(key: string, init: T, valid: (v: unknown) => v is T): [T, Dispatch<SetStateAction<T>>] {
  const [value, set] = useState<T>(() => {
    const v = kept(key);
    return valid(v) ? v : init;
  });
  const now = useRef(value);
  now.current = value;
  useKeep(key, () => now.current);
  return [value, set];
}

const editable = (el: Element | null) => el instanceof HTMLElement && (el.isContentEditable || el.matches("input, textarea, select"));

// Escape closes what is on top: a layer, else the screen unless a field has the keyboard.
function onKey(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
  const top = live.at(-1);
  if (top) {
    e.preventDefault();
    return dismiss(top);
  }
  if (editable(document.activeElement) || parseRoute().name === "home") return;
  e.preventDefault();
  nav.back();
}

// The app opened at an address of its own: home first, then each screen down to it, so a back goes up to home. One
// reloaded over a layer steps back to its screen; one whose entries below are gone from the history starts over, and
// one come back to over a later start of the app is home.
export function startNav(): void {
  history.scrollRestoration = "manual";
  const url = new URL(location.href);
  if (url.searchParams.has(TAP_PARAM)) {
    tapAt = { at: Date.now(), hash: url.hash };
    url.searchParams.delete(TAP_PARAM);
    history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }
  const st: unknown = history.state;
  const over = isEntry(st) ? overLater() : -1;
  let tapRoute: Route | undefined;
  if (over >= 0) homeOver(over);
  else if (isEntry(st) && history.length > st.below) {
    cur = st;
    outside = Boolean(st.outside);
    stack = Array.from({ length: st.layers ?? 0 }, () => "");
    later();
  } else {
    outside = history.length > 1;
    const href = location.href;
    const route = parseRoute();
    const chain = lineage(route);
    if (tapAt && route.name === "chat") tapRoute = route;
    (tapRoute ? chain.slice(0, 1) : chain).forEach((r, i) => {
      write({ ccrc: 1, below: i }, i === chain.length - 1 ? href : `${location.pathname}${routeHash(r)}`, i > 0);
      if (!i) noteStart();
    });
  }
  shown = routeHash(parseRoute());
  if (over >= 0) show(true);
  watchScreen();
  if (tapRoute) openTapped(tapRoute, "address");
  if (traversed()) cameBack("loaded", over >= 0);
  steps()?.addEventListener?.("currententrychange", leftTapped);
  window.addEventListener("popstate", (e) => land(e.state));
  window.addEventListener("hashchange", () => {
    if (!isEntry(history.state) || routeHash(parseRoute()) !== shown) land(history.state);
  });
  window.addEventListener("pageshow", (e) => {
    if (!e.persisted) return;
    const before = overLater();
    if (before >= 0) {
      for (const l of live.splice(0).reverse()) l.close();
      stack = [];
      homeOver(before);
      show();
    }
    cameBack("cached", before >= 0);
  });
  // A tap or a key, as the browser counts them for the user's activation; a touch that scrolls ends in pointercancel.
  for (const type of ["pointerup", "mousedown", "click"]) window.addEventListener(type, onActive, true);
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape") onActive(e);
    },
    true,
  );
  window.addEventListener("keydown", onKey);
  window.addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save();
  });
}
