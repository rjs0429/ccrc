// How the files of one message are sized: images to what Claude gets, all of them together to what one message carries.

const MB = 1024 * 1024;
// All attachments of a message reach Claude Code base64-encoded in one line, which has to pass the wrapper link.
export const MAX_MESSAGE_BYTES = 10 * MB;
// A safety cap on the files of one message; the API counts the images of the whole conversation.
export const MAX_ATTACHMENTS = 50;
// Claude Code scales an image longer than MAX_SIDE on a side down before it sends it on, and Claude models from 4.7 on
// read one whole up to MAX_TILES 28px tiles, so anything larger only costs bytes.
export const MAX_SIDE = 2000;
export const MAX_TILES = 4784;
const TILE = 28;
// A small JPEG, PNG, GIF or WebP within its level's size goes as it is.
export const KEEP_BYTES = 1.5 * MB;
export const KEEP_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export interface Level {
  side: number;
  quality: number;
}

// The steps the images of a message go down together when they do not fit, the first the largest Claude gets.
export const LEVELS: readonly Level[] = [
  { side: MAX_SIDE, quality: 0.85 },
  { side: 1568, quality: 0.85 },
  { side: 1280, quality: 0.8 },
  { side: 1024, quality: 0.8 },
];
export const LOWEST = LEVELS.length - 1;

export interface Size {
  w: number;
  h: number;
}

// The tiles, and so the tokens, Claude counts an image of this size as.
export function tiles(s: Size): number {
  return Math.ceil(s.w / TILE) * Math.ceil(s.h / TILE);
}

// The largest size of an image in proportion whose long side is at most `side` and whose tiles are at most MAX_TILES;
// the image's own size when it fits.
export function fitSize(s: Size, side = MAX_SIDE): Size {
  const long = Math.max(s.w, s.h);
  if (long <= side && tiles(s) <= MAX_TILES) return { w: s.w, h: s.h };
  const at = (l: number): Size => (s.w >= s.h ? { w: l, h: Math.max(1, Math.round((s.h * l) / s.w)) } : { w: Math.max(1, Math.round((s.w * l) / s.h)), h: l });
  let lo = 1;
  let hi = Math.min(long, side);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (tiles(at(mid)) <= MAX_TILES) lo = mid;
    else hi = mid - 1;
  }
  return at(lo);
}

// Whether an image goes at a level as it is rather than made again.
export function keptAsIs(type: string, bytes: number, s: Size, level: number): boolean {
  const f = fitSize(s, LEVELS[level].side);
  return KEEP_TYPES.has(type) && bytes <= KEEP_BYTES && f.w === s.w && f.h === s.h;
}

// Bytes per pixel of a phone photo made as JPEG at each quality.
const BYTES_PER_PIXEL: Record<number, number> = { 0.85: 0.12, 0.8: 0.09 };

// A guess at the bytes of an image of this size made at a level, before it is.
export function guessBytes(s: Size, level: number): number {
  const f = fitSize(s, LEVELS[level].side);
  return Math.round(f.w * f.h * BYTES_PER_PIXEL[LEVELS[level].quality]);
}

// What one file comes to at a level: its bytes, and whether they are a guess.
export type Sizer = (level: number) => { bytes: number; guess?: boolean };

// Guessed bytes count with this margin.
const GUESS_MARGIN = 1.1;

export interface Plan {
  level: number;
  // How many of the files, in order, go in.
  keep: number;
}

// The highest level from `from` down at which all the files fit in `max`; past the lowest, as many of them as fit there.
export function plan(files: Sizer[], from = 0, max = MAX_MESSAGE_BYTES): Plan {
  const bytes = (f: Sizer, level: number) => {
    const s = f(level);
    return s.guess ? s.bytes * GUESS_MARGIN : s.bytes;
  };
  for (let level = from; level <= LOWEST; level++) if (files.reduce((n, f) => n + bytes(f, level), 0) <= max) return { level, keep: files.length };
  let total = 0;
  const keep = files.findIndex((f) => (total += bytes(f, LOWEST)) > max);
  return { level: LOWEST, keep: keep < 0 ? files.length : keep };
}
