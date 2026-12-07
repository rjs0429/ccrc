import assert from "node:assert/strict";
import { test } from "node:test";

// A browser's session history for one document, as Chrome keeps it: pushState drops the entries ahead, a traversal
// lands a moment later on the entry counted from where the page was when it was asked, and setting location.hash
// pushes an entry without state, with popstate then hashchange. Each entry has the Navigation API's key and the page
// (doc) it belongs to.
type Item = { url: string; state: unknown; key?: string; doc?: number };
let keys = 0;
const newKey = () => `key-${++keys}`;

class Browser {
  entries: Item[];
  index = 0;
  doc = 0;
  scrollRestoration = "auto";
  private on = new Map<string, Set<(e: unknown) => void>>();
  constructor(url: string) {
    this.entries = [{ url, state: null }];
  }
  get href(): string {
    return this.entries[this.index].url;
  }
  get state(): unknown {
    return structuredClone(this.entries[this.index].state);
  }
  get length(): number {
    return this.entries.length;
  }
  url(u: string): string {
    return new URL(u, this.href).href;
  }
  listen(type: string, fn: (e: unknown) => void): void {
    if (!this.on.has(type)) this.on.set(type, new Set());
    this.on.get(type)!.add(fn);
  }
  fire(type: string, e: unknown = {}): void {
    for (const fn of this.on.get(type) ?? []) fn(e);
  }
  pushState(state: unknown, _: string, url: string): void {
    this.entries.splice(this.index + 1);
    this.entries.push({ url: this.url(url), state: structuredClone(state), key: newKey(), doc: this.doc });
    this.index++;
  }
  replaceState(state: unknown, _: string, url: string): void {
    this.entries[this.index] = { ...this.entries[this.index], url: this.url(url), state: structuredClone(state) };
  }
  go(n: number): void {
    const to = this.index + n;
    setTimeout(() => {
      if (to < 0 || to >= this.entries.length) return;
      const hash = new URL(this.href).hash;
      this.index = to;
      this.fire("popstate", { state: this.state });
      if (new URL(this.href).hash !== hash) this.fire("hashchange");
    }, 1);
  }
  setHash(h: string): void {
    const u = new URL(this.href);
    u.hash = h;
    this.entries.splice(this.index + 1);
    this.entries.push({ url: u.href, state: null });
    this.index++;
    this.fire("popstate", { state: null });
    this.fire("hashchange");
  }
  hashes(): string[] {
    return this.entries.map((e) => new URL(e.url).hash || "#/");
  }
}

type Route = { name: string; sessionId?: string; page?: string; part?: string };
interface Nav {
  startNav: () => void;
  listen: (fn: () => void) => () => void;
  parseRoute: (hash?: string) => Route;
  routeHash: (r: Route) => string;
  lineage: (r: Route) => Route[];
  openLayer: (close: () => void) => { dismiss: () => void; release: () => void };
  dismissTop: () => void;
  nav: { open: (r: Route) => void; replace: (r: Route) => void; top: (r: Route) => void; back: () => void };
  openTapped: (r: Route, how: string, waited?: number) => void;
  onNavNote: (fn: (n: Note) => void) => () => void;
  tapAddress: () => { at: number; hash: string } | undefined;
}
type Note = { why: string; how: string; length: number; entries: number[]; hidden: number; lead: string; age: number; ago?: number; waited?: number; flags: string };
// A page that has not loaded yet, as one the app's first frames wait for.
let loading = false;

