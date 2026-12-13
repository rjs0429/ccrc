import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { DeviceGate } from "../devices.ts";
import { wideFolder } from "../file-roots.ts";
import { PLACES, noAccessOf, placeLog, refuseAccess, samePlace, stepUpOpens, type Access, type Place, type ScopeParts } from "../file-scope.ts";
import { VIEW_PREFIX, VIEW_SANDBOX } from "../protocol.ts";
import {
  LOGGED_PATH_MAX,
  MAX_BINARY_BYTES,
  READ_STATUS,
  ReadError,
  inside,
  isSecretPath,
  kindOf,
  lexicallyWithin,
  readFailure,
  scopedPath,
  tooDeep,
  viewType,
} from "../sessions/file-read.ts";
import { PathSlow, fsOn, realOf } from "../sessions/folder-state.ts";
import type { ReadFile } from "./files.ts";
import { stepUpReply } from "./passkeys.ts";
import { rawHeaders } from "./raw.ts";
import { sentRef, type SentScope, type SentServer } from "./sent.ts";
import type { RouteDeps } from "./types.ts";

const IDLE_MS = 10 * 60_000;
const MAX_MS = 2 * 3600_000;
const KEYS_MAX = 64;
const ASSETS_LOG_MS = 10_000;
const COMPRESS_MIN = 1024;
// Where in a page the link script looks for <head> and the doctype; past it the script goes first.
const HEAD_SCAN = 64 * 1024;
// How many of one key's files are read at once; the others wait their turn.
const READS_AT_ONCE = 4;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/;
// The name of the frame a page opened in a window of its own is shown in; the link script leaves its links alone.
const WINDOW_FRAME = "ccrc-window";
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

// Where a key's page may read, within what its session may: its own folder and below, by its path and its real path,
// unless that folder holds the home folder, and the page itself.
export interface PageScope {
  folders: string[];
  files: string[];
}

