// The terminal to show the next time the terminal tab shows, picked before the tab opens (a card's "open that terminal").
let picked: string | undefined;
const listeners = new Set<() => void>();

export function pickTerminal(id: string): void {
  picked = id;
  for (const l of listeners) l();
}

export function takePicked(): string | undefined {
  const id = picked;
  picked = undefined;
  return id;
}

export function onPicked(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
