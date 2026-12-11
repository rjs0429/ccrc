import { useSyncExternalStore } from "react";
import type { GitCommitView, GitFileChange, GitLog, GitRepos, GitState } from "../../../../broker/src/protocol.ts";
import { request } from "../../api.ts";
import { t } from "../../i18n/index.ts";
import { errorText } from "../../labels.ts";

export const PAGE = 200;
// The most commits one request reads again, as the broker allows.
const RELOAD_MAX = 1000;
const KEPT = 10;
const KEPT_LISTS = 20;
// The repository chosen for each of the latest sessions stays on the device.
const CHOSEN_KEY = "ccrc.gitRepo";
const CHOSEN_KEEP = 50;

// A graph as far as it is read, kept while the tab's body draws anew (the tools closing, the window crossing into the
// panel) for the last few. Each is a session's repository: repo "" is the one its folder lies in, any other a path the
// broker listed under that folder.
export interface Graph {
  log?: GitLog;
  error?: string;
  // Reading the first page, or one more.
  busy?: "load" | "more";
  moreError?: string;
  remote: boolean;
  scroll: number;
}

// The repositories a session's tab offers, as last read.
export interface Repos {
  list?: GitRepos;
  error?: string;
  busy?: boolean;
}

const EMPTY: Graph = { remote: false, scroll: 0 };
const NO_REPOS: Repos = {};
const graphs = new Map<string, Graph>();
const lists = new Map<string, Repos>();
const listeners = new Set<() => void>();
const turns = new Map<string, number>();

const keyOf = (id: string, repo: string) => (repo ? `${id}\n${repo}` : id);
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
const changed = () => {
  for (const l of listeners) l();
};

function keep<T>(map: Map<string, T>, key: string, value: T, most: number): void {
  map.delete(key);
  map.set(key, value);
  for (const old of map.keys()) {
    if (map.size <= most) break;
    map.delete(old);
  }
  changed();
}

const put = (id: string, repo: string, patch: Partial<Graph>) => keep(graphs, keyOf(id, repo), { ...graphOf(id, repo), ...patch }, KEPT);

export const graphOf = (id: string, repo: string): Graph => graphs.get(keyOf(id, repo)) ?? EMPTY;

export function useGraph(id: string, repo: string): Graph {
  return useSyncExternalStore(subscribe, () => graphOf(id, repo));
}

export function keepScroll(id: string, repo: string, scroll: number): void {
  const key = keyOf(id, repo);
  const g = graphs.get(key);
  if (g) graphs.set(key, { ...g, scroll });
}

export const reposOf = (id: string): Repos => lists.get(id) ?? NO_REPOS;

export function useRepos(id: string): Repos {
  return useSyncExternalStore(subscribe, () => reposOf(id));
}

function chosenAtStart(): Map<string, string> {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(CHOSEN_KEY) ?? "[]");
    if (!Array.isArray(list)) return new Map();
    return new Map(list.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string" && e[1] !== ""));
  } catch {
    return new Map();
  }
}

const chosen = chosenAtStart();

export function useChosenRepo(id: string): string | undefined {
  return useSyncExternalStore(subscribe, () => chosen.get(id));
}

// The repository the session's tab shows from now on; its own ("") is the default and needs no keeping.
export function chooseRepo(id: string, repo: string): void {
  chosen.delete(id);
  if (repo) chosen.set(id, repo);
  for (const old of chosen.keys()) {
    if (chosen.size <= CHOSEN_KEEP) break;
    chosen.delete(old);
  }
  try {
    localStorage.setItem(CHOSEN_KEY, JSON.stringify([...chosen]));
  } catch {}
  changed();
}

const query = (o: Record<string, string | number | boolean | undefined>) =>
  new URLSearchParams(Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [[k, typeof v === "boolean" ? (v ? "1" : "0") : String(v)]]))).toString();

const url = (id: string, rest: string, q: Record<string, string | number | boolean | undefined> = {}) => {
  const s = query(q);
  return `/api/sessions/${encodeURIComponent(id)}/git${rest}${s ? `?${s}` : ""}`;
};

export function gitError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (m === "folder_missing") return t("세션 폴더가 없습니다.");
  if (m === "folder_slow") return t("세션 폴더가 응답하지 않습니다.");
  if (m === "temp_session") return t("임시 세션에서는 할 수 없습니다");
  if (m === "unknown_session") return t("세션을 찾을 수 없습니다.");
  if (m === "unknown_repo") return t("이 세션 폴더에서 찾은 저장소가 아닙니다.");
  if (m === "git_slow") return t("커밋이 많아 시간 안에 읽지 못했습니다. 노트북의 저장소에서 git commit-graph write --reachable을 실행하면 빨라집니다.");
  if (m === "git_failed") return t("git 명령이 실패했습니다.");
  return errorText(m);
}

// Each read of a graph or a list takes a turn; an answer to a read that is no longer the last is dropped.
function turn(key: string): () => boolean {
  const n = (turns.get(key) ?? 0) + 1;
  turns.set(key, n);
  return () => turns.get(key) === n;
}

