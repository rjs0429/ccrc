import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { listPage, searchFolder } from "../explorer.ts";
import { PLACES, noAccessOf, placeFolders, placeLog, refuseAccess, stepUpOpens, type Access, type NoAccess, type Place, type ScopeDeps } from "../file-scope.ts";
import { LIST_SCAN } from "../protocol.ts";
import { LOGGED_PATH_MAX, READ_STATUS, lexicallyWithin, readFailure, tooDeep } from "../sessions/file-read.ts";
import { guardOf, markListing } from "../sessions/file-items.ts";
import { stepUpReply } from "./passkeys.ts";
import type { RouteDeps } from "./types.ts";

const QUERY_MAX = 256;

export interface ExplorerDeps {
  scope: ScopeDeps;
  // The rule for a request at a place, or why there is none.
  access: (place: Place, device: string) => Promise<Access | NoAccess>;
}

const absolute = (v: unknown): string | undefined => (typeof v === "string" && path.isAbsolute(v) && !v.includes("\0") ? path.normalize(v) : undefined);

// The explorer at a place: the folders it starts from, a page of a folder, a search under one. A folder outside what
// opens is refused whether or not it exists; one refused only because the device has to confirm its passkey again
// before the home folder opens answers 403 step_up_required.
export async function registerExplorer(app: FastifyInstance, d: RouteDeps, x: ExplorerDeps): Promise<void> {
  const auth = { preHandler: d.requireAuth };
  const refuse = (reply: FastifyReply, a: Access, e: unknown, p: string): FastifyReply => {
    let code = readFailure(e).code;
    if (code === "not_found" && !lexicallyWithin(p, a.roots)) code = "denied";
    if (code === "denied" && stepUpOpens(a, p)) return stepUpReply(d, reply);
    return reply.code(READ_STATUS[code]).send({ error: code });
  };

  for (const [prefix, placeOf] of PLACES) {
    app.get(`${prefix}/files/places`, auth, async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      try {
        return await placeFolders(x.scope, placeOf(req), req.device);
      } catch (e) {
        return refuseAccess(reply, noAccessOf(e));
      }
    });

    app.get<{ Querystring: { path?: unknown; from?: unknown } }>(`${prefix}/files/list`, auth, async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const p = absolute(req.query.path);
      const from = req.query.from === undefined ? 0 : Number(req.query.from);
      if (!p || !Number.isInteger(from) || from < 0 || from > LIST_SCAN) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const place = placeOf(req);
      const a = await x.access(place, req.device);
      if (typeof a === "string") return refuseAccess(reply, a);
      const log = (outcome: string, extra: Record<string, unknown> = {}) =>
        d.audit.log("file_read", { device: req.device, ...placeLog(place), path: p.slice(0, LOGGED_PATH_MAX), outcome, list: true, ...extra });
      try {
        const listing = await listPage(p, a, from);
        await markListing(await guardOf(a, [...d.manager.fileRoots(), ...d.manager.roots()]), listing);
        log("ok", { entries: listing.entries.length });
        return listing;
      } catch (e) {
        log(readFailure(e).code);
        return refuse(reply, a, e, p);
      }
    });

    app.get<{ Querystring: { path?: unknown; q?: unknown; mode?: unknown } }>(`${prefix}/files/search`, auth, async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const p = absolute(req.query.path);
      const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
      const mode = req.query.mode === undefined || req.query.mode === "name" ? "name" : req.query.mode === "text" ? "text" : undefined;
      if (!p || !q || q.length > QUERY_MAX || /[\0\n\r]/.test(q) || !mode) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const place = placeOf(req);
      const a = await x.access(place, req.device);
      if (typeof a === "string") return refuseAccess(reply, a);
      const log = (outcome: string, extra: Record<string, unknown> = {}) =>
        d.audit.log("file_read", { device: req.device, ...placeLog(place), path: p.slice(0, LOGGED_PATH_MAX), outcome, search: mode, ...extra });
      try {
        const found = await searchFolder(p, a, q, mode);
        log("ok", { hits: found.hits.length });
        return found;
      } catch (e) {
        log(readFailure(e).code);
        return refuse(reply, a, e, p);
      }
    });
  }
}
