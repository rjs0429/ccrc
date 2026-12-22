import { TERM_ACK_CHARS, TERM_INPUT_MAX, type TermClientMsg, type TermServerMsg } from "../../../../broker/src/term/protocol.ts";

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

// Input as frames of at most `max` UTF-16 units, to send in order; a surrogate pair stays in one frame.
export function splitInput(data: string, max = TERM_INPUT_MAX): string[] {
  const out: string[] = [];
  for (let at = 0; at < data.length; ) {
    let end = Math.min(at + max, data.length);
    if (end < data.length && end - at > 1 && isHigh(data.charCodeAt(end - 1)) && isLow(data.charCodeAt(end))) end--;
    out.push(data.slice(at, end));
    at = end;
  }
  return out;
}

// C0 but tab, line feed and Enter, DEL and C1.
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

// Pasted text as a terminal takes it: line breaks as Enter, no other control character, so nothing in it ends the
// paste or acts as a key, and between the bracketed paste marks when the program turned them on.
export function pasteData(text: string, bracketed: boolean): string {
  const body = text.replace(/\r?\n/g, "\r").replace(CONTROLS, "");
  return bracketed ? `\x1b[200~${body}\x1b[201~` : body;
}

// Text for the input line, sent as it shows: one line, tabs as spaces, no control character.
export const lineText = (s: string): string => s.replace(/\t/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "");

// A paste into the input line runs nothing before Enter: one line, less a break at its end, goes into the line; several
// go to a program that takes a bracketed paste, which holds them, and nowhere when it takes none.
export function linePaste(text: string, bracketed: boolean): { line: string } | "program" | "nowhere" {
  const line = text.replace(/(?:\r\n|\r|\n)$/, "");
  if (!/[\r\n]/.test(line)) return { line };
  return bracketed ? "program" : "nowhere";
}

// The key bar's ctrl and alt: a tap holds one for the next key, a second tap locks it, a third lets it go.
export type Mod = "off" | "once" | "lock";
export const tapMod = (m: Mod): Mod => (m === "off" ? "once" : m === "once" ? "lock" : "off");
export const afterKey = (m: Mod): Mod => (m === "once" ? "off" : m);

const CTRL_MORE: Record<string, string> = { " ": "\x00", "?": "\x7f", "2": "\x00", "3": "\x1b", "4": "\x1c", "5": "\x1d", "6": "\x1e", "7": "\x1f", "8": "\x7f" };

// The Latin letters on the keys of a two-set Korean keyboard.
const ON_KEY: Record<string, string> = {
  ㅂ: "q", ㅈ: "w", ㄷ: "e", ㄱ: "r", ㅅ: "t", ㅛ: "y", ㅕ: "u", ㅑ: "i", ㅐ: "o", ㅔ: "p",
  ㅃ: "Q", ㅉ: "W", ㄸ: "E", ㄲ: "R", ㅆ: "T", ㅒ: "O", ㅖ: "P",
  ㅁ: "a", ㄴ: "s", ㅇ: "d", ㄹ: "f", ㅎ: "g", ㅗ: "h", ㅓ: "j", ㅏ: "k", ㅣ: "l",
  ㅋ: "z", ㅌ: "x", ㅊ: "c", ㅍ: "v", ㅠ: "b", ㅜ: "n", ㅡ: "m",
};

// Typed text with ctrl and alt held: ctrl makes its first character the control character it stands for (letters
// and @ [ \ ] ^ _), alt puts ESC before it. A Korean letter counts as the Latin one on its key.
export function withMods(data: string, ctrl: boolean, alt: boolean): string {
  if (!data || !(ctrl || alt)) return data;
  let s = (ON_KEY[data[0]] ?? data[0]) + data.slice(1);
  if (ctrl) {
    const code = s[0].toUpperCase().charCodeAt(0);
    const c = code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : CTRL_MORE[s[0]];
    if (c !== undefined) s = c + s.slice(1);
  }
  return alt ? `\x1b${s}` : s;
}

interface DataSource {
  onData(listener: (data: string) => void): unknown;
  _core?: { coreService?: { onUserInput?: (listener: () => void) => unknown } };
}

// What xterm sends splits into what the user typed, pasted or clicked, which xterm marks just before sending it, and
// xterm's own replies to the program (focus reports, device attributes, the cursor's place). Without that mark,
// everything counts as typed.
export function onTermData(term: DataSource, typed: (data: string) => void, answered: (data: string) => void): void {
  const core = term._core?.coreService;
  if (typeof core?.onUserInput !== "function") {
    term.onData(typed);
    return;
  }
  let user = false;
  core.onUserInput(() => {
    user = true;
  });
  term.onData((d) => {
    const was = user;
    user = false;
    (was ? typed : answered)(d);
  });
}

export type BarKey = "esc" | "tab" | "up" | "down" | "right" | "left" | "home" | "end" | "pgup" | "pgdn";
const FINAL: Partial<Record<BarKey, string>> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
const TILDE: Partial<Record<BarKey, number>> = { pgup: 5, pgdn: 6 };

