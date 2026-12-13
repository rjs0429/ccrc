import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { Audit } from "../src/audit.ts";
import { registerUploads } from "../src/routes/upload.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { MAX_MESSAGE_BYTES, MAX_MESSAGE_LINE, Uploads } from "../src/uploads.ts";
import { tempDir } from "./helpers.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("uploads become the content blocks the VS Code extension sends", async () => {
  const u = new Uploads(tempDir());
  const image = await u.save(JPEG, "IMG_0001.JPG", "image/jpeg");
  const pdf = await u.save(PDF, "spec.pdf", "application/pdf");
  const text = await u.save(Buffer.from("\uFEFFconst a = 1;\n"), "main.ts", "video/mp2t");
  assert.deepEqual([image.kind, pdf.kind, text.kind], ["image", "pdf", "text"]);
  assert.match(image.id, /^[0-9a-f]{32}$/);
  assert.deepEqual(text, { id: text.id, name: "main.ts", kind: "text", size: 16 });
  assert.deepEqual(await u.blocks([text.id, image.id, pdf.id]), [
    { type: "document", source: { type: "text", media_type: "text/plain", data: "const a = 1;\n" }, title: "main.ts" },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: JPEG.toString("base64") } },
    { type: "document", source: { type: "base64", media_type: "application/pdf", data: PDF.toString("base64") }, title: "spec.pdf" },
  ]);
});

test("stored uploads are private to this user", async () => {
  const dir = path.join(tempDir(), "uploads");
  const u = new Uploads(dir);
  const { id } = await u.save(PNG, "a.png", "image/png");
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, id)).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dir, `${id}.json`)).mode & 0o777, 0o600);
});

test("the kind comes from the content, and each kind has its size limit", async () => {
  const u = new Uploads(tempDir());
  const png = await u.save(PNG, "photo.jpg", "image/jpeg");
  assert.deepEqual((await u.blocks([png.id]))[0].source, { type: "base64", media_type: "image/png", data: PNG.toString("base64") });
  const reject = async (data: Buffer, name: string, mime: string, status: number) => {
    await assert.rejects(u.save(data, name, mime), (e: Error & { status?: number }) => e.status === status, `${name} ${mime}`);
  };
  await reject(PNG, "fake.pdf", "application/pdf", 415);
  await reject(Buffer.from([0xff, 0xfe, 0x00, 0x41]), "notes.txt", "text/plain", 415);
  await reject(Buffer.from("MZ\x90\x00binary"), "tool.exe", "application/octet-stream", 415);
  await reject(Buffer.from("plain words"), "image.heic", "image/heic", 415);
  await reject(Buffer.alloc(0), "empty.txt", "text/plain", 400);
  await reject(Buffer.alloc(200 * 1024 + 1, 0x61), "big.txt", "text/plain", 413);
  await reject(Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]), "big.jpg", "image/jpeg", 413);
  assert.equal((await u.save(Buffer.from("all: build\n"), "Makefile", "")).kind, "text");
  assert.equal((await u.save(Buffer.from('{"a":1}'), "data", "application/json")).kind, "text");
});

test("names are reduced to a plain file name", async () => {
  const u = new Uploads(tempDir());
  const info = await u.save(Buffer.from("x"), "../../etc/\u202Egnp.txt\u0007", "text/plain");
  assert.equal(info.name, "gnp.txt");
});

test("unknown, malformed or old upload ids are refused", async () => {
  const dir = tempDir();
  const u = new Uploads(dir);
  await assert.rejects(u.blocks(["0".repeat(32)]), /^Error: attachment expired$/);
  await assert.rejects(u.blocks(["../state"]), /^Error: invalid request$/);
  const { id } = await u.save(PNG, "a.png", "image/png");
  const meta = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf8"));
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ ...meta, at: Date.now() - 25 * 3600_000 }));
  await assert.rejects(u.blocks([id]), /^Error: attachment expired$/);
});

test("one message carries a bounded amount of attachments", async () => {
  const u = new Uploads(tempDir());
  const pdf = Buffer.concat([PDF, Buffer.alloc(6 * 1024 * 1024)]);
  const a = await u.save(pdf, "a.pdf", "application/pdf");
  const b = await u.save(pdf, "b.pdf", "application/pdf");
  assert.equal((await u.blocks([a.id])).length, 1);
  await assert.rejects(u.blocks([a.id, b.id]), /^Error: attachments too large$/);
});