let loads = 0;
// What the pages of one tab keep in sessionStorage.
const stored = new Map<string, string>();
// A fresh page at url, with its own copy of the module; under and over: the entries of other pages the history holds
// before and after it.
async function page(url: string, state: unknown = null, under: Item[] = [], over: Item[] = []): Promise<{ b: Browser; m: Nav; shown: string[] }> {
  const b = new Browser(url);
  b.doc = loads + 1;
  const other = (e: Item): Item => ({ key: newKey(), doc: 0, ...e });
  b.entries = [...under.map(other), { url, state, key: newKey(), doc: b.doc }, ...over.map(other)];
  b.index = under.length;
  const g = globalThis as Record<string, unknown>;
  g.navigation = {
    get currentEntry() {
      return { key: b.entries[b.index].key, sameDocument: true };
    },
    entries: () => b.entries.map((e) => ({ key: e.key, sameDocument: e.doc === b.doc })),
  };
  g.sessionStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, String(v)) };
  g.window = { addEventListener: (t: string, fn: (e: unknown) => void) => b.listen(t, fn), setTimeout };
  g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 1);
  g.document = { readyState: loading ? "loading" : "complete", visibilityState: "visible", activeElement: null, addEventListener: (t: string, fn: (e: unknown) => void) => b.listen(`doc:${t}`, fn) };
  g.HTMLElement = class {};
  g.history = b;
  g.location = {
    get href() {
      return b.href;
    },
    get hash() {
      return new URL(b.href).hash;
    },
    get pathname() {
      return new URL(b.href).pathname;
    },
    get search() {
      return new URL(b.href).search;
    },
  };
  const file = "../../web/src/nav.ts";
  const m = (await import(`${file}?page=${++loads}`)) as Nav;
  const shown: string[] = [];
  m.listen(() => shown.push(new URL(b.href).hash || "#/"));
  m.startNav();
  await idle();
  return { b, m, shown };
}

const idle = () => new Promise((r) => setTimeout(r, 30));
const chat = (n: number): Route => ({ name: "chat", sessionId: `5d4a0000-4444-4444-8444-${String(n).padStart(12, "0")}` });
const H = (n: number) => `#/s/5d4a0000-4444-4444-8444-${String(n).padStart(12, "0")}`;
const st = (b: Browser) => b.entries[b.index].state as { below: number; layers?: number; layer?: string; base?: boolean; keep?: unknown; bare?: boolean; outside?: boolean };
// A tap of the user's, as the browser sends it (trusted), or one a script made up.
const tapNow = (b: Browser, isTrusted = true) => b.fire("pointerup", { isTrusted, type: "pointerup" });

test("routes: parse, hash and the screens under each", async () => {
  const { m } = await page("http://app.example.com/#/");
  assert.deepEqual(m.parseRoute("#/settings/claude/permissions"), { name: "settings", page: "claude", part: "permissions" });
  assert.deepEqual(m.parseRoute("#/nothing"), { name: "home" });
  assert.equal(m.routeHash({ name: "settings", page: "alerts" }), "#/settings/alerts");
  assert.deepEqual(
    m.lineage({ name: "settings", page: "claude", part: "permissions" }).map(m.routeHash),
    ["#/", "#/settings", "#/settings/claude", "#/settings/claude/permissions"],
  );
  assert.deepEqual(m.lineage(chat(1)).map(m.routeHash), ["#/", H(1)]);
});

test("a deep start stacks home and each level under it; back goes up a level at a time", async () => {
  const { b, m } = await page("http://app.example.com/?x=1&tap=1#/settings/claude");
  assert.equal(b.scrollRestoration, "manual");
  assert.deepEqual(b.hashes(), ["#/", "#/settings", "#/settings/claude"]);
  assert.equal(b.index, 2);
  assert.ok(!b.entries[0].url.includes("x=") && b.entries[2].url.includes("x=1") && b.entries.every((e) => !e.url.includes("tap=")));
  m.nav.back();
  await idle();
  assert.equal(new URL(b.href).hash, "#/settings");
  m.nav.back();
  await idle();
  assert.equal(b.index, 0);
  m.nav.back();
  await idle();
  assert.equal(b.index, 0);
});

test("open pushes, back steps back, home is always the bottom", async () => {
  const { b, m, shown } = await page("http://app.example.com/");
  m.nav.open(chat(1));
  m.nav.back();
  await idle();
  m.nav.open(chat(2));
  m.nav.back();
  await idle();
  m.nav.open({ name: "settings" });
  m.nav.open({ name: "settings", page: "alerts" });
  m.nav.back();
  await idle();
  m.nav.back();
  await idle();
  m.nav.open(chat(3));
  assert.equal(b.index, 1);
  assert.deepEqual(b.hashes().slice(0, 2), ["#/", H(3)]);
  assert.deepEqual(shown, [H(1), "#/", H(2), "#/", "#/settings", "#/settings/alerts", "#/settings", "#/", H(3)]);
});

