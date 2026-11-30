import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { Audit } from "../src/audit.ts";
import type { FileView, SentFile } from "../src/protocol.ts";
import { registerFiles } from "../src/routes/files.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { LINK_SCRIPT, viewCsp, viewPath, withLinkScript } from "../src/routes/view.ts";
import { loggedUrl } from "../src/server.ts";
import type { SessionCore } from "../src/sessions/core.ts";
import { listFolder, viewType } from "../src/sessions/file-read.ts";
import { SessionManager } from "../src/sessions/manager.ts";
import type { SentCall } from "../src/sessions/sent-files.ts";
import { tempDir } from "./helpers.ts";

function tree(files: Record<string, string | Buffer>): string {
  const root = fs.realpathSync(tempDir());
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}

const PAGE = '<!doctype html><html><head><meta charset="utf-8"><link rel=stylesheet href="style.css"></head><body><a href="sub/b.html">b</a></body></html>';

test("served types under a view key: pages and what they load as themselves, text as plain text, the rest downloads", () => {
  const cases: [string, string][] = [
    ["a.html", "text/html"],
    ["a.HTM", "text/html"],
    ["a.css", "text/css"],
    ["a.js", "text/javascript"],
    ["a.mjs", "text/javascript"],
    ["a.json", "application/json"],
    ["a.svg", "image/svg+xml"],
    ["a.png", "image/png"],
    ["a.woff2", "font/woff2"],
    ["a.wasm", "application/wasm"],
    ["a.mp4", "video/mp4"],
    ["a.mp3", "audio/mpeg"],
    ["a.md", "text/plain; charset=utf-8"],
    ["a.txt", "text/plain; charset=utf-8"],
    ["a.csv", "text/plain; charset=utf-8"],
    ["a.xml", "application/octet-stream"],
    ["a.pdf", "application/octet-stream"],
    ["a.zip", "application/octet-stream"],
    ["Makefile", "application/octet-stream"],
  ];
  for (const [name, type] of cases) assert.equal(viewType(name), type, name);
});

test("the page's policy names its own key, and external lets in web pictures, scripts, styles, fonts and media only", () => {
  const key = "k".repeat(43);
  const own = `https://laptop.example.ts.net:8443/api/view/${key}/`;
  const csp = viewCsp("https://laptop.example.ts.net:8443", key, false);
  assert.equal(
    csp,
    `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads; default-src ${own} 'unsafe-inline' 'unsafe-eval' data: blob:; frame-ancestors https://laptop.example.ts.net:8443; base-uri 'none'; form-action 'none'`,
  );
  assert.ok(!csp.includes("https:;") && !/ https: /.test(csp));
  const ext = viewCsp("https://laptop.example.ts.net:8443", key, true);
  for (const d of ["script-src", "style-src", "img-src", "font-src", "media-src"]) assert.ok(ext.includes(`; ${d} ${own} 'unsafe-inline' 'unsafe-eval' data: blob: https:`), d);
  assert.ok(!ext.includes("connect-src"), "connections stay on the key's own path");
  assert.notEqual(viewCsp("https://h", "a".repeat(43), false), viewCsp("https://h", "b".repeat(43), false));
});

test("the link script goes in after <head>, else after the doctype, else first, after a BOM, and the charset is named", () => {
  const tag = `<script>${LINK_SCRIPT}</script>`;
  const put = (s: string | Buffer) => {
    const r = withLinkScript(Buffer.isBuffer(s) ? s : Buffer.from(s));
    return { text: r.body.toString("latin1"), charset: r.charset };
  };
  assert.equal(put('<html><head lang="ko"><title>x</title></head>').text, `<html><head lang="ko">${tag}<title>x</title></head>`);
  assert.equal(put("<!DOCTYPE html><header>h</header><p>x").text, `<!DOCTYPE html>${tag}<header>h</header><p>x`, "<header> is not <head>");
  assert.equal(put("<p>only a part</p>").text, `${tag}<p>only a part</p>`);
  const bom = put(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("<p>x")]));
  assert.equal(bom.text, `\xef\xbb\xbf${tag}<p>x`);
  assert.equal(bom.charset, "utf-8");
  assert.equal(put('<head><meta charset="EUC-KR">').charset, "euc-kr");
  assert.equal(put('<head><meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">').charset, "shift_jis");
  assert.equal(put("<head>").charset, "utf-8");
  const korean = Buffer.from("<head><title>보고서</title>");
  assert.ok(withLinkScript(korean).body.includes(Buffer.from("<title>보고서</title>")), "the page's bytes stay as they were");
  const utf16 = Buffer.from([0xff, 0xfe, 0x3c, 0x00]);
  assert.deepEqual(withLinkScript(utf16), { body: utf16 });
  assert.ok(!LINK_SCRIPT.includes("</script"));
});

