import { useSyncExternalStore } from "react";
import type { FolderListing } from "../../../../broker/src/protocol.ts";
import type { ToolPlace } from "../frame/toolTabs.ts";
import type { FileTarget } from "./FileView.tsx";

export type SearchMode = "name" | "text";

// What the files tab shows: where it starts from, a folder, a file, a file edited, or a search under a folder.
export type Page =
  | { kind: "places" }
  | { kind: "folder"; path: string }
  | { kind: "file"; target: FileTarget }
  | { kind: "edit"; path: string; name: string }
  | { kind: "search"; folder: string; q: string; mode: SearchMode };

export interface Entry {
  id: number;
  page: Page;
  // The path a file page showed, once it came.
  path?: string;
  // Where the page was scrolled when another went over it.
  scroll?: number;
  // The tool tab whose link asked for the page, which a step back from it shows again on a phone.
  from?: string;
}

export interface OpenFile {
  path: string;
  name: string;
}

// A place's pages, last on show, and the files opened there. asked: a page a link of the conversation asked for, which
// the tab takes when it shows; askedFrom: the tool tab that link is in, if any.
export interface FilesState {
  pages: Entry[];
  open: OpenFile[];
  asked?: Page;
  askedFrom?: string;
}

const OPEN_KEY = "ccrc.files.open";
const OPEN_MAX = 8;
const PLACES_KEPT = 30;
const LISTINGS_KEPT = 24;

let seq = 0;
const states = new Map<string, FilesState>();
const listeners = new Set<() => void>();
const listings = new Map<string, FolderListing>();

export const placeKey = (p: ToolPlace): string => (p.kind === "home" ? "home" : `chat:${p.sessionId}`);
export const apiOf = (p: ToolPlace): string => (p.kind === "home" ? "/api/home" : `/api/sessions/${encodeURIComponent(p.sessionId)}`);

// The files opened at each place, kept in this browser, the place used last at the end.
function readOpen(): Record<string, OpenFile[]> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}");
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, OpenFile[]> = {};
    for (const [key, list] of Object.entries(v as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      out[key] = list
        .filter((f): f is OpenFile => !!f && typeof f === "object" && typeof (f as OpenFile).path === "string" && typeof (f as OpenFile).name === "string")
        .slice(-OPEN_MAX);
    }
    return out;
  } catch {
    return {};
  }
}

function writeOpen(key: string, open: OpenFile[]): void {
  try {
    const all = readOpen();
    delete all[key];
    if (open.length) all[key] = open;
    const keys = Object.keys(all).slice(-PLACES_KEPT);
    localStorage.setItem(OPEN_KEY, JSON.stringify(Object.fromEntries(keys.map((k) => [k, all[k]]))));
  } catch {}
}

function get(key: string): FilesState {
  let s = states.get(key);
  if (!s) {
    s = { pages: [], open: readOpen()[key] ?? [] };
    states.set(key, s);
  }
  return s;
}

