import fs from "node:fs";
import path from "node:path";
import { getSessionInfo, listSessions, type SDKSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import { paths } from "../paths.ts";

// How long reads may go on asking only about changed transcripts before one lists every session again.
const FULL_MS = 10 * 60_000;
// The SDK looks for the session a transcript continued in within its last 64 KiB; a little more is read here.
const TAIL_BYTES = 65_536 + 64;
const CONTINUED = Buffer.from('"type":"continued-in"');
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Files beside a transcript that the SDK reads into its session's info: a name, and whether it is archived.
const SIDE_FILES = ["custom-title.json", "archived.json"];

export interface CatalogSdk {
  listSessions: () => Promise<SDKSessionInfo[]>;
  getSessionInfo: (sessionId: string) => Promise<SDKSessionInfo | undefined>;
}

interface Found {
  id: string;
  size: number;
  ino: number;
  stamp: string;
}

interface Scan {
  files: Map<string, Found>;
  // How many transcripts each session id has, over all project folders.
  ids: Map<string, number>;
}

interface Seen extends Found {
  listed: boolean;
}

const statOf = (file: string) => {
  try {
    return fs.statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
};
const stampOf = (st?: fs.Stats) => (st ? `${st.size}:${st.mtimeMs}:${st.ino}:${st.ctimeMs}` : "-");

// The SDK's order: newest first, then by session id, descending.
function sdkOrder(a: SDKSessionInfo, b: SDKSessionInfo): number {
  if (a.lastModified !== b.lastModified) return b.lastModified - a.lastModified;
  return b.sessionId < a.sessionId ? -1 : b.sessionId > a.sessionId ? 1 : 0;
}

// Whether the end of a transcript names a session it continued in, which can take it off the SDK's list.
async function continues(file: string): Promise<boolean> {
  try {
    const fh = await fs.promises.open(file, "r");
    try {
      const { size } = await fh.stat();
      const length = Math.min(size, TAIL_BYTES);
      const buf = Buffer.allocUnsafe(length);
      const { bytesRead } = await fh.read(buf, 0, length, size - length);
      return buf.subarray(0, bytesRead).includes(CONTINUED);
    } finally {
      await fh.close();
    }
  } catch {
    return true;
  }
}

// The SDK's session list as listSessions() gives it, kept between reads: a read stats the transcripts and the files
// beside them and asks again only about listed sessions whose files changed. A change that can add a session or take
// one off (a transcript new, gone, rewritten or unlisted, an id in two folders, a continued-in row) lists all again.
export class SessionCatalog {
  private root: () => string;
  private sdk: CatalogSdk;
  private fullMs: number;
  private now: () => number;
  private seen = new Map<string, Seen>();
  private infos = new Map<string, SDKSessionInfo>();
  private fullAt?: number;
  private reading: Promise<unknown> = Promise.resolve();

  constructor(o: { root?: () => string; sdk?: CatalogSdk; fullMs?: number; now?: () => number } = {}) {
    this.root = o.root ?? (() => paths.claudeProjectsDir);
    this.sdk = o.sdk ?? { listSessions: () => listSessions(), getSessionInfo: (id) => getSessionInfo(id) };
    this.fullMs = o.fullMs ?? FULL_MS;
    this.now = o.now ?? Date.now;
  }

  // One read at a time, each from the files as they are when it starts.
  read(): Promise<SDKSessionInfo[]> {
    const next = this.reading.then(() => this.refresh());
    this.reading = next.catch(() => {});
    return next;
  }

  private async refresh(): Promise<SDKSessionInfo[]> {
    const at = this.now();
    const scan = this.scan();
    if (!scan || this.fullAt === undefined || at - this.fullAt >= this.fullMs) return this.full(scan, at);
    for (const file of this.seen.keys()) if (!scan.files.has(file)) return this.full(scan, at);
    const changed: [string, Found][] = [];
    for (const [file, found] of scan.files) {
      const was = this.seen.get(file);
      if (!was) return this.full(scan, at);
      if (was.stamp === found.stamp) continue;
      if (!was.listed || (scan.ids.get(found.id) ?? 0) > 1 || found.ino !== was.ino || found.size < was.size) return this.full(scan, at);
      changed.push([file, found]);
    }
    for (const [file, found] of changed) {
      if (await continues(file)) return this.full(scan, at);
      const info = await this.sdk.getSessionInfo(found.id).catch(() => undefined);
      if (!info) return this.full(scan, at);
      this.infos.set(found.id, info);
      this.seen.set(file, { ...found, listed: true });
    }
    return [...this.infos.values()].sort(sdkOrder);
  }

  private async full(scan: Scan | undefined, at: number): Promise<SDKSessionInfo[]> {
    const list = await this.sdk.listSessions();
    this.infos = new Map(list.map((i) => [i.sessionId, i]));
    this.seen = new Map();
    this.fullAt = scan ? at : undefined;
    for (const [file, found] of scan?.files ?? []) this.seen.set(file, { ...found, listed: scan!.ids.get(found.id) === 1 && this.infos.has(found.id) });
    return list;
  }

  // The transcripts listSessions() reads: regular files named for a session id in the folders of the projects folder.
  // getSessionInfo() also looks through links there, so a projects folder with a link in it is listed whole each time.
  private scan(): Scan | undefined {
    const root = this.root();
    let dirs: fs.Dirent[];
    try {
      dirs = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return undefined;
    }
    if (dirs.some((d) => d.isSymbolicLink())) return undefined;
    const files = new Map<string, Found>();
    const ids = new Map<string, number>();
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dir = path.join(root, d.name);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      const names = new Set(entries.map((e) => e.name));
      for (const e of entries) {
        if (!e.name.endsWith(".jsonl")) continue;
        const id = e.name.slice(0, -6);
        if (!SESSION_ID.test(id)) continue;
        ids.set(id, (ids.get(id) ?? 0) + 1);
        if (!e.isFile()) continue;
        const file = path.join(dir, e.name);
        const st = statOf(file);
        if (!st) continue;
        const side = names.has(id) ? SIDE_FILES.map((n) => stampOf(statOf(path.join(dir, id, n)))).join("|") : "";
        files.set(file, { id, size: st.size, ino: st.ino, stamp: `${stampOf(st)}|${side}` });
      }
    }
    return { files, ids };
  }
}