test("top: a notification's chat goes right over home from anywhere", async () => {
  const { b, m } = await page("http://app.example.com/");
  m.nav.open({ name: "settings" });
  m.nav.open({ name: "settings", page: "alerts" });
  m.nav.top(chat(1));
  await idle();
  assert.equal(b.index, 1);
  assert.equal(new URL(b.href).hash, H(1));
  assert.equal(st(b).below, 1);
  m.nav.top(chat(2));
  await idle();
  assert.equal(b.index, 1);
  assert.equal(new URL(b.href).hash, H(2));
  m.nav.back();
  await idle();
  assert.equal(b.index, 0);
  m.nav.top(chat(3));
  assert.equal(b.index, 1);
});

test("a layer has its own entry: the back closes it, release after that steps no further", async () => {
  const { b, m } = await page("http://app.example.com/#" + H(1).slice(1));
  let closed = 0;
  const l = m.openLayer(() => closed++);
  await idle();
  assert.equal(b.index, 2);
  assert.equal(st(b).layers, 1);
  b.go(-1);
  await idle();
  assert.equal(closed, 1);
  l.release();
  await idle();
  assert.equal(b.index, 1);
  const l2 = m.openLayer(() => closed++);
  await idle();
  l2.dismiss();
  assert.equal(closed, 1);
  await idle();
  assert.equal(closed, 2);
  assert.equal(b.index, 1);
});

test("a layer that closes as another opens hands it its entry", async () => {
  const { b, m } = await page("http://app.example.com/#" + H(1).slice(1));
  const menu = m.openLayer(() => {});
  await idle();
  const before = b.entries.length;
  menu.release();
  const sheet = m.openLayer(() => {});
  await idle();
  assert.equal(b.entries.length, before);
  assert.equal(b.index, 2);
  sheet.release();
  await idle();
  assert.equal(b.index, 1);
});

test("a layer opened while the history steps back waits for it to land", async () => {
  const { b, m } = await page("http://app.example.com/#" + H(1).slice(1));
  const a = m.openLayer(() => {});
  await idle();
  a.release();
  await Promise.resolve();
  const c = m.openLayer(() => {});
  await idle();
  assert.equal(b.index, 2);
  assert.equal(b.entries.length, 3);
  assert.equal(st(b).layers, 1);
  c.release();
  await idle();
});

test("a screen opened from a layer takes the layer's place; one put in place of the screen takes both", async () => {
  const { b, m } = await page("http://app.example.com/#" + H(1).slice(1));
  m.openLayer(() => assert.fail("a layer the screen takes with it is not closed"));
  await idle();
  m.nav.open({ name: "new" });
  await idle();
  assert.deepEqual(b.hashes(), ["#/", H(1), "#/new"]);
  assert.equal(st(b).below, 2);
  assert.equal(st(b).layers, undefined);
  m.nav.back();
  await idle();
  m.openLayer(() => assert.fail("not closed either"));
  await idle();
  m.nav.replace(chat(2));
  await idle();
  assert.equal(b.index, 1);
  assert.equal(new URL(b.href).hash, H(2));
});

test("a reload over a layer steps back to its screen", async () => {
  const { b, m } = await page(`http://app.example.com/${H(1)}`, { ccrc: 1, below: 2, layer: "old.1", layers: 1 }, [
    { url: "http://app.example.com/#/", state: { ccrc: 1, below: 0 } },
    { url: `http://app.example.com/${H(1)}`, state: { ccrc: 1, below: 1 } },
  ]);
  assert.equal(b.index, 1);
  assert.equal(st(b).layers, undefined);
  m.nav.back();
  await idle();
  assert.equal(b.index, 0);
});

