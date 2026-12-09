// The longest name a file system takes, in bytes.
export const NAME_BYTES = 255;

export type NameProblem = "empty" | "slash" | "dots" | "long";

// What is wrong with a name for a file or folder made or renamed from the phone, the broker's rule and the field's.
export function nameProblem(name: string): NameProblem | undefined {
  if (!name) return "empty";
  if (name.includes("/") || name.includes("\0")) return "slash";
  if (name === "." || name === "..") return "dots";
  if (new TextEncoder().encode(name).length > NAME_BYTES) return "long";
  return undefined;
}
