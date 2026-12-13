import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { FileWatch } from "../file-watch.ts";
import { PLACES, placeLog, refuseAccess, stepUpOpens, type Access, type NoAccess, type Place } from "../file-scope.ts";
import { MAX_EDIT_BYTES, type FileChangedReply, type FileEdit, type VersionWhy } from "../protocol.ts";
import { LOGGED_PATH_MAX, tooDeep } from "../sessions/file-read.ts";
import { ChangedOnDisk, EDIT_STATUS, EditError, openText, saveText } from "../sessions/file-write.ts";
import { touchedFiles } from "../sessions/touched.ts";
import { stepUpReply } from "./passkeys.ts";
import type { RouteDeps } from "./types.ts";

// A save carries the text as JSON, whose escapes may take several bytes for one.
const SAVE_BODY_MAX = MAX_EDIT_BYTES * 6 + 4096;
const SHA = /^[0-9a-f]{64}$/;
// What a save from the editor may be, as the file's history names it; putting a version back has its own route.
const SAVE_WHY: VersionWhy[] = ["save", "undo", "merge"];
// The sessions besides the place's own whose transcripts may tell a file was Claude Code's write: those busy lately.
const RECENT_MS = 10 * 60_000;
const RECENT_MAX = 8;
// How far a write in a transcript may stand from the file's time to be the write that gave the file that time.
const WROTE_BEFORE_MS = 2000;
const WROTE_AFTER_MS = 10_000;

const absolute = (v: unknown): string | undefined => (typeof v === "string" && path.isAbsolute(v) && !v.includes("\0") && v.length <= 4096 ? path.normalize(v) : undefined);

// A refused write at `p`: 409 with what the disk holds now for a changed file, 403 step_up_required when the path is
// refused only until this device confirms its passkey again, else the code and why it is refused.
export function editFailure(d: Pick<RouteDeps, "passkeys">, reply: FastifyReply, a: Access, e: unknown, p: string): FastifyReply {
  if (e instanceof ChangedOnDisk) {
    const body: FileChangedReply = { error: "changed", ...(e.disk ? { disk: e.disk } : {}) };
    return reply.code(409).send(body);
  }
  const err = e instanceof EditError ? e : new EditError("failed");
  if (err.code === "denied" && stepUpOpens(a, p)) return stepUpReply(d, reply);
  return reply.code(EDIT_STATUS[err.code]).send({ error: err.code, ...(err.reason ? { reason: err.reason } : {}) });
}

export interface EditDeps {
  // The rule for a request at a place, or why there is none.
  access: (place: Place, device: string) => Promise<Access | NoAccess>;
}

// The editor at a place: a file opened for editing and saved over itself, and the watch on files a window edits. What
// is refused, and why, is the rule of sessions/file-write.ts.
export async function registerEdit(app: FastifyInstance, d: RouteDeps, x: EditDeps): Promise<FileWatch> {
  const sessions = async (place: Place, mtime: number): Promise<string[]> => {
    const ids = new Set<string>("session" in place ? [place.session] : []);
    for (const s of await d.manager.list()) {
      if (ids.size >= RECENT_MAX) break;
      if (!s.temp && s.lastModified >= mtime - RECENT_MS) ids.add(s.id);
    }
    return [...ids];
  };
  const claudeWrote = async (place: Place, paths: string[], mtime: number): Promise<boolean> => {
    for (const id of await sessions(place, mtime).catch(() => ("session" in place ? [place.session] : []))) {
      const transcript = await d.manager.transcriptFile(id).catch(() => undefined);
      for (const p of paths) {
        const at = await touchedFiles.wroteAt(transcript, p).catch(() => undefined);
        if (at !== undefined && at >= mtime - WROTE_BEFORE_MS && at <= mtime + WROTE_AFTER_MS) return true;
      }
    }
    return false;
  };
  const watched = async (place: Place, device: string) => {
    const a = await x.access(place, device);
    return typeof a === "string" ? undefined : a;
  };
  const watch = new FileWatch({ access: watched, claudeWrote, post: (c) => d.hub?.fileChanged(c) });
  if (d.hub) d.hub.files = watch;

  const fail = (reply: FastifyReply, a: Access, e: unknown, p: string): FastifyReply => editFailure(d, reply, a, e, p);

  for (const [prefix, placeOf] of PLACES) {
    app.get<{ Querystring: { path?: unknown } }>(`${prefix}/file/edit`, { preHandler: d.requireAuth }, async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      const p = absolute(req.query.path);
      if (!p) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const place = placeOf(req);
      const a = await x.access(place, req.device);
      if (typeof a === "string") return refuseAccess(reply, a);
      const log = (outcome: string) => d.audit.log("file_read", { device: req.device, ...placeLog(place), path: p.slice(0, LOGGED_PATH_MAX), outcome, edit: true, via: "broker" });
      try {
        const o = await openText(a, p);
        log("ok");
        const out: FileEdit = { path: p, name: path.basename(p), text: o.text, base: o.base, ...(o.crlf ? { crlf: true } : {}), ...(o.bom ? { bom: true } : {}), ...(o.mixed ? { mixed: true } : {}) };
        return out;
      } catch (e) {
        log(e instanceof EditError ? e.code : "failed");
        return fail(reply, a, e, p);
      }
    });

    app.put<{ Querystring: { path?: unknown }; Body: { base?: unknown; text?: unknown; why?: unknown } }>(
      `${prefix}/file/edit`,
      { onRequest: d.requireAuth, bodyLimit: SAVE_BODY_MAX },
      async (req, reply) => {
        reply.header("Cache-Control", "no-store");
        const p = absolute(req.query.path);
        const base = req.body?.base;
        const text = req.body?.text;
        const why = req.body?.why ?? "save";
        if (!p || typeof base !== "string" || !SHA.test(base) || typeof text !== "string" || !SAVE_WHY.includes(why as VersionWhy)) return reply.code(400).send({ error: "invalid" });
        if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
        const place = placeOf(req);
        const a = await x.access(place, req.device);
        if (typeof a === "string") return refuseAccess(reply, a);
        const log = (outcome: string, size?: number) =>
          d.audit.log("file_save", { device: req.device, ...placeLog(place), path: p.slice(0, LOGGED_PATH_MAX), outcome, ...(size !== undefined ? { size } : {}) });
        try {
          const saved = await saveText(a, p, base, text, why as VersionWhy, req.device);
          log("ok", saved.base.size);
          watch.saved({ path: p, ...("session" in place ? { sessionId: place.session } : {}) }, saved.base, text.replace(/\r\n?/g, "\n"));
          return { base: saved.base };
        } catch (e) {
          log(e instanceof ChangedOnDisk ? "changed" : e instanceof EditError ? e.code : "failed");
          return fail(reply, a, e, p);
        }
      },
    );
  }
  return watch;
}
