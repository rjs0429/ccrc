import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { claudeSettingsFile } from "../claude-settings.ts";
import { isLang } from "../lang.ts";
import type { ExportArgs, FileView, SentRef } from "../protocol.ts";
import type { SessionCore } from "../sessions/core.ts";
import { lstatUnder, type Layer } from "../sessions/temp-layers.ts";
import {
  LOGGED_PATH_MAX,
  MAX_BINARY_BYTES,
  MAX_TEXT_BYTES,
  READ_STATUS as STATUS,
  ReadError,
  type ReadErrorCode,
  additionalDirectories,
  isSecretPath,
  kindOf,
  lexicallyWithin,
  listFolder,
  looksBinary,
  parseLink,
  readDirect,
  readFailure,
  resolveLink,
  scopedPath,
  servedType,
  withinRoots,
} from "../sessions/file-read.ts";
import { rawHeaders } from "./raw.ts";
import { registerSent, sentRef, type SentScope } from "./sent.ts";
import { registerView } from "./view.ts";
import type { RouteDeps } from "./types.ts";

const OLD_WRAPPER = "rejected by the wrapper: request not allowed";
const TICKET_MS = 60_000;
const TICKETS_MAX = 64;

// Lets a page outside the app, which has no cookie (a new window from the home-screen app), fetch one
// file: bound to the device and login that asked for it, reusable until it expires since PDF viewers
// may fetch more than once. A file Claude sent is named by its call, not by its path; an export is made from the
// transcript when fetched.
interface Ticket {
  sessionId: string;
  path?: string;
  sent?: SentRef;
  // The file Claude sent whose folder the path was reached from.
  within?: SentRef;
  export?: ExportArgs;
  device: string;
  lease: string;
  expires: number;
}

function exportArgs(v: unknown): ExportArgs | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const { tools, tz, lang, ...rest } = v as Record<string, unknown>;
  if (Object.keys(rest).length || (tools !== undefined && typeof tools !== "boolean") || (tz !== undefined && (typeof tz !== "string" || tz.length > 64))) return undefined;
  if (lang !== undefined && !isLang(lang)) return undefined;
  return { ...(tools !== undefined ? { tools } : {}), ...(tz !== undefined ? { tz } : {}), ...(lang !== undefined ? { lang } : {}) };
}

export interface Access {
  // The session's working directories, where its Claude Code's read rules apply.
  own: string[];
  // The file roots, and the folder of a file Claude sent that the reading follows from: the broker reads there itself.
  extra: string[];
  // Everything the broker enforces when it reads a file itself, and single files besides (a file Claude sent).
  roots: string[];
  files: string[];
  // Where relative links start: the folder the session started in, then the one it last worked in.
  bases: string[];
  session?: SessionCore;
  // A page's own folder: what the broker opens itself has to lie there too, by the real path it opened.
  page?: (real: string) => boolean;
  // A stopped temporary session's tried-out folders: a file there is read from the session's layer when the layer holds
  // it, and is gone when the layer deleted it.
  layers?: Layer[];
}

export interface Read {
  data: Buffer;
  truncated: boolean;
  via: FileView["via"];
}

export type ReadFile = (a: Access, abs: string, max: number, binary: boolean) => Promise<Read>;

async function sizeOf(p: string): Promise<number | undefined> {
  try {
    const st = await fs.promises.stat(p);
    return st.isFile() ? st.size : undefined;
  } catch {
    return undefined;
  }
}

// The session's Claude Code process reads a file in the session's folders when one is running; otherwise the broker
// does, within the same folders. A file only the file roots or a sent file's folder hold is read by the broker. Secret
// files are refused either way.
const readFile: ReadFile = async (a, abs, max, binary) => {
  const real = await fs.promises.realpath(abs).catch(() => abs);
  if (isSecretPath(abs) || isSecretPath(real)) throw new ReadError("denied", `read denied: ${abs}`);
  const layer = a.session ? undefined : a.layers?.find((l) => abs.startsWith(`${l.folder}/`));
  if (layer) {
    const upper = await fs.promises.realpath(layer.upper);
    const rel = abs.slice(layer.folder.length + 1);
    let st: fs.Stats | undefined;
    try {
      st = lstatUnder(upper, rel);
    } catch {
      throw new ReadError("denied", `read denied: ${abs}`);
    }
    if (st?.isCharacterDevice() && st.rdev === 0) throw new ReadError("not_found");
    if (st) {
      const d = await readDirect(path.join(upper, rel), [upper], max, [], a.page);
      return { data: d.data, truncated: d.truncated, via: "broker" };
    }
  }
  if ((a.extra.length || a.files.length) && !(await withinRoots(real, a.own)) && ((await withinRoots(real, a.extra)) || a.files.includes(real))) {
    const d = await readDirect(abs, a.extra, max, a.files, a.page);
    return { data: d.data, truncated: d.truncated, via: "broker" };
  }
  const live = a.session?.readFile(abs, max, binary ? "base64" : "utf-8");
  // A wrapper older than read_file refuses it; the broker then reads within the working directories.
  const r = await live?.catch((e: unknown) => {
    if (e instanceof Error && e.message === OLD_WRAPPER) return undefined;
    throw readFailure(e);
  });
  if (r) {
    if (r.absPath && isSecretPath(r.absPath)) throw new ReadError("denied", `read denied: ${abs}`);
    return { data: Buffer.from(r.contents, r.base64 ? "base64" : "utf8"), truncated: r.truncated, via: "claude" };
  }
  const d = await readDirect(abs, a.roots, max, a.files, a.page);
  return { data: d.data, truncated: d.truncated, via: "broker" };
};

