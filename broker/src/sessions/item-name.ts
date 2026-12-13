// The longest name a file system takes, in bytes.
export const NAME_BYTES = 255;

export type NameProblem = "empty" | "slash" | "dots" | "long" | "unseen";

// What is wrong with the name of a file or folder the phone acts on, one already there included.
export function nameProblem(name: string): NameProblem | undefined {
  if (!name) return "empty";
  if (name.includes("/") || name.includes("\0")) return "slash";
  if (name === "." || name === "..") return "dots";
  if (new TextEncoder().encode(name).length > NAME_BYTES) return "long";
  return undefined;
}

// Control characters, line and paragraph separators and the marks that turn the direction of text, which make a name
// show as other than it is.
const UNSEEN = /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{2028}\u{2029}\u{202a}-\u{202e}\u{2066}-\u{2069}]/u;

// What is wrong with a name the phone gives a file or folder it makes or renames, the broker's rule and the field's;
// unlike a name already there, it holds none of those characters.
export function newNameProblem(name: string): NameProblem | undefined {
  return nameProblem(name) ?? (UNSEEN.test(name) ? "unseen" : undefined);
}
