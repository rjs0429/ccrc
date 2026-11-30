import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { DeviceGate } from "../devices.ts";
import { VIEW_PREFIX } from "../protocol.ts";
import { MAX_BINARY_BYTES, ReadError, inside, isSecretPath, kindOf, readFailure, scopedPath, viewType, type ReadErrorCode } from "../sessions/file-read.ts";
import type { Access, ReadFile } from "./files.ts";
import { rawHeaders } from "./raw.ts";
import { sentRef, type SentScope, type SentServer } from "./sent.ts";
import type { RouteDeps } from "./types.ts";

const STATUS: Record<ReadErrorCode, number> = { invalid: 400, not_found: 404, denied: 403, too_large: 413, failed: 502 };
const IDLE_MS = 10 * 60_000;
const MAX_MS = 2 * 3600_000;
const KEYS_MAX = 64;
const LOGGED_PATH_MAX = 1024;
const ASSETS_LOG_MS = 10_000;
const COMPRESS_MIN = 1024;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/;
const SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// Runs first in a page shown in the app's frame: links leave the page only through the app, which opens them over it
// (a file of this machine) or in a new window (the web); a #fragment scrolls in place unless the page handles it.
// Loads the page's policy blocked are counted for the app. In a window of its own the page is left alone.
export const LINK_SCRIPT = `(()=>{if(parent===self)return;
const P=(location.pathname.match(/^\\/api\\/view\\/[^/]+/)||[""])[0],page=location.href.split("#")[0],send=m=>parent.postMessage(m,"*");
const dec=s=>{try{return decodeURIComponent(s)}catch{return s}};
const jump=id=>{const el=id&&(document.getElementById(id)||document.getElementsByName(id)[0]);if(el)el.scrollIntoView();else if(!id||id.toLowerCase()==="top")scrollTo(0,0)};
let hash;
addEventListener("click",e=>{const a=e.target instanceof Element?e.target.closest("a,area"):null;if(!a||e.button!==0||a.hasAttribute("download"))return;
const raw=a.getAttribute("href")??a.getAttributeNS("http://www.w3.org/1999/xlink","href");if(raw===null)return;
let u;try{u=new URL(raw,document.baseURI)}catch{return}if(u.protocol==="javascript:")return;
if(u.href.split("#")[0]===page){if(u.hash||raw.startsWith("#"))hash={e,id:dec(u.hash.slice(1))};else e.preventDefault();return}
e.preventDefault();
if(u.origin===location.origin)send({ccrc:"link",path:dec(u.pathname.startsWith(P+"/")?u.pathname.slice(P.length):u.pathname),hash:u.hash});
else if(u.protocol==="file:")send({ccrc:"link",path:dec(u.pathname),hash:u.hash});
else if(/^(https?|mailto|tel):$/.test(u.protocol))send({ccrc:"link",web:u.href})},true);
addEventListener("click",e=>{const h=hash;hash=undefined;if(!h||h.e!==e||e.defaultPrevented)return;e.preventDefault();jump(h.id)});
let n=0,timer=0;const seen=new Set(),hosts=new Set();
addEventListener("securitypolicyviolation",e=>{const u=e.blockedURI||"";if(!/^(https?|wss?):/i.test(u)||u.startsWith(location.origin+"/")||seen.has(u))return;
seen.add(u);n++;try{hosts.add(new URL(u).host)}catch{}clearTimeout(timer);timer=setTimeout(()=>send({ccrc:"blocked",n,hosts:[...hosts].slice(0,5)}),150)});
})()`;

const TAG = Buffer.from(`<script>${LINK_SCRIPT}</script>`);
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

