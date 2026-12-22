// The parts of xterm's buffer cells and lines the history view reads.
export interface CellLike {
  getChars(): string;
  getWidth(): number;
  isFgRGB(): boolean;
  isFgPalette(): boolean;
  getFgColor(): number;
  isBgRGB(): boolean;
  isBgPalette(): boolean;
  getBgColor(): number;
  isBold(): number;
  isItalic(): number;
  isDim(): number;
  isUnderline(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
}

export interface LineLike {
  readonly length: number;
  readonly isWrapped: boolean;
  getCell(x: number): CellLike | undefined;
  translateToString(trimRight?: boolean): string;
}

const ESCAPED: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPED[c]);

const hex = (n: number) => `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;
const LEVELS = [0, 95, 135, 175, 215, 255];

// Colour `i` of the 256: the theme's 16, then the 6×6×6 cube and the greys.
export function color256(i: number, base: readonly string[]): string {
  if (i < 16) return base[i] ?? "";
  if (i < 232) {
    const n = i - 16;
    return hex((LEVELS[Math.floor(n / 36)] << 16) | (LEVELS[Math.floor(n / 6) % 6] << 8) | LEVELS[n % 6]);
  }
  const g = 8 + (i - 232) * 10;
  return hex((g << 16) | (g << 8) | g);
}

// The default colours are the variables the history view sets, so it follows the terminal's theme.
const FG = "var(--term-fg)";
const BG = "var(--term-bg)";

function styleOf(c: CellLike, base: readonly string[]): string {
  let fg = c.isFgRGB() ? hex(c.getFgColor()) : c.isFgPalette() ? color256(c.getFgColor(), base) : "";
  let bg = c.isBgRGB() ? hex(c.getBgColor()) : c.isBgPalette() ? color256(c.getBgColor(), base) : "";
  if (c.isInverse()) [fg, bg] = [bg || BG, fg || FG];
  const css: string[] = [];
  if (fg) css.push(`color:${fg}`);
  if (bg) css.push(`background:${bg}`);
  if (c.isBold()) css.push("font-weight:bold");
  if (c.isItalic()) css.push("font-style:italic");
  if (c.isDim()) css.push("opacity:.6");
  const lines = [c.isUnderline() ? "underline" : "", c.isStrikethrough() ? "line-through" : ""].filter(Boolean);
  if (lines.length) css.push(`text-decoration:${lines.join(" ")}`);
  if (c.isInvisible()) css.push("visibility:hidden");
  return css.join(";");
}

// A terminal's rows as HTML for a <pre>: the text escaped, runs of one colour or weight in a span, a row the terminal
// wrapped joined to the one before. base: the theme's 16 colours.
export function historyHtml(lines: readonly LineLike[], base: readonly string[]): string {
  let out = "";
  lines.forEach((line, y) => {
    if (y > 0 && !line.isWrapped) out += "\n";
    const runs: [string, string][] = [];
    for (let x = 0; x < line.length; x++) {
      const c = line.getCell(x);
      if (!c || c.getWidth() === 0) continue;
      const style = styleOf(c, base);
      const chars = c.getChars() || " ";
      const last = runs.at(-1);
      if (last && last[0] === style) last[1] += chars;
      else runs.push([style, chars]);
    }
    const last = runs.at(-1);
    if (last && !last[0]) last[1] = last[1].trimEnd();
    for (const [style, text] of runs) if (text) out += style ? `<span style="${escapeHtml(style)}">${escapeHtml(text)}</span>` : escapeHtml(text);
  });
  return out;
}

// The rows as plain text, a wrapped row joined to the one before.
export function rowsText(lines: readonly LineLike[]): string {
  let out = "";
  lines.forEach((line, y) => {
    if (y > 0 && !line.isWrapped) out += "\n";
    out += line.translateToString(true);
  });
  return out;
}

export interface BufferLike {
  readonly type: "normal" | "alternate";
  readonly baseY: number;
  readonly cursorY: number;
  readonly length: number;
  getLine(y: number): LineLike | undefined;
}

// The output between the command on row `enter` and the cursor's row: whole. Without that row above the cursor (-1 once
// it is gone) and in a full-screen program, what the screen shows.
export function outputSince(b: BufferLike, enter: number): { text: string; whole: boolean } {
  const end = b.type === "alternate" ? b.length : b.baseY + b.cursorY;
  const whole = b.type === "normal" && enter >= 0 && enter < end;
  let y = whole ? enter + 1 : b.baseY;
  while (whole && b.getLine(y)?.isWrapped) y++;
  const lines: LineLike[] = [];
  for (; y < end; y++) {
    const l = b.getLine(y);
    if (l) lines.push(l);
  }
  return { text: rowsText(lines).replace(/\n+$/, ""), whole };
}
