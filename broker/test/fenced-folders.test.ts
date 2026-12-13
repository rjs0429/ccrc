import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import type { Audit } from "../src/audit.ts";
import type { FileView, FolderListing } from "../src/protocol.ts";
import { registerFiles } from "../src/routes/files.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import type { SessionCore } from "../src/sessions/core.ts";
import { tempDir } from "./helpers.ts";

const T = fs.realpathSync(tempDir("ccrc-fence-"));
const RUN = path.join(T, "run");
const MEMORY = path.join(RUN, "ccrc", "temp");
const DISK = path.join(T, "tmp", "ccrc-1", "temp");
process.env.XDG_RUNTIME_DIR = RUN;
process.env.CCRC_TEMP_DIR = MEMORY;
process.env.CCRC_TEMP_DISK_DIR = DISK;

const ID = "00000000-0000-4000-8000-0000000000aa";
const memoryWork = path.join(MEMORY, ID, "work");
const diskWork = path.join(DISK, ID, "work");

function put(files: Record<string, string>): void {
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
}

put({
  [path.join(memoryWork, "notes.txt")]: "a temporary session's note\n",
  [path.join(diskWork, "n.txt")]: "on disk\n",
  [path.join(RUN, "ccrc", "host.log")]: "runtime\n",
  [path.join(RUN, "other.txt")]: "not ccrc's\n",
});

// A session folder whose own Claude Code settings name `dirs` as additional directories.
function project(dirs: string[]): string {
  const start = fs.realpathSync(tempDir());
  put({ [path.join(start, ".claude", "settings.json")]: JSON.stringify({ permissions: { additionalDirectories: dirs } }) });
  return start;
}

async function server(o: { start: string; temp?: true; core?: Partial<SessionCore> }) {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "phone";
  });
  const audit = { log: () => {} } as unknown as Audit;
  const manager = {
    fileAccess: async () => (o.temp ? { start: o.start, own: [o.start], fileRoots: [] } : { start: o.start, session: o.core, fileRoots: [] }),
    fileRoots: () => [],
    roots: () => [],
    liveSession: () => o.core,
    transcriptFile: async () => undefined,
    list: async () => [],
  };
  const deps = { audit, hub: {}, requireAuth: async () => {}, manager, leases: { current: () => ({ tokenHash: "lease-1" }) }, passkeys: { stepUpMinutes: 7, due: () => false } };
  await registerFiles(app, { ...deps, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  const get = (url: string) => app.inject({ method: "GET", url });
  const q = encodeURIComponent;
  return {
    raw: (p: string) => get(`/api/sessions/s1/file/raw?path=${q(p)}`),
    view: (p: string) => get(`/api/sessions/s1/file?href=${q(p)}`),
    list: (p: string) => get(`/api/sessions/s1/files/list?path=${q(p)}`),
  };
}

test("a session's settings naming / open all but ccrc's runtime folder and the temporary sessions' folders", async () => {
  const start = project(["/"]);
  fs.symlinkSync(memoryWork, path.join(start, "into"));
  const s = await server({ start });
  for (const p of [path.join(memoryWork, "notes.txt"), path.join(diskWork, "n.txt"), path.join(RUN, "ccrc", "host.log"), path.join(start, "into", "notes.txt")]) {
    assert.equal((await s.raw(p)).statusCode, 403, p);
    assert.equal((await s.view(p)).statusCode, 403, p);
  }
  for (const p of [path.join(RUN, "ccrc"), MEMORY, memoryWork, DISK, diskWork]) assert.equal((await s.list(p)).statusCode, 403, p);
  const listed = (await s.list(start)).json() as FolderListing;
  assert.equal(listed.entries.find((e) => e.name === "into")?.away, true, "a link into them shows as leading away");
  assert.equal((await s.raw(path.join(RUN, "other.txt"))).body, "not ccrc's\n", "the rest of / opens");
  assert.equal((await s.list(RUN)).statusCode, 200);
});

test("those folders named themselves open nothing in them; a temporary session's own folder opens its files", async () => {
  const s = await server({ start: project([MEMORY, path.join(RUN, "ccrc"), DISK]) });
  assert.equal((await s.raw(path.join(memoryWork, "notes.txt"))).statusCode, 403);
  assert.equal((await s.raw(path.join(diskWork, "n.txt"))).statusCode, 403);
  assert.equal((await s.list(MEMORY)).statusCode, 403);

  const temp = await server({ start: memoryWork, temp: true });
  assert.equal((await temp.raw(path.join(memoryWork, "notes.txt"))).body, "a temporary session's note\n");
  assert.equal((await temp.list(memoryWork)).statusCode, 200);
  assert.equal((await temp.raw(path.join(diskWork, "n.txt"))).statusCode, 403, "another one's");
});

test("a running session's Claude Code is not asked for a file in those folders its settings reach", async () => {
  const asked: string[] = [];
  const core = {
    readFile: (p: string) => {
      asked.push(p);
      return Promise.resolve({ contents: "from claude", absPath: p, truncated: false, base64: false });
    },
  };
  const s = await server({ start: project(["/"]), core });
  assert.equal((await s.view(path.join(memoryWork, "notes.txt"))).statusCode, 403);
  assert.deepEqual(asked, []);
  assert.equal(((await s.view(path.join(RUN, "other.txt"))).json() as FileView).via, "claude");
});
