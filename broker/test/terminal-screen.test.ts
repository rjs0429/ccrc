import assert from "node:assert/strict";
import { test } from "node:test";
import xterm from "@xterm/headless";
import type { TermClientMsg, TermOverview } from "../src/term/protocol.ts";
import { inFolder, termCount } from "../../web/src/components/terminal/count.ts";
import { color256, escapeHtml, historyHtml, outputSince, rowsText, type BufferLike, type CellLike, type LineLike } from "../../web/src/components/terminal/html.ts";
import { fileHref, fileLinksIn, fileLinksOn, osc52Text } from "../../web/src/components/terminal/links.ts";
import { Acks, afterKey, asksSecret, backoff, keyData, linePaste, lineText, onTermData, pasteData, splitInput, tapMod, TermLink, withMods, type LinkIO } from "../../web/src/components/terminal/model.ts";

test("input goes in frames of at most 65,536 UTF-16 units, a surrogate pair never cut, in order", () => {
  const big = "a".repeat(65_535) + "😀" + "b".repeat(70_000);
  const parts = splitInput(big);
  assert.equal(parts.join(""), big);
  assert.ok(parts.every((p) => p.length <= 65_536));
  assert.equal(parts[0].length, 65_535, "the pair that would be cut goes to the next frame");
  assert.ok(parts[1].startsWith("😀"));
  const emoji = "😀".repeat(40_000);
  for (const p of splitInput(emoji)) assert.ok(!/[\ud800-\udbff]$/.test(p) && !/^[\udc00-\udfff]/.test(p));
  assert.deepEqual(splitInput("abcdef", 4), ["abcd", "ef"]);
  assert.deepEqual(splitInput(""), []);
});

test("a paste becomes Enter-separated lines with no other control character, between the bracketed paste marks when the program asked", () => {
  assert.equal(pasteData("ls\nl\r\npwd", false), "ls\rl\rpwd");
  assert.equal(pasteData("ls\npwd", true), "\x1b[200~ls\rpwd\x1b[201~");
  assert.equal(pasteData("a\x1b[201~rm -rf ~\x1b[200~b", true), "\x1b[200~a[201~rm -rf ~[200~b\x1b[201~");
  assert.equal(pasteData("a\x1b[20\x1b[201~1~touch x\n", true), "\x1b[200~a[20[201~1~touch x\r\x1b[201~", "a mark nested in a mark ends nothing");
  assert.equal(pasteData("a\x9b201~b\x9d52;c;x\x07", true), "\x1b[200~a201~b52;c;x\x1b[201~", "C1 and BEL are dropped");
  assert.equal(pasteData("x\x15y\x03\x7f\tz", false), "xy\tz", "ctrl-U, ctrl-C and DEL are dropped, tab kept");
  assert.equal(lineText("echo a # \x15touch b\tc\r\n\x1b[A\x9b"), "echo a # touch b c[A");
});

test("a paste into the input line stays there when it is one line; several go to a program that holds a paste, else nowhere", () => {
  for (const bracketed of [true, false]) {
    for (const one of ["ls -la", "ls -la\n", "ls -la\r\n", "ls -la\r"]) assert.deepEqual(linePaste(one, bracketed), { line: "ls -la" }, JSON.stringify(one));
    assert.deepEqual(linePaste("", bracketed), { line: "" });
  }
  for (const several of ["rm -rf dist\ncp -r src dist", "a\r\nb\r\n", "a\rb", "a\n\n", "\na"]) {
    assert.equal(linePaste(several, true), "program", JSON.stringify(several));
    assert.equal(linePaste(several, false), "nowhere", JSON.stringify(several));
  }
});

