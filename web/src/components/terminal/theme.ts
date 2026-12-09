import type { ITheme } from "@xterm/xterm";

// The terminal's colours, from the app's tokens (styles.css): its background and text, the accent as the cursor.
const LIGHT: ITheme = {
  background: "#f5f4ef",
  foreground: "#1f1e1c",
  cursor: "#c96442",
  cursorAccent: "#f5f4ef",
  selectionBackground: "#c9644240",
  black: "#1f1e1c",
  red: "#b42318",
  green: "#2f7d4f",
  yellow: "#8a5a00",
  blue: "#2b6cb0",
  magenta: "#9b3b8f",
  cyan: "#0f7380",
  white: "#8a8880",
  brightBlack: "#6f6d66",
  brightRed: "#d1453b",
  brightGreen: "#3c955f",
  brightYellow: "#a36b00",
  brightBlue: "#3b7fc4",
  brightMagenta: "#b24fa6",
  brightCyan: "#168896",
  brightWhite: "#a3a29b",
};

const DARK: ITheme = {
  background: "#1f1e1c",
  foreground: "#ecebe6",
  cursor: "#d97757",
  cursorAccent: "#1f1e1c",
  selectionBackground: "#d9775759",
  black: "#34332f",
  red: "#f2777a",
  green: "#6cc08b",
  yellow: "#e0a647",
  blue: "#79a8e0",
  magenta: "#d38fd3",
  cyan: "#6cc5d1",
  white: "#d6d5cf",
  brightBlack: "#8a8981",
  brightRed: "#ff9a9c",
  brightGreen: "#8fd6a8",
  brightYellow: "#f0c26a",
  brightBlue: "#9cc2ee",
  brightMagenta: "#e4aee4",
  brightCyan: "#8fd9e2",
  brightWhite: "#f5f4ef",
};

export const termTheme = (dark: boolean): ITheme => (dark ? DARK : LIGHT);

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;

// The theme's 16 colours in palette order.
export function palette(theme: ITheme): string[] {
  const t = theme as Record<string, string | undefined>;
  return [...NAMES.map((n) => t[n] ?? ""), ...NAMES.map((n) => t[`bright${n[0].toUpperCase()}${n.slice(1)}`] ?? "")];
}
