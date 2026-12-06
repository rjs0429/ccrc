import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ConfigError, changeConfigKey } from "../config.ts";
import { entryRefusal, fileRootEntry, fileRootPath, newRootCheck, writtenRefusal, type FolderRefusal } from "../file-roots.ts";
import { LOGGED_PATH_MAX } from "../sessions/file-read.ts";
import { stepUpRequired } from "./passkeys.ts";
import type { RouteDeps } from "./types.ts";

const ENTRY_MAX = 4096;

// A fileRoots entry as the phone lists it: as config.json holds it, the folder it names, and why the broker leaves it
// out when it does.
export interface FileRootView {
  entry: string;
  path?: string;
  unused?: FolderRefusal;
}

// A change the list as config.json holds it makes nothing of: the folder is listed already, or not listed.
class Unchanged extends Error {
  readonly reason: "already" | "not_listed";

  constructor(reason: "already" | "not_listed") {
    super(reason);
    this.reason = reason;
  }
}

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((e): e is string => typeof e === "string") : []);

const view = (entries: string[]): FileRootView[] =>
  entries.map((entry) => {
    const p = fileRootPath(entry);
    const unused = entryRefusal(entry);
    return { entry, ...(p ? { path: p } : {}), ...(unused ? { unused } : {}) };
  });

// The phone's fileRoots list. Every change goes through POST /api/file-roots, { add } or { remove }: adding from a
// remote device asks for a recent passkey (stepUpRequired), removing never does. A change edits the list config.json
// holds then, is taken in at once and goes to the audit log, as a refusal does.
export async function registerFileRoots(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const auth = { preHandler: d.requireAuth };
  const listed = (req: FastifyRequest) => ({
    roots: view(d.manager.fileRootEntries()),
    stepUpMinutes: d.passkeys?.stepUpMinutes,
    local: req.device === "local",
  });
  const logged = (p: string) => p.slice(0, LOGGED_PATH_MAX);

  const refuse = (req: FastifyRequest, reply: FastifyReply, entry: string, reason: FolderRefusal | "already") => {
    if (reason !== "already") d.audit.log("file_root_refused", { device: req.device, path: logged(fileRootPath(entry) ?? entry), reason });
    return reply.code(reason === "already" ? 409 : 422).send({ error: "refused", reason });
  };

  const write = (req: FastifyRequest, reply: FastifyReply, change: (list: string[]) => string[]): string[] | FastifyReply => {
    try {
      return changeConfigKey("fileRoots", (v) => change(texts(v)));
    } catch (e) {
      if (e instanceof Unchanged) throw e;
      req.log.warn({ err: e }, "config not written");
      return reply.code(e instanceof ConfigError ? 409 : 500).send({ error: e instanceof ConfigError ? "config_unreadable" : "config_unwritable" });
    }
  };

  app.get("/api/file-roots", auth, async (req) => listed(req));

  app.post<{ Body: { add?: unknown; remove?: unknown } }>("/api/file-roots", auth, async (req, reply) => {
    const { add, remove } = req.body ?? {};
    const entry = add ?? remove;
    if ((add === undefined) === (remove === undefined) || typeof entry !== "string" || !entry || entry.length > ENTRY_MAX) return reply.code(400).send({ error: "invalid" });
    try {
      if (typeof remove === "string") {
        const target = fileRootPath(remove);
        const kept = write(req, reply, (list) => {
          const left = list.filter((e) => e !== remove && (!target || fileRootPath(e) !== target));
          if (left.length === list.length) throw new Unchanged("not_listed");
          return left;
        });
        if (!Array.isArray(kept)) return kept;
        d.manager.setFileRoots(kept);
        d.audit.log("file_root_removed", { device: req.device, path: logged(target ?? remove) });
        return listed(req);
      }
      const written = writtenRefusal(entry);
      if (written) return refuse(req, reply, entry, written);
      if (stepUpRequired(d, req, reply)) return reply;
      const checked = newRootCheck(entry);
      if ("refused" in checked) return refuse(req, reply, entry, checked.refused);
      const list = write(req, reply, (current) => {
        if (current.some((e) => fileRootPath(e) === checked.path)) throw new Unchanged("already");
        return [...current, fileRootEntry(checked.path)];
      });
      if (!Array.isArray(list)) return list;
      d.manager.setFileRoots(list);
      d.audit.log("file_root_added", { device: req.device, path: logged(checked.path) });
      return listed(req);
    } catch (e) {
      if (!(e instanceof Unchanged)) throw e;
      if (e.reason === "not_listed") return reply.code(404).send({ error: "not_listed" });
      return refuse(req, reply, entry, e.reason);
    }
  });
}