// What a key of the key bar sends: arrows, Home and End as the program's cursor key mode asks, and with ctrl or alt
// as modified keys (xterm's encoding).
export function keyData(key: BarKey, o: { ctrl?: boolean; alt?: boolean; appCursor?: boolean } = {}): string {
  const mod = 1 + (o.alt ? 2 : 0) + (o.ctrl ? 4 : 0);
  if (key === "esc") return o.alt ? "\x1b\x1b" : "\x1b";
  if (key === "tab") return o.alt ? "\x1b\t" : "\t";
  const n = TILDE[key];
  if (n !== undefined) return mod > 1 ? `\x1b[${n};${mod}~` : `\x1b[${n}~`;
  const f = FINAL[key]!;
  if (mod > 1) return `\x1b[1;${mod}${f}`;
  return o.appCursor ? `\x1bO${f}` : `\x1b[${f}`;
}

// The text before the cursor asks for a secret: a password, passphrase or PIN prompt ending in a colon.
const SECRET = /(?:(?<![a-z])(?:password|passphrase|passcode|pin)|암호|비밀번호|패스워드)[^\n]{0,100}[:：]\s*$/i;
export const asksSecret = (line: string): boolean => SECRET.test(line);

// What a window wrote of one terminal's output since it last acknowledged, acknowledged each TERM_ACK_CHARS.
export class Acks {
  private n = 0;

  // Notes `chars` written; gives what to acknowledge now, or 0.
  wrote(chars: number): number {
    this.n += chars;
    if (this.n < TERM_ACK_CHARS) return 0;
    const all = this.n;
    this.n = 0;
    return all;
  }

  reset(): void {
    this.n = 0;
  }
}

export interface LinkIO {
  send(msg: TermClientMsg): void;
  // The screen starts over as cols×rows with a replay of the terminal, after what it was given before; done once it is
  // written.
  replay(id: string, data: string, cols: number, rows: number, done: () => void): void;
  // Output of the terminal shown; done once it is written.
  write(id: string, data: string, done: () => void): void;
}

// The terminal a /ws/term connection shows. It attaches one terminal at a time, the next only once the screen has
// written the replay of the one before, and sends input, sizes and history requests only once that replay came. Output
// written is acknowledged; replays are not counted.
export class TermLink {
  private shown?: string;
  private asked?: string;
  private writing = false;
  private want?: string;
  private size = { cols: 80, rows: 24 };
  private acks = new Acks();
  private io: LinkIO;

  constructor(io: LinkIO) {
    this.io = io;
  }

  get attached(): string | undefined {
    return this.shown;
  }

  // The terminal to show, or none: one shown before is detached.
  show(id: string | undefined): void {
    this.want = id;
    this.next();
  }

  resize(cols: number, rows: number): void {
    if (cols === this.size.cols && rows === this.size.rows) return;
    this.size = { cols, rows };
    if (this.shown) this.io.send({ t: "resize", id: this.shown, cols, rows });
  }

  // False while no terminal is attached.
  input(data: string): boolean {
    const id = this.shown;
    if (!id) return false;
    for (const part of splitInput(data)) this.io.send({ t: "input", id, data: part });
    return true;
  }

  history(rid: number, lines: number): boolean {
    if (!this.shown) return false;
    this.io.send({ t: "history", rid, id: this.shown, lines });
    return true;
  }

  frame(m: TermServerMsg): void {
    switch (m.t) {
      case "replay": {
        if (m.id !== this.asked) return;
        this.asked = undefined;
        this.shown = m.id;
        this.acks.reset();
        const { cols, rows } = this.size;
        this.writing = true;
        this.io.replay(m.id, m.data, m.cols, m.rows, () => {
          this.writing = false;
          if (this.shown === m.id && (cols !== m.cols || rows !== m.rows)) this.io.send({ t: "resize", id: m.id, ...this.size });
          this.next();
        });
        return;
      }
      case "data": {
        if (m.id !== this.shown) return;
        this.io.write(m.id, m.data, () => {
          if (this.shown !== m.id) return;
          const n = this.acks.wrote(m.data.length);
          if (n) this.io.send({ t: "ack", id: m.id, chars: n });
        });
        return;
      }
      case "detached":
        if (m.id === this.shown) this.shown = undefined;
        else if (m.id === this.asked) this.asked = undefined;
        else return;
        this.next();
        return;
      case "error":
        if (!m.id || m.id !== this.asked) return;
        this.asked = undefined;
        if (this.want === m.id) this.want = undefined;
        this.next();
        return;
    }
  }

  // The connection closed: nothing is attached, and the terminal wanted attaches on the next one.
  reset(): void {
    this.shown = this.asked = undefined;
    this.acks.reset();
  }

  // The connection is ready again.
  resume(): void {
    this.next();
  }

  private next(): void {
    if (this.asked || this.writing || this.shown === this.want) return;
    if (this.shown) {
      this.io.send({ t: "detach", id: this.shown });
      this.shown = undefined;
    }
    if (!this.want) return;
    this.asked = this.want;
    this.io.send({ t: "attach", id: this.want, ...this.size });
  }
}

// The wait before connecting again after the `tries`-th failure in a row: doubling from a second, at most half a minute.
export const backoff = (tries: number): number => Math.min(30_000, 1000 * 2 ** Math.min(tries, 5));