test("a message is held to the line it makes, a text document's escapes included", async () => {
  const u = new Uploads(tempDir());
  const doc = async (ch: string, i: number) => (await u.save(Buffer.from(ch.repeat(200 * 1024)), `d${i}.txt`, "text/plain")).id;
  const quotes = await Promise.all(Array.from({ length: 50 }, (_, i) => doc('"', i)));
  const plain = await Promise.all(Array.from({ length: 50 }, (_, i) => doc("a", i)));
  await assert.rejects(u.blocks(quotes), /^Error: attachments too large$/);
  assert.equal((await u.blocks(quotes.slice(0, 35))).length, 35);
  assert.equal((await u.blocks(plain)).length, 50);
  const images = await Promise.all(Array.from({ length: 2 }, (_, i) => u.save(Buffer.concat([JPEG, Buffer.alloc(MAX_MESSAGE_BYTES / 2 - JPEG.length, i)]), `p${i}.jpg`, "image/jpeg")));
  const line = Buffer.byteLength(JSON.stringify(await u.blocks(images.map((i) => i.id))));
  assert.ok(line > (MAX_MESSAGE_BYTES * 4) / 3 && line <= MAX_MESSAGE_LINE, "the most bytes of images fit");
});

test("the sweep removes uploads older than a day and nothing else", async () => {
  const dir = tempDir();
  const u = new Uploads(dir);
  const old = await u.save(PNG, "old.png", "image/png");
  const fresh = await u.save(PNG, "new.png", "image/png");
  fs.writeFileSync(path.join(dir, "keep.txt"), "not ours");
  const past = new Date(Date.now() - 25 * 3600_000);
  for (const f of [old.id, `${old.id}.json`, "keep.txt"]) fs.utimesSync(path.join(dir, f), past, past);
  await u.sweep();
  assert.deepEqual(fs.readdirSync(dir).sort(), [fresh.id, `${fresh.id}.json`, "keep.txt"].sort());
});

async function serve() {
  const events: [string, Record<string, unknown>][] = [];
  const app = Fastify({ bodyLimit: 256 * 1024, logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "local";
  });
  app.post("/api/echo", async (req) => req.body);
  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.cookie !== "ccrc=ok") return reply.code(401).send({ error: "unauthorized" });
  };
  const audit = { log: (event: string, detail: Record<string, unknown>) => events.push([event, detail]) } as unknown as Audit;
  const uploads = new Uploads(tempDir());
  await registerUploads(app, { uploads, audit, requireAuth } as unknown as RouteDeps);
  return { app, events, uploads };
}

test("POST /api/upload stores a file for a logged-in window and records it", async () => {
  const { app, events } = await serve();
  const cookie = "ccrc=ok";
  const upload = (headers: Record<string, string>, payload: Buffer) => app.inject({ method: "POST", url: "/api/upload", headers, payload });
  const md = Buffer.from("# 안건\n");
  const ok = await upload({ cookie, "content-type": "text/markdown; charset=utf-8", "x-file-name": encodeURIComponent("회의 메모.md") }, md);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual({ ...(ok.json() as object), id: "" }, { id: "", name: "회의 메모.md", kind: "text", size: md.length });
  assert.deepEqual(events.at(-1), ["upload", { device: "local", kind: "text", size: md.length }]);
  const json = await upload({ cookie, "content-type": "application/json", "x-file-name": "a.json" }, Buffer.from("[1,2]"));
  assert.equal(json.json().kind, "text", "JSON files arrive as bytes, not parsed");

  const big = Buffer.alloc(10 * 1024 * 1024 + 1);
  assert.equal((await upload({ "content-type": "application/pdf", "x-file-name": "a.pdf" }, big)).statusCode, 401, "the login is checked before the body");
  assert.equal((await upload({ cookie, "content-type": "application/pdf", "x-file-name": "a.pdf" }, big)).statusCode, 413);
  assert.equal((await upload({ cookie, "content-type": "image/png" }, PNG)).statusCode, 400);
  assert.equal((await upload({ cookie, "content-type": "image/png", "x-file-name": "%E0%A4%A" }, PNG)).statusCode, 400);
  assert.equal((await upload({ cookie, "content-type": "application/zip", "x-file-name": "a.zip" }, Buffer.from("PK\x03\x04"))).statusCode, 415);
  assert.equal(events.filter(([e]) => e === "upload").length, 2);
});