// A file outside the working directories is refused whatever its size, so a size never shows it exists.
async function tooLarge(a: Access, abs: string): Promise<ReadError> {
  await scopedPath(abs, a.roots, a.files);
  return new ReadError("too_large");
}

const lexicallyIn = (a: Access, p: string) => lexicallyWithin(p, a.roots, a.files);

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

// `within` names a file Claude sent as "<call>.<n>[.<agent>]": a link followed from it also reads in its folder.
function withinRef(v: unknown): SentRef | undefined {
  if (typeof v !== "string") return undefined;
  const [call, n, agent, ...rest] = v.split(".");
  return rest.length ? undefined : sentRef({ call, n, ...(agent !== undefined ? { agent } : {}) });
}

function fail(reply: FastifyReply, e: unknown): FastifyReply {
  const err = readFailure(e);
  return reply.code(STATUS[err.code]).send({ error: err.code });
}

// Why a link did not open, naming the file (or folder) it led to. outside: refused for lying, as written, outside
// every folder the viewer opens, and not secret by its name, which adding its folder in the settings changes.
function linkFailure(reply: FastifyReply, a: Access, code: ReadErrorCode, p: string, folder = false): FastifyReply {
  const outside = code === "denied" && !lexicallyIn(a, p) && !isSecretPath(folder ? path.join(p, "_") : p);
  return reply.code(STATUS[code]).send({ error: code, path: p, ...(folder ? { folder: true } : {}), ...(outside ? { outside: true } : {}) });
}

