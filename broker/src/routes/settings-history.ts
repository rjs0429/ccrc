import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { restorable, type ClaudeSettingsView } from "../admin-protocol.ts";
import { SettingsError, type ClaudeSettings, type KeyChange } from "../claude-settings.ts";
import { ConfigError, changeConfigKey, setConfigKey } from "../config.ts";
import { fileRootPath, newRootCheck } from "../file-roots.ts";
import type { StoredPasskey } from "../passkeys.ts";
import { LOGGED_PATH_MAX } from "../sessions/file-read.ts";
import { refuseAddedDirs } from "./claude-settings.ts";
import {
  HISTORY_AREAS,
  changeEntry,
  same,
  stands,
  undone,
  type HistoryArea,
  type HistoryEntry,
  type HistoryState,
  type HistoryView,
  type PasskeyMark,
  type SettingsHistory,
} from "../settings-history.ts";
import { stepUpRequired } from "./passkeys.ts";
import type { RouteDeps } from "./types.ts";

const LIST_MAX = 100;
// A removed passkey stays this long in memory, for the login and device that removed it to put back.
const RESTORE_MS = 10 * 60_000;
const SWITCHES = ["vscodeArchive", "continueAfterVscode"] as const;

type Deps = Omit<RouteDeps, "changes"> & { claudeSettings: ClaudeSettings };

class Refused extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;

  constructor(status: number, body: Record<string, unknown>) {
    super(String(body.error));
    this.status = status;
    this.body = body;
  }
}

// The settings changes kept in the history file: they are recorded where they are made, and taken back here only
// while they still stand, so nothing changed since on the laptop or another device is overwritten.
export class SettingsChanges {
  private d: Deps;
  private removed = new Map<string, { passkey: StoredPasskey; lease: string; device: string; until: number }>();

  constructor(d: Deps) {
    this.d = d;
  }

  private get history(): SettingsHistory | undefined {
    return this.d.history;
  }

  // Claude Code's settings as they are, after noting what the laptop changed since they were last seen.
  lookClaude(now = Date.now()): ClaudeSettingsView {
    const { view, at } = this.d.claudeSettings.readDated();
    if (this.history && !view.problem) this.history.observe("claude", view.values, at, now);
    return view;
  }

  private ccrcValues(): Record<string, unknown> {
    const m = this.d.manager;
    return { fileRoots: m.fileRootEntries(), vscodeArchive: m.vscodeArchiveOn(), continueAfterVscode: m.continueAfterVscode() };
  }

  lookCcrc(now = Date.now()): Record<string, unknown> {
    if (!this.history) return {};
    const values = this.ccrcValues();
    this.history.observe("ccrc", values, undefined, now);
    return values;
  }

  record(area: HistoryArea, device: string, changes: KeyChange[], extra: Partial<HistoryEntry> = {}, now = Date.now()): HistoryEntry[] {
    const h = this.history;
    if (!h || !changes.length) return [];
    const made = changes.map((c) => h.add(changeEntry({ area, key: c.key, device, ...extra }, c.before, c.after), now));
    if (area !== "passkey") h.saw(area, Object.fromEntries(changes.map((c) => [c.key, c.after])), now);
    return made;
  }

  passkeyAdded(device: string, p: StoredPasskey): HistoryEntry | undefined {
    return this.record("passkey", device, [{ key: "passkey", before: undefined, after: mark(p) }], { target: p.id.slice(0, 12) })[0];
  }

  passkeyRemoved(device: string, p: StoredPasskey, now = Date.now()): HistoryEntry | undefined {
    const [e] = this.record("passkey", device, [{ key: "passkey", before: mark(p), after: undefined }], { target: p.id.slice(0, 12) }, now);
    const lease = this.d.leases.current()?.tokenHash;
    for (const [id, kept] of this.removed) if (kept.until < now) this.removed.delete(id);
    if (e && lease) this.removed.set(e.id, { passkey: p, lease, device, until: now + RESTORE_MS });
    return e;
  }