test("a view path is decoded segment by segment; dot segments, encoded slashes, NUL and empty segments are refused", () => {
  assert.deepEqual(viewPath("/home/u/My%20Report/%EB%B3%B4%EA%B3%A0.html"), { abs: "/home/u/My Report/보고.html", folder: false });
  assert.deepEqual(viewPath("/home/u/a%23b.html"), { abs: "/home/u/a#b.html", folder: false });
  assert.deepEqual(viewPath("/home/u/site/"), { abs: "/home/u/site", folder: true });
  for (const bad of ["/home/u/../etc/passwd", "/home/u/%2e%2e/etc/passwd", "/home/u/./a", "/home/u/a%2Fb", "/home//u", "/home/u/%00", "/%E0%A4%A", "relative/a", "", "/"]) {
    assert.equal(viewPath(bad), undefined, bad);
  }
});

test("a folder lists folders first, then files by name, without hidden or secret entries, up to its limit", async () => {
  const dir = tree({ "b.txt": "bb", "a10.md": "a", "a2.md": "a", ".hidden": "h", ".env": "x", "key.pem": "x", "sub/x": "x", "Z/y": "y" });
  fs.symlinkSync(path.join(dir, "sub"), path.join(dir, "linked"));
  const l = await listFolder(dir, [dir]);
  assert.deepEqual(
    l.entries.map((e) => [e.name, e.dir]),
    [
      ["linked", true],
      ["sub", true],
      ["Z", true],
      ["a2.md", false],
      ["a10.md", false],
      ["b.txt", false],
    ],
  );
  assert.equal(l.more, false);
  const b = l.entries.find((e) => e.name === "b.txt")!;
  assert.equal(b.size, 2);
  assert.ok(Math.abs(b.mtime - fs.statSync(path.join(dir, "b.txt")).mtimeMs) < 2);
  const many = tree(Object.fromEntries(Array.from({ length: 1005 }, (_, i) => [`f${String(i).padStart(4, "0")}.txt`, ""])));
  const m = await listFolder(many, [many]);
  assert.deepEqual([m.entries.length, m.more, m.entries[0].name, m.entries[999].name], [1000, true, "f0000.txt", "f0999.txt"]);
  const scanned = await listFolder(many, [many], 10);
  assert.deepEqual([scanned.entries.length, scanned.more], [10, true]);
  const outside = tree({ "a.txt": "x" });
  await assert.rejects(listFolder(outside, [dir]), { code: "denied" });
  await assert.rejects(listFolder(path.join(dir, "missing"), [dir]), { code: "not_found" });
  await assert.rejects(listFolder(path.join(os.homedir(), ".ssh"), [os.homedir()]), { code: "denied" }, "a secret folder");
});

interface Setup {
  start: string;
  fileRoots?: string[];
  core?: Partial<SessionCore>;
  calls?: Record<string, SentCall>;
  due?: boolean;
}

async function server(s: Setup) {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = String(req.headers["x-device"] ?? "phone");
  });
  const lease = { current: { tokenHash: "lease-1" } as { tokenHash: string } | undefined };
  const named: [string, Record<string, unknown>][] = [];
  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.authorization !== "ok") return reply.code(401).send({ error: "unauthorized" });
  };
  const audit = { log: (e: string, detail: Record<string, unknown>) => named.push([e, detail]) } as unknown as Audit;
  const manager = {
    fileAccess: async (id: string) => {
      if (id !== "s1") throw Error("unknown session");
      return { start: s.start, session: s.core, fileRoots: s.fileRoots ?? [] };
    },
    fileRoots: () => s.fileRoots ?? [],
    liveSession: () => s.core,
    sentCall: async (id: string, call: string) => {
      if (id !== "s1") throw Error("unknown session");
      return s.calls?.[call];
    },
  };
  const passkeys = { due: () => s.due === true };
  await registerFiles(app, { audit, requireAuth, manager, passkeys, leases: { current: () => lease.current }, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  const mint = (body: Record<string, unknown>, id = "s1", headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: `/api/sessions/${id}/file/view`, headers: { authorization: "ok", "content-type": "application/json", ...headers }, payload: body });
  const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers: { host: "laptop.example.ts.net:8443", "x-forwarded-proto": "https", ...headers } });
  const api = (url: string) => app.inject({ method: "GET", url, headers: { authorization: "ok" } });
  return { app, named, mint, get, api, lease, s };
}