function set(key: string, patch: Partial<FilesState>): void {
  const next = { ...get(key), ...patch };
  states.set(key, next);
  if (patch.open) writeOpen(key, patch.open);
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useFiles(key: string): FilesState {
  return useSyncExternalStore(subscribe, () => get(key));
}

const entry = (page: Page, from?: string): Entry => ({ id: ++seq, page, ...(from ? { from } : {}) });

// A link of the conversation or of another tool tab (`from`), for the files tab to show once it is open.
export function ask(key: string, page: Page | undefined, from?: string): void {
  set(key, { asked: page, askedFrom: page ? from : undefined });
}

// The pages the tab starts with: what a link asked for, else where it starts from. Beside the screen it goes on from
// the pages it showed last, a link's page on top. On a phone a page another tab asked for lies over where the tab
// starts from, so stepping back from it is a step of the history.
export function begin(key: string, beside: boolean): void {
  const s = get(key);
  if (s.asked) {
    const under = beside ? s.pages : s.askedFrom ? [entry({ kind: "places" })] : [];
    set(key, { pages: [...under, entry(s.asked, s.askedFrom)], asked: undefined, askedFrom: undefined });
  } else if (!beside || !s.pages.length) set(key, { pages: [entry({ kind: "places" })] });
}

// A page a link asked for while the tab shows, over the others.
export function takeAsked(key: string): void {
  const s = get(key);
  if (s.asked) set(key, { pages: [...s.pages, entry(s.asked, s.askedFrom)], asked: undefined, askedFrom: undefined });
}

export function push(key: string, page: Page): void {
  set(key, { pages: [...get(key).pages, entry(page)] });
}

export function replaceTop(key: string, page: Page): void {
  const pages = get(key).pages;
  set(key, { pages: [...pages.slice(0, -1), entry(page)] });
}

// Takes away the page `id` and those over it.
export function popFrom(key: string, id: number): void {
  const pages = get(key).pages;
  const i = pages.findIndex((e) => e.id === id);
  if (i >= 0) set(key, { pages: pages.slice(0, i) });
}

// Shows the page `id` again, taking away those over it.
export function popTo(key: string, id: number): void {
  const pages = get(key).pages;
  const i = pages.findIndex((e) => e.id === id);
  if (i >= 0 && i < pages.length - 1) set(key, { pages: pages.slice(0, i + 1) });
}

// The page `id` as it reads now (a search typed further), still the same page.
export function updatePage(key: string, id: number, page: Page): void {
  const s = get(key);
  if (s.pages.some((x) => x.id === id)) set(key, { pages: s.pages.map((x) => (x.id === id ? { ...x, page } : x)) });
}

export function keepScroll(key: string, id: number, top: number | undefined): void {
  const s = get(key);
  const e = s.pages.find((x) => x.id === id);
  if (e && e.scroll !== top) set(key, { pages: s.pages.map((x) => (x.id === id ? { ...x, scroll: top } : x)) });
}

// A file page's file came: it joins the files opened at the place, at the end, the oldest going past OPEN_MAX.
export function shownFile(key: string, id: number, path: string, name: string): void {
  const s = get(key);
  const pages = s.pages.map((x) => (x.id === id && x.path !== path ? { ...x, path } : x));
  const open = s.open.some((f) => f.path === path) ? s.open : [...s.open, { path, name }].slice(-OPEN_MAX);
  if (pages.some((x, i) => x !== s.pages[i]) || open !== s.open) set(key, { pages, open });
}

export function closeOpen(key: string, path: string): void {
  const s = get(key);
  set(key, { open: s.open.filter((f) => f.path !== path) });
}

// A file or folder deleted: the files opened from it close, but those `keep` holds on to.
export function closeUnder(key: string, path: string, keep: (p: string) => boolean): void {
  const s = get(key);
  const open = s.open.filter((f) => (f.path !== path && !f.path.startsWith(`${path}/`)) || keep(f.path));
  if (open.length !== s.open.length) set(key, { open });
}

// A file or folder renamed from `from` to `to`: the files opened from it, and their viewer and editor pages, go by
// their new paths (href: a path's link for the viewer), and what was listed under it is forgotten.
export function movedPath(key: string, from: string, to: string, href: (path: string) => string): void {
  const moved = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : undefined);
  const s = get(key);
  const open = s.open.map((f) => {
    const p = moved(f.path);
    return p ? { path: p, name: p.split("/").pop() ?? f.name } : f;
  });
  const pages = s.pages.map((e): Entry => {
    if (e.page.kind === "edit") {
      const p = moved(e.page.path);
      return p ? { ...e, page: { kind: "edit", path: p, name: p.split("/").pop() ?? p } } : e;
    }
    if (e.page.kind !== "file" || e.page.target.sent || e.page.target.within || !e.path) return e;
    const p = moved(e.path);
    return p ? { ...e, path: p, page: { kind: "file", target: { href: href(p) } } } : e;
  });
  for (const k of [...listings.keys()]) if (k.startsWith(`${key}\n`) && moved(k.slice(key.length + 1))) listings.delete(k);
  set(key, { open, pages });
}

// What a folder held when last listed here, shown while it is listed again.
export const keptListing = (key: string, path: string): FolderListing | undefined => listings.get(`${key}\n${path}`);

export function keepListing(key: string, path: string, l: FolderListing): void {
  const k = `${key}\n${path}`;
  listings.delete(k);
  listings.set(k, l);
  for (const old of [...listings.keys()].slice(0, -LISTINGS_KEPT)) listings.delete(old);
}