  // The entries of the areas, newest first, each with how it stands now for the device asking.
  list(areas: HistoryArea[], device: string, now = Date.now()): HistoryView[] {
    const h = this.history;
    if (!h) return [];
    const claude = areas.includes("claude") ? this.lookClaude(now) : undefined;
    const ccrc = areas.includes("ccrc") ? this.lookCcrc(now) : undefined;
    const lease = this.d.leases.current()?.tokenHash;
    const out: HistoryView[] = [];
    for (const e of [...h.entries()].reverse()) {
      if (!areas.includes(e.area)) continue;
      out.push({ ...e, state: this.state(e, claude, ccrc, lease, device, now) });
      if (out.length >= LIST_MAX) break;
    }
    return out;
  }

  private state(e: HistoryEntry, claude: ClaudeSettingsView | undefined, ccrc: Record<string, unknown> | undefined, lease: string | undefined, device: string, now: number): HistoryState {
    if (e.big || (e.area === "claude" && !restorable(e.key, e.before))) return "fixed";
    if (e.area === "passkey") {
      const kept = this.removed.get(e.id);
      return kept && kept.lease === lease && kept.device === device && kept.until >= now ? "stands" : "fixed";
    }
    const values = e.area === "claude" ? (claude?.problem ? undefined : claude?.values) : ccrc;
    if (!values) return "fixed";
    return (e.key === "fileRoots" ? rootsStand(e, values[e.key]) : stands(e, values[e.key])) ? "stands" : "changed";
  }

  // Takes a change back; the result lists the entries the undo made, and Claude Code's settings for a change of them.
  async undo(req: FastifyRequest, reply: FastifyReply, id: string, now = Date.now()): Promise<unknown> {
    const e = this.history?.find(id);
    if (!e) return reply.code(404).send({ error: "not_found" });
    if (e.big) return reply.code(422).send({ error: "too_big" });
    try {
      if (e.area === "claude") return await this.undoClaude(req, reply, e, now);
      if (e.area === "passkey") return this.undoPasskey(req, e, now);
      if (e.key === "fileRoots") return await this.undoFileRoots(req, reply, e, now);
      return this.undoSwitch(req, e, now);
    } catch (err) {
      if (err instanceof Refused) return reply.code(err.status).send(err.body);
      if (err instanceof SettingsError) return reply.code(err.status).send({ error: err.message, ...(err.key ? { key: err.key } : {}) });
      throw err;
    }
  }

  private async undoClaude(req: FastifyRequest, reply: FastifyReply, e: HistoryEntry, now: number) {
    const view = this.lookClaude(now);
    if (view.problem) throw new Refused(422, { error: view.problem });
    const current = view.values[e.key];
    if (!stands(e, current)) throw new Refused(409, { error: "changed", key: e.key, current: current ?? null });
    const back = undone(e, current);
    if (await refuseAddedDirs(this.d, req, reply, e.key, current, back)) return reply;
    const r = this.d.claudeSettings.update({ [e.key]: back ?? null }, view.hash, now, new Set([e.key]));
    const entries = this.record("claude", req.device, r.changes, { undoes: e.id }, now);
    if (r.changed.length) this.d.audit.log("claude_settings", { device: req.device, keys: r.changed, undo: true });
    return { entries, view: r.view };
  }

  private undoSwitch(req: FastifyRequest, e: HistoryEntry, now: number) {
    const key = SWITCHES.find((k) => k === e.key);
    if (!key) throw new Refused(422, { error: "unknown_key" });
    const current = this.lookCcrc(now)[key];
    if (!stands(e, current) || typeof e.before !== "boolean") throw new Refused(409, { error: "changed", key, current });
    try {
      setConfigKey(key, e.before);
    } catch (err) {
      req.log.warn({ err }, "config not written");
      throw new Refused(500, { error: "config_unwritable" });
    }
    if (key === "vscodeArchive") this.d.manager.setVscodeArchive(e.before);
    else this.d.manager.setContinueAfterVscode(e.before);
    this.d.audit.log("config", { device: req.device, key, value: e.before, undo: true });
    return { entries: this.record("ccrc", req.device, [{ key, before: current, after: e.before }], { undoes: e.id }, now) };
  }

