import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { registerTerminals } from "../src/routes/terminals.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import type { HostRequest } from "../src/term/protocol.ts";
import type { TermService } from "../src/term/service.ts";

// "dead" is listed as an sshfs mount whose calls never answer, as a mount whose server went away; a synchronous call
// there is noted, as it would hold the thread that made it.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-tdead-")));
const dead = path.join(home, "dead");
const deadProj = path.join(dead, "proj");
const here = path.join(home, "here");
for (const d of [deadProj, here]) fs.mkdirSync(d, { recursive: true });
const mounted = `9100 1 0:91 / ${dead} rw,nosuid,nodev,relatime shared:9100 - fuse.sshfs host-a:/srv rw,user_id=1000,group_id=1000\n`;
const held: string[] = [];
const under = (p: unknown) => typeof p === "string" && (p === dead || p.startsWith(`${dead}/`));
const restore: (() => void)[] = [];
function hook<T extends object>(on: T, name: keyof T & string, fn: (orig: (...a: unknown[]) => unknown, args: unknown[]) => unknown): void {
  const o = on as Record<string, unknown>;
  const orig = o[name] as (...a: unknown[]) => unknown;
  o[name] = Object.assign((...args: unknown[]) => fn(orig, args), orig);
  restore.push(() => (o[name] = orig));
}
hook(fs, "readFileSync", (orig, args) => {
  const out = orig(...args);
  return args[0] === "/proc/self/mountinfo" ? String(out) + mounted : out;
});
for (const name of ["statSync", "lstatSync", "existsSync", "realpathSync", "readdirSync"] as const) {
  hook(fs, name, (orig, args) => {
    if (under(args[0])) held.push(`${name} ${String(args[0])}`);
    return orig(...args);
  });
}
for (const name of ["stat", "lstat", "realpath", "readdir", "access"] as const) {
  hook(fs.promises, name, (orig, args) => (under(args[0]) ? new Promise(() => {}) : orig(...args)));
}
after(() => {
  for (const r of restore.reverse()) r();
  fs.rmSync(home, { recursive: true, force: true });
});

async function routes() {
  const asked: HostRequest[] = [];
  const terminals = {
    refusal: () => undefined,
    ask: async (m: HostRequest) => (asked.push(m), { terminal: undefined }),
    view: async () => ({ enabled: true }),
    cwdOf: (id: string) => ({ "0123456789ab": deadProj, ba9876543210: here })[id],
    client: { quit: async () => {} },
  } as unknown as TermService;
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "phone";
  });
  const requireAuth = async (_req: FastifyRequest, _reply: FastifyReply) => {};
  await registerTerminals(app, { requireAuth, terminals } as unknown as RouteDeps & { terminals: TermService });
  const post = async (url: string, payload: object) => {
    const r = await app.inject({ method: "POST", url, payload: { w: "page-aaaa1111", cols: 80, rows: 24, ...payload } });
    return { status: r.statusCode, error: (r.json() as { error?: string }).error };
  };
  return { post, asked };
}

test("a terminal opened, or its shell started again, in a folder whose mount does not answer is refused before the host looks at it", async () => {
  const { post, asked } = await routes();
  const t0 = Date.now();
  assert.deepEqual(await post("/api/terminals", { cwd: deadProj }), { status: 503, error: "folder_slow" });
  assert.ok(Date.now() - t0 < 5000);
  assert.deepEqual(await post("/api/terminals/0123456789ab/restart", {}), { status: 503, error: "folder_slow" });
  assert.equal(asked.length, 0, "the host is not asked");
  assert.deepEqual(held, [], "no synchronous call reached the mount");

  assert.equal((await post("/api/terminals", { cwd: here })).status, 200);
  assert.equal((await post("/api/terminals/ba9876543210/restart", {})).status, 200);
  assert.equal((await post("/api/terminals/fedcba987654/restart", {})).status, 200, "one the broker has not heard of goes to the host, which knows it or not");
  assert.deepEqual(
    asked.map((m) => m.t),
    ["create", "restart", "restart"],
  );
});