// The page with the link script put in right after <head>, else after the doctype, else at the start (after a BOM),
// and the charset it declares, which the header then names since the script moves its <meta> on. A UTF-16 page is
// left as it is.
export function withLinkScript(page: Buffer): { body: Buffer; charset?: string } {
  if ((page[0] === 0xfe && page[1] === 0xff) || (page[0] === 0xff && page[1] === 0xfe)) return { body: page };
  const bom = page.subarray(0, 3).equals(UTF8_BOM) ? 3 : 0;
  const text = page.toString("latin1");
  const declared = /<meta\b[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]{1,40})/i.exec(text.slice(0, 4096))?.[1];
  const at = /<head(?:\s[^>]*)?>/i.exec(text) ?? /<!doctype[^>]*>/i.exec(text);
  const i = Math.max(bom, at ? at.index + at[0].length : 0);
  return { body: Buffer.concat([page.subarray(0, i), TAG, page.subarray(i)]), charset: bom ? "utf-8" : (declared?.toLowerCase() ?? "utf-8") };
}

// The page may load only what lies under its own key, and with `external` also scripts, styles, pictures, fonts and
// media from the web; it never connects elsewhere, submits forms or frames anywhere but the app.
export function viewCsp(origin: string, key: string, external: boolean): string {
  const own = `${origin}${VIEW_PREFIX}${key}/`;
  const allowed = `${own} 'unsafe-inline' 'unsafe-eval' data: blob:`;
  const web = external ? ["script-src", "style-src", "img-src", "font-src", "media-src"].map((d) => `; ${d} ${allowed} https:`).join("") : "";
  return `sandbox ${SANDBOX}; default-src ${allowed}${web}; frame-ancestors ${origin}; base-uri 'none'; form-action 'none'`;
}

// The origin the phone opened the app at: the host tailscale serve passed on, else the request's own.
export function viewOrigin(req: FastifyRequest): string | undefined {
  const host = String([req.headers["x-forwarded-host"]].flat()[0] || req.headers.host || "");
  if (!HOST.test(host)) return undefined;
  const forwarded = String([req.headers["x-forwarded-proto"]].flat()[0] ?? "").split(",")[0].trim().toLowerCase();
  const proto = forwarded === "https" || forwarded === "http" ? forwarded : DeviceGate.direct(req.socket.remoteAddress, req.headers["x-forwarded-for"]) ? "http" : "https";
  return `${proto}://${host}`;
}

// A path in a view URL, each segment decoded; dot segments, empty ones and segments holding a slash or NUL are not
// paths. A trailing slash asks for the folder's index.html.
export function viewPath(rest: string): { abs: string; folder: boolean } | undefined {
  if (!rest.startsWith("/")) return undefined;
  const segs = rest.slice(1).split("/");
  const folder = segs.length > 1 && segs.at(-1) === "";
  if (folder) segs.pop();
  const out: string[] = [];
  for (const s of segs) {
    let d: string;
    try {
      d = decodeURIComponent(s);
    } catch {
      return undefined;
    }
    if (!d || d === "." || d === ".." || d.includes("/") || d.includes("\0")) return undefined;
    out.push(d);
  }
  return out.length ? { abs: `/${out.join("/")}`, folder } : undefined;
}

export const viewUrl = (key: string, abs: string): string => `${VIEW_PREFIX}${key}${abs.split("/").map(encodeURIComponent).join("/")}`;

interface ViewKey {
  sessionId: string;
  // Where the session started when the key was made; its additional folders and the file roots are read at each use.
  start: string;
  sent?: SentScope;
  device: string;
  lease: string;
  external: boolean;
  doc: string;
  made: number;
  used: number;
  assets: number;
  logging?: NodeJS.Timeout;
}

export interface ViewDeps {
  sent: SentServer;
  readFile: ReadFile;
  // Where a key's pages may read now.
  access: (k: { sessionId: string; start: string; sent?: SentScope }) => Access;
}

const alive = (k: ViewKey, now: number) => now - k.used < IDLE_MS && now - k.made < MAX_MS;