  // Taking back a removal adds the folders again, with the checks of adding one: a remote device confirms with a recent
  // passkey, and a folder that no longer passes is refused.
  private async undoFileRoots(req: FastifyRequest, reply: FastifyReply, e: HistoryEntry, now: number) {
    const current = this.lookCcrc(now).fileRoots;
    if (!rootsStand(e, current)) throw new Refused(409, { error: "changed", key: "fileRoots" });
    const back = e.removed ?? [];
    if (back.length) {
      if (stepUpRequired(this.d, req, reply)) return reply;
      for (const entry of back) {
        const checked = await newRootCheck(entry);
        if ("refused" in checked) throw new Refused(422, { error: "refused", reason: checked.refused, entry });
      }
    }
    let before: string[] = [];
    let after: string[];
    try {
      after = changeConfigKey("fileRoots", (v) => {
        before = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
        if (!rootsStand(e, before)) throw new Refused(409, { error: "changed", key: "fileRoots" });
        return (undone(e, before) as string[] | undefined) ?? [];
      });
    } catch (err) {
      if (err instanceof Refused) throw err;
      req.log.warn({ err }, "config not written");
      throw new Refused(err instanceof ConfigError ? 409 : 500, { error: err instanceof ConfigError ? "config_unreadable" : "config_unwritable" });
    }
    this.d.manager.setFileRoots(after);
    const logged = (x: string) => (fileRootPath(x) ?? x).slice(0, LOGGED_PATH_MAX);
    for (const x of e.added ?? []) this.d.audit.log("file_root_removed", { device: req.device, path: logged(x), undo: true });
    for (const x of back) this.d.audit.log("file_root_added", { device: req.device, path: logged(x), undo: true });
    return { entries: this.record("ccrc", req.device, [{ key: "fileRoots", before, after }], { undoes: e.id }, now) };
  }

  // Only a removal is taken back, by the login and device that made it, within RESTORE_MS of it; a registration is
  // undone by removing the passkey, which asks for the password.
  private undoPasskey(req: FastifyRequest, e: HistoryEntry, now: number) {
    const kept = this.removed.get(e.id);
    if (e.before === undefined || !kept || kept.lease !== this.d.leases.current()?.tokenHash || kept.device !== req.device || kept.until < now) throw new Refused(409, { error: "not_restorable" });
    if (!this.d.passkeys?.restore(kept.passkey)) throw new Refused(409, { error: "changed", key: "passkey" });
    this.removed.delete(e.id);
    this.d.audit.log("passkey_restored", { device: req.device, passkey: kept.passkey.id.slice(0, 12), left: this.d.passkeys.list().length });
    return { entries: this.record("passkey", req.device, [{ key: "passkey", before: undefined, after: mark(kept.passkey) }], { undoes: e.id, target: e.target }, now) };
  }

  // What going back to the first backup changes now: each key of the screen whose value differs from the backup's;
  // kept: those left as they are, as the backup's value may not be written back.
  firstChanges(now = Date.now()): { at: number; hash: string; changes: KeyChange[]; kept?: string[] } | { error: string; at?: number } {
    const first = this.d.claudeSettings.firstBackup();
    if (!first) return { error: "no_backup" };
    if ("problem" in first) return { error: first.problem, at: first.at };
    const view = this.lookClaude(now);
    if (view.problem) return { error: view.problem };
    const changes: KeyChange[] = [];
    const kept: string[] = [];
    for (const key of new Set([...Object.keys(view.values), ...Object.keys(first.values)])) {
      if (same(view.values[key], first.values[key])) continue;
      if (restorable(key, first.values[key])) changes.push({ key, before: view.values[key], after: first.values[key] });
      else kept.push(key);
    }
    return { at: first.at, hash: view.hash, changes, ...(kept.length ? { kept } : {}) };
  }

