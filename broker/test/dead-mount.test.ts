import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { after, test } from "node:test";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";

// Three folders here are listed as sshfs mounts. Every file call under "dead" and "box/mnt" hangs: a synchronous one holds
// the thread for HOLD_MS and is noted, an asynchronous one never answers. The fake CLI and a git ahead of the real one
// on PATH note where they were started.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-dead-")));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
process.env.CCRC_TEMP_DIR = path.join(home, "run", "temp");
fs.mkdirSync(path.join(home, "run"), { mode: 0o700 });
const requests = path.join(home, "requests.jsonl");
process.env.FAKE_REQUESTS = requests;
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });
const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const gitSeen = path.join(home, "git-seen.txt");
fs.mkdirSync(path.join(home, "bin"));
fs.writeFileSync(path.join(home, "bin", "git"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${gitSeen}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
process.env.PATH = `${path.join(home, "bin")}:${process.env.PATH}`;

const dead = path.join(home, "dead");
const live = path.join(home, "live");
const HOLD_MS = 500;
const DEAD = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const DEAD2 = "2b3c4d5e-6f70-4b8c-9dae-1f2a3b4c5d6e";
const LINKED = "3c4d5e6f-7081-4c9d-aebf-2a3b4c5d6e7f";
const HERE = "4d5e6f70-8192-4dae-bfc0-3b4c5d6e7f80";
const GONE = "5e6f7081-92a3-4ebf-80d1-4c5d6e7f8091";
const TOUCH = "6f708192-a3b4-4c0d-91e2-5d6e7f8091a2";
const PARENT = "708192a3-b4c5-4d1e-a2f3-6e7f8091a2b3";
const deadProj = path.join(dead, "proj");
const deadOther = path.join(dead, "other");
const linkedProj = path.join(home, "link", "proj");
const here = path.join(home, "here");
const liveGone = path.join(live, "gone");
const touch = path.join(home, "touch");
const box = path.join(home, "box");
const boxMnt = path.join(box, "mnt");
const deads = [dead, boxMnt];
for (const d of [deadProj, deadOther, here, live, touch, path.join(boxMnt, "sub"), path.join(dead, "files"), path.join(live, "files"), path.join(live, "swap")]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(dead, path.join(home, "link"));
fs.writeFileSync(path.join(deadProj, "a.txt"), "on the mount\n");
fs.writeFileSync(path.join(box, "b.txt"), "beside the mount\n");
fs.writeFileSync(path.join(boxMnt, "x.txt"), "in the mount\n");
fs.writeFileSync(path.join(touch, "b.txt"), "local\n");
fs.writeFileSync(path.join(touch, "page.html"), '<!doctype html><link rel="stylesheet" href="style.css"><p>page</p>');
fs.writeFileSync(path.join(touch, "style.css"), "p { color: red }");

const { SessionManager } = await import("../src/sessions/manager.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
const { registerGit } = await import("../src/routes/git.ts");
const { registerFiles } = await import("../src/routes/files.ts");
type RouteDeps = import("../src/routes/types.ts").RouteDeps;
type Audit = import("../src/audit.ts").Audit;

const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname, roots: [home], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const started = () => fs.existsSync(requests) && fs.readFileSync(requests, "utf8").includes('"args"');

function writeTranscript(sessionId: string, cwd: string): void {
  const dir = path.join(home, ".claude", "projects", projectDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const row = { sessionId, cwd, isSidechain: false, userType: "external", version: "2.1.296", type: "user", uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-000000000001`, parentUuid: null };
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), JSON.stringify({ ...row, timestamp: "2026-10-14T03:00:01.000Z", message: { role: "user", content: "hello" } }) + "\n");
}
writeTranscript(DEAD, deadProj);
writeTranscript(DEAD2, deadOther);
writeTranscript(LINKED, linkedProj);
writeTranscript(HERE, here);
writeTranscript(PARENT, box);

// A session started in a local folder whose Claude Code read a file on the mount and last worked there.
function writeTouched(): void {
  const dir = path.join(home, ".claude", "projects", projectDirName(touch));
  fs.mkdirSync(dir, { recursive: true });
  const base = { sessionId: TOUCH, isSidechain: false, userType: "external", version: "2.1.296" };
  const id = (n: number) => `${TOUCH.slice(0, 8)}-0000-4000-8000-00000000000${n}`;
  const rows = [
    { ...base, cwd: touch, type: "user", uuid: id(1), parentUuid: null, timestamp: "2026-10-14T03:00:01.000Z", message: { role: "user", content: "read it" } },
    { ...base, cwd: touch, type: "assistant", uuid: id(2), parentUuid: id(1), timestamp: "2026-10-14T03:00:02.000Z", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_01", name: "Read", input: { file_path: path.join(deadProj, "a.txt") } }] } },
    { ...base, cwd: deadProj, type: "user", uuid: id(3), parentUuid: id(2), timestamp: "2026-10-14T03:00:03.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_01", content: "on the mount" }] } },
  ];
  fs.writeFileSync(path.join(dir, `${TOUCH}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
writeTouched();

// p, or a failure once ms pass.
const within = <T>(p: Promise<T>, ms = 4000): Promise<T> => Promise.race([p, sleep(ms).then(() => Promise.reject(Error(`no answer in ${ms} ms`)))]);

const held: string[] = [];
const hanging: string[] = [];
const restore: (() => void)[] = [];
const realpath = fs.realpathSync;
const under = (p: string, root: string) => p === root || p.startsWith(`${root}/`);
// Whether a call on p reaches the dead mount, by p's links up to its last part, and by that too when the call follows it.
function reaches(arg: unknown, follow: boolean): string | undefined {
  if (typeof arg !== "string" && !(arg instanceof URL)) return undefined;
  const abs = path.resolve(arg instanceof URL ? arg.pathname : arg);
  let real = abs;
  try {
    real = follow ? realpath(abs) : path.join(realpath(path.dirname(abs)), path.basename(abs));
  } catch {}
  return deads.some((d) => under(abs, d) || under(real, d)) ? abs : undefined;
}
const mounted = [dead, live, boxMnt].map((at, i) => `${9000 + i} 1 0:${90 + i} / ${at} rw,nosuid,nodev,relatime shared:${9000 + i} - fuse.sshfs host-a:/srv rw,user_id=1000,group_id=1000\n`).join("");
function hook(on: object, name: string, follow: boolean, kind: "sync" | "promise" | "callback"): void {
  const o = on as Record<string, unknown>;
  const orig = o[name] as (...a: unknown[]) => unknown;
  const fn = function (this: unknown, ...args: unknown[]): unknown {
    const p = reaches(args[0], follow);
    if (p === undefined) {
      const out = orig.apply(this, args);
      if (name !== "readFileSync" || args[0] !== "/proc/self/mountinfo") return out;
      return typeof out === "string" ? out + mounted : Buffer.concat([out as Buffer, Buffer.from(mounted)]);
    }
    if (kind === "sync") {
      held.push(`${name} ${p}`);
      const until = Date.now() + HOLD_MS;
      while (Date.now() < until);
      return orig.apply(this, args);
    }
    hanging.push(`${name} ${p}`);
    return kind === "promise" ? new Promise(() => {}) : undefined;
  };
  o[name] = Object.assign(fn, orig);
  restore.push(() => (o[name] = orig));
}
for (const name of ["readFileSync", "statSync", "existsSync", "readdirSync", "accessSync", "opendirSync", "openSync", "realpathSync"]) hook(fs, name, true, "sync");
for (const name of ["lstatSync", "readlinkSync"]) hook(fs, name, false, "sync");
for (const name of ["stat", "realpath", "readdir", "readFile", "access", "open", "opendir"]) hook(fs.promises, name, true, "promise");
for (const name of ["lstat", "readlink"]) hook(fs.promises, name, false, "promise");
for (const name of ["stat", "readdir", "readFile", "access", "open", "realpath"]) hook(fs, name, true, "callback");
hook(fs, "lstat", false, "callback");

after(() => {
  for (const r of restore.reverse()) r();
  fs.rmSync(home, { recursive: true, force: true });
});

async function sessionRoutes(manager: InstanceType<typeof SessionManager>) {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "local";
  });
  const audit = { log: () => {} } as unknown as Audit;
  const requireAuth = async (_req: FastifyRequest, _reply: FastifyReply) => {};
  const settings = path.join(home, ".claude", "settings.json");
  const deps = { audit, requireAuth, manager, claudeSettings: { file: settings }, leases: { current: () => ({ tokenHash: "lease-1" }) }, passkeys: { stepUpMinutes: 7, due: () => false } };
  await registerGit(app, deps as unknown as RouteDeps);
  await registerFiles(app, deps as unknown as RouteDeps);
  return async (url: string, method: "GET" | "POST" | "PUT" = "GET", payload?: object) => {
    const res = await app.inject({ method, url, ...(payload ? { payload, headers: { "content-type": "application/json" } } : {}) });
    const json = /json/.test(String(res.headers["content-type"] ?? ""));
    return { status: res.statusCode, body: (json ? res.json() : { text: res.body }) as Record<string, unknown> };
  };
}

test("sessions on a mount that stops answering are listed, opened, refused and asked about without waiting on it", async () => {
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const get = await sessionRoutes(manager);
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();

  let at = Date.now();
  const listed = await manager.list();
  assert.ok(Date.now() - at < 1000, `the list took ${Date.now() - at} ms`);
  for (const id of [DEAD, DEAD2, LINKED, HERE]) assert.equal(listed.find((s) => s.id === id)?.folderMissing, undefined, `${id} counts as there`);

  at = Date.now();
  assert.equal((await manager.snapshot(DEAD)).state.folderMissing, undefined);
  assert.ok(Date.now() - at < 2500, `the session's view took ${Date.now() - at} ms`);

  at = Date.now();
  await assert.rejects(manager.call(DEAD, "resume", {}), { message: `working folder is not responding: ${deadProj}` });
  await assert.rejects(manager.call(DEAD2, "resume", {}), { message: `working folder is not responding: ${deadOther}` });
  await assert.rejects(manager.call(LINKED, "resume", {}), { message: `working folder is not responding: ${linkedProj}` });
  await assert.rejects(manager.fork(DEAD, { id: randomUUID() }), { message: `working folder is not responding: ${deadProj}` });
  await assert.rejects(manager.call(DEAD, "git_changes", {}), { message: "folder is not responding" });
  await assert.rejects(manager.create(deadOther, {}), { message: "folder is not responding" });
  await assert.rejects(manager.create(path.join(home, "link", "other"), {}), { message: "folder is not responding" });
  for (const route of ["repos", "log", "state"]) assert.deepEqual(await get(`/api/sessions/${DEAD}/git/${route}`), { status: 503, body: { error: "folder_slow" } });
  assert.deepEqual(await get(`/api/sessions/${DEAD}/files/places`), { status: 503, body: { error: "folder_slow" } });
  assert.ok(Date.now() - at < 500, `refusals took ${Date.now() - at} ms once the mount was slow`);
  delay.disable();

  assert.deepEqual(held, [], "no synchronous call reached the mount");
  assert.ok(delay.max / 1e6 < HOLD_MS / 2, `the event loop was held ${Math.round(delay.max / 1e6)} ms`);
  assert.equal(hanging.length, 1, `one call waits on the mount: ${hanging.join(", ")}`);
  await sleep(200);
  assert.equal(started(), false, "Claude Code was not started");
  const gits = fs.existsSync(gitSeen) ? fs.readFileSync(gitSeen, "utf8") : "";
  assert.ok(!gits.includes(dead) && !gits.includes(path.join(home, "link")), `git was not started there: ${gits}`);

  assert.equal((await manager.list()).find((s) => s.id === HERE)?.folderMissing, undefined);
  assert.equal((await get(`/api/sessions/${HERE}/git/state`)).status, 200);
  assert.equal((await get(`/api/sessions/${HERE}/files/places`)).status, 200);
  await manager.closeAll();
});

test("a session's folder gone from a mount that answers is found missing in the background, and the list is told", async () => {
  writeTranscript(GONE, liveGone);
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  let changed = 0;
  manager.on("changed", () => changed++);
  assert.equal((await manager.list()).find((s) => s.id === GONE)?.folderMissing, undefined, "not looked at yet: counts as there");
  for (let i = 0; i < 100 && !changed; i++) await sleep(20);
  assert.ok(changed > 0, "the list was told");
  assert.equal((await manager.list()).find((s) => s.id === GONE)?.folderMissing, true);
  assert.equal((await manager.snapshot(GONE)).state.folderMissing, true);
  await assert.rejects(manager.call(GONE, "resume", {}), { message: `working folder is missing: ${liveGone}` });
  assert.equal(started(), false);
  await manager.closeAll();
});

test("every file route of a session whose folder's mount stops answering says so at once", async () => {
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const send = await sessionRoutes(manager);
  const at = `/api/sessions/${DEAD}`;
  const f = path.join(deadProj, "a.txt");
  const q = encodeURIComponent;
  const zero = "0".repeat(64);
  const routes: [string, "GET" | "POST" | "PUT", object?][] = [
    [`${at}/files/places`, "GET"],
    [`${at}/files/list?path=${q(deadProj)}`, "GET"],
    [`${at}/files/search?path=${q(deadProj)}&q=a`, "GET"],
    [`${at}/file?href=${q(f)}`, "GET"],
    [`${at}/file/raw?path=${q(f)}`, "GET"],
    [`${at}/file/ticket`, "POST", { path: f }],
    [`${at}/file/view`, "POST", { path: path.join(deadProj, "page.html") }],
    [`${at}/file/edit?path=${q(f)}`, "GET"],
    [`${at}/file/edit?path=${q(f)}`, "PUT", { base: zero, text: "x" }],
    [`${at}/files/new`, "POST", { folder: deadProj, name: "n.txt", kind: "file" }],
    [`${at}/files/rename`, "POST", { path: f, name: "b.txt" }],
    [`${at}/files/item?path=${q(f)}`, "GET"],
    [`${at}/files/delete`, "POST", { path: f }],
    [`${at}/files/trash`, "GET"],
    [`${at}/files/restore`, "POST", { id: "abc123-0000beef" }],
    [`${at}/file/history?path=${q(f)}`, "GET"],
    [`${at}/file/history/version?path=${q(f)}&id=head`, "GET"],
    [`${at}/file/history/restore`, "POST", { path: f, id: "head", base: zero }],
  ];
  const was = held.length;
  const t = Date.now();
  for (const [url, method, body] of routes) assert.deepEqual(await send(url, method, body), { status: 503, body: { error: "folder_slow" } }, `${method} ${url}`);
  assert.ok(Date.now() - t < 2500, `the file routes took ${Date.now() - t} ms`);
  assert.equal(held.length, was, "no synchronous call reached the mount");
  assert.equal((await send(`/api/sessions/${HERE}/files/list?path=${q(here)}`)).status, 200, "a local session's files open as before");
  await manager.closeAll();
});

test("a local session that read a file on a mount that stops answering opens its own files at once, the mount's left out", async () => {
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const send = await sessionRoutes(manager);
  const at = `/api/sessions/${TOUCH}`;
  const q = encodeURIComponent;
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const was = { held: held.length, hanging: hanging.length };
  const t = Date.now();
  for (let i = 0; i < 10; i++) {
    const places = await within(send(`${at}/files/places`));
    assert.equal(places.status, 200);
    const folders = (places.body.folders as { path: string; kind: string }[]).map((f) => [f.kind, f.path]);
    assert.deepEqual(folders, [["start", touch], ["latest", deadProj]], "the folder it last worked in is still named");
    const list = await within(send(`${at}/files/list?path=${q(touch)}`));
    assert.equal(list.status, 200);
    assert.ok((list.body.entries as { name: string; fixed?: true }[]).every((e) => e.fixed), "nothing is offered to change while a kept folder does not answer");
    assert.equal((await within(send(`${at}/file?href=${q(path.join(touch, "b.txt"))}`))).status, 200);
  }
  const key = await within(send(`${at}/file/view`, "POST", { path: path.join(touch, "page.html") }));
  assert.equal(key.status, 200);
  const page = String(key.body.url);
  assert.equal((await within(send(page))).status, 200, "the page");
  assert.equal((await within(send(page.replace(/page\.html$/, "style.css")))).status, 200, "what it loads");
  assert.deepEqual(await send(`${at}/files/new`, "POST", { folder: touch, name: "n.txt", kind: "file" }), { status: 503, body: { error: "path_slow" } });
  delay.disable();
  assert.ok(Date.now() - t < 2500, `the requests took ${Date.now() - t} ms`);
  assert.equal(held.length, was.held, `no synchronous call reached the mount: ${held.slice(was.held).join(", ")}`);
  assert.ok(delay.max / 1e6 < HOLD_MS / 2, `the event loop was held ${Math.round(delay.max / 1e6)} ms`);
  assert.ok(hanging.length - was.hanging <= 1, `at most the mount's one call waits on it: ${hanging.slice(was.hanging).join(", ")}`);
  await manager.closeAll();
});

test("a folder on a remote mount opens whole by its real folder: not when that is Claude Code's, nor while the mount does not answer", async () => {
  const { folderReach } = await import("../src/file-roots.ts");
  fs.mkdirSync(path.join(home, ".claude", "agents"), { recursive: true });
  fs.mkdirSync(path.join(live, "plain"), { recursive: true });
  fs.symlinkSync(path.join(home, ".claude"), path.join(live, "to-claude"));
  const was = held.length;
  assert.equal(await folderReach(path.join(live, "plain")), "whole");
  assert.equal(await folderReach(path.join(live, "to-claude")), "wide");
  assert.equal(await folderReach(deadProj), "slow");
  assert.equal(held.length, was);
});

test("a local folder holding a mount that stops answering lists at once, and what lies on the mount says so without waiting", async () => {
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const send = await sessionRoutes(manager);
  const at = `/api/sessions/${PARENT}`;
  const q = encodeURIComponent;
  const onBox = () => hanging.filter((h) => h.includes(boxMnt)).length;
  const was = held.length;
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const t = Date.now();
  for (let i = 0; i < 20; i++) {
    const list = await within(send(`${at}/files/list?path=${q(box)}`));
    assert.equal(list.status, 200);
    const mnt = (list.body.entries as { name: string; dir: boolean; fixed?: true; mtime: number }[]).find((e) => e.name === "mnt");
    assert.deepEqual([mnt?.dir, mnt?.fixed, mnt?.mtime], [true, true, 0], "the mount point: a folder row with no date and no menu");
    assert.deepEqual(await within(manager.call(PARENT, "files", { query: "" })), ["b.txt"], "the '@' files beside the mount");
  }
  const x = path.join(boxMnt, "x.txt");
  const zero = "0".repeat(64);
  const routes: [string, "GET" | "POST" | "PUT", object?][] = [
    [`${at}/files/list?path=${q(boxMnt)}`, "GET"],
    [`${at}/files/list?path=${q(path.join(boxMnt, "sub"))}`, "GET"],
    [`${at}/files/search?path=${q(boxMnt)}&q=x`, "GET"],
    [`${at}/file?href=${q(x)}`, "GET"],
    [`${at}/file/raw?path=${q(x)}`, "GET"],
    [`${at}/file/view`, "POST", { path: path.join(boxMnt, "p.html") }],
    [`${at}/file/edit?path=${q(x)}`, "GET"],
    [`${at}/file/edit?path=${q(x)}`, "PUT", { base: zero, text: "y" }],
    [`${at}/files/new`, "POST", { folder: boxMnt, name: "n.txt", kind: "file" }],
    [`${at}/files/rename`, "POST", { path: x, name: "y.txt" }],
    [`${at}/files/item?path=${q(x)}`, "GET"],
    [`${at}/files/delete`, "POST", { path: x }],
    [`${at}/file/history?path=${q(x)}`, "GET"],
  ];
  for (const [url, method, body] of routes) {
    const r = await within(send(url, method, body));
    assert.deepEqual([r.status, r.body.error], [503, "path_slow"], `${method} ${url}`);
  }
  assert.deepEqual(await within(manager.call(DEAD, "files", { query: "" })), [], "no '@' files from a folder that does not answer");
  delay.disable();
  assert.ok(Date.now() - t < 4000, `the requests took ${Date.now() - t} ms`);
  assert.equal(held.length, was, `no synchronous call reached a mount: ${held.slice(was).join(", ")}`);
  assert.ok(delay.max / 1e6 < HOLD_MS / 2, `the event loop was held ${Math.round(delay.max / 1e6)} ms`);
  assert.ok(onBox() <= 1, `calls waiting on the mount: ${hanging.filter((h) => h.includes(boxMnt)).join(", ")}`);
  const s = Date.now();
  await within(fs.promises.stat(path.join(box, "b.txt")), 1000);
  assert.ok(Date.now() - s < 200, "a local file answers at once: no file thread waits on the mounts");
  await manager.closeAll();
});

test("file roots on a remote mount are judged by their real folder at each request, without waiting on one that does not answer", async () => {
  const { newRootCheck } = await import("../src/file-roots.ts");
  const roots = [path.join(dead, "files"), path.join(live, "files"), path.join(live, "swap")];
  const manager = new SessionManager({ ...config, fileRoots: roots });
  manager.windowProbe = async () => undefined;
  const send = await sessionRoutes(manager);
  const list = (p: string) => within(send(`/api/home/files/list?path=${encodeURIComponent(p)}`));
  const was = held.length;
  const t = Date.now();
  assert.deepEqual(manager.fileRoots(), roots, "listed by their paths, as the app's options give them");
  assert.equal((await list(path.join(live, "files"))).status, 200);
  assert.equal((await list(path.join(live, "swap"))).status, 200);
  assert.equal((await list(path.join(dead, "files"))).body.error, "path_slow");
  fs.rmdirSync(path.join(live, "swap"));
  fs.symlinkSync(path.join(home, ".claude"), path.join(live, "swap"));
  assert.equal((await list(path.join(live, "swap"))).status, 403, "a root swapped for a link to Claude Code's folder opens nothing at the next request");
  fs.symlinkSync(path.join(home, ".claude"), path.join(live, "to-claude-2"));
  assert.deepEqual(await within(newRootCheck(path.join(dead, "files"))), { refused: "slow" });
  assert.deepEqual(await within(newRootCheck(path.join(live, "to-claude-2"))), { refused: "claude" });
  assert.deepEqual(await within(newRootCheck(path.join(live, "files"))), { path: path.join(live, "files") });
  assert.ok(Date.now() - t < 3000, `the requests took ${Date.now() - t} ms`);
  assert.equal(held.length, was, `no synchronous call reached a mount: ${held.slice(was).join(", ")}`);
  await manager.closeAll();
});

test("a tried-out folder's changes are not listed, compared, applied or made a patch while a mount they lie on does not answer", async () => {
  const { tempRules } = await import("../src/sessions/temp-session.ts");
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const temps = (manager as unknown as { temps: import("../src/sessions/temp-session.ts").TempSessions }).temps;
  const TRIED = "a3b4c5d6-e7f8-4041-9526-91a2b3c4d5e6";
  const liveFiles = path.join(live, "files");
  const { layers } = temps.make(TRIED, tempRules({ chip: "custom", folders: [deadProj, box, liveFiles].map((p) => ({ path: p, mode: "tryout" })) }, (p) => p));
  for (const l of layers) fs.writeFileSync(path.join(l.upper, "tried.txt"), "tried\n");
  const ask = (op: "temp_changes" | "temp_diff" | "temp_apply" | "temp_patch", layer: number, rel = "tried.txt") => within(manager.call(TRIED, op, { layer, path: rel, paths: [rel] }));
  const slow = { message: "folder is not responding" };
  const was = held.length;
  for (const op of ["temp_changes", "temp_diff", "temp_apply", "temp_patch"] as const) await assert.rejects(ask(op, 0), slow, op);
  assert.deepEqual(await ask("temp_apply", 2), { done: ["tried.txt"], refused: [] }, "a folder on a mount that answers takes them");
  assert.deepEqual(await ask("temp_apply", 1), { done: ["tried.txt"], refused: [] }, "nothing was changed under the mount in the folder");
  fs.mkdirSync(path.join(layers[1]!.upper, "mnt"));
  fs.writeFileSync(path.join(layers[1]!.upper, "mnt", "x.txt"), "tried\n");
  for (const op of ["temp_changes", "temp_diff", "temp_apply", "temp_patch"] as const) await assert.rejects(ask(op, 1, "mnt/x.txt"), slow, op);
  assert.equal(held.length, was, `no synchronous call reached a mount: ${held.slice(was).join(", ")}`);
  await manager.closeAll();
});

test("a local folder with a link onto a mount that stops answering lists at once, the link shown away as slow", async () => {
  const LINKS = "8192a3b4-c5d6-4e2f-b304-7f8091a2b3c4";
  const folder = path.join(home, "with-link");
  fs.mkdirSync(folder);
  fs.symlinkSync(path.join(dead, "files"), path.join(folder, "data"));
  fs.symlinkSync(path.join(deadProj, "a.txt"), path.join(folder, "a-link.txt"));
  fs.symlinkSync("/usr", path.join(folder, "outside"));
  fs.writeFileSync(path.join(folder, "c.txt"), "local\n");
  writeTranscript(LINKS, folder);
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const send = await sessionRoutes(manager);
  const at = `/api/sessions/${LINKS}`;
  const q = encodeURIComponent;
  const was = held.length;
  const t = Date.now();
  const list = await within(send(`${at}/files/list?path=${q(folder)}`));
  assert.equal(list.status, 200);
  const rows = Object.fromEntries((list.body.entries as { name: string; away?: true; slow?: true }[]).map((e) => [e.name, [e.away === true, e.slow === true]]));
  assert.deepEqual(rows, { data: [true, true], "a-link.txt": [true, true], "c.txt": [false, false], outside: [true, false] }, "away, as a phone without slow reads it, and slow");
  const shown = await within(send(`${at}/file?href=${q(folder)}`));
  assert.deepEqual([shown.status, (shown.body.entries as { name: string }[] | undefined)?.map((e) => e.name).sort()], [200, ["a-link.txt", "c.txt", "data", "outside"]], "the folder shown from a link");
  assert.ok(Date.now() - t < 2500, `the requests took ${Date.now() - t} ms`);
  assert.equal(held.length, was, `no synchronous call reached the mount: ${held.slice(was).join(", ")}`);
  await manager.closeAll();
});

test("a local folder whose .claude leads onto a mount that stops answering changes nothing, without a synchronous call there", async () => {
  const CFG = "92a3b4c5-d6e7-4f30-8415-8091a2b3c4d5";
  const folder = path.join(home, "cfg-linked");
  fs.mkdirSync(folder);
  fs.mkdirSync(path.join(dead, "claude-cfg"));
  fs.writeFileSync(path.join(dead, "claude-cfg", "settings.json"), "{}\n");
  fs.symlinkSync(path.join(dead, "claude-cfg"), path.join(folder, ".claude"));
  fs.writeFileSync(path.join(folder, "c.txt"), "local\n");
  writeTranscript(CFG, folder);
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const send = await sessionRoutes(manager);
  const at = `/api/sessions/${CFG}`;
  const q = encodeURIComponent;
  const was = held.length;
  const t = Date.now();
  assert.deepEqual(await within(send(`${at}/files/new`, "POST", { folder, name: "n.txt", kind: "file" })), { status: 503, body: { error: "path_slow" } });
  assert.deepEqual(await within(send(`${at}/files/rename`, "POST", { path: path.join(folder, "c.txt"), name: "d.txt" })), { status: 503, body: { error: "path_slow" } });
  assert.equal((await within(send(`${at}/file?href=${q(path.join(folder, "c.txt"))}`))).status, 200, "its files open");
  assert.ok(Date.now() - t < 2500, `the requests took ${Date.now() - t} ms`);
  assert.equal(held.length, was, `no synchronous call reached the mount: ${held.slice(was).join(", ")}`);
  assert.ok(fs.existsSync(path.join(folder, "c.txt")) && !fs.existsSync(path.join(folder, "n.txt")));
  await manager.closeAll();
});