// Runs first in a page in the app's frame, given its scope: links leave only through the app, and a #fragment moves in
// place with no history step unless the page handles it. It tells the app the page shown, where it is scrolled, the
// blocked loads "Load" would let in, and the loads that failed from outside the page's folder: those while it loads by
// its load, later ones at once. Unless the user moved it first, a page is put where the app says it was left, or else,
// still at its top at its load, at its #fragment; a page that started with no size is put there once it has one.
export const LINK_SCRIPT = `(S=>{if(parent===self||name===${JSON.stringify(WINDOW_FRAME)})return;
const up=parent,P=(location.pathname.match(/^\\/api\\/view\\/[^/]+/)||[""])[0],page=location.href.split("#")[0],send=m=>up.postMessage(m,"*");
const dec=s=>{try{return decodeURIComponent(s)}catch{return s}};
const own=u=>u.origin===location.origin&&u.pathname.startsWith(P+"/")?dec(u.pathname.slice(P.length)):undefined;
const shown=()=>send({ccrc:"page",path:own(location)});
if(document.readyState==="loading")addEventListener("DOMContentLoaded",shown);else shown();
addEventListener("pageshow",e=>{if(e.persisted)shown()});
let hash;
addEventListener("click",e=>{const a=e.target instanceof Element?e.target.closest("a,area"):null;if(!a||e.button!==0||a.hasAttribute("download"))return;
const raw=a.getAttribute("href")??a.getAttributeNS("http://www.w3.org/1999/xlink","href");if(raw===null)return;
let u;try{u=new URL(raw,document.baseURI)}catch{return}if(u.protocol==="javascript:")return;
if(u.href.split("#")[0]===page){if(u.hash||raw.startsWith("#"))hash={e,u};else e.preventDefault();return}
e.preventDefault();const p=own(u);
if(p!==undefined)send({ccrc:"link",path:p,hash:u.hash});
else if(u.origin===location.origin||u.protocol==="file:")send({ccrc:"link",path:dec(u.pathname),hash:u.hash});
else if(/^(https?|mailto|tel):$/.test(u.protocol))send({ccrc:"link",web:u.href})},true);
addEventListener("click",e=>{const h=hash;hash=undefined;if(!h||h.e!==e||e.defaultPrevented)return;e.preventDefault();location.replace(h.u.href)});
let still=true,goal;for(const t of["pointerdown","wheel","keydown"])addEventListener(t,()=>{still=false},{capture:true,passive:true});
const at=f=>document.getElementById(f)||[...document.getElementsByName(f)].find(e=>e.localName==="a");
const place=()=>{if(goal!==undefined){if(still)scrollTo(scrollX,goal);return}const f=location.hash.slice(1),el=still&&innerWidth&&innerHeight&&f&&(at(f)||at(dec(f)));if(el)el.scrollIntoView()};
const fit=()=>{if(innerWidth&&innerHeight){removeEventListener("resize",fit);place()}};
if(!innerWidth||!innerHeight)addEventListener("resize",fit);
addEventListener("scroll",()=>send({ccrc:"scroll",y:scrollY}),{passive:true});
addEventListener("message",e=>{const m=e.data;if(e.source!==up||!m||m.ccrc!=="at"||typeof m.y!=="number")return;goal=m.y;place()});
let n=0,out=0,timer=0,loaded=false;const seen=new Set(),hosts=new Set();
const report=()=>{clearTimeout(timer);timer=0;send({ccrc:"blocked",n,hosts:[...hosts].slice(0,5),out})};
const tell=()=>{if(loaded)timer||=setTimeout(report);else{clearTimeout(timer);timer=setTimeout(report,150)}};
addEventListener("load",()=>{loaded=true;if(timer)report();if(goal!==undefined||!scrollX&&!scrollY)place()});
addEventListener("securitypolicyviolation",e=>{const u=e.blockedURI||"";if(!/^(script|style|img|font|media)-src/.test(e.effectiveDirective||"")||!/^https:/i.test(u)||seen.has(u))return;
seen.add(u);n++;try{hosts.add(new URL(u).host)}catch{}tell()});
addEventListener("error",e=>{const t=e.target,s=t instanceof Element?t.currentSrc||t.src||t.href:"";if(typeof s!=="string"||!s||seen.has(s))return;
let u;try{u=new URL(s)}catch{return}const p=own(u);if(p===undefined||S.files.includes(p)||S.folders.some(f=>p.startsWith(f+"/")))return;
seen.add(s);out++;tell()},true);
})`;

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

// The script tag for a page of this scope, in ASCII only, as the page's bytes may be in another charset.
function linkTag(scope: PageScope): Buffer {
  const arg = JSON.stringify(scope).replace(/[^\x20-\x7e]|</g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return Buffer.from(`<script>${LINK_SCRIPT}(${arg})</script>`, "latin1");
}

// The end of the first tag that `start` finds in text, or undefined.
function tagEnd(text: string, start: RegExp): number | undefined {
  const m = start.exec(text);
  if (!m) return undefined;
  const end = text.indexOf(">", m.index);
  return end < 0 ? undefined : end + 1;
}

// The page with the link script put in right after <head>, else after the doctype, else at the start (after a BOM),
// and the charset it declares, which the header then names since the script moves its <meta> on. Only the page's
// first bytes are searched. A UTF-16 page is left as it is.
export function withLinkScript(page: Buffer, scope: PageScope): { body: Buffer; charset?: string } {
  if ((page[0] === 0xfe && page[1] === 0xff) || (page[0] === 0xff && page[1] === 0xfe)) return { body: page };
  const bom = page.subarray(0, 3).equals(UTF8_BOM) ? 3 : 0;
  const head = page.subarray(0, HEAD_SCAN).toString("latin1");
  const declared = /<meta\b[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]{1,40})/i.exec(head.slice(0, 4096))?.[1];
  const i = Math.max(bom, tagEnd(head, /<head[\s>]/i) ?? tagEnd(head, /<!doctype[\s>]/i) ?? 0);
  return { body: Buffer.concat([page.subarray(0, i), linkTag(scope), page.subarray(i)]), charset: bom ? "utf-8" : (declared?.toLowerCase() ?? "utf-8") };
}