test("a page whose entries below are gone starts over from home", async () => {
  const { b, m } = await page("http://app.example.com/#/settings/claude", { ccrc: 1, below: 2 });
  assert.deepEqual(b.hashes(), ["#/", "#/settings", "#/settings/claude"]);
  m.nav.back();
  await idle();
  assert.equal(new URL(b.href).hash, "#/settings");
});

test("an address set from outside shows its screen, whose back goes to its parent", async () => {
  const { b, m, shown } = await page("http://app.example.com/");
  b.setHash("#/settings/alerts");
  await idle();
  assert.equal(st(b).base, true);
  assert.equal(st(b).below, 0);
  assert.equal(shown.at(-1), "#/settings/alerts");
  m.nav.back();
  await idle();
  assert.equal(new URL(b.href).hash, "#/settings");
  m.nav.back();
  await idle();
  assert.equal(new URL(b.href).hash, "#/");
  assert.equal(st(b).base, undefined);
});

test("a step forward onto a layer that has closed comes back", async () => {
  const { b, m } = await page("http://app.example.com/#" + H(1).slice(1));
  let closed = 0;
  const l = m.openLayer(() => closed++);
  await idle();
  l.dismiss();
  await idle();
  l.release();
  await idle();
  assert.equal(b.index, 1);
  b.go(1);
  await idle();
  await idle();
  assert.equal(b.index, 1);
  assert.equal(closed, 1);
});

test("a screen pushed with no tap over another page is pushed again as the user's at the first tap", async () => {
  const { b, shown } = await page(`http://app.example.com/?tap=1${H(1)}`, null, [{ url: "about:blank", state: null }]);
  assert.deepEqual(b.hashes().slice(1), ["#/", H(1)]);
  assert.equal(st(b).bare, true);
  assert.equal(st(b).outside, true);
  assert.deepEqual(shown, [H(1)], "home first, then the conversation over it");
  const key = b.entries[b.index].key;
  tapNow(b, false);
  b.fire("touchend", { isTrusted: true, type: "touchend" });
  await idle();
  assert.equal(b.entries[b.index].key, key, "a made-up tap or the end of a touch that scrolled mends nothing");
  tapNow(b);
  await idle();
  assert.equal(b.index, 2);
  assert.equal(b.entries.length, 3);
  assert.notEqual(b.entries[b.index].key, key);
  assert.equal(new URL(b.href).hash, H(1));
  assert.equal(st(b).bare, undefined);
  assert.equal(st(b).below, 1);
  assert.deepEqual(shown, [H(1)], "the screen shown stays");
  const mended = b.entries[b.index].key;
  tapNow(b);
  await idle();
  assert.equal(b.entries[b.index].key, mended);
});

test("with home first, or a screen pushed after a tap, a tap mends nothing", async () => {
  const deep = await page(`http://app.example.com/?tap=1${H(1)}`);
  assert.equal(deep.b.entries.length, 2);
  assert.equal(st(deep.b).bare, true);
  assert.equal(st(deep.b).outside, undefined);
  const key = deep.b.entries[1].key;
  tapNow(deep.b);
  await idle();
  assert.equal(deep.b.entries[1].key, key);
  const { b, m } = await page("http://app.example.com/?x=1#/", null, [{ url: "http://app.example.com/#/", state: { ccrc: 1, below: 0 } }]);
  tapNow(b);
  m.nav.open(chat(2));
  assert.equal(st(b).bare, undefined);
  const opened = b.entries[b.index].key;
  tapNow(b);
  await idle();
  assert.equal(b.entries[b.index].key, opened);
});

test("a tap that opens a layer while the screen's entry is mended gets the layer its entry over it", async () => {
  const { b, m } = await page("http://app.example.com/?x=1#/", null, [{ url: "http://app.example.com/#/", state: { ccrc: 1, below: 0 } }]);
  m.nav.top(chat(3));
  assert.equal(st(b).bare, true);
  tapNow(b);
  m.openLayer(() => {});
  await idle();
  await idle();
  assert.equal(b.index, 3);
  assert.equal(st(b).layers, 1);
  assert.equal(b.entries[2].state && (b.entries[2].state as { bare?: boolean }).bare, undefined);
});

