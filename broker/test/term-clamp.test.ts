import assert from "node:assert/strict";
import { test } from "node:test";
import { SerializeAddon } from "@xterm/addon-serialize";
import xterm from "@xterm/headless";
import { CountClamp } from "../src/term/clamp.ts";

function pass(data: string | string[], rows = 24, cols = 80): string {
  const c = new CountClamp();
  return (Array.isArray(data) ? data : [data]).map((d) => c.pass(d, rows, cols)).join("");
}

const BIG = "2147483647";

test("a count of lines, tab moves or repeats past the screen is cut to its rows, columns or cells", () => {
  for (const f of "LMST") assert.equal(pass(`\x1b[${BIG}${f}`), `\x1b[24${f}`);
  for (const f of "IZ") assert.equal(pass(`\x1b[${BIG}${f}`), `\x1b[80${f}`);
  assert.equal(pass(`x\x1b[${BIG}b`), "x\x1b[1920b");
  assert.equal(pass(`\x9b${BIG}L`), "\x9b24L", "the 8-bit CSI");
  assert.equal(pass("\x1b[99999999999999999999999999L"), "\x1b[24L", "past 2^31-1");
  assert.equal(pass(`\x1b[${"0".repeat(200)}${BIG}M`), "\x1b[24M", "after any number of zeros");
  assert.equal(pass(`\x1b[${BIG};7:3L\x1b[${BIG}:3S`), "\x1b[24;7:3L\x1b[24:3S", "the other parameters kept");
  assert.equal(pass("\x1b[25L\x1b[24L\x1b[L\x1b[0L\x1b[;9L"), "\x1b[24L\x1b[24L\x1b[L\x1b[0L\x1b[;9L");
  assert.equal(pass(`\x1b[${BIG}L`, 300, 500), "\x1b[300L");
});

test("other sequences, and counts within the screen, pass as they are", () => {
  for (const s of [
    "plain text ✓ 한글 😀",
    "\x1b[5L\x1b[80I\x1b[1920b\x1b[007T",
    `\x1b[${BIG}H\x1b[${BIG}m\x1b[${BIG}@\x1b[${BIG}X\x1b[${BIG}P\x1b[${BIG};${BIG}r`,
    `\x1b[?${BIG}L\x1b[>${BIG}T\x1b[${BIG} L\x1b[${BIG}'Z`,
    `\x1b]2;${BIG}L\x07\x1bP${BIG}L\x1b\\\x1b ${BIG}L\x1b^${BIG}L\x1b\\`,
  ])
    assert.equal(pass(s), s, JSON.stringify(s));
});

