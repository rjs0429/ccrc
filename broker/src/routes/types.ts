import type { FastifyReply, FastifyRequest } from "fastify";
import type { ServerDeps } from "../server.ts";
import type { SettingsChanges } from "./settings-history.ts";

export type RouteDeps = ServerDeps & {
  requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  changes: SettingsChanges;
};
