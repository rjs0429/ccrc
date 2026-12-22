// Characters that reorder the text around them or do not show: bidirectional controls, invisible fillers and tags, every
// control character but tab and line ends, and the line ends a program sees but a browser may not draw (line separators,
// a carriage return with text after it). Joiners and emoji variation selectors belong to ordinary text.
const UNSEEN = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u00ad\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\u3164\ufeff\uffa0\u{e0000}-\u{e007f}]|\r(?=[^\n])/gu;

// Text for the screen only, each such character written as ⟨U+202E⟩, so that a request reads as it runs.
export function shownText(text: string): string {
  return text.replace(UNSEEN, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
}

// Whether any text in a value, its keys included, has such a character.
export function hasUnseen(value: unknown): boolean {
  if (typeof value === "string") return value.search(UNSEEN) !== -1;
  if (Array.isArray(value)) return value.some((v) => hasUnseen(v));
  return value !== null && typeof value === "object" && Object.entries(value).some(([k, v]) => hasUnseen(k) || hasUnseen(v));
}
