import fs from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { claudeSettingsFile } from "../claude-settings.ts";
import { LOGGED_PATH_MAX, additionalDirectories } from "../sessions/file-read.ts";
import { SHA, gitCommit, gitCommitFile, gitLog, gitState } from "../sessions/git-graph.ts";
import type { RouteDeps } from "./types.ts";

const ID = /^[\w-]{1,128}$/;
const INDEX = /^\d{1,4}$/;
const NUMBER = /^\d{1,7}$/;

type Params = { id: string; sha?: string; n?: string };
type Where = { cwd: string; roots: string[] } | { status: number; error: string };

// The Git graph of a session: read only, of the repository its folder belongs to and never of one a request names. A
// temporary session's git is the sandbox's, which the broker cannot see.
export async function registerGit(app: FastifyInstance, d: RouteDeps): Promise<void> {
  const settings = () => d.claudeSettings?.file ?? claudeSettingsFile();
  const where = async (id: string): Promise<Where> => {
    if (!ID.test(id)) return { status: 400, error: "invalid" };
    if (d.manager.isTemp(id)) return { status: 409, error: "temp_session" };
    const cwd = await d.manager.sessionCwd(id).catch(() => undefined);
    if (!cwd) return { status: 404, error: "unknown_session" };
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return { status: 404, error: "folder_missing" };
    return { cwd, roots: [cwd, ...additionalDirectories(settings(), cwd)] };
  };
  const answer = async <T>(req: FastifyRequest<{ Params: Params }>, reply: FastifyReply, read: (w: { cwd: string; roots: string[] }) => Promise<T | undefined>) => {
    reply.header("Cache-Control", "no-store");
    const w = await where(req.params.id);
    if ("error" in w) return reply.code(w.status).send({ error: w.error });
    try {
      const found = await read(w);
      return found === undefined ? reply.code(404).send({ error: "not_found" }) : found;
    } catch (e) {
      req.log.warn({ err: e }, "git read failed");
      return reply.code(500).send({ error: "git_failed" });
    }
  };
  const auth = { preHandler: d.requireAuth };

  app.get<{ Params: Params; Querystring: { skip?: unknown; limit?: unknown; remote?: unknown } }>("/api/sessions/:id/git/log", auth, async (req, reply) => {
    const { skip, limit, remote } = req.query;
    const num = (v: unknown) => (typeof v === "string" && NUMBER.test(v) ? Number(v) : undefined);
    if ((skip !== undefined && num(skip) === undefined) || (limit !== undefined && !num(limit)) || (remote !== undefined && remote !== "0" && remote !== "1")) {
      return reply.code(400).send({ error: "invalid" });
    }
    return answer(req, reply, ({ cwd }) => gitLog(cwd, { skip: num(skip), limit: num(limit), remote: remote === "1" }));
  });

  app.get<{ Params: Params }>("/api/sessions/:id/git/state", auth, (req, reply) => answer(req, reply, ({ cwd }) => gitState(cwd)));

  app.get<{ Params: Params }>("/api/sessions/:id/git/commits/:sha", auth, async (req, reply) => {
    const sha = req.params.sha ?? "";
    if (!SHA.test(sha)) return reply.code(400).send({ error: "invalid" });
    return answer(req, reply, ({ cwd, roots }) => gitCommit(cwd, sha, roots));
  });

  // A file's lines are a read of the file as that commit had it, recorded as the file viewer's are.
  app.get<{ Params: Params }>("/api/sessions/:id/git/commits/:sha/files/:n", auth, async (req, reply) => {
    const { sha = "", n = "" } = req.params;
    if (!SHA.test(sha) || !INDEX.test(n)) return reply.code(400).send({ error: "invalid" });
    return answer(req, reply, async ({ cwd, roots }) => {
      const file = await gitCommitFile(cwd, sha, Number(n), roots);
      if (file) {
        const outcome = file.hidden ? "hidden" : file.large ? "large" : file.binary ? "binary" : "ok";
        d.audit.log("git_diff", { device: req.device, sessionId: req.params.id, commit: sha.slice(0, 12), path: (file.newPath ?? file.path).slice(0, LOGGED_PATH_MAX), outcome });
      }
      return file;
    });
  });
}