export async function registerFiles(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const sent = await registerSent(app, d);
  const settings = () => d.claudeSettings?.file ?? claudeSettingsFile();
  // ownDirs: the session's working directories when the session says them itself (a temporary session).
  const accessOf = (start: string, fileRoots: string[], scope: SentScope | undefined, session?: SessionCore, bases = [start], ownDirs?: string[], layers?: Layer[]): Access => {
    const own = ownDirs ?? [start, ...additionalDirectories(settings(), start)];
    const extra = [...fileRoots, ...(scope?.folders ?? [])];
    return { own, extra, roots: [...own, ...extra], files: scope?.files ?? [], bases, session, ...(layers?.length ? { layers } : {}) };
  };
  // `within`: the file Claude sent that a link was followed from; an unknown one leaves the session unknown.
  const access = async (sessionId: string, within?: SentRef): Promise<Access | undefined> => {
    try {
      const a = await d.manager.fileAccess(sessionId);
      const scope = within ? await sent.scope(sessionId, within) : undefined;
      if (within && !scope) return undefined;
      return accessOf(a.start, a.fileRoots ?? [], scope, a.session, [a.start, ...(a.latest ? [a.latest] : [])], a.own, a.layers);
    } catch {
      return undefined;
    }
  };
  const withinOf = (v: unknown): { ref?: SentRef; bad: boolean } => {
    const ref = v === undefined ? undefined : withinRef(v);
    return { ref, bad: v !== undefined && !ref };
  };

  // A link from the conversation or from a file in the viewer (`base`: that file's folder; `within`: the file Claude
  // sent it was followed from). A folder opens its index.html, or else lists what it holds.
  app.get<{ Params: { id: string }; Querystring: { href?: unknown; base?: unknown; within?: unknown } }>(
    "/api/sessions/:id/file",
    { preHandler: d.requireAuth },
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const log = (p: string, outcome: string, via?: string, extra: Record<string, unknown> = {}) =>
        d.audit.log("file_read", { device: req.device, sessionId: req.params.id, path: p.slice(0, LOGGED_PATH_MAX), outcome, ...(via ? { via } : {}), ...extra });
      const href = typeof req.query.href === "string" ? req.query.href : "";
      const target = parseLink(href);
      const within = withinOf(req.query.within);
      if (!target || within.bad) return reply.code(400).send({ error: "invalid" });
      const a = await access(req.params.id, within.ref);
      if (!a) return reply.code(404).send({ error: "unknown_session" });
      const base = typeof req.query.base === "string" && path.isAbsolute(req.query.base) ? [path.normalize(req.query.base)] : [];
      const bases = [...new Set([...base, ...a.bases])];
      const found = await resolveLink(target.path, bases, a.roots.slice(0, 1));
      if (!found) {
        const meant = path.resolve(bases[0], target.path);
        const code = lexicallyIn(a, meant) ? "not_found" : "denied";
        log(meant, code);
        return linkFailure(reply, a, code, meant);
      }
      let abs = found.abs;
      if ((await fs.promises.stat(abs).catch(() => undefined))?.isDirectory()) {
        const index = path.join(abs, "index.html");
        if ((await sizeOf(index)) === undefined) {
          try {
            const list = await listFolder(abs, a.roots);
            log(abs, "ok", "broker", { folder: true });
            const view: FileView = {
              path: abs,
              name: path.basename(abs) || abs,
              size: 0,
              kind: "folder",
              entries: list.entries,
              more: list.more,
              via: "broker",
              ...(found.fallback ? { fallback: found.fallback } : {}),
            };
            return view;
          } catch (e) {
            const code = readFailure(e).code;
            log(abs, code, "broker", { folder: true });
            return linkFailure(reply, a, code, abs, true);
          }
        }
        abs = index;
      }
      const size = (await sizeOf(abs)) ?? 0;
      let kind = kindOf(abs);
      const binary = kind === "image" || kind === "pdf" || kind === "binary";
      try {
        if (binary && size > MAX_BINARY_BYTES) throw await tooLarge(a, abs);
        const r = await readFile(a, abs, binary ? 1 : MAX_TEXT_BYTES, binary);
        let text = binary ? undefined : r.data.toString("utf8");
        if (text !== undefined && looksBinary(text)) {
          kind = "binary";
          text = undefined;
        }
        // A page takes what follows # as an id, even where it reads as a line.
        const at = href.indexOf("#");
        const id = kind === "html" && target.line !== undefined && at >= 0 ? safeDecode(href.slice(at + 1)) : undefined;
        const lines = id === undefined ? { line: target.line, endLine: target.endLine } : {};
        const heading = id ?? target.heading;
        const view: FileView = {
          path: abs,
          name: path.basename(abs),
          size: size || r.data.length,
          kind,
          ...(text !== undefined ? { text, truncated: r.truncated } : {}),
          ...(found.fallback ? { fallback: found.fallback } : {}),
          via: r.via,
          ...(lines.line ? { line: lines.line } : {}),
          ...(lines.endLine ? { endLine: lines.endLine } : {}),
          ...(heading ? { heading } : {}),
        };
        log(abs, text !== undefined && r.truncated ? "truncated" : "ok", r.via);
        return view;
      } catch (e) {
        const code = readFailure(e).code;
        log(abs, code, a.session ? "claude" : "broker");
        return linkFailure(reply, a, code, abs);
      }
    },
  );

  const absolute = (v: unknown): string | undefined =>
    typeof v === "string" && path.isAbsolute(v) && !v.includes("\0") ? path.normalize(v) : undefined;

  const serveRaw = async (req: FastifyRequest, reply: FastifyReply, sessionId: string, p: string, download: boolean, extra: Record<string, unknown> = {}, within?: SentRef) => {
    reply.header("Cache-Control", "no-store");
    const a = await access(sessionId, within);
    if (!a) return reply.code(404).send({ error: "unknown_session" });
    const log = (outcome: string, via?: string) =>
      d.audit.log("file_read", {
        device: req.device,
        sessionId,
        path: p.slice(0, LOGGED_PATH_MAX),
        outcome,
        raw: true,
        ...extra,
        ...(via ? { via } : {}),
      });
    try {
      const size = await sizeOf(p);
      if (size === undefined) throw new ReadError(lexicallyIn(a, p) ? "not_found" : "denied");
      if (size > MAX_BINARY_BYTES) throw await tooLarge(a, p);
      const r = await readFile(a, p, MAX_BINARY_BYTES, true);
      log("ok", r.via);
      return rawHeaders(reply, path.basename(p), servedType(p), download).send(r.data);
    } catch (e) {
      log(readFailure(e).code, a.session ? "claude" : "broker");
      return fail(reply, e);
    }
  };

  // The bytes of a file the viewer opened, for images, PDF and downloads.
  app.get<{ Params: { id: string }; Querystring: { path?: unknown; download?: unknown; within?: unknown } }>(
    "/api/sessions/:id/file/raw",
    { preHandler: d.requireAuth },
    async (req, reply) => {
      const p = absolute(req.query.path);
      const within = withinOf(req.query.within);
      if (!p || within.bad) return reply.code(400).header("Cache-Control", "no-store").send({ error: "invalid" });
      return serveRaw(req, reply, req.params.id, p, req.query.download === "1", within.ref ? { within: true } : {}, within.ref);
    },
  );

  const tickets = new Map<string, Ticket>();
  const prune = (now: number) => {
    for (const [k, t] of tickets) if (t.expires <= now) tickets.delete(k);
    while (tickets.size >= TICKETS_MAX) tickets.delete(tickets.keys().next().value!);
  };

  app.post<{ Params: { id: string }; Body: { path?: unknown; sent?: unknown; export?: unknown; within?: unknown } }>("/api/sessions/:id/file/ticket", { preHandler: d.requireAuth }, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const ex = req.body?.export === undefined ? undefined : exportArgs(req.body.export);
    const ref = req.body?.sent === undefined || ex ? undefined : sentRef(req.body.sent);
    const p = req.body?.sent === undefined && !ex ? absolute(req.body?.path) : undefined;
    const within = p && req.body?.within !== undefined ? sentRef(req.body.within) : undefined;
    if ((!p && !ref && !ex) || (p && req.body?.within !== undefined && !within)) return reply.code(400).send({ error: "invalid" });
    if (!(await access(req.params.id, within))) return reply.code(404).send({ error: "unknown_session" });
    const lease = d.leases.current();
    if (!lease) return reply.code(401).send({ error: "unauthorized" });
    const now = Date.now();
    prune(now);
    const id = randomBytes(32).toString("base64url");
    tickets.set(id, { sessionId: req.params.id, ...(ex ? { export: ex } : ref ? { sent: ref } : { path: p, ...(within ? { within } : {}) }), device: req.device, lease: lease.tokenHash, expires: now + TICKET_MS });
    return { url: `/api/file-ticket/${id}`, expiresInMs: TICKET_MS };
  });

  // The conversation's Markdown, made when it is fetched; it always downloads.
  const serveExport = async (req: FastifyRequest, reply: FastifyReply, sessionId: string, args: ExportArgs) => {
    reply.header("Cache-Control", "no-store");
    try {
      const x = await d.manager.exportConversation(sessionId, { ...args });
      d.audit.log("export", { device: req.device, sessionId, messages: x.messages, chars: x.text.length, ticket: true });
      return rawHeaders(reply, x.name, "text/markdown; charset=utf-8", true).send(x.text);
    } catch (e) {
      d.audit.log("export", { device: req.device, sessionId, ticket: true, outcome: "failed" });
      return reply.code(e instanceof Error && e.message === "nothing to export" ? 404 : 502).send({ error: "failed" });
    }
  };

  // The broker's device check has already run; the ticket stands in for the login cookie.
  app.get<{ Params: { ticket: string }; Querystring: { download?: unknown } }>("/api/file-ticket/:ticket", async (req, reply) => {
    const t = tickets.get(req.params.ticket);
    const now = Date.now();
    if (!t || t.expires <= now || t.device !== req.device || d.leases.current()?.tokenHash !== t.lease) {
      if (t && t.expires <= now) tickets.delete(req.params.ticket);
      d.audit.log("file_read", {
        device: req.device,
        ...(t ? { sessionId: t.sessionId, ...(t.path ? { path: t.path.slice(0, LOGGED_PATH_MAX) } : {}), ...(t.sent ? { sent: true, ...t.sent } : {}), ...(t.export ? { export: true } : {}) } : {}),
        outcome: t && t.expires <= now ? "ticket_expired" : "ticket_invalid",
        raw: true,
        ticket: true,
      });
      return reply.code(401).header("Cache-Control", "no-store").send({ error: "unauthorized" });
    }
    if (d.passkeys?.due(d.leases.current(), req.device)) return reply.code(401).header("Cache-Control", "no-store").send({ error: "passkey_required" });
    if (t.export) return serveExport(req, reply, t.sessionId, t.export);
    if (t.sent) return sent.raw(req, reply, t.sessionId, t.sent, req.query.download === "1", { ticket: true });
    return serveRaw(req, reply, t.sessionId, t.path!, req.query.download === "1", { ticket: true, ...(t.within ? { within: true } : {}) }, t.within);
  });

  await registerView(app, d, {
    sent,
    readFile,
    access: (k) => accessOf(k.start, d.manager.fileRoots(), k.sent, d.manager.liveSession(k.sessionId)),
  });
}
