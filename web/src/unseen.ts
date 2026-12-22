// Joiners and variation selectors: ordinary text has one or two at a time, in emoji and in scripts that need them.
const JOINS = String.raw`[\u034f\u180b-\u180d\u180f\u200c\u200d\ufe00-\ufe0f\u{e0100}-\u{e01ef}]`;
// ASCII and the scripts that need none.
const PLAIN = String.raw`\x00-\x7f\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}`;
// Characters that reorder the text around them or do not show (Unicode's default ignorable ones), every control character
// but tab and line ends, and line ends a program sees but a browser may not draw (line separators, a carriage return
// with text after it). A joiner is one only between plain letters, or where three or more follow each other.
const UNSEEN = new RegExp(
  String.raw`(?!${JOINS})[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\p{DI}]|\r(?=[^\n])|(?<![^${PLAIN}])${JOINS}+(?![^${PLAIN}])|${JOINS}{3,}`,
  "gu",
);

const named = (c: string) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;

// Text for the screen only, each such character written as ⟨U+202E⟩, so that a request reads as it runs.
export function shownText(text: string): string {
  return text.replace(UNSEEN, (found) => [...found].map(named).join(""));
}

// An address: a browser drops the tabs and line ends in it, so they are written out too.
export const shownUrl = (url: string): string => shownText(url).replace(/[\t\r\n]/g, named);

// Whether any text in a value, its keys included, has such a character. A request nests as deep as its sender likes.
export function hasUnseen(value: unknown): boolean {
  const left = [value];
  while (left.length) {
    const v = left.pop();
    if (typeof v === "string" && v.search(UNSEEN) !== -1) return true;
    if (v === null || typeof v !== "object") continue;
    for (const [k, x] of Object.entries(v)) left.push(k, x);
  }
  return false;
}
