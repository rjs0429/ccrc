import fs from "node:fs";
import path from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { folderReach } from "./file-roots.ts";
import { paths } from "./paths.ts";
import type { FilePlaces } from "./protocol.ts";
import type { SessionCore } from "./sessions/core.ts";
import { additionalDirectoriesOf, isSecretFolder } from "./sessions/file-read.ts";
import { PathSlow, folderState, pathSlow, remoteMount } from "./sessions/folder-state.ts";
import { inside, isSecretPath } from "./sessions/secret-paths.ts";
import type { Layer } from "./sessions/temp-layers.ts";
import { touchedFiles } from "./sessions/touched.ts";
import type { TermService } from "./term/service.ts";

// What the file viewer, the explorer and the editor open for a request, by one rule:
// - over a conversation, the session's folders (where it started and last worked, Claude Code's additional directories),
//   the files its Claude Code read or wrote and their folders (a wide folder, wideFolder, gives its file alone, and the
//   folder it last worked in only when not wide);
// - from home, the roots new sessions start in, but for wide ones;
// - the file roots, and the whole home folder for a device that may open a terminal on this laptop now.
// A temporary session opens its own folders and those it was given only. What lies in ccrc's runtime and
// temporary-session folders opens only from a temporary session's own folder there (fences). Secret files never open,
// wherever they lie, and nothing opens from a folder or file on a mount that does not answer.
export interface Access {
  // The session's working directories, where its Claude Code's read rules apply.
  own: string[];
  // Where the broker reads itself: the file roots, the session's other folders, the folder of a file Claude sent that
  // the reading follows from, the home folder.
  extra: string[];
  // Everything the broker enforces when it reads a file itself, and single files besides.
  roots: string[];
  files: string[];
  // Where relative links start: the folder the session started in, then the one it last worked in.
  bases: string[];
  session?: SessionCore;
  // A page's own folder: what the broker opens itself has to lie there too, by the real path it opened.
  page?: (real: string) => boolean;
  // A stopped temporary session's tried-out folders: a file there is read from the session's layer when the layer holds
  // it, and is gone when the layer deleted it.
  layers?: Layer[];
  // due: the home folder would open once this remote device confirms its passkey again.
  home?: HomeReach;
  // A temporary session's files show and are never written from the phone.
  temp?: true;
  // The session's own folders and the one it last worked in, left out of own and bases for lying on a mount that does
  // not answer, as written.
  slowFolders?: string[];
}

// What a session adds to the file roots and the home folder; own: where it started first; near: the folders besides its
// own the broker reads itself; slow: those of them, and of the file roots, that lie on a mount that does not answer.
export interface ScopeParts {
  own: string[];
  near: string[];
  files: string[];
  bases: string[];
  layers?: Layer[];
  temp?: true;
  slow?: string[];
}

export type HomeReach = "wide" | "due";

export interface SentAdds {
  folders: string[];
  files: string[];
}

type Terminals = Pick<TermService, "enabled" | "allowed" | "stepUpDue">;

// The whole home folder opens for a device that may open a terminal now: terminals are on, the device is one they let
// in, and a remote device confirmed its passkey within stepUpMinutes (due while only that is missing).
export function homeReach(terminals: Terminals | undefined, device: string): HomeReach | undefined {
  if (!terminals?.enabled() || !terminals.allowed(device)) return undefined;
  return terminals.stepUpDue(device) ? "due" : "wide";
}