// The page may load only what lies under its own key, and with `external` also scripts, styles, pictures, fonts and
// media from the web; it never connects elsewhere, submits forms or frames anywhere but the app. Without `scripts`
// (a file opened in a window of its own) nothing in it runs.
export function viewCsp(origin: string, key: string, external: boolean, scripts = true): string {
  const own = `${origin}${VIEW_PREFIX}${key}/`;
  const allowed = `${own} 'unsafe-inline' 'unsafe-eval' data: blob:`;
  const web = external ? ["script-src", "style-src", "img-src", "font-src", "media-src"].map((d) => `; ${d} ${allowed} https:`).join("") : "";
  return `sandbox${scripts ? ` ${VIEW_SANDBOX}` : ""}; default-src ${allowed}${web}; frame-ancestors ${origin}; base-uri 'none'; form-action 'none'`;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// A page opened in a window of its own: shown in a frame, under the same sandbox, of a page of the app's origin that
// runs nothing, so the frame's policy (frame-src) holds there too and the page goes nowhere else by itself.
export function windowPage(origin: string, key: string, src: string, title: string): { csp: string; body: string } {
  return {
    csp: `default-src 'none'; style-src 'unsafe-inline'; frame-src ${origin}${VIEW_PREFIX}${key}/; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    body:
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>` +
      `<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style></head>` +
      `<body><iframe src="${escapeHtml(src)}" name="${WINDOW_FRAME}" sandbox="${VIEW_SANDBOX}" referrerpolicy="no-referrer"></iframe></body></html>`,
  };
}

const ERROR_WORDS: Record<string, string> = {
  unauthorized: "This view has ended. Open the page again in ccrc.",
  passkey_required: "Confirm the login with your passkey in ccrc first.",
  not_found: "There is no such file.",
  denied: "This page may not read that file.",
  too_large: "The file is too large to show (over 10MB).",
  invalid: "That is not a file path.",
  folder_slow: "The session folder isn't responding.",
  path_slow: "The folder isn't responding.",
  too_deep: "The path is too deep to open (over 128 levels).",
};

// What a page's frame or window shows in place of a page that did not come; the app hears why.
export function errorPage(origin: string, code: string): { csp: string; body: string } {
  return {
    csp: `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors ${origin}`,
    body:
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ccrc</title></head>` +
      `<body style="font:15px/1.5 system-ui,sans-serif;margin:24px;color:#555">${ERROR_WORDS[code] ?? "The file could not be read."}` +
      `<script>if(parent!==self)parent.postMessage({ccrc:"error",code:${JSON.stringify(code)}},"*")</script></body></html>`,
  };
}

// The origin the phone opened the app at: the host tailscale serve passed on, else the request's own.
export function viewOrigin(req: FastifyRequest): string | undefined {
  const host = String([req.headers["x-forwarded-host"]].flat()[0] || req.headers.host || "");
  if (!HOST.test(host)) return undefined;
  const forwarded = String([req.headers["x-forwarded-proto"]].flat()[0] ?? "").split(",")[0].trim().toLowerCase();
  const proto = forwarded === "https" || forwarded === "http" ? forwarded : DeviceGate.direct(req.socket.remoteAddress, req.headers["x-forwarded-for"]) ? "http" : "https";
  return `${proto}://${host}`;
}

// Whether the browser asks for a document to show (in a frame or a window), and whether in a window of its own.
function asked(req: FastifyRequest): { document: boolean; window: boolean } {
  const dest = String(req.headers["sec-fetch-dest"] ?? "");
  if (dest) return { document: dest === "document" || dest === "iframe" || dest === "frame", window: dest === "document" };
  return { document: /\btext\/html\b/.test(String(req.headers.accept ?? "")), window: false };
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

// The page's folder, by its path and as the real folders it was when the key was made, unless it is a wide one
// (wideFolder); and the page itself. A path is checked against them as written, so a folder later swapped for a link widens nothing.
async function pageScope(doc: string, real: string): Promise<PageScope> {
  const dir = path.dirname(doc);
  const folders: string[] = [];
  const r = await realOf(dir);
  for (const f of new Set([dir, r === "missing" || r === "slow" ? dir : r, path.dirname(real)])) if (!(await wideFolder(f))) folders.push(f);
  return { folders, files: [real] };
}

// Whether a real path lies in the page's scope; a folder may be one of its folders.
const inPage = (real: string, page: PageScope, folder = false): boolean =>
  page.files.includes(real) || page.folders.some((f) => inside(real, f) || (folder && real === f));

interface ViewKey {
  place: Place;
  // What the place opened when the key was made (keptAccess reads the rest at each use).
  parts: ScopeParts;
  sent?: SentScope;
  page: PageScope;
  device: string;
  lease: string;
  external: boolean;
  doc: string;
  made: number;
  // When the phone last renewed it.
  used: number;
  assets: number;
  logging?: NodeJS.Timeout;
  reading: number;
  waiting: (() => void)[];
}

export interface ViewDeps {
  sent: SentServer;
  readFile: ReadFile;
  // What a place opens; throws for a session not known.
  parts: (place: Place) => Promise<ScopeParts>;
  // Where a key's pages may read now; FolderSlow when the place's folder does not answer.
  access: (k: { place: Place; parts: ScopeParts; device: string; sent?: SentScope }) => Promise<Access>;
}

const alive = (k: ViewKey, now: number) => now - k.used < IDLE_MS && now - k.made < MAX_MS;

// A turn to read one of the key's files: right away while fewer than READS_AT_ONCE are being read, else when one ends.
async function turn(k: ViewKey): Promise<void> {
  if (k.reading < READS_AT_ONCE) {
    k.reading++;
    return;
  }
  await new Promise<void>((r) => k.waiting.push(r));
}

function done(k: ViewKey): void {
  const next = k.waiting.shift();
  if (next) next();
  else k.reading--;
}

// An HTML page opens in the app's frame from /api/view/<key>/<its path>: a key the phone asks for (POST .../file/view)
// for one session (or home), device and login, which reads in the page's folder within what that place opens. It lasts
// while the phone renews it, up to two hours, until the phone gives it up; it needs no cookie, the device check has run.
export async function registerView(app: FastifyInstance, d: RouteDeps, v: ViewDeps): Promise<void> {
  const keys = new Map<string, ViewKey>();
  const prune = (now: number) => {
    for (const [id, k] of keys) if (!alive(k, now)) keys.delete(id);
    while (keys.size >= KEYS_MAX) keys.delete(keys.keys().next().value!);
  };
  const audit = (req: FastifyRequest, k: ViewKey | undefined, p: string | undefined, outcome: string, extra: Record<string, unknown> = {}) =>
    d.audit.log("file_read", {
      device: req.device,
      ...(k ? placeLog(k.place) : {}),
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
  // A refusal; a document gets a page saying so, which tells the app's frame why.
  const refuse = (req: FastifyRequest, reply: FastifyReply, code: string, status = READ_STATUS[code as keyof typeof READ_STATUS] ?? 401) => {
    const origin = viewOrigin(req);
    if (!origin || !asked(req).document) return reply.code(status).send({ error: code });
    const page = errorPage(origin, code);
    return reply.code(status).header("Content-Security-Policy", page.csp).type("text/html; charset=utf-8").send(page.body);
  };

  for (const [prefix, placeOf] of PLACES) {
    app.post<{ Body: { path?: unknown; sent?: unknown; within?: unknown; external?: unknown; renew?: unknown; revoke?: unknown } }>(`${prefix}/file/view`, { preHandler: d.requireAuth }, async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const b = req.body ?? {};
      const place = placeOf(req);
      const lease = d.leases.current();
      if (!lease) return reply.code(401).send({ error: "unauthorized" });
      const now = Date.now();
      const own = (id: unknown) => {
        const k = typeof id === "string" ? keys.get(id) : undefined;
        return k && samePlace(k.place, place) && k.device === req.device && k.lease === lease.tokenHash ? k : undefined;
      };
      if (b.renew !== undefined) {
        const k = own(b.renew);
        if (!k || !alive(k, now)) return reply.code(404).send({ error: "expired" });
        k.used = now;
        return { key: b.renew, expiresInMs: IDLE_MS };
      }
      if (b.revoke !== undefined) {
        if (own(b.revoke)) keys.delete(b.revoke as string);
        return { ok: true };
      }
      if (b.external !== undefined && typeof b.external !== "boolean") return reply.code(400).send({ error: "invalid" });
      const session = "session" in place ? place.session : undefined;
      if (!session && (b.sent !== undefined || b.within !== undefined)) return reply.code(400).send({ error: "invalid" });
      const sent = b.sent === undefined ? undefined : sentRef(b.sent);
      const within = b.within === undefined || b.sent !== undefined ? undefined : sentRef(b.within);
      const p = b.sent === undefined && typeof b.path === "string" && path.isAbsolute(b.path) && !b.path.includes("\0") ? path.resolve(b.path) : undefined;
      const badSent = b.sent !== undefined && !sent;
      const badWithin = b.sent === undefined && b.within !== undefined && !within;
      if (badSent || badWithin || (!sent && !p)) return reply.code(400).send({ error: "invalid" });
      if (p && tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      let parts: ScopeParts;
      try {
        parts = await v.parts(place);
      } catch (e) {
        return refuseAccess(reply, noAccessOf(e));
      }
      const ref = sent ?? within;
      let scope: SentScope | undefined;
      try {
        scope = ref && session ? await v.sent.scope(session, ref) : undefined;
      } catch (e) {
        return refuseAccess(reply, noAccessOf(e));
      }
      if (ref && !scope) return reply.code(404).send({ error: "not_found" });
      const doc = sent ? scope!.path : p!;
      if (kindOf(doc) !== "html") return reply.code(400).send({ error: "invalid" });
      let a: Access;
      try {
        a = await v.access({ place, parts, device: req.device, sent: scope });
      } catch (e) {
        return refuseAccess(reply, noAccessOf(e));
      }
      let real: string;
      try {
        if (isSecretPath(doc)) throw new ReadError("denied");
        real = await scopedPath(doc, a.roots, a.files);
        if (isSecretPath(real)) throw new ReadError("denied");
      } catch (e) {
        let code = readFailure(e).code;
        // A page outside the folders is refused whether or not it exists.
        if (code === "not_found" && !lexicallyWithin(doc, a.roots, a.files)) code = "denied";
        audit(req, undefined, doc, code, placeLog(place));
        if (code === "denied" && stepUpOpens(a, doc)) return stepUpReply(d, reply);
        return reply.code(READ_STATUS[code]).send({ error: code });
      }
      prune(now);
      const id = randomBytes(32).toString("base64url");
      const page = await pageScope(doc, real);
      keys.set(id, {
        place,
        parts,
        ...(scope ? { sent: scope } : {}),
        page,
        device: req.device,
        lease: lease.tokenHash,
        external: b.external === true,
        doc,
        made: now,
        used: now,
        assets: 0,
        reading: 0,
        waiting: [],
      });
      return { url: viewUrl(id, doc), key: id, expiresInMs: IDLE_MS };
    });
  }

  app.get<{ Params: { key: string } }>(`${VIEW_PREFIX}:key/*`, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const now = Date.now();
    const k = keys.get(req.params.key);
    const lease = d.leases.current();
    if (!KEY.test(req.params.key) || !k || !alive(k, now) || k.device !== req.device || lease?.tokenHash !== k.lease) {
      if (k && !alive(k, now)) keys.delete(req.params.key);
      audit(req, k, undefined, k && !alive(k, now) ? "ticket_expired" : "ticket_invalid");
      return refuse(req, reply, "unauthorized", 401);
    }
    if (d.passkeys?.due(lease, req.device)) return refuse(req, reply, "passkey_required", 401);
    const origin = viewOrigin(req);
    const rest = req.url.slice(VIEW_PREFIX.length + req.params.key.length).split(/[?#]/)[0];
    const wanted = viewPath(rest);
    if (!origin || !wanted) return refuse(req, reply, "invalid");
    if (tooDeep(wanted.abs)) return refuse(req, reply, "too_deep");
    const mode = asked(req);
    let abs = wanted.abs;
    let a: Access;
    try {
      a = await v.access(k);
    } catch (e) {
      const why = noAccessOf(e);
      audit(req, k, abs, why);
      return refuse(req, reply, why, why === "unknown_session" ? 404 : 503);
    }
    try {
      if (isSecretPath(abs)) throw new ReadError("denied");
      const st = await fsOn.stat(abs).catch((e: unknown) => {
        if (e instanceof PathSlow) throw e;
        return undefined;
      });
      if (st?.isDirectory()) {
        if (!inPage(await scopedPath(abs, a.roots, a.files, true), k.page, true)) throw new ReadError("denied");
        if (!wanted.folder) return reply.code(302).header("Location", `${encodeURIComponent(path.basename(abs))}/`).send();
        abs = path.join(abs, "index.html");
      } else if (wanted.folder) throw new ReadError("not_found");
      const real = await scopedPath(abs, a.roots, a.files);
      if (!inPage(real, k.page)) throw new ReadError("denied");
      if (isSecretPath(real)) throw new ReadError("denied");
      if ((await fsOn.stat(real)).size > MAX_BINARY_BYTES) throw new ReadError("too_large");
      const type = viewType(abs);
      const html = type === "text/html";
      if (html && mode.window) {
        const w = windowPage(origin, req.params.key, req.url, path.basename(abs));
        return reply.header("Content-Security-Policy", w.csp).type("text/html; charset=utf-8").send(w.body);
      }
      await turn(k);
      try {
        const read = await v.readFile({ ...a, page: (r) => inPage(r, k.page) }, abs, MAX_BINARY_BYTES, true);
        if (html) audit(req, k, abs, "ok", { via: read.via, ...(k.external ? { external: true } : {}) });
        else counted(req, k);
        if (type === "application/octet-stream") return rawHeaders(reply, path.basename(abs), type, true).send(read.data);
        const page = html ? withLinkScript(read.data, k.page) : { body: read.data, charset: undefined };
        reply
          .header("Content-Security-Policy", viewCsp(origin, req.params.key, k.external, !mode.window))
          .header("X-DNS-Prefetch-Control", "off")
          .type(page.charset ? `${type}; charset=${page.charset}` : type);
        // The page's own requests come from an opaque origin.
        if (req.headers.origin === "null") reply.header("Access-Control-Allow-Origin", "*");
        return await send(req, reply, page.body, /^(text\/|application\/(json|javascript)|image\/svg)/.test(type));
      } finally {
        done(k);
      }
    } catch (e) {
      let code = readFailure(e).code;
      // A path outside the page's folders is refused whether or not it exists.
      if (code === "not_found" && !(lexicallyWithin(abs, a.roots, a.files) && lexicallyWithin(abs, k.page.folders, [...k.page.files, k.doc]))) code = "denied";
      audit(req, k, abs, code);
      return refuse(req, reply, code);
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