const keyOf = (url: string) => url.split("/")[3];

test("a view key opens one session's page and what it loads, without the cookie, under the page's sandbox", async () => {
  const proj = tree({ "report/index.html": PAGE, "report/style.css": "body{color:red}", "report/img/p.png": "\x89PNG", "report/data.json": '{"a":1}', "report/notes.md": "# n", "report/a.zip": "PK", "report/.env": "T=1" });
  const { mint, get, named } = await server({ start: proj });
  const m = await mint({ path: path.join(proj, "report/index.html") });
  assert.equal(m.statusCode, 200);
  const { url, expiresInMs } = m.json() as { url: string; expiresInMs: number };
  assert.match(url, new RegExp(`^/api/view/[A-Za-z0-9_-]{43}${proj}/report/index\\.html$`));
  assert.equal(expiresInMs, 600_000);
  const key = keyOf(url);

  const page = await get(url);
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(page.headers["cache-control"], "no-store");
  assert.equal(page.headers["access-control-allow-origin"], "*");
  assert.equal(page.headers["cross-origin-resource-policy"], undefined);
  assert.equal(page.headers["x-dns-prefetch-control"], "off");
  assert.equal(page.headers["content-security-policy"], viewCsp("https://laptop.example.ts.net:8443", key, false));
  assert.ok(page.body.startsWith(`<!doctype html><html><head><script>${LINK_SCRIPT}</script><meta charset="utf-8">`));
  const at = (rel: string) => get(`/api/view/${key}${proj}/report/${rel}`);
  const css = await at("style.css");
  assert.deepEqual([css.statusCode, css.headers["content-type"], css.body], [200, "text/css", "body{color:red}"]);
  assert.match(String(css.headers["content-security-policy"]), /^sandbox /);
  assert.equal((await at("img/p.png")).headers["content-type"], "image/png");
  assert.equal((await at("data.json")).headers["access-control-allow-origin"], "*");
  assert.equal((await at("notes.md")).headers["content-type"], "text/plain; charset=utf-8");
  const zip = await at("a.zip");
  assert.deepEqual([zip.headers["content-type"], String(zip.headers["content-disposition"]).split(";")[0]], ["application/octet-stream", "attachment"]);
  assert.equal((await at(".env")).statusCode, 403, "a secret file");
  assert.equal((await get(`/api/view/${key}/etc/hostname`)).statusCode, 403, "outside the session's folders");
  assert.equal((await get(`/api/view/${key}/nowhere/at/all.html`)).statusCode, 403, "outside, whether or not it exists");
  assert.equal((await at("missing.css")).statusCode, 404);
  assert.equal((await get(`/api/view/${key}${proj}/report%2F..%2Freport/style.css`)).statusCode, 400);
  assert.equal((await get(`/api/view/${"x".repeat(43)}${proj}/report/style.css`)).statusCode, 401, "another key");
  assert.equal((await get(`/api/view/${key}${proj}/report/style.css`, { "x-device": "laptop" })).statusCode, 401, "another device");
  const htmlLogs = named.filter(([e, x]) => e === "file_read" && x.view === true && x.outcome === "ok");
  assert.deepEqual(
    htmlLogs.map(([, x]) => x.path),
    [path.join(proj, "report/index.html")],
    "the page is logged, what it loads only counted",
  );
  assert.ok(named.some(([, x]) => x.view === true && x.outcome === "denied" && x.path === "/etc/hostname"));
  assert.equal(loggedUrl(url), `/api/view/[redacted]${proj}/report/index.html`);
});

