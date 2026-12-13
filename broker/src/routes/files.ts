import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { claudeSettingsFile } from "../claude-settings.ts";
import { PLACES, keptAccess, noAccessOf, placeAccess, placeLog, placeParts, refuseAccess, stepUpOpens, type Access, type NoAccess, type Place } from "../file-scope.ts";
import { isLang } from "../lang.ts";
import type { ExportArgs, FileView, SentRef } from "../protocol.ts";
import { lstatUnder } from "../sessions/temp-layers.ts";
import {
  LOGGED_PATH_MAX,
  MAX_BINARY_BYTES,
  MAX_TEXT_BYTES,
  READ_STATUS as STATUS,
  ReadError,
  type ReadErrorCode,
  fencedOff,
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
  tooDeep,
  withinRoots,
  type Resolved,
} from "../sessions/file-read.ts";
import { openText } from "../sessions/file-write.ts";
import { PathSlow, fsOn } from "../sessions/folder-state.ts";
import { registerEdit } from "./edit.ts";
import { registerExplorer } from "./explorer.ts";
import { registerManage } from "./manage.ts";
import { stepUpReply } from "./passkeys.ts";
import { rawHeaders } from "./raw.ts";
import { registerSent, sentRef } from "./sent.ts";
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
  place: Place;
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

export interface Read {
  data: Buffer;
  truncated: boolean;
  via: FileView["via"];
}

export type ReadFile = (a: Access, abs: string, max: number, binary: boolean) => Promise<Read>;

// What p leads to, through its mount's lane; undefined when nothing is there. Throws PathSlow.
const statOf = (p: string): Promise<fs.Stats | undefined> =>
  fsOn.stat(p).catch((e: unknown) => {
    if (e instanceof PathSlow) throw e;
    return undefined;
  });

async function sizeOf(p: string): Promise<number | undefined> {
  const st = await statOf(p);
  return st?.isFile() ? st.size : undefined;
}