// `sent`: what a file Claude sent adds, for a link followed from it.
export function accessOf(parts: ScopeParts, fileRoots: string[], reach: HomeReach | undefined, session?: SessionCore, sent?: SentAdds): Access {
  const slow = new Set(parts.slow);
  const on = (list: string[]) => list.filter((p) => !slow.has(p));
  const home = reach === "wide" && !parts.temp ? [paths.home] : [];
  const more = on([...new Set([...(parts.temp ? [] : fileRoots), ...parts.near, ...(sent?.folders ?? []), ...home])]);
  const own = on(parts.own);
  const slowFolders = [...new Set([...parts.own, ...parts.bases])].filter((p) => slow.has(p));
  return {
    own,
    extra: more,
    roots: [...own, ...more],
    files: on(sent ? [...parts.files, ...sent.files] : parts.files),
    bases: on(parts.bases),
    ...(session ? { session } : {}),
    ...(parts.layers?.length && !session ? { layers: parts.layers } : {}),
    ...(reach && !parts.temp ? { home: reach } : {}),
    ...(parts.temp ? { temp: true as const } : {}),
    ...(slowFolders.length ? { slowFolders } : {}),
  };
}

// Adds to `slow` the paths of `list` that lie on a mount its lane found not answering; none is looked at.
function noteSlow(list: string[], slow: string[]): void {
  for (const p of list) if (pathSlow(p) && !slow.includes(p)) slow.push(p);
}

// The file roots that open whole now: one on a remote mount judged by the folder it really is, read through its lane
// for this request, and added to `slow` when its mount does not answer.
async function fileRootsNow(fileRoots: string[], slow: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const r of fileRoots) {
    const reach = remoteMount(r) ? await folderReach(r) : "whole";
    if (reach === "whole") out.push(r);
    if (reach === "slow" && !slow.includes(r)) slow.push(r);
  }
  return out;
}

export interface SessionFiles {
  fileAccess(sessionId: string): Promise<{ start: string; latest?: string; session?: SessionCore; fileRoots: string[]; own?: string[]; layers?: Layer[] }>;
  transcriptFile?(sessionId: string): Promise<string | undefined>;
}

const TOUCHED_FOLDERS = 100;
const touchedScopes = new Map<string, { key: string; folders: string[]; files: string[] }>();

// The folders that open whole among those of the files a session read or wrote, latest first, and the files whose
// folder does not; slow: the folders whose mount did not answer and their files, left out. Kept while the session
// touches nothing new, unless a mount did not answer.
async function touchedScope(transcript: string | undefined): Promise<{ folders: string[]; files: string[]; slow: string[] }> {
  const touched = await touchedFiles.of(transcript);
  if (!transcript || !touched.length) return { folders: [], files: [], slow: [] };
  const key = `${touched.length}:${touched.at(-1)}`;
  const kept = touchedScopes.get(transcript);
  if (kept?.key === key) return { ...kept, slow: [] };
  const folders: string[] = [];
  const files: string[] = [];
  const slow: string[] = [];
  const seen = new Map<string, "whole" | "wide" | "slow">();
  for (const p of [...touched].reverse()) {
    if (isSecretPath(p)) continue;
    const dir = path.dirname(p);
    let reach = seen.get(dir);
    if (reach === undefined) {
      reach = folders.length < TOUCHED_FOLDERS ? await folderReach(dir) : "wide";
      seen.set(dir, reach);
      if (reach === "whole") folders.push(dir);
      if (reach === "slow") slow.push(dir);
    }
    if (reach === "wide") files.push(p);
    if (reach === "slow") slow.push(p);
  }
  const scope = { key, folders, files };
  if (slow.length) return { ...scope, slow };
  touchedScopes.delete(transcript);
  touchedScopes.set(transcript, scope);
  for (const old of [...touchedScopes.keys()].slice(0, -20)) touchedScopes.delete(old);
  return { ...scope, slow };
}

export class FolderSlow extends Error {}

// Why a request at a place has no rule: the session is not known, its folder lies on a mount that does not answer, or a
// folder the request names does.
export type NoAccess = "unknown_session" | "folder_slow" | "path_slow";

export const noAccessOf = (e: unknown): NoAccess => (e instanceof FolderSlow ? "folder_slow" : e instanceof PathSlow ? "path_slow" : "unknown_session");

export const refuseAccess = (reply: FastifyReply, why: NoAccess): FastifyReply => reply.code(why === "unknown_session" ? 404 : 503).send({ error: why });