test("DELETE /api/upload/:id removes an upload for a logged-in window, records it and tells nothing of one not there", async () => {
  const { app, events, uploads } = await serve();
  const cookie = "ccrc=ok";
  const remove = (id: string, headers: Record<string, string> = { cookie }) => app.inject({ method: "DELETE", url: `/api/upload/${id}`, headers });
  const files = () => fs.readdirSync(uploads.dir).sort();
  const { id } = await uploads.save(PNG, "a.png", "image/png");
  const outside = path.join(tempDir(), id);
  fs.writeFileSync(outside, "not an upload");
  assert.equal((await remove(id, {})).statusCode, 401);
  for (const bad of [encodeURIComponent(`../${id}`), id.toUpperCase(), `${id}0`, id.slice(1), "0".repeat(64)]) assert.equal((await remove(bad)).statusCode, 400, bad);
  // The router itself refuses a value longer than it takes.
  for (const bad of [encodeURIComponent(outside), "0".repeat(200)]) assert.ok([400, 414].includes((await remove(bad)).statusCode), bad);
  assert.deepEqual(files(), [id, `${id}.json`].sort(), "nothing goes without the login or for a malformed id");
  assert.ok(fs.existsSync(outside));
  assert.equal(events.length, 0);

  const removed = await remove(id);
  assert.deepEqual([removed.statusCode, removed.body], [204, ""]);
  assert.deepEqual(files(), []);
  assert.deepEqual(events, [["upload_removed", { device: "local", kind: "image", size: PNG.length }]]);
  for (const missing of [id, "0".repeat(32)]) {
    const r = await remove(missing);
    assert.deepEqual([r.statusCode, r.body], [204, ""], "an upload not there gets the same answer");
  }
  assert.equal(events.length, 1, "and is not recorded");
});

test("an upload a message is being made from is removed only once the message has it", async (t) => {
  const u = new Uploads(tempDir());
  const { id } = await u.save(PNG, "a.png", "image/png");
  const readFile = fs.promises.readFile;
  t.after(() => {
    fs.promises.readFile = readFile;
  });
  let release = () => {};
  const reading = new Promise<void>((r) => (release = r));
  fs.promises.readFile = (async (file: Parameters<typeof readFile>[0], options?: Parameters<typeof readFile>[1]) => {
    if (file === path.join(u.dir, id)) await reading;
    return readFile(file, options);
  }) as typeof readFile;
  const making = u.blocks([id]);
  assert.equal(await u.forget(id), undefined);
  release();
  assert.equal((await making).length, 1);
  assert.ok(fs.existsSync(path.join(u.dir, id)));
  assert.equal((await u.forget(id))?.size, PNG.length);
  assert.deepEqual(fs.readdirSync(u.dir), []);
});

test("an upload whose window left before the answer is not kept, nor recorded; one whose window stays is", async (t) => {
  const { app, events, uploads } = await serve();
  const save = uploads.save.bind(uploads);
  let saving: Promise<unknown> | undefined;
  uploads.save = (...args: Parameters<typeof save>) => {
    const p = sleep(200).then(() => save(...args));
    saving = p;
    return p;
  };
  await app.listen({ port: 0, host: "127.0.0.1" });
  t.after(() => app.close());
  const port = (app.server.address() as AddressInfo).port;
  const files = () => fs.readdirSync(uploads.dir).sort();

  const sock = net.connect(port, "127.0.0.1");
  sock.on("error", () => {});
  await once(sock, "connect");
  sock.write(`POST /api/upload HTTP/1.1\r\nHost: laptop\r\nCookie: ccrc=ok\r\nContent-Type: image/png\r\nX-File-Name: a.png\r\nContent-Length: ${PNG.length}\r\n\r\n`);
  sock.write(PNG);
  for (const end = Date.now() + 3000; !saving; await sleep(5)) if (Date.now() > end) throw Error("the upload did not reach save");
  await sleep(50);
  sock.destroy();
  await saving;
  for (const end = Date.now() + 1000; files().length && Date.now() < end; ) await sleep(20);
  assert.deepEqual(files(), [], "the body was whole, but the window was gone before the answer");
  assert.equal(events.filter(([e]) => e === "upload").length, 0);

  const r = await fetch(`http://127.0.0.1:${port}/api/upload`, { method: "POST", headers: { cookie: "ccrc=ok", "content-type": "image/png", "x-file-name": "b.png" }, body: PNG });
  assert.equal(r.status, 200);
  const { id } = (await r.json()) as { id: string };
  assert.deepEqual(files(), [id, `${id}.json`].sort());
  assert.deepEqual(events, [["upload", { device: "local", kind: "image", size: PNG.length }]]);
});

