// xterm runs the counts of CSI L, M, S, T (lines inserted, deleted, scrolled), I, Z (tab moves) and b (repeats) one
// step at a time, up to 2^31-1 steps. The terminal host and the web app pass output through here first: such a count
// is cut to the screen's rows, its columns for tab moves and its cells for repeats, parsed as xterm parses it.

const COUNT_MAX = 0x7fffffff;
// Parameters longer than this go out before their final byte, the first cut to the smallest limit.
const HELD_MAX = 1024;
const INTRO = /[\x1b\x9b]/;

const GROUND = 0;
const ESC = 1;
const ENTRY = 2;
const FIRST = 3;
const REST = 4;

// Controls that act inside a sequence without ending it, and DEL, which it ignores.
const inside = (c: number): boolean => (c < 0x20 && c !== 0x18 && c !== 0x1a && c !== 0x1b) || c === 0x7f;
const next = (c: number): number => (c === 0x1b ? ESC : c === 0x9b ? ENTRY : GROUND);

function limit(final: string, rows: number, cols: number): number {
  if (final === "L" || final === "M" || final === "S" || final === "T") return rows;
  if (final === "I" || final === "Z") return cols;
  return final === "b" ? rows * cols : COUNT_MAX;
}

export class CountClamp {
  private state = GROUND;
  // The first parameter's value, saturating as xterm's does, its digits as written and the parameters after it.
  private first = 0;
  private digits = "";
  private rest = "";

  // A sequence's parameters wait for its final byte, so what comes back may be empty; the rest goes out at once.
  pass(data: string, rows: number, cols: number): string {
    if (this.state === GROUND && !INTRO.test(data)) return data;
    let out = "";
    let from = 0;
    for (let i = 0; i < data.length; i++) {
      const c = data.charCodeAt(i);
      if (this.state === GROUND) {
        this.state = next(c);
      } else if (this.state === ESC) {
        if (c === 0x5b) this.state = ENTRY;
        else if (!inside(c)) this.state = next(c);
      } else if (c >= 0x30 && c <= 0x3b) {
        out += data.slice(from, i);
        from = i + 1;
        if (c <= 0x39 && this.state !== REST) {
          this.first = Math.min(this.first * 10 + c - 0x30, COUNT_MAX);
          this.digits = this.digits.length < 16 ? this.digits + data[i] : String(this.first);
          this.state = FIRST;
        } else {
          this.rest += data[i];
          this.state = REST;
          if (this.rest.length > HELD_MAX) {
            out += this.release(Math.min(rows, cols));
            this.state = GROUND;
          }
        }
      } else if (!inside(c)) {
        out += data.slice(from, i) + this.release(c >= 0x40 && c <= 0x7e ? limit(data[i], rows, cols) : COUNT_MAX);
        from = i;
        this.state = next(c);
      }
    }
    return out + data.slice(from);
  }

  private release(max: number): string {
    const s = (this.first > max ? String(max) : this.digits) + this.rest;
    this.first = 0;
    this.digits = this.rest = "";
    return s;
  }
}