// The session's Claude Code process reads a file in the session's folders when one is running; otherwise the broker
// does, within the same folders. A file only the file roots or a sent file's folder hold is read by the broker. Secret
// files, and those in ccrc's runtime and temporary-session folders the session's folders may not open (fences), are
// refused either way, and a file on a mount that does not answer is not asked for.
const readFile: ReadFile = async (a, abs, max, binary) => {
  const real = await fsOn.realpath(abs).catch((e: unknown) => {
    if (e instanceof PathSlow) throw e;
    return abs;
  });
  if (isSecretPath(abs) || isSecretPath(real) || (await fencedOff(real, a.roots))) throw new ReadError("denied", `read denied: ${abs}`);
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

export async function registerFiles(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const sent = await registerSent(app, d);
  const scopeDeps = { manager: d.manager, terminals: d.terminals, claudeSettings: () => d.claudeSettings?.file ?? claudeSettingsFile() };
  // `within`: the file Claude sent that a link was followed from; an unknown one leaves the session unknown.
  const access = async (place: Place, device: string, within?: SentRef): Promise<Access | NoAccess> => {
    if (within && !("session" in place)) return "unknown_session";
    try {
      const scope = within && "session" in place ? await sent.scope(place.session, within) : undefined;
      if (within && !scope) return "unknown_session";
      return await placeAccess(scopeDeps, place, device, scope);
    } catch (e) {
      return noAccessOf(e);
    }
  };
  const withinOf = (v: unknown): { ref?: SentRef; bad: boolean } => {
    const ref = v === undefined ? undefined : withinRef(v);
    return { ref, bad: v !== undefined && !ref };
  };
  const fail = (reply: FastifyReply, a: Access, e: unknown, p: string): FastifyReply => {
    const err = readFailure(e);
    if (err.code === "denied" && stepUpOpens(a, p)) return stepUpReply(d, reply);
    return reply.code(STATUS[err.code]).send({ error: err.code });
  };
  // Why a link did not open, naming the file (or folder) it led to. outside: refused for lying, as written, outside
  // every folder the viewer opens, and not secret by its name, which adding its folder in the settings changes.
  const linkFailure = (reply: FastifyReply, a: Access, code: ReadErrorCode, p: string, folder = false): FastifyReply => {
    if (code === "denied" && stepUpOpens(a, p)) return stepUpReply(d, reply);
    const outside = code === "denied" && !lexicallyIn(a, p) && !isSecretPath(folder ? path.join(p, "_") : p);
    return reply.code(STATUS[code]).send({ error: code, path: p, ...(folder ? { folder: true } : {}), ...(outside ? { outside: true } : {}) });
  };

  for (const [prefix, placeOf] of PLACES) {
    // A link from the conversation or from a file in the viewer (`base`: that file's folder; `within`: the file Claude
    // sent it was followed from). A folder opens its index.html, or else lists what it holds.
    app.get<{ Querystring: { href?: unknown; base?: unknown; within?: unknown } }>(`${prefix}/file`, { preHandler: d.requireAuth }, async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const place = placeOf(req);
      const log = (p: string, outcome: string, via?: string, extra: Record<string, unknown> = {}) =>
        d.audit.log("file_read", { device: req.device, ...placeLog(place), path: p.slice(0, LOGGED_PATH_MAX), outcome, ...(via ? { via } : {}), ...extra });
      const href = typeof req.query.href === "string" ? req.query.href : "";
      const target = parseLink(href);
      const within = withinOf(req.query.within);
      if (!target || within.bad) return reply.code(400).send({ error: "invalid" });
      const a = await access(place, req.device, within.ref);
      if (typeof a === "string") return refuseAccess(reply, a);
      const base = typeof req.query.base === "string" && path.isAbsolute(req.query.base) ? [path.normalize(req.query.base)] : [];
      const bases = [...new Set([...base, ...a.bases])];
      if (!bases.length && !path.isAbsolute(target.path)) return reply.code(400).send({ error: "invalid" });
      const meant = path.resolve(bases[0] ?? "/", target.path);
      if (tooDeep(meant) || base.some(tooDeep)) {
        log(meant, "too_deep");
        return linkFailure(reply, a, "too_deep", meant);
      }
      let found: Resolved | undefined;
      let folder = false;
      try {
        found = await resolveLink(target.path, bases, a.roots.slice(0, 1));
        folder = Boolean(found && (await statOf(found.abs))?.isDirectory());
      } catch (e) {
        const code = readFailure(e).code;
        log(meant, code);
        return linkFailure(reply, a, code, found?.abs ?? meant);
      }
      if (!found) {
        const code = lexicallyIn(a, meant) ? "not_found" : "denied";
        log(meant, code);
        return linkFailure(reply, a, code, meant);
      }
      let abs = found.abs;
      if (folder) {
        const index = path.join(abs, "index.html");
        if ((await sizeOf(index).catch(() => undefined)) === undefined) {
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
      const size = (await sizeOf(abs).catch(() => undefined)) ?? 0;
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
        const edit = !within.ref && text !== undefined && !r.truncated && (await openText(a, abs).then(() => true, () => false));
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
          ...(edit ? { edit: true as const } : {}),
        };
        log(abs, text !== undefined && r.truncated ? "truncated" : "ok", r.via);
        return view;
      } catch (e) {
        const code = readFailure(e).code;
        log(abs, code, a.session ? "claude" : "broker");
        return linkFailure(reply, a, code, abs);
      }
    });
  }

  const absolute = (v: unknown): string | undefined =>
    typeof v === "string" && path.isAbsolute(v) && !v.includes("\0") ? path.normalize(v) : undefined;

  const serveRaw = async (req: FastifyRequest, reply: FastifyReply, place: Place, p: string, download: boolean, extra: Record<string, unknown> = {}, within?: SentRef) => {
    reply.header("Cache-Control", "no-store");
    const a = await access(place, req.device, within);
    if (typeof a === "string") return refuseAccess(reply, a);
    const log = (outcome: string, via?: string) =>
      d.audit.log("file_read", {
        device: req.device,
        ...placeLog(place),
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
      return fail(reply, a, e, p);
    }
  };

  const tickets = new Map<string, Ticket>();
  const prune = (now: number) => {
    for (const [k, t] of tickets) if (t.expires <= now) tickets.delete(k);
    while (tickets.size >= TICKETS_MAX) tickets.delete(tickets.keys().next().value!);
  };

  for (const [prefix, placeOf] of PLACES) {
    // The bytes of a file the viewer opened, for images, PDF and downloads.
    app.get<{ Querystring: { path?: unknown; download?: unknown; within?: unknown } }>(`${prefix}/file/raw`, { preHandler: d.requireAuth }, async (req, reply) => {
      const p = absolute(req.query.path);
      const within = withinOf(req.query.within);
      if (!p || within.bad) return reply.code(400).header("Cache-Control", "no-store").send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).header("Cache-Control", "no-store").send({ error: "too_deep" });
      return serveRaw(req, reply, placeOf(req), p, req.query.download === "1", within.ref ? { within: true } : {}, within.ref);
    });

    app.post<{ Body: { path?: unknown; sent?: unknown; export?: unknown; within?: unknown } }>(`${prefix}/file/ticket`, { preHandler: d.requireAuth }, async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const place = placeOf(req);
      const session = "session" in place;
      const ex = req.body?.export === undefined || !session ? undefined : exportArgs(req.body.export);
      const ref = req.body?.sent === undefined || ex || !session ? undefined : sentRef(req.body.sent);
      const p = req.body?.sent === undefined && !ex ? absolute(req.body?.path) : undefined;
      const within = p && req.body?.within !== undefined ? sentRef(req.body.within) : undefined;
      if ((!p && !ref && !ex) || (p && req.body?.within !== undefined && !within)) return reply.code(400).send({ error: "invalid" });
      if (p && tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const a = await access(place, req.device, within);
      if (typeof a === "string") return refuseAccess(reply, a);
      const lease = d.leases.current();
      if (!lease) return reply.code(401).send({ error: "unauthorized" });
      const now = Date.now();
      prune(now);
      const id = randomBytes(32).toString("base64url");
      tickets.set(id, { place, ...(ex ? { export: ex } : ref ? { sent: ref } : { path: p, ...(within ? { within } : {}) }), device: req.device, lease: lease.tokenHash, expires: now + TICKET_MS });
      return { url: `/api/file-ticket/${id}`, expiresInMs: TICKET_MS };
    });
  }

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
        ...(t ? { ...placeLog(t.place), ...(t.path ? { path: t.path.slice(0, LOGGED_PATH_MAX) } : {}), ...(t.sent ? { sent: true, ...t.sent } : {}), ...(t.export ? { export: true } : {}) } : {}),
        outcome: t && t.expires <= now ? "ticket_expired" : "ticket_invalid",
        raw: true,
        ticket: true,
      });
      return reply.code(401).header("Cache-Control", "no-store").send({ error: "unauthorized" });
    }
    if (d.passkeys?.due(d.leases.current(), req.device)) return reply.code(401).header("Cache-Control", "no-store").send({ error: "passkey_required" });
    if ("session" in t.place && t.export) return serveExport(req, reply, t.place.session, t.export);
    if ("session" in t.place && t.sent) return sent.raw(req, reply, t.place.session, t.sent, req.query.download === "1", { ticket: true });
    return serveRaw(req, reply, t.place, t.path!, req.query.download === "1", { ticket: true, ...(t.within ? { within: true } : {}) }, t.within);
  });

  await registerView(app, d, {
    sent,
    readFile,
    parts: async (place) => (await placeParts(scopeDeps, place)).parts,
    access: (k) => keptAccess(scopeDeps, k),
  });
  await registerExplorer(app, d, { scope: scopeDeps, access: (place, device) => access(place, device) });
  const watch = await registerEdit(app, d, { access: (place, device) => access(place, device) });
  await registerManage(app, d, { access: (place, device) => access(place, device), watch });
}