test("dot segments sent as they are, which a browser never does, are refused", async (t) => {
  const proj = tree({ "a/index.html": PAGE, "secret.txt": "s" });
  const { app, mint } = await server({ start: path.join(proj, "a") });
  const { url } = (await mint({ path: path.join(proj, "a/index.html") })).json() as { url: string };
  await app.listen({ port: 0, host: "127.0.0.1" });
  t.after(() => app.close());
  const port = (app.server.address() as { port: number }).port;
  const raw = (p: string) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, headers: { host: "laptop.example.ts.net:8443" } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
  const key = keyOf(url);
  assert.equal(await raw(url), 200);
  for (const p of [`/api/view/${key}${proj}/a/../secret.txt`, `/api/view/${key}${proj}/a/%2e%2e/secret.txt`, `/api/view/${key}${proj}/a/%2E%2E/secret.txt`, `/api/view/${key}${proj}/a/.%2e/secret.txt`]) {
    assert.equal(await raw(p), 400, p);
  }
});

test("compressed text, gzip-free pictures", async () => {
  const proj = tree({ "big.html": `<head>${"<p>보고서 본문</p>".repeat(500)}`, "p.png": Buffer.alloc(4000) });
  const { mint, get } = await server({ start: proj });
  const { url } = (await mint({ path: path.join(proj, "big.html") })).json() as { url: string };
  const br = await get(url, { "accept-encoding": "gzip, br" });
  assert.equal(br.headers["content-encoding"], "br");
  assert.ok(br.rawPayload.length < 3000);
  assert.equal((await get(url.replace("big.html", "p.png"), { "accept-encoding": "br" })).headers["content-encoding"], undefined);
});

test("a folder in a view URL opens its index.html; without the slash it moves to it; without one it is not found", async () => {
  const proj = tree({ "site/index.html": PAGE, "plain/a.txt": "x" });
  const { mint, get } = await server({ start: proj });
  const key = keyOf(((await mint({ path: path.join(proj, "site/index.html") })).json() as { url: string }).url);
  const folder = await get(`/api/view/${key}${proj}/site/`);
  assert.deepEqual([folder.statusCode, folder.headers["content-type"]], [200, "text/html; charset=utf-8"]);
  const bare = await get(`/api/view/${key}${proj}/site`);
  assert.deepEqual([bare.statusCode, bare.headers.location], [302, "site/"]);
  assert.equal((await get(`/api/view/${key}${proj}/plain/`)).statusCode, 404);
  assert.equal((await get(`/api/view/${key}/etc/`)).statusCode, 403);
});

test("minting asks for the login, an HTML page in scope and a known session; a key lasts while used, two hours at most", async (t) => {
  const proj = tree({ "a.html": PAGE, "b.md": "# b", ".env.html": "x" });
  const elsewhere = tree({ "x.html": PAGE });
  fs.symlinkSync(path.join(elsewhere, "x.html"), path.join(proj, "link.html"));
  const { mint, get, lease, s } = await server({ start: proj });
  assert.equal((await mint({ path: path.join(proj, "a.html") }, "s1", { authorization: "no" })).statusCode, 401);
  assert.equal((await mint({ path: "a.html" })).statusCode, 400);
  assert.equal((await mint({ path: path.join(proj, "b.md") })).statusCode, 400, "only an HTML page gets a key");
  assert.equal((await mint({ path: path.join(proj, "a.html"), external: "yes" })).statusCode, 400);
  assert.equal((await mint({ path: path.join(proj, "a.html") }, "zz")).statusCode, 404);
  assert.equal((await mint({ path: path.join(elsewhere, "x.html") })).statusCode, 403);
  assert.equal((await mint({ path: path.join(proj, "link.html") })).statusCode, 403, "a link out of the folder");
  assert.equal((await mint({ path: path.join(proj, ".env.html") })).statusCode, 403, "a secret name");
  assert.equal((await mint({ path: path.join(proj, "missing.html") })).statusCode, 404);

  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const first = (await mint({ path: path.join(proj, "a.html") })).json() as { url: string; key: string };
  const ext = (await mint({ path: path.join(proj, "a.html"), external: true })).json() as { url: string; key: string };
  assert.notEqual(first.key, ext.key);
  assert.match(String((await get(ext.url)).headers["content-security-policy"]), /img-src [^;]* https:/);
  t.mock.timers.setTime(now + 9 * 60_000);
  assert.equal((await get(first.url)).statusCode, 200, "used within ten minutes");
  t.mock.timers.setTime(now + 18 * 60_000);
  assert.equal((await get(first.url)).statusCode, 200, "ten minutes from its last use");
  assert.equal((await get(ext.url)).statusCode, 401, "unused for ten minutes");
  const renew = (key: string, headers: Record<string, string> = {}) => mint({ renew: key }, "s1", headers);
  assert.equal((await renew(ext.key)).statusCode, 404, "an expired key is not renewed");
  for (let m = 25; m < 120; m += 8) {
    t.mock.timers.setTime(now + m * 60_000);
    assert.equal((await renew(first.key)).statusCode, 200);
  }
  assert.equal((await renew(first.key, { "x-device": "laptop" })).statusCode, 404, "only by its own device");
  assert.equal((await mint({ renew: first.key }, "s2")).statusCode, 404, "only for its own session");
  t.mock.timers.setTime(now + 121 * 60_000);
  assert.equal((await get(first.url)).statusCode, 401, "two hours at most");
  assert.equal((await renew(first.key)).statusCode, 404);
  t.mock.timers.setTime(now + 122 * 60_000);
  const next = (await mint({ path: path.join(proj, "a.html") })).json() as { url: string };
  lease.current = { tokenHash: "lease-2" };
  assert.equal((await get(next.url)).statusCode, 401, "a new login ends it");
  lease.current = { tokenHash: "lease-1" };
  s.due = true;
  assert.equal((await get(next.url)).json().error, "passkey_required");
  s.due = false;
  assert.equal((await get(next.url)).statusCode, 200);
  t.mock.timers.reset();
});

