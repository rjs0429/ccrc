import { useSyncExternalStore } from "react";
import type { GitCommitView, GitFileChange, GitLog, GitState } from "../../../../broker/src/protocol.ts";
import { request } from "../../api.ts";
import { t } from "../../i18n/index.ts";
import { errorText } from "../../labels.ts";

export const PAGE = 200;
// The most commits one request reads again, as the broker allows.
const RELOAD_MAX = 1000;
const KEPT = 10;

// A session's graph as far as it is read, kept while the tab's body draws anew (the tools closing, the window crossing
// into the panel) for the last few sessions.
export interface Graph {
  log?: GitLog;
  error?: string;
  // Reading the first page, or one more.
  busy?: "load" | "more";
  moreError?: string;
  remote: boolean;
  scroll: number;
}

const EMPTY: Graph = { remote: false, scroll: 0 };
const graphs = new Map<string, Graph>();
const listeners = new Set<() => void>();
const turns = new Map<string, number>();

function put(id: string, patch: Partial<Graph>): void {
  const next = { ...(graphs.get(id) ?? EMPTY), ...patch };
  graphs.delete(id);
  graphs.set(id, next);
  for (const old of graphs.keys()) {
    if (graphs.size <= KEPT) break;
    graphs.delete(old);
  }
  for (const l of listeners) l();
}

export const graphOf = (id: string): Graph => graphs.get(id) ?? EMPTY;

export function useGraph(id: string): Graph {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => graphOf(id),
  );
}

export function keepScroll(id: string, scroll: number): void {
  if (graphs.has(id)) graphs.set(id, { ...graphOf(id), scroll });
}

const base = (id: string) => `/api/sessions/${encodeURIComponent(id)}/git`;

const query = (o: Record<string, string | number | boolean | undefined>) =>
  new URLSearchParams(Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [[k, typeof v === "boolean" ? (v ? "1" : "0") : String(v)]]))).toString();

export function gitError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (m === "folder_missing") return t("세션 폴더가 없습니다.");
  if (m === "temp_session") return t("임시 세션에서는 할 수 없습니다");
  if (m === "unknown_session") return t("세션을 찾을 수 없습니다.");
  if (m === "git_failed") return t("git이 읽지 못했습니다.");
  return errorText(m);
}

// Each read of a session's graph takes a turn; an answer to a read that is no longer the last is dropped.
function turn(id: string): () => boolean {
  const n = (turns.get(id) ?? 0) + 1;
  turns.set(id, n);
  return () => turns.get(id) === n;
}

// The graph from its top, as many commits as are on show or want (a page at least), keeping what shows until it comes.
export async function loadGraph(id: string, want?: number): Promise<void> {
  const g = graphOf(id);
  const limit = Math.min(RELOAD_MAX, Math.max(PAGE, want ?? g.log?.commits.length ?? 0));
  const last = turn(id);
  put(id, { busy: "load", moreError: undefined });
  try {
    const log = await request<GitLog>("GET", `${base(id)}/log?${query({ limit, remote: g.remote })}`);
    if (!last()) return;
    forget(id);
    put(id, { log, error: undefined, busy: undefined });
  } catch (e) {
    if (last()) put(id, { error: gitError(e), busy: undefined });
  }
}

// The next page; a graph that moved since its first page is read again from the top.
export async function loadMore(id: string): Promise<void> {
  const log = graphOf(id).log;
  if (!log?.more || graphOf(id).busy) return;
  const last = turn(id);
  put(id, { busy: "more", moreError: undefined });
  try {
    const page = await request<GitLog>("GET", `${base(id)}/log?${query({ skip: log.commits.length, limit: PAGE, remote: graphOf(id).remote })}`);
    if (!last()) return;
    if (page.key !== log.key) return loadGraph(id, log.commits.length + PAGE);
    put(id, { log: { ...log, commits: [...log.commits, ...page.commits], more: page.more }, busy: undefined });
  } catch (e) {
    if (last()) put(id, { moreError: gitError(e), busy: undefined });
  }
}

// Reads the graph again when its refs or HEADs moved; the uncommitted count follows either way.
export async function checkGraph(id: string): Promise<void> {
  const g = graphOf(id);
  if (g.busy) return;
  if (!g.log) return loadGraph(id);
  try {
    const s = await request<GitState>("GET", `${base(id)}/state`);
    const now = graphOf(id);
    if (now.busy || now.log !== g.log) return;
    if (s.state !== g.log.state || s.key !== g.log.key) return loadGraph(id);
    if (s.uncommitted !== g.log.uncommitted) put(id, { log: { ...g.log, uncommitted: s.uncommitted } });
  } catch {}
}

export function setRemote(id: string, remote: boolean): Promise<void> {
  put(id, { remote });
  return loadGraph(id);
}

const views = new Map<string, GitCommitView>();
const files = new Map<string, GitFileChange>();

function remember<T>(cache: Map<string, T>, key: string, value: T): T {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > 30) cache.delete(cache.keys().next().value!);
  return value;
}

// A commit's view names the refs on it, which move: it is read again once the graph is.
function forget(id: string): void {
  for (const key of views.keys()) if (key.startsWith(`${id}:`)) views.delete(key);
}

export const cachedCommit = (id: string, sha: string) => views.get(`${id}:${sha}`);
export const cachedFile = (id: string, sha: string, n: number) => files.get(`${id}:${sha}:${n}`);

export async function readCommit(id: string, sha: string): Promise<GitCommitView> {
  return remember(views, `${id}:${sha}`, await request<GitCommitView>("GET", `${base(id)}/commits/${sha}`));
}

export async function readFile(id: string, sha: string, n: number): Promise<GitFileChange> {
  return remember(files, `${id}:${sha}:${n}`, await request<GitFileChange>("GET", `${base(id)}/commits/${sha}/files/${n}`));
}