// The repositories to offer; fresh: the broker looks through the session's folder again.
export async function loadRepos(id: string, fresh = false): Promise<void> {
  const last = turn(`${id}\0repos`);
  keep(lists, id, { ...reposOf(id), busy: true }, KEPT_LISTS);
  try {
    const list = await request<GitRepos>("GET", url(id, "/repos", { fresh: fresh || undefined }));
    if (last()) keep(lists, id, { list }, KEPT_LISTS);
  } catch (e) {
    if (last()) keep(lists, id, { ...reposOf(id), error: gitError(e), busy: undefined }, KEPT_LISTS);
  }
}

// A listed repository the broker no longer finds sends for the list afresh, which no longer offers it.
function gone(id: string, repo: string, e: unknown): void {
  if (repo && e instanceof Error && e.message === "unknown_repo" && reposOf(id).list?.repos.some((r) => !r.session && r.path === repo)) void loadRepos(id, true);
}

// The graph from its top, as many commits as are on show or want (a page at least), keeping what shows until it comes.
export async function loadGraph(id: string, repo: string, want?: number): Promise<void> {
  const g = graphOf(id, repo);
  const limit = Math.min(RELOAD_MAX, Math.max(PAGE, want ?? g.log?.commits.length ?? 0));
  const last = turn(keyOf(id, repo));
  put(id, repo, { busy: "load", moreError: undefined });
  try {
    const log = await request<GitLog>("GET", url(id, "/log", { limit, remote: g.remote, repo: repo || undefined }));
    if (!last()) return;
    forget(id, repo);
    put(id, repo, { log, error: undefined, busy: undefined });
  } catch (e) {
    if (!last()) return;
    put(id, repo, { error: gitError(e), busy: undefined });
    gone(id, repo, e);
  }
}

// The next page; a graph that moved since its first page is read again from the top.
export async function loadMore(id: string, repo: string): Promise<void> {
  const log = graphOf(id, repo).log;
  if (!log?.more || graphOf(id, repo).busy) return;
  const last = turn(keyOf(id, repo));
  put(id, repo, { busy: "more", moreError: undefined });
  try {
    const page = await request<GitLog>("GET", url(id, "/log", { skip: log.commits.length, limit: PAGE, remote: graphOf(id, repo).remote, repo: repo || undefined }));
    if (!last()) return;
    if (page.key !== log.key) return loadGraph(id, repo, log.commits.length + PAGE);
    put(id, repo, { log: { ...log, commits: [...log.commits, ...page.commits], more: page.more }, busy: undefined });
  } catch (e) {
    if (last()) put(id, repo, { moreError: gitError(e), busy: undefined });
  }
}

// Reads the graph again when its refs or HEADs moved; the uncommitted count follows either way. A look that fails
// leaves the graph on show with the failure above it, until a look or read succeeds.
export async function checkGraph(id: string, repo: string): Promise<void> {
  const g = graphOf(id, repo);
  if (g.busy) return;
  if (!g.log) return loadGraph(id, repo);
  try {
    const s = await request<GitState>("GET", url(id, "/state", { repo: repo || undefined }));
    const now = graphOf(id, repo);
    if (now.busy || now.log !== g.log) return;
    if (s.state !== g.log.state || s.key !== g.log.key) return loadGraph(id, repo);
    put(id, repo, { error: undefined, ...(s.uncommitted !== g.log.uncommitted ? { log: { ...g.log, uncommitted: s.uncommitted } } : {}) });
  } catch (e) {
    const now = graphOf(id, repo);
    if (!now.busy && now.log === g.log && !(e instanceof Error && e.message === "unknown_repo")) put(id, repo, { error: gitError(e) });
    gone(id, repo, e);
  }
}

export function setRemote(id: string, repo: string, remote: boolean): Promise<void> {
  put(id, repo, { remote });
  return loadGraph(id, repo);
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
function forget(id: string, repo: string): void {
  const prefix = `${keyOf(id, repo)}\0`;
  for (const key of views.keys()) if (key.startsWith(prefix)) views.delete(key);
}

const commitKey = (id: string, repo: string, sha: string) => `${keyOf(id, repo)}\0${sha}`;

export const cachedCommit = (id: string, repo: string, sha: string) => views.get(commitKey(id, repo, sha));
export const cachedFile = (id: string, repo: string, sha: string, n: number) => files.get(`${commitKey(id, repo, sha)}:${n}`);

export async function readCommit(id: string, repo: string, sha: string): Promise<GitCommitView> {
  return remember(views, commitKey(id, repo, sha), await request<GitCommitView>("GET", url(id, `/commits/${sha}`, { repo: repo || undefined })));
}

export async function readFile(id: string, repo: string, sha: string, n: number): Promise<GitFileChange> {
  return remember(files, `${commitKey(id, repo, sha)}:${n}`, await request<GitFileChange>("GET", url(id, `/commits/${sha}/files/${n}`, { repo: repo || undefined })));
}
