import { looksLikeFile } from "../filePaths.ts";

export interface FileLink {
  start: number;
  end: number;
  path: string;
  line?: number;
}

const TOKEN = /[^\s"'`()<>[\]{}|,;]+/g;

// The paths in a line of output that read as files as a tool's file paths do; a bare name counts with a :line after it.
export function fileLinksIn(text: string): FileLink[] {
  const out: FileLink[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const s = m[0].replace(/[.:!?]+$/, "");
    if (!s || s.includes("://")) continue;
    const parts = /^(.+?)(?::(\d+)(?::\d+)?)?$/.exec(s);
    if (!parts) continue;
    const line = parts[2] ? Number(parts[2]) : undefined;
    if (!looksLikeFile(parts[1], [], line !== undefined)) continue;
    out.push({ start: m.index, end: m.index + s.length, path: parts[1], ...(line ? { line } : {}) });
  }
  return out;
}

interface Rows {
  getLine(y: number): { readonly isWrapped: boolean; getCell(x: number): { getChars(): string; getWidth(): number } | undefined } | undefined;
}

interface Place {
  x: number;
  y: number;
}

// How many characters of a line broken over rows are read on each side of a row.
const AROUND = 2048;

// The file links on row y of a screen `width` cells wide, each with its text and the cells it covers, counted from 1 as
// xterm's links are. A line broken over rows is read whole, less the last cell of a row whose next character was too
// wide for it.
export function fileLinksOn(rows: Rows, y: number, width: number): (FileLink & { text: string; range: { start: Place; end: Place } })[] {
  const goesOn = (row: number) => rows.getLine(row)?.isWrapped ?? false;
  const around = Math.ceil(AROUND / width);
  let row = y - 1;
  while (row > 0 && y - 1 - row < around && goesOn(row)) row--;
  let text = "";
  const cells: Place[] = [];
  for (; row < y || (row < y + around && goesOn(row)); row++) {
    const line = rows.getLine(row);
    for (let x = 0; x < width; x++) {
      const c = line?.getCell(x);
      if (!c || c.getWidth() === 0) continue;
      const chars = c.getChars();
      if (!chars && x === width - 1 && goesOn(row + 1) && rows.getLine(row + 1)?.getCell(0)?.getWidth() === 2) continue;
      text += chars || " ";
      while (cells.length < text.length) cells.push({ x: x + 1, y: row + 1 });
    }
  }
  return fileLinksIn(text)
    .map((l) => ({ ...l, text: text.slice(l.start, l.end), range: { start: cells[l.start], end: cells[l.end - 1] } }))
    .filter((l) => l.range.start.y <= y && l.range.end.y >= y);
}

// A file link as the chat's links are written: % and # in the path escaped, so the path reads as it is.
export const fileHref = (path: string, line?: number): string => path.replace(/%/g, "%25").replace(/#/g, "%23") + (line ? `:${line}` : "");

export const isWebUrl = (uri: string): boolean => /^https?:\/\//i.test(uri);

// What a program asks to put on the clipboard (OSC 52: a selection, then base64): its text, or undefined for a request
// to read the clipboard, which is never answered.
export function osc52Text(data: string, max = 1 << 20): string | undefined {
  const b64 = data.slice(data.indexOf(";") + 1);
  if (!b64 || b64 === "?" || b64.length > max) return undefined;
  try {
    const bin = atob(b64);
    return new TextDecoder("utf-8", { fatal: false }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}