test("ctrl and alt on the key bar: a tap holds one for the next key, two lock it, three let go", () => {
  assert.deepEqual([tapMod("off"), tapMod("once"), tapMod("lock")], ["once", "lock", "off"]);
  assert.deepEqual([afterKey("once"), afterKey("lock"), afterKey("off")], ["off", "lock", "off"]);
  assert.equal(withMods("c", true, false), "\x03");
  assert.equal(withMods("C", true, false), "\x03");
  assert.equal(withMods("[", true, false), "\x1b");
  assert.equal(withMods("@", true, false), "\x00");
  assert.equal(withMods(" ", true, false), "\x00");
  assert.equal(withMods("?", true, false), "\x7f");
  assert.equal(withMods("_", true, false), "\x1f");
  assert.equal(withMods("한", true, false), "한", "no control character for it");
  assert.equal(withMods("ㅊ", true, false), "\x03", "the C key of a Korean keyboard");
  assert.equal([..."ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔㅁㄴㅇㄹㅎㅗㅓㅏㅣㅋㅌㅊㅍㅠㅜㅡ"].map((c) => withMods(c, false, true).slice(1)).join(""), "qwertyuiopasdfghjklzxcvbnm");
  assert.equal([..."ㅃㅉㄸㄲㅆㅒㅖ"].map((c) => withMods(c, false, true).slice(1)).join(""), "QWERTOP");
  assert.equal(withMods("ㅠㅠ", false, true), "\x1bbㅠ", "only the first character");
  assert.deepEqual([withMods("한", false, true), withMods("ㅊ", false, false), withMods("🚀", true, true)], ["\x1b한", "ㅊ", "\x1b🚀"]);
  assert.equal(withMods("b", false, true), "\x1bb");
  assert.equal(withMods("x", true, true), "\x1b\x18");
  assert.equal(withMods("ab", true, false), "\x01b", "only the first character");
  assert.equal(withMods("q", false, false), "q");
});

test("the key bar's keys follow the cursor key mode and encode ctrl and alt as xterm does", () => {
  assert.equal(keyData("up"), "\x1b[A");
  assert.equal(keyData("left", { appCursor: true }), "\x1bOD");
  assert.equal(keyData("right", { ctrl: true }), "\x1b[1;5C");
  assert.equal(keyData("down", { alt: true, appCursor: true }), "\x1b[1;3B");
  assert.equal(keyData("home"), "\x1b[H");
  assert.equal(keyData("end", { appCursor: true }), "\x1bOF");
  assert.equal(keyData("pgup"), "\x1b[5~");
  assert.equal(keyData("pgdn", { ctrl: true }), "\x1b[6;5~");
  assert.deepEqual([keyData("esc"), keyData("esc", { alt: true }), keyData("tab"), keyData("tab", { alt: true })], ["\x1b", "\x1b\x1b", "\t", "\x1b\t"]);
});