test("an upload its window gave up is deleted by the key it came with, whether its answer had gone or not", async (t) => {
  const { app, events, uploads } = await serve();
  const files = () => fs.readdirSync(uploads.dir).sort();
  const K = (n: number) => String(n).repeat(32);
  const post = (key?: string) =>
    app.inject({ method: "POST", url: "/api/upload", headers: { cookie: "ccrc=ok", "content-type": "image/png", "x-file-name": "a.png", ...(key ? { "x-upload-key": key } : {}) }, payload: PNG });
  const drop = (key: string, cookie = "ccrc=ok") => app.inject({ method: "DELETE", url: `/api/upload/key/${key}`, headers: { cookie } });

  // Answered, then given up before the window read the answer.
  const answered = await post(K(1));
  assert.equal(answered.statusCode, 200);
  assert.deepEqual(files().length, 2);
  assert.equal((await drop(K(1), "")).statusCode, 401);
  assert.deepEqual([(await drop(K(1))).statusCode, files()], [204, []]);
  assert.deepEqual(events.map(([e]) => e), ["upload", "upload_removed"]);
  assert.equal((await drop(K(1))).statusCode, 204, "again, the same answer");
  assert.equal(events.length, 2, "and nothing more recorded");

  // Given up while it was being saved: it is not kept, nor recorded.
  const save = uploads.save.bind(uploads);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  uploads.save = async (...args: Parameters<typeof save>) => {
    await held;
    return save(...args);
  };
  t.after(() => {
    uploads.save = save;
  });
  const saving = post(K(2));
  await sleep(50);
  assert.equal((await drop(K(2))).statusCode, 204);
  release();
  assert.equal((await saving).statusCode, 204);
  assert.deepEqual(files(), []);
  assert.equal(events.length, 2);
  uploads.save = save;

  // A key no upload came with, or one of another shape.
  assert.equal((await drop(K(3))).statusCode, 204);
  for (const bad of ["A".repeat(32), K(4).slice(1), `${K(4)}0`]) assert.equal((await drop(bad)).statusCode, 400, bad);
  // Without a key, or with one of another shape, an upload is kept as before.
  const plain = await post();
  const odd = await post("not-a-key");
  assert.deepEqual([plain.statusCode, odd.statusCode], [200, 200]);
  assert.equal(files().length, 4);
});

test("an upload not saved whole leaves no file and answers a code, not what the system said", async (t) => {
  const { app, events, uploads } = await serve();
  const writeFile = fs.promises.writeFile;
  t.after(() => {
    fs.promises.writeFile = writeFile;
  });
  // The nth write fails with code, after writing part of what it was given.
  const failAt = (nth: number, code: string) => {
    let n = 0;
    fs.promises.writeFile = (async (file: Parameters<typeof writeFile>[0], data: Buffer | string, options?: Parameters<typeof writeFile>[2]) => {
      if (++n < nth) return writeFile(file, data, options);
      await writeFile(file, data.slice(0, 4), options);
      throw Object.assign(Error(`${code}: what the system said, write`), { code });
    }) as typeof writeFile;
  };
  const upload = () => app.inject({ method: "POST", url: "/api/upload", headers: { cookie: "ccrc=ok", "content-type": "image/png", "x-file-name": "a.png" }, payload: PNG });
  for (const [nth, code, status, error] of [
    [1, "ENOSPC", 507, "no_space"],
    [2, "EDQUOT", 507, "no_space"],
    [1, "EFBIG", 500, "failed"],
    [2, "EACCES", 500, "failed"],
  ] as const) {
    failAt(nth, code);
    const r = await upload();
    assert.deepEqual([r.statusCode, r.json()], [status, { error }], `${code} on write ${nth}`);
    assert.deepEqual(fs.readdirSync(uploads.dir), [], `${code} on write ${nth} leaves nothing`);
  }
  assert.equal(events.length, 0);
  fs.promises.writeFile = writeFile;
  assert.equal((await upload()).statusCode, 200);
});

test("other routes keep the small JSON body limit", async () => {
  const { app } = await serve();
  const echo = (payload: unknown) => app.inject({ method: "POST", url: "/api/echo", payload: payload as Record<string, unknown> });
  assert.deepEqual((await echo({ a: 1 })).json(), { a: 1 });
  assert.equal((await echo({ a: "x".repeat(300 * 1024) })).statusCode, 413);
});
