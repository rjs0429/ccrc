// Text from the repository as it shows here: a character that reorders the text around it, separates lines or paragraphs
// or is a control is written out as ⟨U+XXXX⟩, a line break and a tab too, except in a commit message's body.
const HIDING = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu;
const HIDING_IN_BODY = /(?![\t\n])[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu;
const code = (c: string) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
export const plain = (s: string) => s.replace(HIDING, code);
export const plainBody = (s: string) => s.replace(HIDING_IN_BODY, code);

export const short = (sha: string) => sha.slice(0, 7);