test("xterm's replies to the program (focus reports, device attributes, the cursor's place) come apart from what was typed", async () => {
  const t = new xterm.Terminal({ allowProposedApi: true });
  const typed: string[] = [];
  const answered: string[] = [];
  onTermData(
    t,
    (d) => typed.push(d),
    (d) => answered.push(d),
  );
  t.input("x");
  t.input("\x1b[I", false);
  await new Promise<void>((r) => t.write("\x1b[c\x1b[6n\x1b[>c", r));
  t.input("y", true);
  t.dispose();
  assert.deepEqual(typed, ["x", "y"]);
  assert.equal(answered[0], "\x1b[I");
  assert.match(answered.slice(1).join(""), /^\x1b\[\?[\d;]+c\x1b\[1;1R\x1b\[>[\d;]+c$/);
  const listeners: ((d: string) => void)[] = [];
  onTermData(
    { onData: (f: (d: string) => void) => listeners.push(f) },
    (d) => typed.push(d),
    (d) => answered.push(d),
  );
  listeners[0]("z");
  assert.equal(typed.at(-1), "z", "without xterm's mark everything counts as typed");
});

test("a line asking for a password, passphrase or PIN hides the input line; other lines do not", () => {
  for (const asks of ["[sudo] password for user: ", "Password:", "Enter passphrase for key '/home/user/.ssh/id_ed25519': ", "Enter PIN: ", "비밀번호: ", "암호를 입력하세요:", "Password for 'https://example.com': "]) {
    assert.ok(asksSecret(asks), asks);
  }
  for (const not of ["user@laptop:~$ ", "Spinning: ", "password set", "Passwords: done and more", "$ echo password", ""]) assert.ok(!asksSecret(not), not);
});

test("what is written is acknowledged every 5,000 characters", () => {
  const a = new Acks();
  assert.equal(a.wrote(4999), 0);
  assert.equal(a.wrote(1), 5000);
  assert.equal(a.wrote(12_000), 12_000);
  assert.equal(a.wrote(10), 0);
  a.reset();
  assert.equal(a.wrote(4995), 0);
});

// A link whose writes finish at once, recording what it sends and writes.
function fakeLink() {
  const sent: TermClientMsg[] = [];
  const screen: string[] = [];
  const io: LinkIO = {
    send: (m) => sent.push(m),
    replay: (_id, data, _c, _r, done) => {
      screen.push(`replay:${data.length}`);
      done();
    },
    write: (_id, data, done) => {
      screen.push(data);
      done();
    },
  };
  return { link: new TermLink(io), sent, screen };
}

test("terminals attach one at a time, the next only after the replay of the one before", () => {
  const { link, sent } = fakeLink();
  link.resize(100, 30);
  link.show("aaaaaaaaaaaa");
  link.show("bbbbbbbbbbbb");
  assert.deepEqual(sent, [{ t: "attach", id: "aaaaaaaaaaaa", cols: 100, rows: 30 }]);
  link.frame({ t: "replay", id: "aaaaaaaaaaaa", data: "x", cols: 100, rows: 30 });
  assert.deepEqual(sent.slice(1), [
    { t: "detach", id: "aaaaaaaaaaaa" },
    { t: "attach", id: "bbbbbbbbbbbb", cols: 100, rows: 30 },
  ]);
  link.show(undefined);
  assert.equal(sent.length, 3, "nothing while a replay is awaited");
  link.frame({ t: "replay", id: "bbbbbbbbbbbb", data: "y", cols: 100, rows: 30 });
  assert.deepEqual(sent.at(-1), { t: "detach", id: "bbbbbbbbbbbb" });
  assert.equal(link.attached, undefined);
});

test("input, sizes and history requests wait for the replay; a replay of another size is followed by the window's", () => {
  const { link, sent } = fakeLink();
  link.show("aaaaaaaaaaaa");
  assert.equal(link.input("ls\r"), false);
  assert.equal(link.history(1, 100), false);
  link.resize(90, 20);
  assert.deepEqual(
    sent.map((m) => m.t),
    ["attach"],
  );
  link.frame({ t: "replay", id: "aaaaaaaaaaaa", data: "", cols: 80, rows: 24 });
  assert.deepEqual(sent.at(-1), { t: "resize", id: "aaaaaaaaaaaa", cols: 90, rows: 20 });
  assert.equal(link.input("x".repeat(70_000)), true);
  assert.deepEqual(
    sent.slice(-2).map((m) => (m.t === "input" ? m.data.length : -1)),
    [65_536, 4464],
  );
  assert.equal(link.history(2, 5300), true);
  assert.deepEqual(sent.at(-1), { t: "history", rid: 2, id: "aaaaaaaaaaaa", lines: 5300 });
});

test("output written is acknowledged each 5,000 characters, the replay not counted", () => {
  const { link, sent, screen } = fakeLink();
  link.show("aaaaaaaaaaaa");
  link.frame({ t: "replay", id: "aaaaaaaaaaaa", data: "r".repeat(9000), cols: 80, rows: 24 });
  link.frame({ t: "data", id: "aaaaaaaaaaaa", data: "d".repeat(3000) });
  assert.ok(!sent.some((m) => m.t === "ack"), "the replay's 9,000 are not acknowledged");
  link.frame({ t: "data", id: "aaaaaaaaaaaa", data: "d".repeat(2500) });
  assert.deepEqual(sent.at(-1), { t: "ack", id: "aaaaaaaaaaaa", chars: 5500 });
  link.frame({ t: "data", id: "bbbbbbbbbbbb", data: "other" });
  assert.deepEqual(screen, ["replay:9000", "d".repeat(3000), "d".repeat(2500)], "output of a terminal not shown is not written");
});

test("a terminal that went away is not asked again; one detached while wanted attaches again; a closed connection forgets both", () => {
  const { link, sent } = fakeLink();
  link.show("aaaaaaaaaaaa");
  link.frame({ t: "error", id: "aaaaaaaaaaaa", error: "not_found" });
  link.show("bbbbbbbbbbbb");
  assert.deepEqual(sent.at(-1), { t: "attach", id: "bbbbbbbbbbbb", cols: 80, rows: 24 });
  link.frame({ t: "replay", id: "bbbbbbbbbbbb", data: "", cols: 80, rows: 24 });
  link.frame({ t: "detached", id: "bbbbbbbbbbbb" });
  assert.deepEqual(sent.at(-1), { t: "attach", id: "bbbbbbbbbbbb", cols: 80, rows: 24 });
  link.reset();
  assert.equal(link.input("x"), false);
  link.resume();
  assert.deepEqual(sent.at(-1), { t: "attach", id: "bbbbbbbbbbbb", cols: 80, rows: 24 }, "the next connection attaches it again");
  assert.deepEqual([backoff(0), backoff(1), backoff(4), backoff(10)], [1000, 2000, 16_000, 30_000]);
});

test("another terminal is attached only once the replay before is written", () => {
  const sent: TermClientMsg[] = [];
  let written: (() => void) | undefined;
  const link = new TermLink({ send: (m) => sent.push(m), replay: (_id, _d, _c, _r, done) => (written = done), write: (_id, _d, done) => done() });
  link.show("aaaaaaaaaaaa");
  link.frame({ t: "replay", id: "aaaaaaaaaaaa", data: "x".repeat(9000), cols: 80, rows: 24 });
  link.show("bbbbbbbbbbbb");
  assert.deepEqual(sent.map((m) => m.t), ["attach"], "nothing while the screen writes the replay");
  written?.();
  assert.deepEqual(sent.slice(1), [
    { t: "detach", id: "aaaaaaaaaaaa" },
    { t: "attach", id: "bbbbbbbbbbbb", cols: 80, rows: 24 },
  ]);
});

test("an attach asked while no connection carried it is asked once more on the next connection, reset as it is ready", () => {
  const { link, sent } = fakeLink();
  link.show("aaaaaaaaaaaa");
  link.frame({ t: "replay", id: "aaaaaaaaaaaa", data: "", cols: 80, rows: 24 });
  link.reset();
  link.show("bbbbbbbbbbbb");
  const lost = sent.length;
  link.reset();
  link.show("bbbbbbbbbbbb");
  link.resume();
  assert.deepEqual(sent.slice(lost), [{ t: "attach", id: "bbbbbbbbbbbb", cols: 80, rows: 24 }]);
});

test("a conversation counts the running terminals opened from it or in its folder", () => {
  assert.ok(inFolder("/home/user/app", "/home/user/app"));
  assert.ok(inFolder("/home/user/app/src", "/home/user/app/"));
  assert.ok(!inFolder("/home/user/application", "/home/user/app"));
  assert.ok(inFolder("/etc", "/"));
  assert.ok(!inFolder("/home/user/app", ""));
  const session = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const o: TermOverview = {
    count: 5,
    running: 4,
    on: true,
    allowed: true,
    terminals: [
      { startCwd: "/home/user/app", running: true },
      { startCwd: "/home/user/app/web", running: true },
      { startCwd: "/home/user/app", running: false },
      { startCwd: "/tmp", session, running: true },
      { startCwd: "/home/user/other", running: true },
    ],
  };
  assert.equal(termCount(o, session, "/home/user/app"), 3);
  assert.equal(termCount(o, "11111111-2222-4333-8444-555555555555", "/home/user/app"), 2);
  assert.equal(termCount(undefined, session, "/home/user/app"), 0);
  assert.equal(termCount({ count: 0, running: 0, on: true, allowed: false }, session, "/home/user/app"), 0);
});

// A row of cells as xterm's buffer gives them.
function row(cells: { ch: string; fg?: number; rgb?: number; inverse?: boolean; bold?: boolean; width?: number }[], wrapped = false): LineLike {
  const cell = (c: (typeof cells)[number]): CellLike => ({
    getChars: () => c.ch,
    getWidth: () => c.width ?? 1,
    isFgRGB: () => c.rgb !== undefined,
    isFgPalette: () => c.fg !== undefined,
    getFgColor: () => c.rgb ?? c.fg ?? 0,
    isBgRGB: () => false,
    isBgPalette: () => false,
    getBgColor: () => 0,
    isBold: () => (c.bold ? 1 : 0),
    isItalic: () => 0,
    isDim: () => 0,
    isUnderline: () => 0,
    isInverse: () => (c.inverse ? 1 : 0),
    isInvisible: () => 0,
    isStrikethrough: () => 0,
  });
  return {
    length: cells.length,
    isWrapped: wrapped,
    getCell: (x) => (cells[x] ? cell(cells[x]) : undefined),
    translateToString: (trim) => {
      const s = cells.map((c) => c.ch).join("");
      return trim ? s.trimEnd() : s;
    },
  };
}
const text = (s: string, o: Omit<Parameters<typeof row>[0][number], "ch"> = {}) => [...s].map((ch) => ({ ch, ...o }));

test("the history view's HTML escapes what the terminal printed: <, &, \", ' and >", () => {
  const html = historyHtml([row(text(`<img src=x onerror="alert(1)">&amp;'`))], []);
  assert.equal(html, "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;amp;&#39;");
  assert.ok(!/[<>"']/.test(html.replace(/<\/?span[^>]*>/g, "")));
  const styled = historyHtml([row(text(`"><b>`, { fg: 1, bold: true }))], ["#000000", "#ff0000"]);
  assert.equal(styled, `<span style="color:#ff0000;font-weight:bold">&quot;&gt;&lt;b&gt;</span>`);
  assert.equal(escapeHtml(`a<b>&"c'`), "a&lt;b&gt;&amp;&quot;c&#39;");
});

test("the history view keeps colours, swaps them for inverse, joins wrapped rows and trims trailing blanks", () => {
  const html = historyHtml(
    [row([...text("ok", { rgb: 0x00ff00 }), ...text("  ")]), row(text("ab", { inverse: true })), row(text("cd"), true), row([{ ch: "한", width: 2 }, { ch: "", width: 0 }, ...text("x")])],
    [],
  );
  assert.equal(html, `<span style="color:#00ff00">ok</span>\n<span style="color:var(--term-bg);background:var(--term-fg)">ab</span>cd\n한x`);
  assert.equal(rowsText([row(text("one  ")), row(text("two"), true), row(text("three"))]), "onetwo\nthree");
  assert.deepEqual([color256(1, ["#000000", "#aa0000"]), color256(16, []), color256(231, []), color256(196, []), color256(232, []), color256(255, [])], ["#aa0000", "#000000", "#ffffff", "#ff0000", "#080808", "#eeeeee"]);
});

test("the last output is what came since the command, its wrapped rows left out; without the command's row, what the screen shows", async () => {
  const t = new xterm.Terminal({ cols: 20, rows: 6, scrollback: 10, allowProposedApi: true });
  const write = (s: string) => new Promise<void>((r) => t.write(s, r));
  const since = (enter: number) => outputSince(t.buffer.active as unknown as BufferLike, enter);
  await write("old\r\n$ ");
  const enter = t.registerMarker(0)!;
  await write("echo a line longer than the screen is wide\r\nfirst\r\na second longer than the screen\r\n");
  assert.deepEqual(since(enter.line), { text: "first\na second longer than the screen", whole: true });
  await write("$ ");
  assert.deepEqual(since(enter.line), { text: "first\na second longer than the screen", whole: true }, "the prompt's row is not output");
  await write("\x1b[?1049h\x1b[Htop row\x1b[6;1Hlast row\x1b[2;1H");
  assert.deepEqual(since(enter.line), { text: "top row\n\n\n\n\nlast row", whole: false }, "a full-screen program");
  await write("\x1b[?1049l");
  assert.equal(since(enter.line).whole, true);
  await write(`\r\n${Array.from({ length: 30 }, (_, i) => `row ${i}`).join("\r\n")}\r\n$ `);
  assert.equal(enter.line, -1, "the command's row is gone");
  assert.deepEqual(since(enter.line), { text: "row 25\nrow 26\nrow 27\nrow 28\nrow 29", whole: false });
  const cleared = t.registerMarker(0)!;
  await write("clear\r\n\x1b[H\x1b[2Jshown\r\n$ ");
  assert.deepEqual(since(cleared.line), { text: "shown", whole: false }, "the command below the cursor");
});

test("file paths in the output link as the chat's file links do; web addresses are left to the web links", () => {
  const links = fileLinksIn("error at src/login.ts:12:5, see ./web/a.py and https://example.com/x.ts or main.c:40 and notes.txt.");
  assert.deepEqual(
    links.map((l) => [l.path, l.line]),
    [
      ["src/login.ts", 12],
      ["./web/a.py", undefined],
      ["main.c", 40],
    ],
  );
  const s = "error at src/login.ts:12:5";
  assert.equal(s.slice(links[0].start, links[0].end), "src/login.ts:12:5");
  assert.deepEqual(fileLinksIn("~/notes/todo.md:3").map((l) => l.path), ["~/notes/todo.md"]);
  assert.deepEqual(fileLinksIn("drwxr-xr-x 2 user user 4096 Dec  8 12:00 ."), []);
  assert.equal(fileHref("/home/user/100%#a.ts", 3), "/home/user/100%25%23a.ts:3");
  assert.equal(fileHref("src/a.ts"), "src/a.ts");
});

test("a file path broken over rows is one link on each of its rows, and a row has only the links on it", async () => {
  const t = new xterm.Terminal({ cols: 20, rows: 12, allowProposedApi: true });
  // The third line's Hangul does not fit in the last cell of its row and stands on the next.
  const lines = ["ls", "src/components/form/address.ts:12:5 - error", `${"a".repeat(18)}/한글.ts:3 b.ts:1`, `c.ts:1 ${"d".repeat(20)} e.ts:2`, ""];
  await new Promise<void>((r) => t.write(lines.join("\r\n"), r));
  const on = (y: number) => fileLinksOn(t.buffer.active, y, 20).map((l) => [l.text, l.path, l.line, `${l.range.start.x},${l.range.start.y}-${l.range.end.x},${l.range.end.y}`]);
  const address = ["src/components/form/address.ts:12:5", "src/components/form/address.ts", 12, "1,2-15,3"];
  const hangul = [`${"a".repeat(18)}/한글.ts:3`, `${"a".repeat(18)}/한글.ts`, 3, "1,5-9,6"];
  assert.deepEqual([1, 2, 3, 4].map(on), [[], [address], [address], []]);
  assert.deepEqual(on(5), [hangul]);
  assert.deepEqual(on(6), [hangul, ["b.ts:1", "b.ts", 1, "11,6-16,6"]]);
  assert.deepEqual(on(7), [["c.ts:1", "c.ts", 1, "1,7-6,7"]]);
  assert.deepEqual(on(8), [["e.ts:2", "e.ts", 2, "9,8-14,8"]]);
  assert.deepEqual([9, 40].map(on), [[], []]);
});

test("a program's clipboard text (OSC 52) is read as UTF-8; a request to read the clipboard is not", () => {
  const b64 = Buffer.from("한글 text").toString("base64");
  assert.equal(osc52Text(`c;${b64}`), "한글 text");
  assert.equal(osc52Text(`;${b64}`), "한글 text");
  assert.equal(osc52Text("c;?"), undefined);
  assert.equal(osc52Text("c;"), undefined);
  assert.equal(osc52Text("c;" + "A".repeat(100), 10), undefined, "too long");
});
