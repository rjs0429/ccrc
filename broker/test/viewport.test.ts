import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

interface Viewport {
  trackViewport: () => void;
  sinceKeyboardChange: () => number;
}

const PAGE_PX = 800;
const KEYBOARD_PX = 300;
let loads = 0;

// A phone's page with the module following its visible area, the clock it reads and the field in use.
async function phone(t: TestContext, field: Record<string, string> = {}) {
  const clock = { now: 1000 };
  t.mock.method(performance, "now", () => clock.now);
  const marks = new Set<string>();
  const heard = new Map<string, () => void>();
  const vv = { height: PAGE_PX, offsetTop: 0, scale: 1, addEventListener: (type: string, fn: () => void) => void heard.set(`vv:${type}`, fn) };
  const g = globalThis as Record<string, unknown>;
  const Field = (g.HTMLElement = class {
    getAttribute = (name: string) => field[name] ?? null;
    blur = () => {};
  });
  g.window = { visualViewport: vv, addEventListener: (type: string, fn: () => void) => void heard.set(type, fn), setTimeout: () => 0, scrollTo: () => {} };
  g.document = {
    documentElement: {
      clientHeight: PAGE_PX,
      style: { setProperty: () => {} },
      hasAttribute: (name: string) => marks.has(name),
      toggleAttribute: (name: string, on: boolean) => void (on ? marks.add(name) : marks.delete(name)),
    },
    activeElement: new Field(),
    hasFocus: () => true,
  };
  // The web module, loaded anew by a path the broker's type check does not follow (it is checked with the web's DOM types).
  const file = "../../web/src/viewport.ts";
  const m = (await import(`${file}?page=${++loads}`)) as Viewport;
  m.trackViewport();
  const seen = (height: number) => {
    vv.height = height;
    heard.get("vv:resize")!();
  };
  return { m, clock, seen, keyboard: (up: boolean) => seen(PAGE_PX - (up ? KEYBOARD_PX : 0)), up: () => marks.has("data-keyboard"), leave: () => heard.get("blur")!() };
}

test("the keyboard's last change is known, down and up again at once included", async (t) => {
  const { m, clock, seen, keyboard, up } = await phone(t);
  assert.equal(m.sinceKeyboardChange(), Infinity);
  keyboard(true);
  assert.equal(up(), true);
  clock.now += 5000;
  assert.equal(m.sinceKeyboardChange(), 5000);
  keyboard(false);
  keyboard(true);
  clock.now += 40;
  assert.equal(up(), true);
  assert.equal(m.sinceKeyboardChange(), 40);
  seen(PAGE_PX - KEYBOARD_PX - 45);
  assert.equal(m.sinceKeyboardChange(), 40, "a taller keyboard is no change of it");
});

test("with the focus in another window a text field is laid out without the keyboard, a password field as before", async (t) => {
  for (const [type, stays] of [
    ["text", false],
    ["password", true],
  ] as const) {
    const { keyboard, up, leave } = await phone(t, { name: "search", type });
    keyboard(true);
    leave();
    assert.equal(up(), stays, type);
  }
});
