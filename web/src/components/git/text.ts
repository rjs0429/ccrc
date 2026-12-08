// Text from the repository as it shows here: a character that reorders the text around it, separates lines or paragraphs
// or is a control (but a line break or a tab) is written out as ⟨U+XXXX⟩.
const HIDING = /(?![\t\n])[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu;
export const plain = (s: string) => s.replace(HIDING, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);

export const short = (sha: string) => sha.slice(0, 7);
