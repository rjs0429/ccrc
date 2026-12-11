import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths.ts";
import { folderReal, knownFolder, pathSlow, realOf, remoteMount } from "./sessions/folder-state.ts";
import { inside, isSecretPath } from "./sessions/secret-paths.ts";

// Which folders may be opened whole: a fileRoots entry, a folder added from the phone, and the folder an HTML page
// Claude sent reads. Every check goes by the path as written and by the folder it really is.

// Why a folder cannot be one: not an absolute path; /, the home folder or a folder holding it; Claude Code's folder
// (which holds every session's transcript) or ccrc's config, state or data folder, in one or holding one; a secret
// folder (.ssh and the like); not there; not a folder; on a mount that does not answer, so not judged by what it is.
export type FolderRefusal = "relative" | "root" | "home" | "holds_home" | "claude" | "ccrc" | "secret" | "missing" | "not_folder" | "slow";

export const REFUSAL_TEXT: Record<FolderRefusal, string> = {
  relative: "not an absolute path",
  root: "the home folder or a folder holding it",
  home: "the home folder or a folder holding it",
  holds_home: "the home folder or a folder holding it",
  claude: "Claude Code's folder, in it or holding it",
  ccrc: "ccrc's config, state or data folder, in one or holding one",
  secret: "a folder of secrets",
  missing: "not there",
  not_folder: "not a folder",
  slow: "not responding",
};

interface Kept {
  at: string;
  kind: "claude" | "ccrc";
}

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

// Claude Code's and ccrc's own folders, as written and as they really are.
function keptFolders(): Kept[] {
  const named: [string, Kept["kind"]][] = [
    [path.join(paths.home, ".claude"), "claude"],
    [paths.claudeConfigDir, "claude"],
    [paths.configDir, "ccrc"],
    [paths.stateDir, "ccrc"],
    [paths.dataDir, "ccrc"],
  ];
  return named.flatMap(([folder, kind]) => {
    const at = path.resolve(folder);
    const r = real(at);
    return r === at ? [{ at, kind }] : [{ at, kind }, { at: r, kind }];
  });
}

// A folder that is a secret one or lies in one, as a file in it would be refused.
const secretFolder = (p: string): boolean => isSecretPath(p) || isSecretPath(path.join(p, "_"));

function refusalOf(p: string, home: string, kept: Kept[]): FolderRefusal | undefined {
  if (p === "/") return "root";
  if (p === home) return "home";
  if (inside(home, p)) return "holds_home";
  for (const k of kept) if (k.at === p || inside(p, k.at) || inside(k.at, p)) return k.kind;
  return secretFolder(p) ? "secret" : undefined;
}

// A fileRoots entry as a folder: ~ is the home folder, and anything else has to be absolute.
export function fileRootPath(entry: string, home = paths.home): string | undefined {
  const p = entry === "~" ? home : entry.startsWith("~/") ? path.join(home, entry.slice(2)) : entry;
  return path.isAbsolute(p) && !p.includes("\0") ? path.resolve(p) : undefined;
}

// What config.json may hold in fileRoots: an absolute folder that is not /, the home folder or one holding it. The
// other rules leave an entry out where it is used (fileRootUnused) instead of refusing the file.
export function fileRootProblem(entry: string, home = paths.home): string | undefined {
  const p = fileRootPath(entry, home);
  if (!p) return REFUSAL_TEXT.relative;
  const h = path.resolve(home);
  return p === "/" || p === h || inside(h, p) ? REFUSAL_TEXT.holds_home : undefined;
}

// Why a folder may not be opened whole, by the path as written only: what the phone is told before anything on disk is
// looked at.
export function writtenRefusal(entry: string, home = paths.home): FolderRefusal | undefined {
  const p = fileRootPath(entry, home);
  return p ? refusalOf(p, path.resolve(home), keptFolders()) : "relative";
}

// Why a folder may not be opened whole, by its path and by the folder it really is (links followed); a folder that is
// not there is judged by its path.
export function folderRefusal(folder: string, home = paths.home): FolderRefusal | undefined {
  const p = path.resolve(folder);
  const h = path.resolve(home);
  const kept = keptFolders();
  return refusalOf(p, h, kept) ?? refusalOf(real(p), real(h), kept);
}

