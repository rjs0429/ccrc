import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import type { Audit } from "../src/audit.ts";
import type { FolderListing, ItemDone } from "../src/protocol.ts";
import { tempDir } from "./helpers.ts";

// Folders here named in MOUNTED are listed as mounted file systems while they stay plain folders, so a step that went
// into one would show by what it left there.
const home = fs.realpathSync(tempDir("ccrc-trash-mount-"));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = path.join(home, ".config");
process.env.XDG_STATE_HOME = path.join(home, ".local", "state");
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_CONFIG_DIR = path.join(home, ".config", "ccrc");
process.env.CCRC_STATE_DIR = path.join(home, ".local", "state", "ccrc");
process.env.CCRC_TEMP_DIR = path.join(home, "run", "ccrc", "temp");
process.env.CCRC_TEMP_DISK_DIR = path.join(home, "tmp", "ccrc-1", "temp");

const MOUNTED: string[] = [];
const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = (...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  const lines = MOUNTED.map((at, i) => `${9300 + i} 1 0:${93 + i} / ${at} rw,relatime shared:1 - tmpfs none rw\n`).join("");
  return typeof out === "string" ? out + lines : Buffer.concat([out as Buffer, Buffer.from(lines)]);
};

const { registerFiles } = await import("../src/routes/files.ts");
const { trash } = await import("../src/sessions/trash.ts");
type RouteDeps = import("../src/routes/types.ts").RouteDeps;

const SID = "00000000-0000-4000-8000-0000000000a1";
const DAY = 86_400_000;
const start = path.join(home, "work");
const proj = path.join(start, "proj");
const data = path.join(proj, "data");
for (const d of [path.join(data, "ro"), path.join(start, "plain")]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(proj, "local.txt"), "local");
fs.writeFileSync(path.join(data, "remote.txt"), "remote");
fs.writeFileSync(path.join(data, "ro", "r.txt"), "r");
fs.writeFileSync(path.join(start, "plain", "p.txt"), "p");
fs.chmodSync(path.join(data, "ro"), 0o555);
MOUNTED.push(data);

async function server() {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "local";
  });
  const manager = {
    fileAccess: async (id: string) => {
      if (id !== SID) throw Error("unknown session");
      return { start, fileRoots: [] };
    },
    fileRoots: () => [],
    roots: () => [],
    liveSession: () => undefined,
    transcriptFile: async () => undefined,
    list: async () => [],
  };
  const deps = { audit: { log: () => {} } as unknown as Audit, hub: {}, requireAuth: async () => {}, manager, leases: { current: () => ({ tokenHash: "lease-1" }) }, passkeys: { stepUpMinutes: 7, due: () => false } };
  await registerFiles(app, { ...deps, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  const send = (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url: `/api/sessions/${SID}${url}`, ...(payload ? { payload, headers: { "content-type": "application/json" } } : {}) });
  const q = encodeURIComponent;
  return {
    item: (p: string) => send("GET", `/files/item?path=${q(p)}`),
    del: (p: string) => send("POST", "/files/delete", { path: p }),
    rename: (p: string, name: string) => send("POST", "/files/rename", { path: p, name }),
    restore: (id: string) => send("POST", "/files/restore", { id }),
    list: (p: string) => send("GET", `/files/list?path=${q(p)}`),
  };
}

const MOUNT = { error: "read_only", reason: "mount" };

test("a mount point, and a folder holding one, is neither looked into, deleted nor renamed from the phone", async () => {
  const s = await server();
  assert.deepEqual((await s.item(proj)).json(), MOUNT, "the sheet that asks before a deletion");
  assert.deepEqual((await s.del(proj)).json(), MOUNT);
  assert.deepEqual((await s.rename(proj, "moved")).json(), MOUNT);
  assert.deepEqual((await s.del(data)).json(), MOUNT, "the mount point itself");
  assert.ok(fs.existsSync(path.join(data, "remote.txt")) && fs.existsSync(path.join(proj, "local.txt")));
  const top = (await s.list(start)).json() as FolderListing;
  const inner = (await s.list(proj)).json() as FolderListing;
  const fixed = (l: FolderListing) => Object.fromEntries(l.entries.map((e) => [e.name, e.fixed === true]));
  assert.deepEqual(fixed(top), { plain: false, proj: true }, "no menu to rename or delete it");
  assert.deepEqual(fixed(inner), { data: true, "local.txt": false });
  const local = await s.del(path.join(proj, "local.txt"));
  assert.equal(local.statusCode, 200, "what lies beside the mount point goes as before");
  assert.equal((await s.restore((local.json() as ItemDone).id!)).statusCode, 200);
});

test("the trash never removes what a file system mounted in an item holds, nor changes its folders, nor brings it back", async () => {
  const s = await server();
  const box = path.join(process.env.CCRC_STATE_DIR!, "trash");
  const id = "abc123-0000beef";
  fs.mkdirSync(path.join(box, id), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(box, id, "meta.json"), JSON.stringify({ path: proj, kind: "folder", files: 3, folders: 2, at: Date.now() }));
  fs.renameSync(proj, path.join(box, id, "item"));
  const moved = path.join(box, id, "item", "data");
  MOUNTED.push(moved);
  const plain = ((await s.del(path.join(start, "plain"))).json() as ItemDone).id!;
  const now = trash.now;
  try {
    trash.now = () => Date.now() + 8 * DAY;
    assert.equal(await trash.sweep(), 1, "the item without a mount goes");
  } finally {
    trash.now = now;
  }
  assert.ok(!fs.existsSync(path.join(box, plain)));
  assert.equal(fs.readFileSync(path.join(moved, "remote.txt"), "utf8"), "remote", "what the mount holds stays");
  assert.equal(fs.readFileSync(path.join(moved, "ro", "r.txt"), "utf8"), "r");
  assert.equal(fs.statSync(path.join(moved, "ro")).mode & 0o777, 0o555, "its folders keep their permissions");
  assert.deepEqual((await s.restore(id)).json(), MOUNT);
  MOUNTED.pop();
  fs.chmodSync(path.join(moved, "ro"), 0o755);
});