  async restoreFirst(req: FastifyRequest, reply: FastifyReply, hash: string, now = Date.now()): Promise<unknown> {
    const plan = this.firstChanges(now);
    if ("error" in plan) return reply.code(plan.error === "no_backup" ? 404 : 422).send({ error: plan.error });
    if (plan.hash !== hash) return reply.code(409).send({ error: "changed" });
    if (!plan.changes.length) return { entries: [], view: this.d.claudeSettings.read() };
    for (const c of plan.changes) if (await refuseAddedDirs(this.d, req, reply, c.key, c.before, c.after)) return reply;
    try {
      const r = this.d.claudeSettings.update(Object.fromEntries(plan.changes.map((c) => [c.key, c.after ?? null])), hash, now, new Set(plan.changes.map((c) => c.key)));
      const entries = this.record("claude", req.device, r.changes, { first: true }, now);
      if (r.changed.length) this.d.audit.log("claude_settings", { device: req.device, keys: r.changed, first: true });
      return { entries, view: r.view };
    } catch (err) {
      if (!(err instanceof SettingsError)) throw err;
      return reply.code(err.status).send({ error: err.message, ...(err.key ? { key: err.key } : {}) });
    }
  }
}

const mark = (p: StoredPasskey): PasskeyMark => ({ device: p.device, createdAt: p.createdAt });

// A fileRoots change stands while what it added is listed as written and no folder it removed is listed again in any form.
function rootsStand(e: HistoryEntry, current: unknown): boolean {
  const list = Array.isArray(current) ? current.filter((x): x is string => typeof x === "string") : [];
  const folders = new Set(list.map((x) => fileRootPath(x) ?? x));
  return (e.added ?? []).every((x) => list.includes(x)) && !(e.removed ?? []).some((x) => folders.has(fileRootPath(x) ?? x));
}

const areasOf = (v: unknown): HistoryArea[] => {
  const asked = typeof v === "string" ? v.split(",") : [];
  return HISTORY_AREAS.filter((a) => asked.includes(a));
};

export async function registerSettingsHistory(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const auth = { preHandler: d.requireAuth };
  const changes = d.changes;

  app.get<{ Querystring: { areas?: unknown } }>("/api/settings-history", auth, async (req, reply) => {
    const areas = areasOf(req.query.areas);
    if (!areas.length) return reply.code(400).send({ error: "invalid" });
    const backups = areas.includes("claude") ? d.claudeSettings!.backupCount() : undefined;
    const first = areas.includes("claude") ? d.claudeSettings!.firstBackup()?.at : undefined;
    return { entries: changes.list(areas, req.device), ...(backups === undefined ? {} : { backups, ...(first ? { firstBackup: first } : {}) }), on: Boolean(d.history) };
  });

  app.post<{ Body: { id?: unknown } }>("/api/settings-history/undo", auth, async (req, reply) => {
    const id = req.body?.id;
    if (typeof id !== "string" || !id || id.length > 64) return reply.code(400).send({ error: "invalid" });
    return changes.undo(req, reply, id);
  });

  app.get("/api/settings-history/first", auth, async (_req, reply) => {
    const plan = changes.firstChanges();
    if ("error" in plan) return reply.code(plan.error === "no_backup" ? 404 : 422).send(plan);
    return plan;
  });

  app.post<{ Body: { hash?: unknown } }>("/api/settings-history/first", auth, async (req, reply) => {
    const hash = req.body?.hash;
    if (typeof hash !== "string" || !hash) return reply.code(400).send({ error: "invalid" });
    return changes.restoreFirst(req, reply, hash);
  });
}