test("a page come back to over a later start of the app shows home", async () => {
  const first = await page(`http://app.example.com/?tap=1${H(1)}`, null, [{ url: `http://app.example.com/${H(2)}`, state: { ccrc: 1, below: 1 } }]);
  const later = first.b.entries.slice(1).map((e) => ({ ...e, doc: 0 }));
  const { b, shown } = await page(`http://app.example.com/${H(2)}`, { ccrc: 1, below: 1 }, [], later);
  assert.equal(new URL(b.href).hash, "#/");
  assert.equal(st(b).below, 0);
  assert.deepEqual(shown, ["#/"]);
  const own = await page(`http://app.example.com/${H(2)}`, { ccrc: 1, below: 1 }, [{ url: "http://app.example.com/#/", state: { ccrc: 1, below: 0 } }], [{ url: `http://app.example.com/${H(4)}`, state: { ccrc: 1, below: 2 } }]);
  assert.equal(new URL(own.b.href).hash, H(2), "a page of the app's own stack that is no start stays");
});

test("a notification's address shows home until the page has loaded, then puts the conversation over it", async () => {
  stored.clear();
  loading = true;
  const { b, m } = await page(`http://app.example.com/?tap=1${H(5)}`);
  loading = false;
  assert.deepEqual(b.hashes(), ["#/"]);
  assert.equal(m.tapAddress()?.hash, H(5));
  assert.ok(b.entries.every((e) => !e.url.includes("tap=")));
  b.fire("load");
  await idle();
  assert.deepEqual(b.hashes(), ["#/", H(5)]);
  assert.equal(st(b).bare, true);
  const notes: Note[] = [];
  m.onNavNote((n) => notes.push(n));
  assert.equal(notes.length, 1, "a note made before anyone listened comes at once");
  const { why, how, length, entries, hidden, lead, flags } = notes[0];
  assert.deepEqual({ why, how, length, entries, hidden, lead, flags }, { why: "open", how: "address", length: 2, entries: [2, 1], hidden: 0, lead: "", flags: "bare" });
});

test("a tap's message puts the conversation over home and tells how long the worker waited", async () => {
  const { b, m } = await page("http://app.example.com/#/");
  const notes: Note[] = [];
  m.onNavNote((n) => notes.push(n));
  m.openTapped(chat(7), "message", 640);
  await idle();
  assert.deepEqual(b.hashes(), ["#/", H(7)]);
  assert.deepEqual([notes.length, notes[0].why, notes[0].how, notes[0].waited, notes[0].ago], [1, "open", "message", 640, undefined]);
});

test("a tap's page shown again tells of the return, and a page of the app before it of the back, once", async () => {
  stored.clear();
  const tap = await page(`http://app.example.com/?tap=1${H(1)}`, null, [{ url: `http://app.example.com/${H(2)}`, state: { ccrc: 1, below: 1 } }]);
  tapNow(tap.b);
  await idle();
  const seen: Note[] = [];
  tap.m.onNavNote((n) => seen.push(n));
  tap.b.fire("pageshow", { persisted: true });
  assert.deepEqual([seen.at(-1)?.why, seen.at(-1)?.how, seen.at(-1)?.lead, seen.at(-1)?.flags], ["return", "address", "o", "cached outside mended"]);
  assert.ok((seen.at(-1)?.ago ?? -1) >= 0);
  const later = tap.b.entries.slice(1).map((e) => ({ ...e, doc: 0 }));
  const older = await page(`http://app.example.com/${H(2)}`, { ccrc: 1, below: 1 }, [], later);
  const back: Note[] = [];
  older.m.onNavNote((n) => back.push(n));
  older.b.fire("pageshow", { persisted: true });
  older.b.fire("pageshow", { persisted: true });
  assert.deepEqual(
    back.map((n) => [n.why, n.how, n.flags, n.entries[1]]),
    [["back", "address", "cached home mended", 0]],
  );
});
