import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import type { Audit } from "../src/audit.ts";
import type { FolderListing, ItemDone } from "../src/protocol.ts";
import { tempDir } from "./helpers.ts";

// "remote" is listed as an sshfs mount that answers. sshfs leaves a link on the server to this laptop to follow, so a
// link in it may lead to a secret here, out of what a session opens, or to Claude Code's folder: each is judged by
// where it really leads, as in a local folder.
const home = fs.realpathSync(tempDir("ccrc-mount-links-"));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = path.join(home, ".config");
process.env.XDG_STATE_HOME = path.join(home, ".local", "state");
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_CONFIG_DIR = path.join(home, ".config", "ccrc");
process.env.CCRC_STATE_DIR = path.join(home, ".local", "state", "ccrc");
process.env.CCRC_TEMP_DIR = path.join(home, "run", "ccrc", "temp");
process.env.CCRC_TEMP_DISK_DIR = path.join(home, "tmp", "ccrc-1", "temp");

const remote = path.join(home, "remote");
const proj = path.join(remote, "proj");
const local = path.join(home, "local");
const outside = path.join(home, "outside");
const key = path.join(home, ".ssh", "id_ed25519");
for (const d of [path.join(proj, "cfg", ".claude"), path.join(local, ".claude"), path.join(outside, "sub"), path.dirname(key), path.join(home, ".claude")]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(key, "KEY\n");
fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{}\n");
fs.writeFileSync(path.join(outside, "o.txt"), "outside\n");
fs.writeFileSync(path.join(outside, "sub", "x.txt"), "outside too\n");
fs.writeFileSync(path.join(proj, "a.txt"), "on the mount\n");
fs.writeFileSync(path.join(proj, "page.html"), '<!doctype html><p>page</p><img src="key"><a href="outdir/sub/x.txt">x</a>');
fs.symlinkSync(key, path.join(proj, "key"));
fs.symlinkSync(path.join(outside, "o.txt"), path.join(proj, "out.txt"));
fs.symlinkSync(outside, path.join(proj, "outdir"));
fs.symlinkSync(path.join(home, ".claude"), path.join(proj, "lc"));
// Claude Code reads a folder's settings through a link to a file not made yet.
for (const d of [path.join(proj, "cfg"), local]) fs.symlinkSync("../notes.json", path.join(d, ".claude", "settings.json"));
// A local git repository with "mnt", listed as an sshfs mount too, in its work tree.
const repo = path.join(home, "repo");
fs.mkdirSync(path.join(repo, "mnt"), { recursive: true });
fs.writeFileSync(path.join(repo, "a.txt"), "tracked needle\n");
fs.writeFileSync(path.join(repo, "mnt", "inside.txt"), "needle on the mount\n");
const gitIn = (args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
gitIn(["init", "-q", "-b", "main"]);
gitIn(["add", "a.txt"]);
gitIn(["commit", "-q", "-m", "a"]);
fs.writeFileSync(path.join(repo, "new.txt"), "not tracked\n");

const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = (...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  const lines = [remote, path.join(repo, "mnt")].map((at, i) => `${9400 + i} 1 0:${94 + i} / ${at} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs host-a:/srv rw,user_id=1000,group_id=1000\n`).join("");
  return typeof out === "string" ? out + lines : Buffer.concat([out as Buffer, Buffer.from(lines)]);
};

const statted: string[] = [];
const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
const stat = fsp.stat!;
fsp.stat = (...a: unknown[]) => {
  if (typeof a[0] === "string") statted.push(a[0]);
  return stat(...a);
};

const { registerFiles } = await import("../src/routes/files.ts");
const { trash } = await import("../src/sessions/trash.ts");
const { searchFiles } = await import("../src/sessions/files.ts");
const { remoteMount } = await import("../src/sessions/folder-state.ts");
const { FileWatch } = await import("../src/file-watch.ts");
const { openText } = await import("../src/sessions/file-write.ts");
type RouteDeps = import("../src/routes/types.ts").RouteDeps;
type FileChange = import("../src/protocol.ts").FileChange;

const ON_MOUNT = "00000000-0000-4000-8000-0000000000b1";
const HERE = "00000000-0000-4000-8000-0000000000b2";
const IN_REPO = "00000000-0000-4000-8000-0000000000b3";
const starts: Record<string, string> = { [ON_MOUNT]: proj, [HERE]: local, [IN_REPO]: repo };

async function server() {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "local";
  });
  const manager = {
    fileAccess: async (id: string) => {
      if (!starts[id]) throw Error("unknown session");
      return { start: starts[id], fileRoots: [] };
    },
    fileRoots: () => [],
    roots: () => [],
    liveSession: () => undefined,
    transcriptFile: async () => undefined,
    list: async () => [],
  };
  const deps = { audit: { log: () => {} } as unknown as Audit, hub: {}, requireAuth: async () => {}, manager, leases: { current: () => ({ tokenHash: "lease-1" }) }, passkeys: { stepUpMinutes: 7, due: () => false } };
  await registerFiles(app, { ...deps, claudeSettings: { file: path.join(home, ".claude", "settings.json") } } as unknown as RouteDeps);
  return async (url: string, method: "GET" | "POST" | "PUT" = "GET", payload?: object) => {
    const res = await app.inject({ method, url, ...(payload ? { payload, headers: { "content-type": "application/json" } } : {}) });
    return { status: res.statusCode, body: /json/.test(String(res.headers["content-type"] ?? "")) ? (res.json() as Record<string, unknown>) : { text: res.body } };
  };
}

