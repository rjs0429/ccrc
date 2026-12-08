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