// A session's part of the rule; throws for a session not known, and FolderSlow for one whose folder lies on a mount that
// does not answer. What lies on a mount that does not answer, besides, is left out as slow.
export async function sessionParts(m: SessionFiles, sessionId: string, claudeSettings: string): Promise<{ parts: ScopeParts; fileRoots: string[]; session?: SessionCore }> {
  const a = await m.fileAccess(sessionId);
  const bases = [a.start, ...(a.latest ? [a.latest] : [])];
  const slow: string[] = [];
  if (a.own) {
    noteSlow([...a.own, ...a.fileRoots], slow);
    if (slow.includes(a.start)) throw new FolderSlow(`folder is not responding: ${a.start}`);
    return { parts: { own: a.own, near: a.fileRoots, files: [], bases, ...(a.layers ? { layers: a.layers } : {}), temp: true, ...(slow.length ? { slow } : {}) }, fileRoots: [], session: a.session };
  }
  if ((await folderState(a.start)) === "slow") throw new FolderSlow(`folder is not responding: ${a.start}`);
  const transcript = await Promise.resolve(m.transcriptFile?.(sessionId)).catch(() => undefined);
  const touched = await touchedScope(transcript);
  const own = await ownFolders(a.start, claudeSettings);
  const latest = a.latest ? await folderReach(a.latest) : undefined;
  const near = [...(latest === "whole" ? [a.latest!] : []), ...touched.folders];
  slow.push(...touched.slow, ...(latest === "slow" ? [a.latest!] : []));
  const fileRoots = await fileRootsNow(a.fileRoots ?? [], slow);
  noteSlow([...own, ...near, ...touched.files], slow);
  return { parts: { own, near, files: touched.files, bases, ...(slow.length ? { slow } : {}) }, fileRoots, session: a.session };
}

const ownFolders = async (start: string, claudeSettings: string): Promise<string[]> => [start, ...(await additionalDirectoriesOf(claudeSettings, start))];

// From home: the roots new sessions start in that a file root could be, which no Claude Code reads for; one on a mount
// that does not answer is left out as slow.
export async function homeParts(roots: string[]): Promise<ScopeParts> {
  const near: string[] = [];
  const slow: string[] = [];
  for (const r of roots.filter((r) => path.isAbsolute(r))) {
    const reach = await folderReach(r);
    if (reach === "whole") near.push(r);
    if (reach === "slow") slow.push(r);
  }
  return { own: [], near, files: [], bases: near.slice(0, 1), ...(slow.length ? { slow } : {}) };
}

// Where a request opens files: over a session's conversation, or from home.
export type Place = { session: string } | { home: true };
export const HOME_PLACE: Place = { home: true };

// The routes of a session's files and their twins from home.
export const PLACES: [string, (req: FastifyRequest) => Place][] = [
  ["/api/sessions/:id", (req) => ({ session: (req.params as { id: string }).id })],
  ["/api/home", () => HOME_PLACE],
];

export const placeLog = (p: Place): { sessionId: string } | { home: true } => ("session" in p ? { sessionId: p.session } : { home: true });

export const samePlace = (a: Place, b: Place): boolean => ("session" in a ? "session" in b && a.session === b.session : !("session" in b));

export interface ScopeDeps {
  manager: SessionFiles & { fileRoots(): string[]; roots(): string[]; liveSession(sessionId: string): SessionCore | undefined };
  terminals?: Terminals;
  claudeSettings: () => string;
}

// What a place adds to the file roots and the home folder; throws for a session not known.
export async function placeParts(d: ScopeDeps, place: Place): Promise<{ parts: ScopeParts; fileRoots: string[]; session?: SessionCore }> {
  if ("session" in place) return sessionParts(d.manager, place.session, d.claudeSettings());
  const parts = await homeParts(d.manager.roots());
  const slow = [...(parts.slow ?? [])];
  const fileRoots = await fileRootsNow(d.manager.fileRoots(), slow);
  return { parts: { ...parts, ...(slow.length ? { slow } : {}) }, fileRoots };
}