// An HTML page opens in the app's frame from /api/view/<key>/<its path>: a key the phone asks for (POST .../file/view)
// for one session, device and login, which reads within that session's folders, the file roots, and the folder of a
// file Claude sent. It lasts while it is used, up to two hours, and needs no cookie; the device check has run.
export async function registerView(app: FastifyInstance, d: RouteDeps, v: ViewDeps): Promise<void> {
  const keys = new Map<string, ViewKey>();
  const prune = (now: number) => {
    for (const [id, k] of keys) if (!alive(k, now)) keys.delete(id);
    while (keys.size >= KEYS_MAX) keys.delete(keys.keys().next().value!);
  };
  const audit = (req: FastifyRequest, k: ViewKey | undefined, p: string | undefined, outcome: string, extra: Record<string, unknown> = {}) =>
    d.audit.log("file_read", {
      device: req.device,
      ...(k ? { sessionId: k.sessionId } : {}),
      ...(p ? { path: p.slice(0, LOGGED_PATH_MAX) } : {}),
      outcome,
      view: true,
      ...(k?.sent ? { sent: true } : {}),
      ...extra,
    });
  // What a page loads is counted, and logged as one line a little after it stops.
  const counted = (req: FastifyRequest, k: ViewKey) => {
    k.assets++;
    if (k.logging) return;
    k.logging = setTimeout(() => {
      k.logging = undefined;
      audit(req, k, k.doc, "ok", { assets: k.assets });
      k.assets = 0;
    }, ASSETS_LOG_MS);
    k.logging.unref();
  };

  app.post<{ Params: { id: string }; Body: { path?: unknown; sent?: unknown; within?: unknown; external?: unknown; renew?: unknown } }>(
    "/api/sessions/:id/file/view",
    { preHandler: d.requireAuth },
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const b = req.body ?? {};
      const lease = d.leases.current();
      if (!lease) return reply.code(401).send({ error: "unauthorized" });
      const now = Date.now();
      if (b.renew !== undefined) {
        const id = typeof b.renew === "string" ? b.renew : "";
        const k = keys.get(id);
        if (!k || !alive(k, now) || k.sessionId !== req.params.id || k.device !== req.device || k.lease !== lease.tokenHash) return reply.code(404).send({ error: "expired" });
        k.used = now;
        return { key: id, expiresInMs: IDLE_MS };
      }
      if (b.external !== undefined && typeof b.external !== "boolean") return reply.code(400).send({ error: "invalid" });
      const sent = b.sent === undefined ? undefined : sentRef(b.sent);
      const within = b.within === undefined || b.sent !== undefined ? undefined : sentRef(b.within);
      const p = b.sent === undefined && typeof b.path === "string" && path.isAbsolute(b.path) && !b.path.includes("\0") ? path.resolve(b.path) : undefined;
      if ((b.sent !== undefined && !sent) || (b.within !== undefined && !within && b.sent === undefined) || (!sent && !p)) return reply.code(400).send({ error: "invalid" });
      let start: string;
      try {
        start = (await d.manager.fileAccess(req.params.id)).start;
      } catch {
        return reply.code(404).send({ error: "unknown_session" });
      }
      const ref = sent ?? within;
      const scope = ref ? await v.sent.scope(req.params.id, ref) : undefined;
      if (ref && !scope) return reply.code(404).send({ error: "not_found" });
      const doc = sent ? scope!.path : p!;
      if (kindOf(doc) !== "html") return reply.code(400).send({ error: "invalid" });
      const a = v.access({ sessionId: req.params.id, start, sent: scope });
      try {
        if (isSecretPath(doc)) throw new ReadError("denied");
        if (isSecretPath(await scopedPath(doc, a.roots, a.files))) throw new ReadError("denied");
      } catch (e) {
        const err = readFailure(e);
        audit(req, undefined, doc, err.code, { sessionId: req.params.id });
        return reply.code(STATUS[err.code]).send({ error: err.code });
      }
      prune(now);
      const id = randomBytes(32).toString("base64url");
      keys.set(id, { sessionId: req.params.id, start, ...(scope ? { sent: scope } : {}), device: req.device, lease: lease.tokenHash, external: b.external === true, doc, made: now, used: now, assets: 0 });
      return { url: viewUrl(id, doc), key: id, expiresInMs: IDLE_MS };
    },
  );

  app.get<{ Params: { key: string } }>(`${VIEW_PREFIX}:key/*`, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = Date.now();
    const k = keys.get(req.params.key);
    const lease = d.leases.current();
    if (!KEY.test(req.params.key) || !k || !alive(k, now) || k.device !== req.device || lease?.tokenHash !== k.lease) {
      if (k && !alive(k, now)) keys.delete(req.params.key);
      audit(req, k, undefined, k && !alive(k, now) ? "ticket_expired" : "ticket_invalid");
      return reply.code(401).send({ error: "unauthorized" });
    }
    if (d.passkeys?.due(lease, req.device)) return reply.code(401).send({ error: "passkey_required" });
    const origin = viewOrigin(req);
    const rest = req.url.slice(VIEW_PREFIX.length + req.params.key.length).split(/[?#]/)[0];
    const asked = viewPath(rest);
    if (!origin || !asked) return reply.code(400).send({ error: "invalid" });
    k.used = now;
    let abs = asked.abs;
    const a = v.access(k);
    try {
      if (isSecretPath(abs)) throw new ReadError("denied");
      const st = await fs.promises.stat(abs).catch(() => undefined);
      if (st?.isDirectory()) {
        await scopedPath(abs, a.roots, a.files, true);
        if (!asked.folder) return reply.code(302).header("Location", `${path.basename(abs)}/`).send();
        abs = path.join(abs, "index.html");
      } else if (asked.folder) throw new ReadError("not_found");
      const real = await scopedPath(abs, a.roots, a.files);
      if (isSecretPath(real)) throw new ReadError("denied");
      if ((await fs.promises.stat(real)).size > MAX_BINARY_BYTES) throw new ReadError("too_large");
      const type = viewType(abs);
      const read = await v.readFile(a, abs, MAX_BINARY_BYTES, true);
      const html = type === "text/html";
      if (html) audit(req, k, abs, "ok", { via: read.via, ...(k.external ? { external: true } : {}) });
      else counted(req, k);
      if (type === "application/octet-stream") return rawHeaders(reply, path.basename(abs), type, true).send(read.data);
      const page = html ? withLinkScript(read.data) : { body: read.data, charset: undefined };
      reply
        .header("Content-Security-Policy", viewCsp(origin, req.params.key, k.external))
        .header("Access-Control-Allow-Origin", "*")
        .header("X-DNS-Prefetch-Control", "off")
        .type(page.charset ? `${type}; charset=${page.charset}` : type);
      return send(req, reply, page.body, /^(text\/|application\/(json|javascript)|image\/svg)/.test(type));
    } catch (e) {
      // A path outside the folders is refused whether or not it exists.
      let code = readFailure(e).code;
      if (code === "not_found" && !a.roots.some((r) => inside(abs, r) || abs === r) && !a.files.includes(abs)) code = "denied";
      audit(req, k, abs, code);
      return reply.code(STATUS[code]).send({ error: code });
    }
  });
}

// Text goes compressed to a browser that takes it.
async function send(req: FastifyRequest, reply: FastifyReply, body: Buffer, text: boolean): Promise<FastifyReply> {
  const accepts = String(req.headers["accept-encoding"] ?? "")
    .split(",")
    .map((p) => p.trim().split(";"))
    .filter(([, q]) => !/^\s*q=0(\.0*)?\s*$/.test(q ?? ""))
    .map(([name]) => name.trim().toLowerCase());
  const encoding = !text || body.length < COMPRESS_MIN ? undefined : accepts.includes("br") ? "br" : accepts.includes("gzip") ? "gzip" : undefined;
  if (text) reply.header("Vary", "Accept-Encoding");
  if (!encoding) return reply.send(body);
  const packed = encoding === "br" ? await brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length } }) : await gzip(body);
  return reply.header("Content-Encoding", encoding).send(packed);
}