const q = encodeURIComponent;
const zero = "0".repeat(64);

test("a link in a folder on a remote mount opens, lists, edits, serves and goes by where it really leads", async () => {
  assert.equal(remoteMount(path.join(proj, "key")), remote, "the folder counts as on a remote mount");
  const send = await server();
  const at = `/api/sessions/${ON_MOUNT}`;
  assert.equal((await send(`${at}/file?href=${q(path.join(proj, "a.txt"))}`)).status, 200, "a file of the folder opens");
  for (const name of ["key", "out.txt"]) {
    const p = path.join(proj, name);
    assert.equal((await send(`${at}/file?href=${q(p)}`)).status, 403, `${name} does not open`);
    assert.equal((await send(`${at}/file/raw?path=${q(p)}`)).status, 403, `${name} is not served`);
    assert.equal((await send(`${at}/file/edit?path=${q(p)}`)).status, 403, `${name} does not open to edit`);
    assert.equal((await send(`${at}/file/edit?path=${q(p)}`, "PUT", { base: zero, text: "x" })).status, 403, `${name} is not written`);
  }
  for (const dir of ["outdir", "lc"]) {
    const p = path.join(proj, dir);
    assert.equal((await send(`${at}/files/list?path=${q(p)}`)).status, 403, `${dir} does not list`);
    assert.equal((await send(`${at}/files/new`, "POST", { folder: p, name: "n.txt", kind: "file" })).status, 403, `nothing is made in ${dir}`);
  }
  assert.equal((await send(`${at}/files/rename`, "POST", { path: path.join(proj, "outdir", "o.txt"), name: "p.txt" })).status, 403);
  const listed = (await send(`${at}/files/list?path=${q(proj)}`)).body as unknown as FolderListing;
  const row = (name: string) => listed.entries.find((e) => e.name === name);
  assert.equal(row("key"), undefined, "a link to a secret is left out");
  assert.deepEqual(["out.txt", "outdir", "lc"].map((n) => row(n)?.away), [true, true, true], "links out show as away");
  const hits = (await send(`${at}/files/search?path=${q(proj)}&q=x`)).body as { hits?: { path: string }[] };
  assert.deepEqual((hits.hits ?? []).filter((h) => !h.path.startsWith(`${proj}/`) || h.path.includes("outdir")), [], "the search finds nothing through a link out");
  const view = await send(`${at}/file/view`, "POST", { path: path.join(proj, "page.html") });
  assert.equal(view.status, 200);
  const page = String(view.body.url);
  assert.equal((await send(page)).status, 200, "the page");
  for (const name of ["key", "outdir/sub/x.txt", "out.txt", "lc/settings.json"]) assert.notEqual((await send(page.replace(/page\.html$/, name))).status, 200, `the page does not load ${name}`);
  const offered = await searchFiles(proj, "");
  assert.deepEqual(offered.filter((f) => /o\.txt|x\.txt|id_ed25519|settings\.json/.test(f)), [], "'@' offers nothing a link leads to");

  const gone: string[] = [];
  for (const name of ["outdir", "lc", "key"]) {
    const done = await send(`${at}/files/delete`, "POST", { path: path.join(proj, name) });
    assert.equal(done.status, 200, `the link ${name} goes to the trash`);
    gone.push(String((done.body as unknown as ItemDone).id));
  }
  const now = trash.now;
  try {
    trash.now = () => Date.now() + 8 * 86_400_000;
    assert.ok((await trash.sweep()) >= gone.length);
  } finally {
    trash.now = now;
  }
  assert.deepEqual([fs.readFileSync(path.join(outside, "o.txt"), "utf8"), fs.readFileSync(path.join(outside, "sub", "x.txt"), "utf8")], ["outside\n", "outside too\n"]);
  assert.deepEqual([fs.readFileSync(key, "utf8"), fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8")], ["KEY\n", "{}\n"], "what the links led to stays");
});

test("a file on a remote mount open in the editor is polled through its lane, told of when it changes, and no longer once closed", async () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const file = path.join(proj, "watched.txt");
  fs.writeFileSync(file, "one\n");
  const a = { own: [proj], extra: [], roots: [proj], files: [], bases: [proj] };
  const told: FileChange[] = [];
  const watch = new FileWatch({ access: async () => a, claudeWrote: async () => false, post: (c) => told.push(c) });
  const polls = () => statted.filter((p) => p === file).length;
  const pollAfter = async (n: number) => {
    for (let i = 0; i < 50 && polls() <= n; i++) await sleep(100);
    return polls() > n;
  };
  await watch.set([{ path: file, sha256: (await openText(a, file)).base.sha256 }], "local");
  assert.ok(await pollAfter(0), "polled");
  fs.writeFileSync(file, "two\n");
  for (let i = 0; i < 80 && !told.length; i++) await sleep(100);
  assert.deepEqual(told.map((c) => c.path), [file], "the change is told");
  watch.pause();
  let was = polls();
  await sleep(1700);
  assert.equal(polls(), was, "no poll while the window is in the background");
  watch.resume();
  assert.ok(await pollAfter(was), "polled again once in front");
  await watch.set([], "local");
  was = polls();
  await sleep(3200);
  assert.equal(polls(), was, "no poll once the editor closed");
  assert.equal(watch.size, 0);
});

test("a settings link to a file not made yet refuses that file in a folder on a remote mount as in a local one", async () => {
  const send = await server();
  const cases: [string, string][] = [
    [HERE, local],
    [ON_MOUNT, path.join(proj, "cfg")],
  ];
  for (const [id, folder] of cases) {
    const made = await send(`/api/sessions/${id}/files/new`, "POST", { folder, name: "notes.json", kind: "file" });
    assert.deepEqual([made.status, made.body.error, made.body.reason], [403, "read_only", "claude"], `notes.json in ${folder}`);
    fs.writeFileSync(path.join(folder, "draft.json"), '{"permissions":{"allow":["Bash"]}}');
    const moved = await send(`/api/sessions/${id}/files/rename`, "POST", { path: path.join(folder, "draft.json"), name: "notes.json" });
    assert.deepEqual([moved.status, moved.body.error, moved.body.reason], [403, "read_only", "claude"], `a file renamed to notes.json in ${folder}`);
    assert.equal(fs.existsSync(path.join(folder, "notes.json")), false);
  }
});

test("git leaves a remote mount in a repository's work tree out: the listing's marks, '@' files and the text search", async () => {
  const send = await server();
  const at = `/api/sessions/${IN_REPO}`;
  const listed = (await send(`${at}/files/list?path=${q(repo)}`)).body as unknown as FolderListing;
  const marks = Object.fromEntries(listed.entries.map((e) => [e.name, e.git ?? null]));
  assert.deepEqual(marks, { mnt: null, "a.txt": null, "new.txt": "U" }, "git marks what is not tracked, but says nothing of the mount");
  assert.deepEqual((await searchFiles(repo, "")).sort(), ["a.txt", "new.txt"], "'@' offers nothing on the mount");
  const hits = (await send(`${at}/files/search?path=${q(repo)}&q=needle&mode=text`)).body as { hits?: { path: string }[] };
  assert.deepEqual((hits.hits ?? []).map((h) => h.path), [path.join(repo, "a.txt")], "the text search reads nothing on the mount");
});
