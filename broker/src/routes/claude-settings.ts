import type { FastifyInstance } from "fastify";
import { ClaudeSettings, SettingsError } from "../claude-settings.ts";
import type { RouteDeps } from "./types.ts";

// A change answers with the settings as written and the history entries it made, one per key changed.
export async function registerClaudeSettings(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const settings = d.claudeSettings ?? new ClaudeSettings();

  app.get("/api/claude-settings", { preHandler: d.requireAuth }, async () => d.changes.lookClaude());

  app.put<{ Body: { changes?: unknown; baseHash?: unknown } }>("/api/claude-settings", { preHandler: d.requireAuth }, async (req, reply) => {
    try {
      d.changes.lookClaude();
      const { view, changed, changes } = settings.update(req.body?.changes, req.body?.baseHash);
      if (changed.length) d.audit.log("claude_settings", { device: req.device, keys: changed });
      return { ...view, entries: d.changes.record("claude", req.device, changes) };
    } catch (e) {
      if (!(e instanceof SettingsError)) throw e;
      return reply.code(e.status).send({ error: e.message, ...(e.key ? { key: e.key } : {}) });
    }
  });
}
