import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

// The phone app's service worker taking a notification's tap, against made-up windows and a clock of the test's own.
const SOURCE = fs.readFileSync(new URL("../../web/public/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://laptop.example.ts.net";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const CHROME = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const TAP = `${ORIGIN}/#/s/abc`;
const OPENED = `${ORIGIN}/?tap=1#/s/abc`;

// kept: the cache storage it shares with a worker before or after it; start: its clock as it starts.
function worker(userAgent: string, kept?: Map<string, Response>, start = 1_000_000) {
  let now = start;
  const timers: { at: number; fn: () => void }[] = [];
  const handlers = new Map<string, (event: unknown) => void>();
  const opened: string[] = [];
  const sent: unknown[] = [];
  let focused = 0;
  let windows: unknown[] = [];
  const window = {
    url: `${ORIGIN}/`,
    focus: async () => void focused++,
    postMessage: (m: unknown) => void sent.push(m),
  };
  const self = {
    addEventListener: (t: string, f: (event: unknown) => void) => handlers.set(t, f),
    location: { origin: ORIGIN },
    navigator: { userAgent },
    skipWaiting() {},
    clients: {
      claim: async () => {},
      matchAll: async () => windows,
      openWindow: async (url: string) => void opened.push(url),
    },
  };
  const cache = kept
    ? { match: async (key: string) => kept.get(key)?.clone(), put: async (key: string, res: Response) => void kept.set(key, res), keys: async () => [], delete: async (key: string) => kept.delete(key) }
    : { match: async () => undefined, put: async () => {}, keys: async () => [], delete: async () => false };
  const caches = { open: async () => cache, keys: async () => [], delete: async () => false };
  // The app's page the network is giving, which comes when the test says.
  let answer: ((res: Response) => void) | undefined;
  const fetchFn = () => new Promise<Response>((resolve) => (answer = resolve));
  const setTimer = (fn: () => void, ms = 0) => void timers.push({ at: now + ms, fn });
  new Function("self", "caches", "fetch", "setTimeout", "Date", SOURCE)(self, caches, fetchFn, setTimer, { now: () => now });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  // Moves the clock on by ms, running each timer due on the way.
  const pass = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      await flush();
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > end) break;
      const next = timers.shift()!;
      now = next.at;
      next.fn();
    }
    now = end;
    await flush();
  };
  const fire = (type: string, event: object) => handlers.get(type)!({ waitUntil() {}, respondWith() {}, ...event });
  return {
    opened,
    sent,
    focused: () => focused,
    pass,
    tap: (url = TAP) => fire("notificationclick", { notification: { close() {}, data: { url } } }),
    load: () => fire("fetch", { request: { url: `${ORIGIN}/`, method: "GET", mode: "navigate" } }),
    arrive: () => answer?.(new Response("<!doctype html>", { headers: { "content-type": "text/html" } })),
    show: () => void (windows = [window]),
    ask: () => {
      const got: unknown[] = [];
      fire("message", { data: { t: "tap?" }, source: { postMessage: (m: unknown) => got.push(m) } });
      return got;
    },
  };
}

test("a tap with the app open sends its window to the conversation at once", async () => {
  const w = worker(IPHONE);
  w.show();
  w.tap();
  await w.pass(0);
  assert.deepEqual(w.sent, [{ t: "navigate", url: TAP, waited: 0 }]);
  assert.equal(w.focused(), 1);
  assert.deepEqual(w.opened, []);
});

test("a tap on another site's address takes the app home", async () => {
  const w = worker(IPHONE);
  w.show();
  w.tap("https://example.com/#/s/abc");
  await w.pass(0);
  assert.deepEqual(w.sent, [{ t: "navigate", url: `${ORIGIN}/`, waited: 0 }]);
});

test("where the browser launches nothing by itself, a tap with no window and no page on its way opens one at once", async () => {
  const w = worker(CHROME);
  w.tap();
  await w.pass(0);
  assert.deepEqual(w.opened, [OPENED]);
});

test("where the browser launches the app itself, a tap waits for its window and hands it the conversation", async () => {
  const w = worker(IPHONE);
  w.tap();
  await w.pass(600);
  assert.deepEqual([w.opened, w.sent], [[], []]);
  w.show();
  await w.pass(100);
  assert.deepEqual(w.sent, [{ t: "navigate", url: TAP, waited: 700 }]);
  await w.pass(5000);
  assert.deepEqual(w.opened, []);
});

