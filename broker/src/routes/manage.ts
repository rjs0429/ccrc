import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { FileWatch } from "../file-watch.ts";
import { PLACES, placeLog, refuseAccess, type Access, type NoAccess, type Place } from "../file-scope.ts";
import type { FileVersions, ItemDone, ItemSurvey, TrashItem, TrashList, VersionText } from "../protocol.ts";
import { changedLines } from "../sessions/diff3.ts";
import { LOGGED_PATH_MAX, tooDeep } from "../sessions/file-read.ts";
import { VERSION_ID, fileHistory, headVersion } from "../sessions/file-history.ts";
import { guardOf, makeItem, renameItem, restoreItem, shows, surveyItem, trashItem, trashList } from "../sessions/file-items.ts";
import { ChangedOnDisk, EditError, decode, openText, saveBytes } from "../sessions/file-write.ts";
import { newNameProblem } from "../sessions/item-name.ts";
import { TRASH_ID, trash } from "../sessions/trash.ts";
import { editFailure } from "./edit.ts";
import { stepUpReply } from "./passkeys.ts";
import type { RouteDeps } from "./types.ts";

const BODY_MAX = 16 * 1024;
const SHA = /^[0-9a-f]{64}$/;
const HEAD = "head";

const absolute = (v: unknown): string | undefined =>
  typeof v === "string" && path.isAbsolute(v) && !v.includes("\0") && v.length <= 4096 ? path.resolve(v) : undefined;
const named = (v: unknown): string | undefined => (typeof v === "string" && !newNameProblem(v) ? v : undefined);
const versionId = (v: unknown): string | undefined => (typeof v === "string" && (v === HEAD || VERSION_ID.test(v)) ? v : undefined);
const logged = (p: string) => p.slice(0, LOGGED_PATH_MAX);
const sized = (i: Pick<TrashItem, "size" | "files" | "folders">) => (i.size !== undefined ? { size: i.size } : { files: i.files, folders: i.folders });

type Outcome = { outcome: string; reason?: string };
const OK: Outcome = { outcome: "ok" };
const outcomeOf = (e: unknown): Outcome =>
  e instanceof ChangedOnDisk ? { outcome: "changed" } : e instanceof EditError ? { outcome: e.code, ...(e.reason ? { reason: e.reason } : {}) } : { outcome: "failed" };

// One version's bytes for the file at `real`: one ccrc kept, or HEAD's; data only when it is small enough to show.
async function versionOf(real: string, id: string): Promise<{ size: number; data?: Buffer } | undefined> {
  if (id === HEAD) return headVersion(real);
  const data = await fileHistory.bytes(real, id);
  if (data) return { size: data.length, data };
  const v = (await fileHistory.list(real)).find((x) => x.id === id);
  return v && { size: v.size };
}

export interface ManageDeps {
  // The rule for a request at a place, or why there is none.
  access: (place: Place, device: string) => Promise<Access | NoAccess>;
  watch: FileWatch;
}