test("controls inside a sequence still act and DEL is ignored, as in xterm; CAN, SUB, ESC, C1 and non-ASCII end it", () => {
  assert.equal(pass("\x1b[21474\n83647L"), "\x1b[\n24L");
  assert.equal(pass("\x1b[2147\x7f483647M"), "\x1b[\x7f24M");
  assert.equal(pass(`\x1b\r[${BIG}S`), "\x1b\r[24S");
  assert.equal(pass(`\x1b\x1b[${BIG}T`), "\x1b\x1b[24T");
  for (const end of ["\x18", "\x1a", "\x85", "\x9c", "한", "?"]) assert.equal(pass(`\x1b[${BIG}${end}L`), `\x1b[${BIG}${end}L`, JSON.stringify(end));
  assert.equal(pass(`\x1b[99\x1b[${BIG}L`), "\x1b[99\x1b[24L");
  assert.equal(pass(`\x1b[99\x9b${BIG}L`), "\x1b[99\x9b24L");
  assert.match(pass(`\x1b[${"0".repeat(100)}7L`), /^\x1b\[0{0,16}7L$/);
});

test("a sequence cut across chunks anywhere comes out as it would whole", () => {
  for (const s of [
    `ab\x1b[${BIG}Lcd`,
    `\x9b${BIG};5:6M\x1b[3S`,
    "\x1b\n[214748\r3647T\x1b[?25l",
    `x\x1b[${BIG}bz\x1b]0;t\x07`,
    `\x1b[${BIG}\x18L\x1b[99I\x1b[${BIG}\x9b${BIG}Z`,
  ]) {
    const whole = pass(s);
    for (let i = 0; i <= s.length; i++)
      for (let j = i; j <= s.length; j++) assert.equal(pass([s.slice(0, i), s.slice(i, j), s.slice(j)]), whole, `${JSON.stringify(s)} cut at ${i} and ${j}`);
  }
});

test("parameters held past 1,024 characters go out with the first cut to the smaller of rows and columns", () => {
  const params = "1;".repeat(600);
  assert.equal(pass(`\x1b[${BIG};${params}L`), `\x1b[24;${params}L`);
  assert.equal(pass(`\x1b[${BIG};${params}H`, 50, 40), `\x1b[40;${params}H`);
  const c = new CountClamp();
  let out = c.pass("\x1b[5;", 24, 80);
  for (let k = 0; k < 2000; k++) out += c.pass("1;", 24, 80);
  assert.ok(out.length > 4000 - 1100, "what is held stays under the limit");
});

async function screen(rows: number, cols: number, chunks: string[]): Promise<string> {
  const t = new xterm.Terminal({ rows, cols, scrollback: 50, allowProposedApi: true, logLevel: "off" });
  const ser = new SerializeAddon();
  t.loadAddon(ser);
  for (const d of chunks) await new Promise<void>((r) => t.write(d, r));
  const b = t.buffer.active;
  const s = `${ser.serialize()}|${b.type} ${b.cursorX},${b.cursorY} ${b.baseY}`;
  t.dispose();
  return s;
}

test("the screen after the cut counts is the screen after the counts themselves, for random output in random chunks", async () => {
  let seed = 7;
  const rand = (n: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) | 0;
    return ((seed >>> 16) & 0x7fff) % n;
  };
  const pick = <T>(xs: readonly T[]): T => xs[rand(xs.length)];
  const rows = 6;
  const cols = 10;
  const item = (): string => {
    switch (rand(10)) {
      case 0:
      case 1:
        return pick(["ab", "한", "x y", "😀", "0123456789", "\r\nline", "\x1b[H", "\x1b[H\x1b[3B"]);
      case 2:
        return pick(["\r", "\n", "\t", "\b", "\x1b7", "\x1b8", "\x1bM", "\x1bD"]);
      case 3:
        return pick(["\x1b]0;t\x07", "\x1b]2;x\x1b\\", "\x1b[?1049h", "\x1b[?1049l", "\x1b[?6h", "\x1b[?6l", "\x1b[?7l", "\x1b[?7h", "\x1b[3g", "\x1bH"]);
      case 4:
        return rand(2) ? "\x1b[r" : `\x1b[${1 + rand(rows)};${1 + rand(rows)}r`;
      default: {
        let first = rand(4) === 0 ? "" : String(rand(3 * Math.max(rows, cols) + 1));
        if (first && rand(4) === 0) first = "00" + first;
        if (first.length > 1 && rand(5) === 0) first = first[0] + pick(["\r", "\n", "\x7f"]) + first.slice(1);
        const end = rand(12) === 0 ? pick(["\x18", "\x1a", "한", "\x85", "\x1b"]) : pick([..."LMSTIZbHABCDJKm@PXdG"]);
        return (
          pick(["\x1b[", "\x9b", "\x1b\n[", "\x1b\x1b["]) +
          (rand(8) === 0 ? pick(["?", ">"]) : "") +
          first +
          (rand(4) === 0 ? `;${rand(9)}` : "") +
          (rand(10) === 0 ? " " : "") +
          end
        );
      }
    }
  };
  for (let round = 0; round < 300; round++) {
    let s = "a\r\nb\r\nc\r\nd\r\ne\r\nf\x1b[H";
    for (let k = 0; k < 40; k++) s += item();
    const cuts = [0, rand(s.length + 1), rand(s.length + 1), rand(s.length + 1), s.length].sort((a, b) => a - b);
    const chunks = cuts.slice(1).map((end, k) => s.slice(cuts[k], end));
    const c = new CountClamp();
    const cut = await screen(
      rows,
      cols,
      chunks.map((d) => c.pass(d, rows, cols)),
    );
    assert.equal(cut, await screen(rows, cols, [s]), JSON.stringify(s));
  }
});

test("one line of the largest counts is written in moments", async () => {
  const line = `x\x1b[${BIG}b` + [..."LMSTIZ"].map((f) => `\x1b[${BIG}${f}`).join("");
  const t = new xterm.Terminal({ rows: 300, cols: 500, allowProposedApi: true });
  const started = Date.now();
  await new Promise<void>((r) => t.write(new CountClamp().pass(line, 300, 500), r));
  t.dispose();
  assert.ok(Date.now() - started < 5_000, `${Date.now() - started} ms`);
});
