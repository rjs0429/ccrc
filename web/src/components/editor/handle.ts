// What the edit page asks of either editor, CodeMirror or the plain text box.
export interface EditorHandle {
  text(): string;
  // The whole text anew, as a reload or a merge gives it; the editor's own undo starts over.
  reset(text: string): void;
  insert(s: string): void;
  indent(): void;
  move(dir: Move): void;
  undo(): void;
  redo(): void;
  focus(): void;
}

export type Move = "left" | "right" | "up" | "down";

export interface EditorProps {
  text: string;
  name: string;
  label: string;
  // The text changed: told a moment after typing stops, when the page reads it.
  onChange: () => void;
  // Whether there is an edit to undo and one to redo, for an editor that keeps its own.
  onHistory?: (undo: boolean, redo: boolean) => void;
  onSave: () => void;
  // Given the handle once the editor is made (on), and again as it goes; another editor may be made first.
  handle?: (h: EditorHandle, on: boolean) => void;
}

// The keyboard goes to a new editor at once only where it is no phone's: a phone raises its keyboard for a tap alone.
export const takesFocus = (): boolean => !matchMedia("(pointer: coarse)").matches;

export const CHANGE_MS = 150;
const SAMPLE_LINES = 2000;

// The indent a tab key puts in: a tab where the file's lines indent with tabs, else the spaces they step by.
export function indentOf(text: string): string {
  let tabs = 0;
  let twos = 0;
  let fours = 0;
  for (const line of text.split("\n", SAMPLE_LINES)) {
    if (line.startsWith("\t")) tabs++;
    else if (line.startsWith("  ") && !/^\s*\*/.test(line)) {
      const w = line.length - line.trimStart().length;
      if (w % 4 === 2) twos++;
      else if (w % 4 === 0) fours++;
    }
  }
  if (tabs > twos + fours) return "\t";
  return fours > 0 && twos * 4 < fours ? "    " : "  ";
}
