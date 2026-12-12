import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ClaudeSettings, SettingsError } from "../claude-settings.ts";
import { refuseNewRoots } from "./file-roots.ts";
import type { RouteDeps } from "./types.ts";

const DIRS = "permissions.additionalDirectories";

// Claude Code's additional directories open whole in every session as its own folders, so a change of `key` that adds
// to them (an edit, an undo, the first backup) is held to the rules of adding a file root. True once the refusal is sent.
export async function refuseAddedDirs(d: Pick<RouteDeps, "passkeys" | "leases" | "audit">, req: FastifyRequest, reply: FastifyReply, key: string, before: unknown, after: unknown): Promise<boolean> {
  if (key !== DIRS || !Array.isArray(after)) return false;
  const had = new Set(Array.isArray(before) ? before : []);
  const added = after.filter((x): x is string => typeof x === "string" && !had.has(x));
  return refuseNewRoots(d, req, reply, DIRS, [...new Set(added)]);
}

// A change answers with the settings as written and the history entries it made, one per key changed.
export async function registerClaudeSettings(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const settings = d.claudeSettings ?? new ClaudeSettings();

  app.get("/api/claude-settings", { preHandler: d.requireAuth }, async () => d.changes.lookClaude());

  app.put<{ Body: { changes?: unknown; baseHash?: unknown } }>("/api/claude-settings", { preHandler: d.requireAuth }, async (req, reply) => {
    try {
      const now = d.changes.lookClaude();
      const asked = req.body?.changes;
      const dirs = asked !== null && typeof asked === "object" && !Array.isArray(asked) && Object.hasOwn(asked, DIRS);
      if (dirs && now.hash === req.body?.baseHash && !now.problem && (await refuseAddedDirs(d, req, reply, DIRS, now.values[DIRS], (asked as Record<string, unknown>)[DIRS]))) return reply;
      const { view, changed, changes } = settings.update(asked, req.body?.baseHash);
      if (changed.length) d.audit.log("claude_settings", { device: req.device, keys: changed });
      return { ...view, entries: d.changes.record("claude", req.device, changes) };
    } catch (e) {
      if (!(e instanceof SettingsError)) throw e;
      return reply.code(e.status).send({ error: e.message, ...(e.key ? { key: e.key } : {}) });
    }
  });
}