test("file roots open outside the session's folders for every view, read by the broker even while Claude Code refuses", async () => {
  const proj = tree({ "a.md": "x" });
  const agents = tree({ "out/report.html": PAGE, "out/style.css": "s", "out/sub/b.html": "<p>b", "notes.md": "# notes", ".env": "T=1" });
  const asked: string[] = [];
  const core = {
    readFile: (p: string) => {
      asked.push(p);
      return Promise.reject(Error(`read denied: ${p}`));
    },
  };
  const { mint, get, api } = await server({ start: proj, fileRoots: [agents], core: core as unknown as SessionCore });
  const q = (href: string) => api(`/api/sessions/s1/file?href=${encodeURIComponent(href)}`);
  const md = await q(path.join(agents, "notes.md"));
  assert.deepEqual([md.statusCode, md.json().text, md.json().via], [200, "# notes", "broker"]);
  const html = await q(path.join(agents, "out/report.html"));
  assert.deepEqual([html.json().kind, html.json().text], ["html", PAGE]);
  assert.equal((await q(path.join(agents, ".env"))).statusCode, 403);
  assert.equal((await q("a.md")).statusCode, 403, "the session's own folder still asks Claude Code, whose refusal stands");
  assert.deepEqual(asked, [path.join(proj, "a.md")]);
  const folder = await q(`${agents}/out/`);
  assert.deepEqual(
    [folder.json().kind, folder.json().entries.map((e: { name: string }) => e.name)],
    ["folder", ["sub", "report.html", "style.css"]],
  );
  assert.equal((await q(agents)).json().entries.some((e: { name: string }) => e.name === ".env"), false);
  const { url } = (await mint({ path: path.join(agents, "out/report.html") })).json() as { url: string };
  assert.equal((await get(url.replace("report.html", "style.css"))).body, "s");
  assert.equal((await get(url)).statusCode, 200);
  const raw = await api(`/api/sessions/s1/file/raw?path=${encodeURIComponent(path.join(agents, "out/style.css"))}`);
  assert.equal(raw.statusCode, 200);
});

test("a folder link opens its index.html or lists it; a folder outside is refused", async () => {
  const proj = tree({ "docs/index.html": PAGE, "list/b.txt": "b", "list/a/x": "x", "list/.git/HEAD": "h" });
  const outside = tree({ "x/a.txt": "a" });
  const { api } = await server({ start: proj });
  const q = (href: string, base?: string) => api(`/api/sessions/s1/file?href=${encodeURIComponent(href)}${base ? `&base=${encodeURIComponent(base)}` : ""}`);
  const docs = await q("docs/");
  assert.deepEqual([docs.json().kind, docs.json().path], ["html", path.join(proj, "docs/index.html")]);
  const list = (await q("list")).json() as FileView;
  assert.deepEqual(
    { ...list, entries: list.entries!.map((e) => [e.name, e.dir]) },
    { path: path.join(proj, "list"), name: "list", size: 0, kind: "folder", entries: [["a", true], ["b.txt", false]], more: false, via: "broker" },
  );
  assert.equal((await q("./")).json().kind, "folder", "the session folder itself");
  assert.equal((await q(path.join(outside, "x"))).statusCode, 403);
  assert.equal((await q(`${outside}/nope/`)).statusCode, 403);
});