// Why a fileRoots entry is left out where it is used; undefined when it is used. A folder not there yet is used. One on
// a remote mount is judged here by its path alone, and by the folder it really is each time files open from it
// (folderReach).
export function entryRefusal(entry: string, home = paths.home): FolderRefusal | undefined {
  const p = fileRootPath(entry, home);
  if (!p) return "relative";
  return remoteMount(p) ? writtenRefusal(entry, home) : folderRefusal(p, home);
}

// How a fileRoots entry stands where it is used: unused and why, byLink when only the folder it really is gets it
// refused, missing when it is used but no folder is there, slow when its mount was last found not answering.
export function entryStanding(entry: string, home = paths.home): { unused?: FolderRefusal; byLink?: true; missing?: true; slow?: true } {
  const unused = entryRefusal(entry, home);
  if (unused) return unused !== "relative" && !writtenRefusal(entry, home) ? { unused, byLink: true } : { unused };
  const p = fileRootPath(entry, home)!;
  if (remoteMount(p)) return pathSlow(p) ? { slow: true } : knownFolder(p) ? {} : { missing: true };
  try {
    return fs.statSync(p).isDirectory() ? {} : { missing: true };
  } catch {
    return { missing: true };
  }
}

// entryRefusal as text, for the log and `ccrc status`.
export function fileRootUnused(entry: string, home = paths.home): string | undefined {
  const r = entryRefusal(entry, home);
  if (!r) return undefined;
  return r === "relative" || writtenRefusal(entry, home) ? REFUSAL_TEXT[r] : `its real folder: ${REFUSAL_TEXT[r]}`;
}

// A folder the phone asks to add: refused as fileRootUnused would leave it out, or when it is not there or not a folder.
// The path to keep is the one written, with ~, . and .. resolved and no trailing slash. One on a remote mount is judged
// by the folder it really is, read now through the mount's lane, and refused as slow when that does not answer.
export async function newRootCheck(entry: string, home = paths.home): Promise<{ path: string } | { refused: FolderRefusal }> {
  const p = fileRootPath(entry, home);
  if (!p) return { refused: "relative" };
  if (remoteMount(p)) {
    const written = writtenRefusal(entry, home);
    if (written) return { refused: written };
    const f = await folderReal(p);
    if (f.state !== "ok") return { refused: f.state === "file" ? "not_folder" : f.state };
    const why = refusalOf(f.real, real(path.resolve(home)), keptFolders());
    return why ? { refused: why } : { path: p };
  }
  const r = folderRefusal(p, home);
  if (r) return { refused: r };
  let st: fs.Stats;
  try {
    st = fs.statSync(p);
  } catch {
    return { refused: "missing" };
  }
  return st.isDirectory() ? { path: p } : { refused: "not_folder" };
}

// How a folder is written in config.json: ~/... within the home folder, as the documentation writes them.
export function fileRootEntry(p: string, home = paths.home): string {
  const h = path.resolve(home);
  return inside(p, h) ? `~/${path.relative(h, p)}` : p;
}

// How a folder a session reaches opens (the folder of a page Claude sent, of a file it touched, the folder it last
// worked in): whole, or only its own files when it is one a file root could not be (wide); slow when it lies on a
// mount that does not answer, whose real folder cannot be judged.
export async function folderReach(folder: string): Promise<"whole" | "wide" | "slow"> {
  if (!remoteMount(folder)) return folderRefusal(folder) ? "wide" : "whole";
  const p = path.resolve(folder);
  const kept = keptFolders();
  if (refusalOf(p, path.resolve(paths.home), kept)) return "wide";
  const r = await realOf(p);
  if (r === "slow") return "slow";
  return refusalOf(r === "missing" ? p : r, real(path.resolve(paths.home)), kept) ? "wide" : "whole";
}

// Whether such a folder opens only its own files: a wide one, and one whose mount does not answer.
export async function wideFolder(folder: string): Promise<boolean> {
  return (await folderReach(folder)) !== "whole";
}