// The rule for one request; throws for a session not known.
export async function placeAccess(d: ScopeDeps, place: Place, device: string, sent?: SentAdds): Promise<Access> {
  const p = await placeParts(d, place);
  return accessOf(p.parts, p.fileRoots, homeReach(d.terminals, device), p.session, sent);
}

// The rule for a grant that outlives its request (a page's view key): what its place gave when it was made, with the
// session's additional directories, the file roots and the home folder as they are at each use, and what lies on a
// mount found not answering left out then; FolderSlow when that is the session's own folder.
export async function keptAccess(d: ScopeDeps, k: { place: Place; parts: ScopeParts; device: string; sent?: SentAdds }): Promise<Access> {
  const session = "session" in k.place ? d.manager.liveSession(k.place.session) : undefined;
  const start = k.parts.own[0];
  if (start && pathSlow(start)) throw new FolderSlow(`folder is not responding: ${start}`);
  const own = "session" in k.place && !k.parts.temp ? await ownFolders(start, d.claudeSettings()) : k.parts.own;
  const slow: string[] = [];
  const fileRoots = await fileRootsNow(d.manager.fileRoots(), slow);
  noteSlow([...own, ...k.parts.near, ...k.parts.files, ...k.parts.bases, ...(k.sent ? [...k.sent.folders, ...k.sent.files] : [])], slow);
  return accessOf({ ...k.parts, own, slow }, fileRoots, homeReach(d.terminals, k.device), session, k.sent);
}

// The folders the explorer starts from at a place (FilePlaces); throws for a session not known.
export async function placeFolders(d: ScopeDeps, place: Place, device: string): Promise<FilePlaces> {
  const folders: FilePlaces["folders"] = [];
  const more: FilePlaces["more"] = [];
  const seen = new Set<string>();
  const add = <T extends { path: string }>(list: T[], f: T) => {
    if (seen.has(f.path) || isSecretFolder(f.path)) return;
    seen.add(f.path);
    list.push(f);
  };
  let temp = false;
  if ("session" in place) {
    const s = await sessionParts(d.manager, place.session, d.claudeSettings());
    temp = Boolean(s.parts.temp);
    s.parts.own.forEach((f, i) => add(folders, { path: f, kind: i ? "added" : "start" }));
    const latest = s.parts.bases[1];
    if (latest && (s.parts.near.includes(latest) || s.parts.slow?.includes(latest))) add(folders, { path: latest, kind: "latest" });
    if (temp) for (const f of s.parts.near) add(folders, { path: f, kind: "added" });
  } else {
    const roots = d.manager.roots();
    const h = await homeParts(roots);
    for (const f of roots) if (h.near.includes(f) || h.slow?.includes(f)) add(folders, { path: f, kind: "root" });
  }
  if (temp) return { folders, more };
  for (const f of d.manager.fileRoots()) add(more, { path: f, kind: "fileRoot" });
  const reach = homeReach(d.terminals, device);
  if (reach) add(more, { path: paths.home, kind: "home", ...(reach === "due" ? { due: true as const } : {}) });
  return { folders, more };
}

// Whether a path refused for lying outside the folders would open once the device confirms its passkey: it is the home
// folder or lies in it, which the device may open whole after that, and is not secret. One on a remote mount is judged
// by its path alone.
export function stepUpOpens(a: Access, p: string): boolean {
  if (a.home !== "due" || isSecretFolder(p)) return false;
  const inHome = (q: string, home: string) => q === home || inside(q, home);
  const home = path.resolve(paths.home);
  if (inHome(path.resolve(p), home)) return true;
  if (remoteMount(p)) return false;
  try {
    return inHome(fs.realpathSync(p), fs.realpathSync(home));
  } catch {
    return false;
  }
}
