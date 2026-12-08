import { useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import type { AppState } from "../../state.ts";

// Where the tools open: over or beside a conversation, in its session's folder, or from home, for the laptop as a whole.
export type ToolPlace = { kind: "chat"; sessionId: string; cwd: string } | { kind: "home" };

export interface ToolBodyProps {
  place: ToolPlace;
  // The tab on show; a tab shown once stays on the page, hidden, until the tools close.
  shown: boolean;
  // Beside the screen in a wide window, not over it.
  beside: boolean;
}

// A tab of the tools (files, terminal, Git). Its header button and its tab show only where it is available.
export interface ToolTab {
  id: string;
  // Lower comes first, in the header and among the tabs.
  order: number;
  // Asked each time it shows, so it follows the language.
  name: () => string;
  icon: (props: { className?: string }) => ReactNode;
  // Asked again whenever the app's state changes; a tab that also reads something else calls refreshTools() when that
  // changes.
  available: (place: ToolPlace, app: AppState) => boolean;
  // A number by its name and on its header button, such as the terminals running; 0 shows none.
  count?: (place: ToolPlace, app: AppState) => number;
  // Opened among the tabs only, with no header button (where the function says so). Where no tab available has a
  // header button, the first one shows its button all the same.
  tabOnly?: boolean | ((place: ToolPlace) => boolean);
  // The body, whose code loads the first time the tab shows.
  load: () => Promise<{ default: ComponentType<ToolBodyProps> }>;
}

let tabs: readonly ToolTab[] = [];
const listeners = new Set<() => void>();

function changed(): void {
  tabs = [...tabs];
  for (const l of listeners) l();
}

// Adds a tab, in place of one of the same id; what it returns takes it away.
export function registerTool(tab: ToolTab): () => void {
  tabs = [...tabs.filter((x) => x.id !== tab.id), tab].sort((a, b) => a.order - b.order);
  changed();
  return () => {
    if (!tabs.includes(tab)) return;
    tabs = tabs.filter((x) => x !== tab);
    changed();
  };
}

// Asks every tab's available() and count() again.
export function refreshTools(): void {
  changed();
}

export function useToolTabs(): readonly ToolTab[] {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => tabs,
  );
}

const openers: ((id: string) => boolean)[] = [];

// Shows a tab of the screen's tools, as its header button does; false when that tab is not available there. On a phone
// it opens a layer of the history, so it belongs in the handler of a tap.
export function openTool(id: string): boolean {
  return openers.at(-1)?.(id) ?? false;
}

export function onOpenTool(fn: (id: string) => boolean): () => void {
  openers.push(fn);
  return () => {
    const i = openers.indexOf(fn);
    if (i >= 0) openers.splice(i, 1);
  };
}
