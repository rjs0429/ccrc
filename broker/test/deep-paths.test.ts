import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import type { Audit } from "../src/audit.ts";
import { registerFiles } from "../src/routes/files.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { PATH_PARTS_MAX, tooDeep } from "../src/sessions/file-read.ts";
import { tempDir } from "./helpers.ts";

const home = fs.realpathSync(tempDir("ccrc-home-"));
process.env.HOME = home;

async function server(start: string) {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "local";
  });
  const manager = {
    fileAccess: async () => ({ start, fileRoots: [] }),
    fileRoots: () => [],
    roots: () => [],
    liveSession: () => undefined,
    transcriptFile: async () => undefined,
    list: async () => [],
  };
  const audit = { log: () => {} } as unknown as Audit;
  const deps = { audit, requireAuth: async () => {}, manager, leases: { current: () => ({ tokenHash: "lease-1" }) }, passkeys: { stepUpMinutes: 7, due: () => false } };
  await registerFiles(app, { ...deps, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  return app;
}

const nested = (root: string, depth: number, end: string) => path.join(root, ...Array<string>(depth).fill("d"), end);

test("a path of more parts than the checks take is too deep", () => {
  assert.equal(tooDeep(`/${Array(PATH_PARTS_MAX).fill("d").join("/")}`), false);
  assert.equal(tooDeep(`/${Array(PATH_PARTS_MAX + 1).fill("d").join("/")}`), true);
  assert.equal(tooDeep(`/${Array(PATH_PARTS_MAX).fill("d").join("//")}/`), false, "empty parts do not count");
});

test("every route that takes a file path refuses one too deep at once, and opens one less deep", async () => {
  const root = fs.realpathSync(tempDir());
  const shallow = nested(root, 50, "f.txt");
  fs.mkdirSync(path.dirname(shallow), { recursive: true });
  fs.writeFileSync(shallow, "shallow\n");
  const deep = nested(root, 200, "f.txt");
  const deepPage = nested(root, 200, "p.html");
  const app = await server(root);
  const at = "/api/sessions/s1";
  const q = encodeURIComponent;
  const sha = "0".repeat(64);
  const asks: [string, string, object?][] = [
    ["GET", `${at}/files/list?path=${q(path.dirname(deep))}`],
    ["GET", `${at}/files/search?path=${q(path.dirname(deep))}&q=x`],
    ["GET", `${at}/file/edit?path=${q(deep)}`],
    ["PUT", `${at}/file/edit?path=${q(deep)}`, { base: sha, text: "x" }],
    ["GET", `${at}/file?href=${q(deep)}`],
    ["GET", `${at}/file?href=${q(path.relative(root, deep))}&base=${q(root)}`],
    ["GET", `${at}/file/raw?path=${q(deep)}`],
    ["POST", `${at}/file/ticket`, { path: deep }],
    ["POST", `${at}/file/view`, { path: deepPage }],
    ["POST", `${at}/files/new`, { folder: path.dirname(deep), name: "n.txt", kind: "file" }],
    ["POST", `${at}/files/rename`, { path: deep, name: "g.txt" }],
    ["GET", `${at}/files/item?path=${q(deep)}`],
    ["POST", `${at}/files/delete`, { path: deep }],
    ["GET", `${at}/file/history?path=${q(deep)}`],
    ["GET", `${at}/file/history/version?path=${q(deep)}&id=head`],
    ["POST", `${at}/file/history/restore`, { path: deep, id: "head", base: sha }],
  ];
  for (const [method, url, payload] of asks) {
    const res = await app.inject({ method: method as "GET", url, ...(payload ? { payload } : {}), headers: { origin: "http://localhost" } });
    assert.deepEqual([res.statusCode, res.json().error], [400, "too_deep"], `${method} ${url.slice(0, 60)}`);
  }
  const opened = await app.inject({ method: "GET", url: `${at}/file?href=${q(shallow)}` });
  assert.equal(opened.statusCode, 200);
  assert.equal(opened.json().text, "shallow\n");
  const edit = await app.inject({ method: "GET", url: `${at}/file/edit?path=${q(shallow)}` });
  assert.equal(edit.statusCode, 200);
  await app.close();
});