test("the manager's file roots expand ~, follow links and leave out an entry whose real folder holds the home folder", (t) => {
  const realHome = process.env.HOME;
  const home = tree({ "work/agents/a.md": "a" });
  process.env.HOME = home;
  t.after(() => (process.env.HOME = realHome));
  const elsewhere = tree({ "notes/n.md": "n" });
  fs.symlinkSync(home, path.join(elsewhere, "home-link"));
  const cfg = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: "vscode", roots: [], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
  const m = new SessionManager({ ...cfg, fileRoots: ["~/work/agents", `${elsewhere}/notes/`, path.join(elsewhere, "home-link"), "~/work/agents"] });
  assert.deepEqual(m.fileRoots(), [path.join(home, "work/agents"), path.join(elsewhere, "notes")]);
  assert.deepEqual(new SessionManager(cfg).fileRoots(), []);
});

const sentFile = (p: string): SentFile => ({ name: path.basename(p), path: p, size: fs.statSync(p).size });

test("a page Claude sent reads in its folder too, and links from it open there; a folder holding home adds only the file", async () => {
  const proj = tree({ "a.md": "x" });
  const out = tree({ "page.html": PAGE, "style.css": "s", "notes.md": "# notes", "sub/b.html": "<p>b", "sub/pic.png": "\x89PNG" });
  const realHome = process.env.HOME;
  process.env.HOME = tree({ "report.html": PAGE, ".bashrc": "x" });
  const homeFile = path.join(os.homedir(), "report.html");
  try {
    const calls = { toolu_a: { files: [sentFile(path.join(out, "page.html")), sentFile(homeFile), { ...sentFile(path.join(out, "notes.md")), error: "upload failed" }] } };
    const { mint, get, api } = await server({ start: proj, calls });
    const m = await mint({ sent: { call: "toolu_a", n: 0 } });
    assert.equal(m.statusCode, 200);
    const { url } = m.json() as { url: string };
    assert.ok(url.endsWith(`${out}/page.html`));
    assert.equal((await get(url)).statusCode, 200);
    assert.equal((await get(url.replace("page.html", "style.css"))).body, "s", "beside the page");
    assert.equal((await get(url.replace("page.html", "sub/pic.png"))).statusCode, 200, "below it");
    assert.equal((await get(url.replace(`${out}/page.html`, "/etc/hostname"))).statusCode, 403);

    const within = "toolu_a.0";
    const q = (href: string, w = within) => api(`/api/sessions/s1/file?href=${encodeURIComponent(href)}&within=${w}`);
    assert.equal((await q(path.join(out, "notes.md"))).json().text, "# notes", "a link followed from the page");
    assert.equal((await q(path.join(out, "sub"))).json().kind, "folder");
    assert.equal((await api(`/api/sessions/s1/file?href=${encodeURIComponent(path.join(out, "notes.md"))}`)).statusCode, 403, "not without it");
    assert.equal((await q(path.join(out, "notes.md"), "toolu_a.2")).statusCode, 404, "a file Claude Code did not send");
    assert.equal((await q(path.join(out, "notes.md"), "toolu_zz.0")).statusCode, 404);
    assert.equal((await q(path.join(out, "notes.md"), "bad/ref")).statusCode, 400);
    const sub = await mint({ path: path.join(out, "sub/b.html"), within: { call: "toolu_a", n: 0 } });
    assert.equal(sub.statusCode, 200);
    assert.equal((await mint({ path: path.join(out, "sub/b.html") })).statusCode, 403);
    const raw = await api(`/api/sessions/s1/file/raw?path=${encodeURIComponent(path.join(out, "sub/pic.png"))}&within=${within}`);
    assert.equal(raw.statusCode, 200);

    const home = (await mint({ sent: { call: "toolu_a", n: 1 } })).json() as { url: string };
    assert.equal((await get(home.url)).statusCode, 200, "the file itself");
    const beside = path.join(os.homedir(), "notes.txt");
    fs.writeFileSync(beside, "n");
    assert.equal((await get(home.url.replace(homeFile, beside))).statusCode, 403, "nothing else in the home folder");
  } finally {
    process.env.HOME = realHome;
  }
});
