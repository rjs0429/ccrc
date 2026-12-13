import type { DisplayItem, QueuedMessage } from "../../broker/src/protocol.ts";

// An image as it was sent, with its object URL and name, the object URL of its small copy for a thumbnail, and the
// picked original it was made from.
export type SentImage = { url: string; thumb?: string; blob: Blob; name: string; file?: File } | undefined;

// The images of a message sent from here, with their object URLs in attachment order (none for a document),
// shown on its item until the broker's copy takes over.
interface Waiting {
  sessionId: string;
  text: string;
  urls: SentImage[];
  at: number;
}

const WAIT_MS = 120_000;
const KEEP_URLS = 20;
const waiting: Waiting[] = [];
const bound = new Map<string, SentImage[]>();
const bindHooks = new Set<() => void>();

const revoke = (urls: SentImage[]) =>
  urls.forEach((u) => {
    if (!u) return;
    URL.revokeObjectURL(u.url);
    if (u.thumb) URL.revokeObjectURL(u.thumb);
  });

// The newest message keeps its images however many it has, so that it can be taken back whole.
function prune(now: number): void {
  for (let i = waiting.length - 1; i >= 0; i--) if (now - waiting[i].at > WAIT_MS) revoke(waiting.splice(i, 1)[0].urls);
  let kept = [...bound.values()].reduce((n, urls) => n + urls.filter(Boolean).length, 0);
  for (const [id, urls] of bound) {
    if (kept <= KEEP_URLS || bound.size === 1) break;
    bound.delete(id);
    revoke(urls);
    kept -= urls.filter(Boolean).length;
  }
}

export function rememberSent(sessionId: string, text: string, urls: SentImage[]): void {
  if (!urls.some(Boolean)) return;
  waiting.push({ sessionId, text, urls, at: Date.now() });
  prune(Date.now());
}

// A sent message comes back, queued or as an item, with the text and attachments it was sent with, at times before the
// broker confirms the send; a message shown by then gets its images later, which onBound tells.
export function bindSent(sessionId: string, item: DisplayItem | QueuedMessage): void {
  if (!waiting.length || ("kind" in item && item.kind !== "user") || !("attachments" in item) || !item.attachments || bound.has(item.id)) return;
  const n = item.attachments.length;
  const at = waiting.findIndex((w) => w.sessionId === sessionId && w.text === item.text && w.urls.length === n);
  if (at < 0) return;
  bound.set(item.id, waiting.splice(at, 1)[0].urls);
  prune(Date.now());
  for (const fn of bindHooks) fn();
}

export function onBound(fn: () => void): () => void {
  bindHooks.add(fn);
  return () => bindHooks.delete(fn);
}

// Hands over the images of a message taken back; the caller revokes their URLs and their small copies'.
export function takeSent(itemId: string): SentImage[] {
  const urls = bound.get(itemId) ?? [];
  bound.delete(itemId);
  return urls;
}

export function sentImages(itemId: string): SentImage[] | undefined {
  return bound.get(itemId);
}
