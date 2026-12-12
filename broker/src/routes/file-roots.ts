import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ConfigError, changeConfigKey } from "../config.ts";
import { LOCAL_DEVICE } from "../devices.ts";
import { entryStanding, fileRootEntry, fileRootPath, newRootCheck, writtenRefusal, type FolderRefusal } from "../file-roots.ts";
import { LOGGED_PATH_MAX } from "../sessions/file-read.ts";
import { groupFolder } from "../worktree-names.ts";
import { stepUpRequired } from "./passkeys.ts";
import type { RouteDeps } from "./types.ts";

const ENTRY_MAX = 4096;
// The recent session folders offered for adding, and how many folders are looked at for them.
const SUGGESTED = 4;
const SCANNED = 20;

// A fileRoots entry as the phone lists it: as config.json holds it, the folder it names, and how it stands where it is
// used (entryStanding).
export interface FileRootView {
  entry: string;
  path?: string;
  unused?: FolderRefusal;
  byLink?: true;
  missing?: true;
  slow?: true;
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
    return { entry, ...(p ? { path: p } : {}), ...entryStanding(entry) };
  });

const folderOf = (entries: string[]) => new Set(entries.map((e) => fileRootPath(e)).filter((p) => p !== undefined));

// Folders another setting opens whole in every session (`key`) are added as a file root is: refused by the path as
// written, then a remote device confirms with a recent passkey, then refused by the folder each really is; one not
// made yet is judged by its path, as such a setting may name it before it is. True once the refusal is sent.
export async function refuseNewRoots(d: Pick<RouteDeps, "passkeys" | "leases" | "audit">, req: FastifyRequest, reply: FastifyReply, key: string, entries: string[]): Promise<boolean> {
  if (!entries.length) return false;
  const refuse = (entry: string, reason: FolderRefusal) => {
    d.audit.log("file_root_refused", { device: req.device, path: (fileRootPath(entry) ?? entry).slice(0, LOGGED_PATH_MAX), reason, key });
    reply.code(422).send({ error: "refused", reason, key, entry });
    return true;
  };
  for (const entry of entries) {
    const why = writtenRefusal(entry);
    if (why) return refuse(entry, why);
  }
  if (stepUpRequired(d, req, reply)) return true;
  for (const entry of entries) {
    const checked = await newRootCheck(entry);
    if ("refused" in checked && checked.refused !== "missing") return refuse(entry, checked.refused);
  }
  return false;
}

// The phone's fileRoots list. Every change goes through POST /api/file-roots, { add } or { remove }: adding from a
// remote device asks for a recent passkey (stepUpRequired) once the path as written passes and is not listed yet;
// removing never does. A change edits the list config.json holds then, is taken in at once and goes to the audit log,
// as a refusal does.
export async function registerFileRoots(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const auth = { preHandler: d.requireAuth };
  // The folders of the latest sessions (a worktree's by its repository) not listed yet that a phone could add; one on a
  // remote mount only once it answers.
  const suggested = async (listed: Set<string>): Promise<string[]> => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const s of await d.manager.list()) {
      const folder = s.cwd ? groupFolder(s.cwd) : "";
      if (!folder || seen.has(folder)) continue;
      seen.add(folder);
      const checked = await newRootCheck(folder);
      if ("path" in checked && !listed.has(checked.path)) out.push(checked.path);
      if (out.length >= SUGGESTED || seen.size >= SCANNED) break;
    }
    return out;
  };
  const listed = async (req: FastifyRequest) => {
    const entries = d.manager.fileRootEntries();
    return {
      roots: view(entries),
      suggested: await suggested(folderOf(entries)),
      stepUpMinutes: d.passkeys?.stepUpMinutes,
      local: req.device === LOCAL_DEVICE,
    };
  };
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
    let before: string[] = [];
    const recorded = (after: string[]) => d.changes.record("ccrc", req.device, [{ key: "fileRoots", before, after }]);
    try {
      d.changes.lookCcrc();
      if (typeof remove === "string") {
        const target = fileRootPath(remove);
        const kept = write(req, reply, (list) => {
          before = list;
          const left = list.filter((e) => e !== remove && (!target || fileRootPath(e) !== target));
          if (left.length === list.length) throw new Unchanged("not_listed");
          return left;
        });
        if (!Array.isArray(kept)) return kept;
        d.manager.setFileRoots(kept);
        d.audit.log("file_root_removed", { device: req.device, path: logged(target ?? remove) });
        return { ...(await listed(req)), entries: recorded(kept) };
      }
      const written = writtenRefusal(entry);
      if (written) return refuse(req, reply, entry, written);
      if (folderOf(d.manager.fileRootEntries()).has(fileRootPath(entry)!)) return refuse(req, reply, entry, "already");
      if (stepUpRequired(d, req, reply)) return reply;
      const checked = await newRootCheck(entry);
      if ("refused" in checked) return refuse(req, reply, entry, checked.refused);
      const list = write(req, reply, (current) => {
        before = current;
        if (current.some((e) => fileRootPath(e) === checked.path)) throw new Unchanged("already");
        return [...current, fileRootEntry(checked.path)];
      });
      if (!Array.isArray(list)) return list;
      d.manager.setFileRoots(list);
      d.audit.log("file_root_added", { device: req.device, path: logged(checked.path) });
      return { ...(await listed(req)), entries: recorded(list) };
    } catch (e) {
      if (!(e instanceof Unchanged)) throw e;
      if (e.reason === "not_listed") return reply.code(404).send({ error: "not_listed" });
      return refuse(req, reply, entry, e.reason);
    }
  });
}
