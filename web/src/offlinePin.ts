import type { DisplayItem } from "../../broker/src/protocol.ts";
import { keepCopy, keepPinned, setCopyPinned } from "./offline.ts";
import { PIN_LIMITS, copied } from "./offlineCopy.ts";
import { call, getState } from "./state.ts";

// Pages asked for at most each way when saving a conversation the phone does not show.
const PAGES_MAX = 12;

// Pins a session in the phone's copy, or lets it go; false when the pins are full or it is a temporary session, by
// what it says or what the list and the chat on screen say of it. A pinned session is saved at once: the chat on screen
// as it is, another from the broker.
export function pinCopy(session: { id: string; title?: string; cwd?: string; temp?: unknown }, on: boolean): boolean {
  if (on && temporary(session.id)) return false;
  if (!setCopyPinned(session, on)) return false;
  if (on) void saveNow(session).catch(() => {});
  return true;
}

function temporary(sessionId: string): boolean {
  const s = getState();
  return Boolean(s.sessions?.find((x) => x.id === sessionId)?.temp || (s.chat?.sessionId === sessionId && s.chat.state?.temp));
}

async function saveNow(session: { id: string; title?: string; cwd?: string }): Promise<void> {
  const s = getState();
  const sessionId = session.id;
  const summary = s.sessions?.find((x) => x.id === sessionId);
  if (s.route.name === "chat" && s.route.sessionId === sessionId && s.chat?.sessionId === sessionId && s.chat.loaded) return keepCopy(s.chat, summary);
  const asked = Date.now();
  const { items, more } = await lastPart(sessionId);
  const meta = { sessionId, title: summary?.title || session.title || "", cwd: summary?.cwd ?? session.cwd ?? "", ...(summary?.branch ? { branch: summary.branch } : {}) };
  await keepPinned(meta, items, more, asked);
}

// The end of a conversation as the broker pages it: what follows the last question (the one before when nothing does),
// then the pages before while a pinned copy has room.
async function lastPart(sessionId: string): Promise<{ items: DisplayItem[]; more: boolean }> {
  const asks = (await call(sessionId, "history_find", { find: "users" })).items;
  let items: DisplayItem[] = [];
  for (const ask of [asks.at(-1), asks.at(-2)]) {
    if (items.length || !ask) break;
    items = await following(sessionId, ask.id);
  }
  let more = items.length > 0;
  for (let n = 0; more && n < PAGES_MAX && !copied(items, { hasMore: false }, PIN_LIMITS).cut; n++) {
    const page = await call(sessionId, "history", { before: items[0].id });
    items = [...page.items, ...items];
    more = page.more && page.items.length > 0;
  }
  return { items, more };
}

// What follows an item to the end of the conversation; nothing when the end is not reached within PAGES_MAX pages.
async function following(sessionId: string, id: string): Promise<DisplayItem[]> {
  const items: DisplayItem[] = [];
  for (let n = 0, after = id; n < PAGES_MAX; n++) {
    const page = await call(sessionId, "history", { after });
    items.push(...page.items);
    if (!page.more || !page.items.length) return items;
    after = page.items[page.items.length - 1].id;
  }
  return [];
}