// Files and folders made, renamed and deleted from the phone, the trash, and each file's history, at a place. What is
// refused, and why, is the rule of sessions/file-items.ts; a file's history opens where the editor opens the file.
export async function registerManage(app: FastifyInstance, d: RouteDeps, x: ManageDeps): Promise<void> {
  const auth = { preHandler: d.requireAuth };
  const post = { onRequest: d.requireAuth, bodyLimit: BODY_MAX };
  const guard = (a: Access) => guardOf(a, [...d.manager.fileRoots(), ...d.manager.roots()]);

  for (const [prefix, placeOf] of PLACES) {
    const accessOf = async (req: FastifyRequest, reply: FastifyReply): Promise<{ place: Place; a: Access } | undefined> => {
      reply.header("Cache-Control", "no-store");
      const place = placeOf(req);
      const a = await x.access(place, req.device);
      if (typeof a !== "string") return { place, a };
      refuseAccess(reply, a);
      return undefined;
    };
    const logOf = (req: FastifyRequest, place: Place, event: "file_read" | "file_create" | "file_rename" | "file_delete" | "file_restore") => (fields: Record<string, unknown>) =>
      d.audit.log(event, { device: req.device, ...placeLog(place), ...fields });

    app.post<{ Body: { folder?: unknown; name?: unknown; kind?: unknown } }>(`${prefix}/files/new`, post, async (req, reply) => {
      const folder = absolute(req.body?.folder);
      const name = named(req.body?.name);
      const kind = req.body?.kind;
      if (!folder || !name || (kind !== "file" && kind !== "folder")) return reply.code(400).send({ error: "invalid" });
      const p = path.join(folder, name);
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const at = await accessOf(req, reply);
      if (!at) return reply;
      const log = logOf(req, at.place, "file_create");
      try {
        const made = await makeItem(await guard(at.a), folder, name, kind);
        log({ path: logged(p), kind, ...OK });
        const out: ItemDone = { path: made.path, name };
        return out;
      } catch (e) {
        log({ path: logged(p), kind, ...outcomeOf(e) });
        return editFailure(d, reply, at.a, e, p);
      }
    });

    app.post<{ Body: { path?: unknown; name?: unknown } }>(`${prefix}/files/rename`, post, async (req, reply) => {
      const p = absolute(req.body?.path);
      const name = named(req.body?.name);
      if (!p || !name) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const at = await accessOf(req, reply);
      if (!at) return reply;
      const to = path.join(path.dirname(p), name);
      const log = logOf(req, at.place, "file_rename");
      try {
        const done = await renameItem(await guard(at.a), p, name);
        log({ path: logged(p), to: logged(to), kind: done.kind, ...OK });
        x.watch.moved(p, done.real);
        const out: ItemDone = { path: done.path, name };
        return out;
      } catch (e) {
        log({ path: logged(p), to: logged(to), ...outcomeOf(e) });
        return editFailure(d, reply, at.a, e, p);
      }
    });

    app.get<{ Querystring: { path?: unknown } }>(`${prefix}/files/item`, auth, async (req, reply) => {
      const p = absolute(req.query.path);
      if (!p) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const at = await accessOf(req, reply);
      if (!at) return reply;
      const log = logOf(req, at.place, "file_read");
      try {
        const s: ItemSurvey = await surveyItem(await guard(at.a), p);
        log({ path: logged(p), list: true, entries: (s.files ?? 0) + (s.folders ?? 0), ...OK });
        return s;
      } catch (e) {
        log({ path: logged(p), list: true, ...outcomeOf(e) });
        return editFailure(d, reply, at.a, e, p);
      }
    });

    app.post<{ Body: { path?: unknown } }>(`${prefix}/files/delete`, post, async (req, reply) => {
      const p = absolute(req.body?.path);
      if (!p) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const at = await accessOf(req, reply);
      if (!at) return reply;
      const log = logOf(req, at.place, "file_delete");
      try {
        const done = await trashItem(await guard(at.a), p, req.device);
        log({ path: logged(p), kind: done.item.kind, ...sized(done.item), ...OK });
        x.watch.moved(p, done.real);
        const out: ItemDone = { path: p, name: path.basename(p), id: done.item.id };
        return out;
      } catch (e) {
        log({ path: logged(p), ...outcomeOf(e) });
        return editFailure(d, reply, at.a, e, p);
      }
    });

    app.get<{ Querystring: { home?: unknown } }>(`${prefix}/files/trash`, auth, async (req, reply) => {
      const at = await accessOf(req, reply);
      if (!at) return reply;
      if (req.query.home === "1" && at.a.home === "due") return stepUpReply(d, reply);
      const items = await trashList(at.a);
      logOf(req, at.place, "file_read")({ trash: true, entries: items.length, ...OK });
      const out: TrashList = { items, ...(at.a.home === "due" ? { due: true as const } : {}) };
      return out;
    });

    app.post<{ Body: { id?: unknown } }>(`${prefix}/files/restore`, post, async (req, reply) => {
      const id = req.body?.id;
      if (typeof id !== "string" || !TRASH_ID.test(id)) return reply.code(400).send({ error: "invalid" });
      const at = await accessOf(req, reply);
      if (!at) return reply;
      const log = logOf(req, at.place, "file_restore");
      try {
        const done = await restoreItem(await guard(at.a), id);
        log({ path: logged(done.item.path), ...(done.path !== done.item.path ? { to: logged(done.path) } : {}), kind: done.item.kind, ...sized(done.item), ...OK });
        const out: ItemDone = { path: done.path, name: done.name };
        return out;
      } catch (e) {
        const item = await trash.get(id).catch(() => undefined);
        log({ ...(item && shows(at.a, item.path) ? { path: logged(item.path) } : {}), ...outcomeOf(e) });
        return editFailure(d, reply, at.a, e, item?.path ?? "/");
      }
    });

    app.get<{ Querystring: { path?: unknown } }>(`${prefix}/file/history`, auth, async (req, reply) => {
      const p = absolute(req.query.path);
      if (!p) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const at = await accessOf(req, reply);
      if (!at) return reply;
      const log = logOf(req, at.place, "file_read");
      try {
        const now = await openText(at.a, p);
        const out: FileVersions = { path: p, base: now.base, versions: [] };
        for (const v of await fileHistory.list(now.real)) {
          const data = await fileHistory.bytes(now.real, v.id);
          const text = data && decode(data)?.text;
          out.versions.push({ id: v.id, at: v.at, size: v.size, why: v.why, ...(text !== undefined ? { lines: changedLines(text, now.text) } : {}) });
        }
        const head = await headVersion(now.real);
        if (head) {
          const text = head.data && decode(head.data)?.text;
          out.head = { size: head.size, ...(text !== undefined ? { lines: changedLines(text, now.text) } : {}) };
        }
        log({ path: logged(p), history: true, entries: out.versions.length, ...OK });
        return out;
      } catch (e) {
        log({ path: logged(p), history: true, ...outcomeOf(e) });
        return editFailure(d, reply, at.a, e, p);
      }
    });

    app.get<{ Querystring: { path?: unknown; id?: unknown } }>(`${prefix}/file/history/version`, auth, async (req, reply) => {
      const p = absolute(req.query.path);
      const id = versionId(req.query.id);
      if (!p || !id) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const at = await accessOf(req, reply);
      if (!at) return reply;
      const log = logOf(req, at.place, "file_read");
      try {
        const now = await openText(at.a, p);
        const v = await versionOf(now.real, id);
        if (!v) throw new EditError("not_found");
        const text = v.data && decode(v.data)?.text;
        log({ path: logged(p), history: true, version: id, ...OK });
        const out: VersionText = { size: v.size, ...(text !== undefined ? { text } : {}) };
        return out;
      } catch (e) {
        log({ path: logged(p), history: true, version: id, ...outcomeOf(e) });
        return editFailure(d, reply, at.a, e, p);
      }
    });

    app.post<{ Body: { path?: unknown; id?: unknown; base?: unknown } }>(`${prefix}/file/history/restore`, post, async (req, reply) => {
      const p = absolute(req.body?.path);
      const id = versionId(req.body?.id);
      const base = req.body?.base;
      if (!p || !id || typeof base !== "string" || !SHA.test(base)) return reply.code(400).send({ error: "invalid" });
      if (tooDeep(p)) return reply.code(400).send({ error: "too_deep" });
      const at = await accessOf(req, reply);
      if (!at) return reply;
      const log = logOf(req, at.place, "file_restore");
      try {
        const now = await openText(at.a, p);
        const v = await versionOf(now.real, id);
        if (!v) throw new EditError("not_found");
        const data = v.data;
        const text = data && decode(data)?.text;
        if (!data || text === undefined) throw new EditError(data ? "not_text" : "too_large");
        const saved = await saveBytes(at.a, p, base, data, "restore", req.device);
        log({ path: logged(p), version: id, size: saved.base.size, ...OK });
        x.watch.saved({ path: p, ...("session" in at.place ? { sessionId: at.place.session } : {}) }, saved.base, text);
        return { base: saved.base, text };
      } catch (e) {
        log({ path: logged(p), version: id, ...outcomeOf(e) });
        return editFailure(d, reply, at.a, e, p);
      }
    });
  }
}