test("where no window comes in that wait, the worker opens one within the 2 s a tap allows", async () => {
  const w = worker(IPHONE);
  w.tap();
  await w.pass(1400);
  assert.deepEqual(w.opened, []);
  await w.pass(100);
  assert.deepEqual(w.opened, [OPENED]);
});

test("a tap waits longer while the app's page is on its way, for the window that page makes", async () => {
  const w = worker(CHROME);
  w.load();
  w.tap();
  await w.pass(4000);
  w.arrive();
  await w.pass(300);
  assert.deepEqual([w.opened, w.sent], [[], []]);
  w.show();
  await w.pass(100);
  assert.deepEqual(w.sent, [{ t: "navigate", url: TAP, waited: 4400 }]);
  assert.deepEqual(w.opened, []);
});

test("a page that came without a window the worker sees leaves the tap to an opened window once it is a while ago", async () => {
  const w = worker(CHROME);
  w.load();
  w.tap();
  await w.pass(200);
  w.arrive();
  await w.pass(900);
  assert.deepEqual(w.opened, []);
  await w.pass(200);
  assert.deepEqual(w.opened, [OPENED]);
});

test("where the browser launches the app itself, a page that came without a window opens none past the 2 s a tap allows and leaves the tap for the app to ask", async () => {
  const w = worker(IPHONE);
  w.load();
  w.tap();
  await w.pass(1200);
  w.arrive();
  await w.pass(1500);
  assert.deepEqual([w.opened, w.sent], [[], []]);
  assert.deepEqual(w.ask(), [{ t: "navigate", url: TAP, how: "asked", waited: 2700 }]);
});

test("an app the worker cannot see yet gets the tap it holds when it asks as it starts, and no window opens", async () => {
  const w = worker(IPHONE);
  w.load();
  w.tap();
  await w.pass(300);
  assert.deepEqual(w.ask(), [{ t: "navigate", url: TAP, how: "asked", waited: 300 }]);
  assert.deepEqual(w.ask(), []);
  w.show();
  await w.pass(10_000);
  assert.deepEqual([w.opened, w.sent], [[], []]);
});

test("a page on its way past every wait keeps the tap for the app to ask, for a while", async () => {
  const w = worker(IPHONE);
  w.load();
  w.tap();
  await w.pass(6000);
  assert.deepEqual(w.opened, []);
  assert.deepEqual(w.ask(), [{ t: "navigate", url: TAP, how: "asked", waited: 6000 }]);
  const late = worker(IPHONE);
  late.load();
  late.tap();
  await late.pass(15_100);
  assert.deepEqual(late.ask(), []);
  assert.deepEqual(late.opened, []);
});

test("a newer tap takes the place of one still waiting", async () => {
  const w = worker(IPHONE);
  w.tap();
  await w.pass(200);
  w.tap(`${ORIGIN}/#/s/def`);
  await w.pass(200);
  w.show();
  await w.pass(100);
  assert.deepEqual(w.sent, [{ t: "navigate", url: `${ORIGIN}/#/s/def`, waited: 300 }]);
});

test("a tap held when the browser stops the worker goes to the app that asks the worker after it, once", async () => {
  const kept = new Map<string, Response>();
  const w = worker(IPHONE, kept);
  w.load();
  w.tap();
  await w.pass(300);
  const next = worker(IPHONE, kept, 1_000_300);
  const got = next.ask();
  await next.pass(0);
  assert.deepEqual(got, [{ t: "navigate", url: TAP, how: "asked", waited: 300 }]);
  const again = next.ask();
  await next.pass(0);
  assert.deepEqual(again, []);
  assert.deepEqual([next.opened, next.sent], [[], []]);
});

test("a kept tap is not given past the wait, nor once a window took it", async () => {
  const kept = new Map<string, Response>();
  const w = worker(IPHONE, kept);
  w.load();
  w.tap();
  await w.pass(300);
  const late = worker(IPHONE, kept, 1_015_100);
  const got = late.ask();
  await late.pass(0);
  assert.deepEqual(got, []);

  const taken = new Map<string, Response>();
  const open = worker(IPHONE, taken);
  open.show();
  open.tap();
  await open.pass(0);
  assert.equal(open.sent.length, 1);
  const after = worker(IPHONE, taken, 1_000_100);
  const none = after.ask();
  await after.pass(0);
  assert.deepEqual(none, []);
});
